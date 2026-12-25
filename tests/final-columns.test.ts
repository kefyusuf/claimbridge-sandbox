import { beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";

let bundle: ReturnType<typeof loadBundle>;

beforeAll(() => {
  bundle = loadBundle("fixtures/bundle.json");
});

const fields = (dvoId: string): Array<Record<string, unknown>> =>
  (
    bundle.dvos.find((d: Record<string, unknown>) => d["id"] === dvoId) as
      Record<string, unknown> | undefined
  )?.["fields"] as Array<Record<string, unknown>>;

const field = (
  dvoId: string,
  name: string,
): Record<string, unknown> | undefined =>
  fields(dvoId)?.find((f) => f["name"] === name);

const names = (dvoId: string): string[] =>
  (fields(dvoId) ?? []).map((f) => String(f["name"]));

describe("final candidate columns contract (spec v0.19.0)", () => {
  it("carries the seven columns of the correction response in guide order", () => {
    // Tablo 4.1.19.b (s.183-184): the old SUT code had been missing.
    expect(names("KemikIligiIslemDuzeltmeCevapDVO")).toEqual([
      "hastaTcNo",
      "islemTarihi",
      "islemKodu",
      "yeniIslemKodu",
      "bildirimNo",
      "sonucKodu",
      "sonucMesaji",
    ]);
    const code = field("KemikIligiIslemDuzeltmeCevapDVO", "islemKodu");
    expect(code?.["type"]).toBe("string");
    expect(code?.["length"]).toBeNull();
    expect(code?.["required"]).toBe(false);
  });

  it("carries the three dates of the disability report", () => {
    // Tablo 4.9.1.g (s.333): String 10, Evet, between takipNo and raporNo.
    expect(names("EngellilikRaporDVO")).toHaveLength(30);
    for (const name of ["muracaatTarihi", "raporTarihi", "raporBitisTarihi"]) {
      expect(field("EngellilikRaporDVO", name)?.["type"], name).toBe("date");
      expect(field("EngellilikRaporDVO", name)?.["length"], name).toBe(10);
      expect(field("EngellilikRaporDVO", name)?.["required"], name).toBe(true);
    }
    expect(names("EngellilikRaporDVO").slice(4, 9)).toEqual([
      "takipNo",
      "muracaatTarihi",
      "raporTarihi",
      "raporBitisTarihi",
      "raporNo",
    ]);
  });

  it("keeps the co-payment response as the guide prints it", () => {
    // Tablo 4.5.7.b (s.294): the parameter name cell carries the row type;
    // "islemler" is only the wrapped tail of the plain-language cell.
    expect(names("KatilimPayiCevapDVO")).toEqual([
      "sonucKodu",
      "sonucMesaji",
      "evrakRefNo",
      "KatilimPayiDVO",
    ]);
  });
});
