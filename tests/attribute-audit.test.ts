import { beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";

let bundle: ReturnType<typeof loadBundle>;

beforeAll(() => {
  bundle = loadBundle("fixtures/bundle.json");
});

const field = (
  dvoId: string,
  name: string,
): Record<string, unknown> | undefined => {
  const dvo = bundle.dvos.find(
    (d: Record<string, unknown>) => d["id"] === dvoId,
  ) as Record<string, unknown> | undefined;
  return (
    (dvo?.["fields"] as Array<Record<string, unknown>> | undefined) ?? []
  ).find((f) => f["name"] === name);
};

describe("attribute audit contract (spec v0.17.0)", () => {
  it("carries the two parameter names the guide prints", () => {
    // Tablo 4.2.1.f.1.1 (s.201): "kodu" belongs to the plain-language column.
    expect(field("MajistralHamMaddeDVO", "majistralHamMadde")).toBeTruthy();
    expect(
      field("MajistralHamMaddeDVO", "majistralHamMaddeKodu"),
    ).toBeUndefined();
    // Tablo 4.6.1.f (s.319).
    expect(
      field("TakipFormuDiabetEgitimiDVO", "grupEgitimiSayisi"),
    ).toBeTruthy();
    expect(
      field("TakipFormuDiabetEgitimiDVO", "grupEgitimSayisi"),
    ).toBeUndefined();
  });

  it("carries the corrected lengths and required flags", () => {
    expect(field("ProvizyonCevapDVO", "sonucKodu")?.["length"]).toBe(4);
    expect(field("MajistralHamMaddeDVO", "hamMaddeBirimi")?.["length"]).toBe(1);
    expect(field("HizmetDVO", "odemeSorguDurum")?.["length"]).toBeNull();
    expect(field("RaporSorguCevapDVO", "raporBilgileri")?.["required"]).toBe(
      true,
    );
    expect(field("ImzaliRaporDVO", "maluliyetRaporu")?.["required"]).toBe(true);
    expect(field("ImzaliRaporDVO", "engellilikRaporu")?.["required"]).toBe(
      true,
    );
    expect(field("AnalikRaporDVO", "isKontTarihi")?.["required"]).toBe(false);
    expect(
      field("AnalikRaporDVO", "isKontTarihi")?.["conditionalRequired"],
    ).toEqual([
      expect.objectContaining({
        condition: expect.stringContaining("yatisDevam"),
      }),
    ]);
  });
});
