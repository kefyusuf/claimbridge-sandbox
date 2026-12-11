import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";
import { EpisodeState } from "../src/EpisodeState.js";
import { Sandbox } from "../src/Sandbox.js";
import { startSandboxServer } from "../src/SandboxServer.ts";

const BUNDLE = "fixtures/bundle.json";
const ADMISSION = "medula.hastane.hasta-kabul.hasta-kabul";
const HIZMET_KAYIT = "medula.hastane.hizmet-kayit.hizmet-kayit";
const FATURA_KAYIT = "medula.hastane.fatura-kayit.fatura-kayit";
const READ = "medula.hastane.hasta-kabul.hasta-kabul-oku";
const UPDATE = "medula.hastane.hasta-kabul.update-tedavi-tipi";

// Tablo 4.1.2.b (s.165-168), guide order. Three names are the guide's own
// spellings: proviyonTipi, fatutaIptalHakki and HastaBilgileri.
const GUIDE_COLUMNS = [
  "sonucKodu",
  "sonucMesaji",
  "takipNo",
  "ilkTakipNo",
  "takipTarihi",
  "kayitTarihi",
  "tesisKodu",
  "bransKodu",
  "donorTCKimlikNo",
  "hastaBasvuruNo",
  "takipTipi",
  "tedaviTuru",
  "takipDurumu",
  "proviyonTipi",
  "HastaBilgileri",
  "tedaviTipi",
  "faturaTeslimNo",
  "sevkDurumu",
  "yeniDoganDogumTarihi",
  "yeniDoganCocukSiraNo",
  "istisnaiHal",
  "fatutaIptalHakki",
  "faturaTarihi",
  "hastaTelefon",
  "hastaAdres",
  "kurumSevkTalepNo",
  "maluliyetSevkTarihi",
  "ekdsYontemGerekce",
];

// Tablo 4.1.1.c (s.162-164), guide order.
const HASTA_COLUMNS = [
  "tcKimlikNo",
  "ad",
  "soyad",
  "cinsiyet",
  "dogumTarihi",
  "sigortaliTuru",
  "devredilenKurum",
  "katilimPayindanMuaf",
  "kapsamAdi",
  "ilaveUcrettenMuaf",
];

const baseAdmission = () => ({
  saglikTesisKodu: 1,
  hastaTCKimlikNo: "SYNTHETIC_TC_000000001",
  sigortaliTuru: "1",
  devredilenKurum: "1",
  provizyonTarihi: "11.12.2026",
  provizyonTipi: "N",
  tedaviTuru: "A",
  tedaviTipi: "0",
  takipTipi: "N",
  bransKodu: "0101",
  ktsHbysKodu: "SYNTHETIC_HBYS_001",
});

interface Admitted {
  sandbox: Sandbox;
  state: EpisodeState;
  /** The read's request for the admitted takip. */
  read: Record<string, unknown>;
}

/** Fresh sandbox taken through admission (an optional extra on top). */
function admitted(extra: Record<string, unknown> = {}): Admitted {
  const state = new EpisodeState();
  const sandbox = new Sandbox(loadBundle(BUNDLE), state);
  const admission = sandbox.call(ADMISSION, {
    ...baseAdmission(),
    ...extra,
  });
  if (admission["sonucKodu"] !== "0000") {
    throw new Error("admission precondition failed");
  }
  return {
    sandbox,
    state,
    read: {
      saglikTesisKodu: 1,
      takipNo: admission["takipNo"],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
    },
  };
}

