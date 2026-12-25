import { beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";

let bundle: ReturnType<typeof loadBundle>;

beforeAll(() => {
  bundle = loadBundle("fixtures/bundle.json");
});

const dvo = (dvoId: string): Record<string, unknown> | undefined =>
  bundle.dvos.find((d: Record<string, unknown>) => d["id"] === dvoId) as
    Record<string, unknown> | undefined;

const fields = (dvoId: string): Array<Record<string, unknown>> =>
  (dvo(dvoId)?.["fields"] as Array<Record<string, unknown>>) ?? [];

const field = (
  dvoId: string,
  name: string,
): Record<string, unknown> | undefined =>
  fields(dvoId).find((f) => f["name"] === name);

const names = (dvoId: string): string[] =>
  fields(dvoId).map((f) => String(f["name"]));

describe("hizmet-kayit column completion contract (spec v0.18.0)", () => {
  it("carries the recovered columns of the dental, magistral and stay records", () => {
    // Tablo 4.2.1.e (s.194-195): twenty-five columns.
    for (const name of [
      "ozelDurum",
      "disTaahhutNo",
      "cokluOzelDurum",
      "raporTakipNo",
    ]) {
      expect(field("DisBilgisiDVO", name), name).toBeTruthy();
    }
    expect(names("DisBilgisiDVO")).toHaveLength(25);
    expect(field("DisBilgisiDVO", "ayniFarkliKesi")?.["enumRef"]).toBe(
      "ayni-farkli-kesi",
    );
    // Tablo 4.2.1.f.1 (s.199).
    expect(field("MajistralIlacDVO", "preparatAdet")?.["required"]).toBe(true);
    expect(field("MajistralIlacDVO", "preparatAdet")?.["length"]).toBe(4);
    // Tablo 4.2.1.o (s.234).
    expect(field("HastaYatisBilgisiDVO", "yatakKodu")?.["required"]).toBe(true);
    expect(field("HastaYatisBilgisiDVO", "yatakKodu")?.["length"]).toBe(15);
  });

  it("moves the five result columns to the lab result row", () => {
    for (const name of [
      "tahlilTipi",
      "birim",
      "sagSol",
      "ayniFarkliKesi",
      "aciklama",
    ]) {
      expect(field("TahlilBilgisiDVO", name), name).toBeUndefined();
      expect(field("TahlilSonucDVO", name), name).toBeTruthy();
    }
    expect(names("TahlilSonucDVO")).toEqual([
      "islemSiraNo",
      "sonuc",
      "tahlilTipi",
      "birim",
      "sagSol",
      "ayniFarkliKesi",
      "aciklama",
    ]);
    // A row of TahlilBilgisiDVO.tahlilSonuclari, sent with the service
    // record — no longer an output DVO.
    expect(dvo("TahlilSonucDVO")?.["direction"]).toBe("input");
    const results = field("TahlilBilgisiDVO", "tahlilSonuclari");
    expect(results?.["type"]).toBe("array");
    expect(results?.["required"]).toBe(false);
    expect(JSON.stringify(results?.["conditionalRequired"])).toContain(
      "yatarak tedavi",
    );
  });

  it("carries the quantity column guide-verbatim", () => {
    // Tablo 4.2.1.j (s.227) prints "Adet" with a capital first letter.
    expect(field("TahlilBilgisiDVO", "Adet")).toBeTruthy();
    expect(names("TahlilBilgisiDVO")).not.toContain("adet");
  });
});
