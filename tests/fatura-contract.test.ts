import { describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";
import { EpisodeState } from "../src/EpisodeState.js";
import { Sandbox } from "../src/Sandbox.js";

const BUNDLE = "fixtures/bundle.json";
const HASTA_KABUL = "medula.hastane.hasta-kabul.hasta-kabul";
const HIZMET_KAYIT = "medula.hastane.hizmet-kayit.hizmet-kayit";
const FATURA_KAYIT = "medula.hastane.fatura-kayit.fatura-kayit";
const FATURA_IPTAL = "medula.hastane.fatura-kayit.fatura-iptal";

// Tablo 4.3.1.a (s.240), guide order — sixteen columns.
const GIRIS_COLUMNS = [
  "saglikTesisKodu",
  "faturaTarihi",
  "hastaBasvuruNo",
  "faturaRefNo",
  "hizmetDetaylari",
  "yesilKartSevkEdilenBransKodu",
  "yesilKartSevkEdilenTesisKodu",
  "yesilKartSevkEdilenTesisAdi",
  "yesilKartSevkEdilenTakipTipi",
  "yesilKartSevkEdilenAciklama",
  "trafikKazasiOdemeYuzdesi",
  "ilaveUcret",
  "ktsHbysKodu",
  "hastaTelefon",
  "hastaAdres",
  "muvafakatVar",
];

// Tablo 4.3.1.b (s.241), guide order.
const CEVAP_COLUMNS = [
  "sonucKodu",
  "sonucMesaji",
  "faturaTeslimNo",
  "faturaTutari",
  "hastaBasvuruNo",
  "faturaRefNo",
  "hataliKayitlar",
  "faturaDetaylari",
];

// Tablo 4.3.1.e (s.242) and 4.3.1.f (s.242-243).
const DETAY_COLUMNS = ["takipNo", "takipToplamTutar", "islemDetaylari"];
const ISLEM_COLUMNS = ["islemSiraNo", "islemTutari"];

// Tablo 4.3.2.b (s.243) and its row table 4.3.2.c (s.243-244).
const IPTAL_CEVAP_COLUMNS = ["sonucKodu", "sonucMesaji", "hataliKayitlar"];
const IPTAL_HATA_COLUMNS = ["hataKodu", "hataMesaji", "faturaTeslimNo"];

const ADMISSION_REQUEST: Record<string, unknown> = {
  saglikTesisKodu: 1,
  hastaTCKimlikNo: "SYNTHETIC_TC_000000001",
  sigortaliTuru: "1",
  devredilenKurum: "1",
  provizyonTarihi: "2026-12-11",
  provizyonTipi: "N",
  tedaviTuru: "A",
  tedaviTipi: "0",
  takipTipi: "N",
  bransKodu: "1",
  ktsHbysKodu: "SYNTHETIC_HBYS_001",
};

interface Registered {
  sandbox: Sandbox;
  state: EpisodeState;
  takipNo: string;
  basvuru: string;
  /** islemSiraNo of each registered service line, in order. */
  siraNolar: unknown[];
}

/** Fresh sandbox taken through admission and a two-line service registration. */
function registered(): Registered {
  const state = new EpisodeState();
  const sandbox = new Sandbox(loadBundle(BUNDLE), state);
  const admission = sandbox.call(HASTA_KABUL, ADMISSION_REQUEST);
  if (admission["sonucKodu"] !== "0000") {
    throw new Error("admission precondition failed");
  }
  const hizmet = sandbox.call(HIZMET_KAYIT, {
    saglikTesisKodu: 1,
    takipNo: admission["takipNo"],
    hastaBasvuruNo: admission["hastaBasvuruNo"],
    tanilar: [{ taniKodu: "J06.9", taniTipi: "1" }],
    ilacBilgileri: [
      { hizmetSunucuRefNo: "SYNTHETIC_REF_001", barkod: "8699546010016" },
      { hizmetSunucuRefNo: "SYNTHETIC_REF_002", barkod: "8699546020013" },
    ],
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
  });
  if (hizmet["sonucKodu"] !== "0000") {
    throw new Error("service registration precondition failed");
  }
  return {
    sandbox,
    state,
    takipNo: String(admission["takipNo"]),
    basvuru: String(state.identifiers.get("hastaBasvuruNo")),
    siraNolar: (hizmet["islemBilgileri"] as Array<Record<string, unknown>>).map(
      (row) => row["islemSiraNo"],
    ),
  };
}

function faturaRequest(env: Registered): Record<string, unknown> {
  return {
    saglikTesisKodu: 1,
    faturaTarihi: "2026-12-11",
    hastaBasvuruNo: env.basvuru,
    faturaRefNo: "SYNTHETIC_FATURA_REF_001",
    hizmetDetaylari: [{ takipNo: env.takipNo }],
    trafikKazasiOdemeYuzdesi: 0,
    ilaveUcret: 0,
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
    muvafakatVar: "E",
  };
}

describe("fatura contract composites (G65)", () => {
  it("carries the completed contract in the synced bundle (spec v0.16.0)", () => {
    const bundle = loadBundle(BUNDLE);
    const columns = (id: string) =>
      (
        bundle.dvos.find((d) => d["id"] === id)?.["fields"] as Array<{
          name: string;
        }>
      ).map((f) => f.name);
    expect(columns("FaturaGirisDVO")).toEqual(GIRIS_COLUMNS);
    expect(columns("FaturaCevapDVO")).toEqual(CEVAP_COLUMNS);
    expect(columns("FaturaIptalCevapDVO")).toEqual(IPTAL_CEVAP_COLUMNS);
    expect(columns("FaturaDetayDVO")).toEqual(DETAY_COLUMNS);
    expect(columns("IslemDetayDVO")).toEqual(ISLEM_COLUMNS);
    expect(columns("FaturaIptalHataliKayitDVO")).toEqual(IPTAL_HATA_COLUMNS);
    expect(columns("FaturaHataDVO")).toEqual([
      "takipNo",
      "hataKodu",
      "hataMesaji",
      "hizmetSunucuRefNo",
    ]);
    // The v0.1 placeholder is gone: service lines are HizmetDetayDVO.
    expect(bundle.dvos.find((d) => d["id"] === "FaturaHizmetDetayDVO")).toBe(
      undefined,
    );
  });

  it("returns every column of Tablo 4.3.1.b for a saved invoice", () => {
    const env = registered();
    const result = env.sandbox.call(FATURA_KAYIT, faturaRequest(env));
    expect(result["sonucKodu"]).toBe("0000");
    for (const name of CEVAP_COLUMNS) {
      expect(name in result, name).toBe(true);
    }
    expect(result["hastaBasvuruNo"]).toBe(env.basvuru);
    expect(result["faturaRefNo"]).toBe("SYNTHETIC_FATURA_REF_001");
    expect(result["hataliKayitlar"]).toEqual([]);
  });

  it("composes one detail row per takip with the registered service lines", () => {
    const env = registered();
    const result = env.sandbox.call(FATURA_KAYIT, faturaRequest(env));
    const rows = result["faturaDetaylari"] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([...DETAY_COLUMNS].sort());
    expect(rows[0]?.["takipNo"]).toBe(env.takipNo);
    // The sandbox has no pricing engine: the GSS-calculated amounts are 0.
    expect(rows[0]?.["takipToplamTutar"]).toBe(0);
    const lines = rows[0]?.["islemDetaylari"] as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(2);
    expect(Object.keys(lines[0]!).sort()).toEqual([...ISLEM_COLUMNS].sort());
    expect(lines.map((line) => line["islemSiraNo"])).toEqual(env.siraNolar);
    expect(lines.map((line) => line["islemTutari"])).toEqual([0, 0]);
  });

  it("returns a detail row without lines when nothing was registered", () => {
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const admission = sandbox.call(HASTA_KABUL, ADMISSION_REQUEST);
    const hizmet = sandbox.call(HIZMET_KAYIT, {
      saglikTesisKodu: 1,
      takipNo: admission["takipNo"],
      hastaBasvuruNo: admission["hastaBasvuruNo"],
      tanilar: [{ taniKodu: "J06.9", taniTipi: "1" }],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
    });
    expect(hizmet["sonucKodu"]).toBe("0000");
    const env: Registered = {
      sandbox,
      state,
      takipNo: String(admission["takipNo"]),
      basvuru: String(state.identifiers.get("hastaBasvuruNo")),
      siraNolar: [],
    };
    const result = sandbox.call(FATURA_KAYIT, faturaRequest(env));
    const rows = result["faturaDetaylari"] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["islemDetaylari"]).toEqual([]);
  });

  it("accepts an invoice without the consent flag (optional per the guide)", () => {
    const env = registered();
    const request = faturaRequest(env);
    delete request["muvafakatVar"];
    expect(env.sandbox.call(FATURA_KAYIT, request)["sonucKodu"]).toBe("0000");
  });

  it("rejects an invoice without the KTS code (required per the guide)", () => {
    const env = registered();
    const request = faturaRequest(env);
    delete request["ktsHbysKodu"];
    const result = env.sandbox.call(FATURA_KAYIT, request);
    expect(result["sonucKodu"]).toBe("SANDBOX_VALIDATION_ERROR");
    expect(String(result["sonucMesaji"])).toContain("ktsHbysKodu");
  });

  it("returns an empty error-row list when the cancellation succeeds", () => {
    const env = registered();
    const saved = env.sandbox.call(FATURA_KAYIT, faturaRequest(env));
    const result = env.sandbox.call(FATURA_IPTAL, {
      saglikTesisKodu: 1,
      faturaTeslimNo: [saved["faturaTeslimNo"]],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
    });
    expect(result["sonucKodu"]).toBe("0000");
    for (const name of IPTAL_CEVAP_COLUMNS) {
      expect(name in result, name).toBe(true);
    }
    expect(result["hataliKayitlar"]).toEqual([]);
  });

  it("returns one error row per delivery number that could not be cancelled", () => {
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const result = sandbox.call(FATURA_IPTAL, {
      saglikTesisKodu: 1,
      faturaTeslimNo: ["SYNTHETIC_TESLIM_001", "SYNTHETIC_TESLIM_002"],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
    });
    expect(result["sonucKodu"]).toBe("SANDBOX_1001");
    const rows = result["hataliKayitlar"] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(Object.keys(row).sort()).toEqual([...IPTAL_HATA_COLUMNS].sort());
      expect(row["hataKodu"]).toBe("SANDBOX_1001");
      expect(row["hataMesaji"]).toBe("Fatura bulunamadi.");
      expect(row["faturaTeslimNo"]).toBe(`SYNTHETIC_TESLIM_00${index + 1}`);
    }
  });
});
