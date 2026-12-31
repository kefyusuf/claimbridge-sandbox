import { describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";
import { EpisodeState } from "../src/EpisodeState.js";
import { Sandbox } from "../src/Sandbox.js";

const BUNDLE = "fixtures/bundle.json";

const HASTA_KABUL = "medula.hastane.hasta-kabul.hasta-kabul";
const HIZMET_KAYIT = "medula.hastane.hizmet-kayit.hizmet-kayit";
const FATURA_KAYIT = "medula.hastane.fatura-kayit.fatura-kayit";
const UTS_KESINLESTIRME =
  "medula.hastane.fatura-kayit.uts-kullanim-kesinlestirme";
const UTS_SORGU =
  "medula.hastane.fatura-kayit.uts-kullanim-kesinlestirme-sorgu";
const UTS_IPTAL =
  "medula.hastane.fatura-kayit.uts-kullanim-kesinlestirme-iptal";

const ADMISSION_REQUEST: Record<string, unknown> = {
  saglikTesisKodu: 1,
  hastaTCKimlikNo: "SYNTHETIC_TC_000000001",
  sigortaliTuru: "1",
  devredilenKurum: "1",
  provizyonTarihi: "2026-11-19",
  provizyonTipi: "N",
  tedaviTuru: "A",
  tedaviTipi: "0",
  takipTipi: "N",
  bransKodu: "1",
  doktorTescilNo: "SYNTHETIC_DOCTOR_001",
  ktsHbysKodu: "SYNTHETIC_HBYS_001",
};

// A material line the way guide s.48 describes a unit-tracked material:
// tracking data and the usage notification number ÜTS returned.
const TRACKED_MATERIAL: Record<string, unknown> = {
  hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000001",
  malzemeSatinAlisTarihi: "03.07.2018",
  seriNo: "SYNTHETIC_SERI_000001",
  lotNo: "SYNTHETIC_LOT_000001",
  kullanimBildirimID: "SYNTHETIC_KULLANIM_BILDIRIM_000001",
};

const BILDIRIM_0963 =
  "SYNTHETIC_MALZEME_REF_000001 hizmet sunucu referans nolu malzeme için " +
  "kesinleştirme yapılmamıştır. Faturalamadan önce " +
  "utsKullanimKesinlestirme servisi ile bildirim yapmanız gerekmektedir.";
const BILDIRIM_0965 =
  "2 Temmuz 2018'den sonra satın alınan tekil takipli malzemeler için " +
  "Kullanım Bildirim ID bilgisi gönderilmesi zorunludur.";

interface Episode {
  sandbox: Sandbox;
  state: EpisodeState;
  basvuru: string;
  takipNo: string;
}

/**
 * Fresh episode taken through admission and a service registration whose
 * material lines are the given ones.
 */
function episode(malzeme: Record<string, unknown>[] = []): Episode {
  const state = new EpisodeState();
  const sandbox = new Sandbox(loadBundle(BUNDLE), state);
  const admission = sandbox.call(HASTA_KABUL, ADMISSION_REQUEST);
  const takipNo = String(admission["takipNo"]);
  const hizmet = sandbox.call(HIZMET_KAYIT, {
    saglikTesisKodu: 1,
    takipNo,
    hastaBasvuruNo: admission["hastaBasvuruNo"],
    tanilar: [{ taniKodu: "J06.9", taniTipi: "1" }],
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
    malzemeBilgileri: malzeme,
  });
  if (hizmet["sonucKodu"] !== "0000") {
    throw new Error(`service registration failed: ${hizmet["sonucKodu"]}`);
  }
  return {
    sandbox,
    state,
    basvuru: String(state.identifiers.get("hastaBasvuruNo")),
    takipNo,
  };
}

function faturaRequest(basvuruNo: string): Record<string, unknown> {
  return {
    saglikTesisKodu: 1,
    faturaTarihi: "2026-11-19",
    hastaBasvuruNo: basvuruNo,
    faturaRefNo: `SYNTHETIC_FATURA_REF_${basvuruNo}`,
    hizmetDetaylari: [],
    trafikKazasiOdemeYuzdesi: 0,
    ilaveUcret: 0,
    ktsHbysKodu: "SYNTHETIC_HBYS_001",
    muvafakatVar: "E",
  };
}

function confirmRequest(
  takipNo: string,
  ...refs: string[]
): Record<string, unknown> {
  return {
    saglikTesisKodu: 1,
    utsKesinlestirmeKayitMalzemeDVO: refs.map((hizmetSunucuRefNo) => ({
      takipNo,
      hizmetSunucuRefNo,
    })),
  };
}

function queryRequest(): Record<string, unknown> {
  return { saglikTesisKodu: 1, tckNo: "SYNTHETIC_TC_000000001" };
}

function cancelRequest(kullanimBildirimID: string): Record<string, unknown> {
  return { saglikTesisKodu: 1, kullanimBildirimID };
}

describe("UTS kesinlestirme methods (spec v0.20.0)", () => {
  it("loads the bundle pinned to spec v0.20.0 with the three methods", () => {
    const bundle = loadBundle(BUNDLE);
    expect(bundle.specVersion).toBe("0.20.0");
    for (const id of [UTS_KESINLESTIRME, UTS_SORGU, UTS_IPTAL]) {
      const method = bundle.methods.find((m) => m.id === id);
      expect(method, id).toBeTruthy();
      expect(method?.["sandbox"]).toEqual({
        supported: true,
        defaultScenario: null,
      });
    }
  });

  it("rejects the invoice of a takip with an unconfirmed unit-tracked material (0963)", () => {
    const env = episode([TRACKED_MATERIAL]);
    const result = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(result["sonucKodu"]).toBe("0963");
    // Guide s.43, its placeholders filled from the episode.
    expect(result["sonucMesaji"]).toBe(
      `${env.takipNo} nolu takip içinde ${BILDIRIM_0963}`,
    );
    expect(env.state.entities.has("invoiceRecord")).toBe(false);
  });

  it("lets the invoice through once the material is confirmed", () => {
    const env = episode([TRACKED_MATERIAL]);
    const confirmed = env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(env.takipNo, "SYNTHETIC_MALZEME_REF_000001"),
    );
    expect(confirmed["sonucKodu"]).toBe("0000");
    // Tablo 4.2.4.c: nothing failed, so the failed-service list is empty.
    expect(confirmed["hataliIslemBilgisiDVO"]).toEqual([]);
    expect(env.state.entities.has("utsKesinlestirme")).toBe(true);

    const invoice = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(invoice["sonucKodu"]).toBe("0000");
    expect(env.state.entities.has("invoiceRecord")).toBe(true);
  });

  it("rejects a confirmation whose material is not registered and confirms nothing", () => {
    const env = episode([TRACKED_MATERIAL]);
    const result = env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(env.takipNo, "SYNTHETIC_MALZEME_REF_000002"),
    );
    expect(result["sonucKodu"]).toBe("SANDBOX_5001");
    expect(env.state.entities.has("utsKesinlestirme")).toBe(false);
    // Tablo 4.2.1.n rows: one per requested material that failed.
    expect(result["hataliIslemBilgisiDVO"]).toEqual([
      {
        hataKodu: "SANDBOX_5001",
        hataMesaji: expect.stringContaining("SYNTHETIC_MALZEME_REF_000002"),
        hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000002",
      },
    ]);
    // All or nothing: a row that would match is not confirmed either.
    const invoice = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(invoice["sonucKodu"]).toBe("0963");
  });

  it("rejects a confirmation before any service record (SANDBOX_1001)", () => {
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const result = sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(
        "SYNTHETIC_TAKIPNO_000001",
        "SYNTHETIC_MALZEME_REF_000001",
      ),
    );
    expect(result["sonucKodu"]).toBe("SANDBOX_1001");
    expect(result["sonucMesaji"]).toBe("Takip bulunamadi.");
  });

  it("rejects a confirmation that names no material (required-field validation)", () => {
    const env = episode([TRACKED_MATERIAL]);
    const result = env.sandbox.call(UTS_KESINLESTIRME, {
      saglikTesisKodu: 1,
    });
    expect(result["sonucKodu"]).toBe("SANDBOX_VALIDATION_ERROR");
    expect(String(result["sonucMesaji"])).toContain(
      "utsKesinlestirmeKayitMalzemeDVO",
    );
  });

  it("lists the patient's unit-tracked materials with their state", () => {
    const env = episode([TRACKED_MATERIAL]);
    const before = env.sandbox.call(UTS_SORGU, queryRequest());
    expect(before["sonucKodu"]).toBe("0000");
    expect(before["utsKesinlestirmeKayitDVO"]).toEqual([
      {
        kullanimBildirimID: "SYNTHETIC_KULLANIM_BILDIRIM_000001",
        saglikTesisKodu: 1,
        TCKimlikNo: "SYNTHETIC_TC_000000001",
        seriNo: "SYNTHETIC_SERI_000001",
        lotNo: "SYNTHETIC_LOT_000001",
        hizmetSunucuReferansNo: "SYNTHETIC_MALZEME_REF_000001",
        takipNo: env.takipNo,
        durum: "H",
      },
    ]);

    env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(env.takipNo, "SYNTHETIC_MALZEME_REF_000001"),
    );
    const after = env.sandbox.call(UTS_SORGU, queryRequest());
    const rows = after["utsKesinlestirmeKayitDVO"] as Array<
      Record<string, unknown>
    >;
    expect(rows[0]?.["durum"]).toBe("E");
  });

  it("answers the query with a sample row when nothing was registered", () => {
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const result = sandbox.call(UTS_SORGU, queryRequest());
    expect(result["sonucKodu"]).toBe("0000");
    const rows = result["utsKesinlestirmeKayitDVO"] as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["durum"]).toBe("H");
    expect(rows[0]?.["TCKimlikNo"]).toBe("SYNTHETIC_TC_000000001");
  });

  it("cancels the confirmation and blocks the invoice again", () => {
    const env = episode([TRACKED_MATERIAL]);
    env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(env.takipNo, "SYNTHETIC_MALZEME_REF_000001"),
    );
    const cancelled = env.sandbox.call(
      UTS_IPTAL,
      cancelRequest("SYNTHETIC_KULLANIM_BILDIRIM_000001"),
    );
    expect(cancelled["sonucKodu"]).toBe("0000");
    expect(env.state.entities.has("utsKesinlestirme")).toBe(false);
    const invoice = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(invoice["sonucKodu"]).toBe("0963");
  });

  it("rejects a cancellation before any confirmation (SANDBOX_1001)", () => {
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const result = sandbox.call(
      UTS_IPTAL,
      cancelRequest("SYNTHETIC_KULLANIM_BILDIRIM_000001"),
    );
    expect(result["sonucKodu"]).toBe("SANDBOX_1001");
    expect(result["sonucMesaji"]).toBe("UTS kesinlestirmesi bulunamadi.");
  });

  it("rejects the cancellation of an unknown notification number (SANDBOX_5001)", () => {
    const env = episode([TRACKED_MATERIAL]);
    env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(env.takipNo, "SYNTHETIC_MALZEME_REF_000001"),
    );
    const result = env.sandbox.call(
      UTS_IPTAL,
      cancelRequest("SYNTHETIC_KULLANIM_BILDIRIM_000002"),
    );
    expect(result["sonucKodu"]).toBe("SANDBOX_5001");
    // The confirmation that does exist is left alone.
    expect(env.state.entities.has("utsKesinlestirme")).toBe(true);
  });

  it("rejects the cancellation of a notification sent with two service lines (0966)", () => {
    const env = episode([
      TRACKED_MATERIAL,
      {
        ...TRACKED_MATERIAL,
        hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000002",
      },
    ]);
    env.sandbox.call(
      UTS_KESINLESTIRME,
      confirmRequest(
        env.takipNo,
        "SYNTHETIC_MALZEME_REF_000001",
        "SYNTHETIC_MALZEME_REF_000002",
      ),
    );
    const result = env.sandbox.call(
      UTS_IPTAL,
      cancelRequest("SYNTHETIC_KULLANIM_BILDIRIM_000001"),
    );
    expect(result["sonucKodu"]).toBe("0966");
    expect(result["sonucMesaji"]).toBe(
      "Göndermiş olduğunuz kullanım bildirimi, hizmet sunucu referans " +
        "numarası SYNTHETIC_MALZEME_REF_000002 olan işlem ile beraber " +
        "gönderilmiştir. Önce bu işlemi silmelisiniz.",
    );
    expect(env.state.entities.has("utsKesinlestirme")).toBe(true);
  });

  it("rejects a unit-tracked material registered without its notification number (0965)", () => {
    const { kullanimBildirimID: _omitted, ...untracked } = TRACKED_MATERIAL;
    const state = new EpisodeState();
    const sandbox = new Sandbox(loadBundle(BUNDLE), state);
    const admission = sandbox.call(HASTA_KABUL, ADMISSION_REQUEST);
    const result = sandbox.call(HIZMET_KAYIT, {
      saglikTesisKodu: 1,
      takipNo: admission["takipNo"],
      hastaBasvuruNo: admission["hastaBasvuruNo"],
      tanilar: [{ taniKodu: "J06.9", taniTipi: "1" }],
      ktsHbysKodu: "SYNTHETIC_HBYS_001",
      malzemeBilgileri: [untracked],
    });
    expect(result["sonucKodu"]).toBe("0965");
    expect(result["sonucMesaji"]).toBe(BILDIRIM_0965);
    expect(state.entities.has("serviceRecord")).toBe(false);
  });

  it("accepts tracking data on a material bought before 02.07.2018 without a notification number", () => {
    const env = episode([
      {
        hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000001",
        malzemeSatinAlisTarihi: "01.07.2018",
        seriNo: "SYNTHETIC_SERI_000001",
      },
    ]);
    // No notification number: nothing to confirm, the invoice passes.
    const invoice = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(invoice["sonucKodu"]).toBe("0000");
  });

  it("keeps the invoice of a takip without unit-tracked materials unchanged", () => {
    const env = episode();
    const invoice = env.sandbox.call(FATURA_KAYIT, faturaRequest(env.basvuru));
    expect(invoice["sonucKodu"]).toBe("0000");
  });

  it("runs the uts-confirmation-flow workflow: confirmation, then invoice", () => {
    const env = episode([TRACKED_MATERIAL]);
    const results = env.sandbox.runWorkflow("uts-confirmation-flow", {
      "uts-kullanim-kesinlestirme": {
        saglikTesisKodu: 1,
        utsKesinlestirmeKayitMalzemeDVO: [
          {
            takipNo: env.takipNo,
            hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000001",
          },
        ],
      },
      "invoice-registration": faturaRequest(env.basvuru),
    });
    expect(results.map((r) => r.stepId)).toEqual([
      "uts-kullanim-kesinlestirme",
      "invoice-registration",
    ]);
    expect(results.map((r) => r.result["sonucKodu"])).toEqual(["0000", "0000"]);
  });

  it("stops the workflow before an invoice when the confirmation failed", () => {
    const env = episode([TRACKED_MATERIAL]);
    const results = env.sandbox.runWorkflow("uts-confirmation-flow", {
      "uts-kullanim-kesinlestirme": {
        saglikTesisKodu: 1,
        utsKesinlestirmeKayitMalzemeDVO: [
          {
            takipNo: env.takipNo,
            hizmetSunucuRefNo: "SYNTHETIC_MALZEME_REF_000002",
          },
        ],
      },
      "invoice-registration": faturaRequest(env.basvuru),
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.result["sonucKodu"]).toBe("SANDBOX_5001");
  });

  it.each([
    [
      "uts-kesinlestirme-before-invoice",
      FATURA_KAYIT,
      "0963",
      "kesinleştirme yapılmamıştır.",
    ],
    [
      "uts-kesinlestirme-bildirim-mismatch",
      UTS_KESINLESTIRME,
      "0964",
      "bildirim iptal edilmelidir.",
    ],
    [
      "uts-kullanim-bildirim-id-required",
      HIZMET_KAYIT,
      "0965",
      "gönderilmesi zorunludur.",
    ],
    [
      "uts-kesinlestirme-iptal-conflict",
      UTS_IPTAL,
      "0966",
      "Önce bu işlemi silmelisiniz.",
    ],
  ])(
    "replays the %s scenario with its documented code",
    (id, method, code, tail) => {
      const state = new EpisodeState();
      const sandbox = new Sandbox(loadBundle(BUNDLE), state);
      const result = sandbox.call(method, {}, id);
      expect(result["sonucKodu"]).toBe(code);
      expect(result["sonucMesaji"]).toContain(tail);
    },
  );
});