/** The admitted episode taken through service registration and invoicing. */
function invoiced(): Admitted & { invoice: Record<string, unknown> } {
  const env = admitted();
  const hizmet = env.sandbox.call(HIZMET_KAYIT, {
    saglikTesisKodu: 1,
    takipNo: env.read["takipNo"],
    hastaBasvuruNo: env.state.identifiers.get("hastaBasvuruNo"),
    tanilar: [{ taniKodu: "J06.9", taniTipi: "1" }],
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
  });
  if (hizmet["sonucKodu"] !== "0000") {
    throw new Error("service registration precondition failed");
  }
  const invoice = env.sandbox.call(FATURA_KAYIT, {
    saglikTesisKodu: 1,
    faturaTarihi: "18.12.2026",
    hastaBasvuruNo: env.state.identifiers.get("hastaBasvuruNo"),
    faturaRefNo: "SYNTHETIC_FATURA_REF_001",
    hizmetDetaylari: [],
    trafikKazasiOdemeYuzdesi: 0,
    ilaveUcret: 0,
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
    muvafakatVar: "E",
  });
  if (invoice["sonucKodu"] !== "0000") {
    throw new Error("invoice precondition failed");
  }
  return { ...env, invoice };
}

/**
 * Every guide column, plus only the sandbox's request echo — the facility
 * code the caller sent, which is not a column of the table (its own column
 * is tesisKodu).
 */
function expectGuideColumns(result: Record<string, unknown>): void {
  for (const name of GUIDE_COLUMNS) {
    expect(name in result, name).toBe(true);
  }
  expect(
    Object.keys(result).filter((key) => !GUIDE_COLUMNS.includes(key)),
  ).toEqual(["saglikTesisKodu"]);
}

let port: number;
let close: () => Promise<void>;

beforeAll(async () => {
  const handle = await startSandboxServer(BUNDLE, 0);
  port = handle.port;
  close = handle.close;
});

afterAll(async () => {
  await close();
});

describe("tracking read composite (G64)", () => {
  it("carries the completed read contract in the synced bundle (spec v0.15.0)", () => {
    const bundle = loadBundle(BUNDLE);
    const columns = (id: string) =>
      (
        bundle.dvos.find((d) => d["id"] === id)?.["fields"] as Array<{
          name: string;
        }>
      ).map((f) => f.name);
    expect(columns("TakipDVO")).toEqual(GUIDE_COLUMNS);
    expect(columns("TakipOkuGirisDVO")).toEqual([
      "saglikTesisKodu",
      "takipNo",
      "yeniTedaviTipi",
      "ktsHbysKodu",
    ]);
  });

  it("returns every column of Tablo 4.1.2.b for an admitted episode", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, read);
    expect(result["sonucKodu"]).toBe("0000");
    expectGuideColumns(result);
  });

  it("echoes the admission on the tracking record", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, read);
    expect(result["takipTarihi"]).toBe("11.12.2026");
    expect(result["kayitTarihi"]).toBe("11.12.2026");
    expect(result["tesisKodu"]).toBe(1);
    expect(result["bransKodu"]).toBe("0101");
    expect(result["takipTipi"]).toBe("N");
    expect(result["tedaviTuru"]).toBe("A");
    expect(result["proviyonTipi"]).toBe("N");
    expect(result["tedaviTipi"]).toBe("0");
    // Nothing is invoiced or referred yet.
    expect(result["takipDurumu"]).toBe("0");
    expect(result["sevkDurumu"]).toBe("H");
    expect(result["ilkTakipNo"]).toBeNull();
    expect(result["faturaTeslimNo"]).toBeNull();
    expect(result["faturaTarihi"]).toBeNull();
    expect(result["fatutaIptalHakki"]).toBeNull();
  });

  it("returns the optional admission columns as null when not sent", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, read);
    for (const name of [
      "donorTCKimlikNo",
      "yeniDoganDogumTarihi",
      "yeniDoganCocukSiraNo",
      "istisnaiHal",
      "kurumSevkTalepNo",
      "maluliyetSevkTarihi",
      "ekdsYontemGerekce",
    ]) {
      expect(result[name], name).toBeNull();
    }
  });

  it("echoes the optional admission columns", () => {
    const { sandbox, read } = admitted({
      donorTCKimlikNo: "SYNTHETIC_TC_000000002",
      istisnaiHal: "1",
      kurumSevkTalepNo: "SYNTHETIC_SEVK_TALEP_001",
      maluliyetSevkTarihi: "09.12.2026",
      ekdsYontemGerekce: "10",
      yeniDoganBilgisi: { dogumTarihi: "11.12.2026", cocukSira: 1 },
    });
    const result = sandbox.call(READ, read);
    expect(result["donorTCKimlikNo"]).toBe("SYNTHETIC_TC_000000002");
    expect(result["istisnaiHal"]).toBe("1");
    expect(result["kurumSevkTalepNo"]).toBe("SYNTHETIC_SEVK_TALEP_001");
    expect(result["maluliyetSevkTarihi"]).toBe("09.12.2026");
    expect(result["ekdsYontemGerekce"]).toBe("10");
    expect(result["yeniDoganDogumTarihi"]).toBe("11.12.2026");
    expect(result["yeniDoganCocukSiraNo"]).toBe("1");
  });

  it("keeps the contact columns synthetic when the admission sent none", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, read);
    // String(10) per the guide — ten zeros, never a real subscriber number.
    expect(result["hastaTelefon"]).toBe("0000000000");
    expect(result["hastaAdres"]).toBe("SYNTHETIC_ADRES");
  });

  it("carries the patient composite under the guide's own key", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, read);
    const hasta = result["HastaBilgileri"] as Record<string, unknown>;
    expect(Object.keys(hasta).sort()).toEqual([...HASTA_COLUMNS].sort());
    expect(hasta["tcKimlikNo"]).toBe("SYNTHETIC_TC_000000001");
    expect(hasta["sigortaliTuru"]).toBe("1");
    expect(hasta["ad"]).toBe("SYNTHETIC_AD");
    // Tablo 4.1.2.b prints the parameter with a capital H; the admission
    // response's lowercase key (Tablo 4.1.1.b) is not repeated here.
    expect("hastaBilgileri" in result).toBe(false);
  });

  it("reports the invoice state once the episode is invoiced", () => {
    const { sandbox, read, invoice } = invoiced();
    const result = sandbox.call(READ, read);
    expect(result["faturaTeslimNo"]).toBe(invoice["faturaTeslimNo"]);
    expect(result["takipDurumu"]).toBe("1");
    expect(result["faturaTarihi"]).toBe("18.12.2026");
    expect(result["fatutaIptalHakki"]).toBe(1);
  });

  it("applies the treatment-type update to the tracking record (4.1.9)", () => {
    const { sandbox, read } = admitted();
    const update = sandbox.call(UPDATE, { ...read, yeniTedaviTipi: 1 });
    expect(update["sonucKodu"]).toBe("0000");
    expectGuideColumns(update);
    expect(update["tedaviTipi"]).toBe("1");
    // The record keeps the new treatment type for later reads.
    expect(sandbox.call(READ, read)["tedaviTipi"]).toBe("1");
  });

  it("ignores the treatment-type field on a plain read", () => {
    const { sandbox, read } = admitted();
    const result = sandbox.call(READ, { ...read, yeniTedaviTipi: 1 });
    expect(result["tedaviTipi"]).toBe("0");
  });

  it("serves the read over http like every other call", async () => {
    const sessionRes = await fetch(`http://127.0.0.1:${port}/sessions`, {
      method: "POST",
    });
    const { sessionId } = (await sessionRes.json()) as {
      sessionId: string;
    };
    const call = async (methodId: string, request: unknown) =>
      (await (
        await fetch(`http://127.0.0.1:${port}/sessions/${sessionId}/call`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ methodId, request }),
        })
      ).json()) as Record<string, unknown>;
    const admission = await call(ADMISSION, baseAdmission());
    const result = await call(READ, {
      saglikTesisKodu: 1,
      takipNo: admission["takipNo"],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
    });
    expect(result["sonucKodu"]).toBe("0000");
    expectGuideColumns(result);
  });
});
