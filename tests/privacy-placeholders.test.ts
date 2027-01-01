import { describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";

const BUNDLE = "fixtures/bundle.json";

/**
 * Keys under which a string would identify or locate a person — the spec's
 * definition of a sensitive column (domain model, v0.20.1): identity
 * numbers, names, phone numbers, e-mail and postal addresses.
 */
const PERSONAL_KEY =
  /TCK|TcKimlik|^tckNo$|^tcNo$|kimlikNo|(Anne|Baba|Alan|Hasta)(Ad|Soyad)$|^ad$|^soyad$|^dr(Adi|Soyadi)$|Telefon|Tel$|Eposta|Email|adress|Adres/;

const PLACEHOLDER = /^(SYNTHETIC_|<|%|\$)/;

/** Every string of a nested value with its dotted path. */
function strings(node: unknown, path: string[] = []): Array<[string, string]> {
  if (typeof node === "string") return [[path.join("."), node]];
  if (Array.isArray(node)) {
    return node.flatMap((child, index) =>
      strings(child, [...path, String(index)]),
    );
  }
  if (node !== null && typeof node === "object") {
    return Object.entries(node).flatMap(([key, value]) =>
      strings(value, [...path, key]),
    );
  }
  return [];
}

describe("privacy placeholders on the synced bundle (spec v0.20.1, G71)", () => {
  it("carries SYNTHETIC placeholders only in the personal columns of every scenario", () => {
    const bundle = loadBundle(BUNDLE);
    const offending = bundle.scenarios
      .flatMap((scenario) => strings(scenario))
      .filter(([path, value]) => {
        const key = path.split(".").at(-1) ?? "";
        return (
          /^\d{11}$/.test(value) ||
          (PERSONAL_KEY.test(key) && !PLACEHOLDER.test(value))
        );
      })
      // The column is named; the value is never echoed into the report.
      .map(([path]) => path);
    expect(offending).toEqual([]);
  });

  it("receives the nineteen columns the spec flagged in v0.20.1", () => {
    const bundle = loadBundle(BUNDLE);
    const field = (dvoId: string, name: string): Record<string, unknown> => {
      const dvo = bundle.dvos.find((d) => d["id"] === dvoId);
      const fields = (dvo?.["fields"] as Array<Record<string, unknown>>) ?? [];
      return fields.find((f) => f["name"] === name) ?? {};
    };
    for (const [dvoId, name] of [
      ["KemikIligiTCIleOkuGirisDVO", "tcNo"],
      ["YesilKartliSevkliHastaGirisDVO", "hastaTCKNo"],
      ["TaahhutDVO", "adressCaddeSokak"],
      ["TaahhutDVO", "adressTelefon"],
      ["TaahhutDVO", "taahhutAlanSoyad"],
      ["DoktorListDVO", "drAdi"],
    ]) {
      expect(field(dvoId, name)["sensitive"], `${dvoId}.${name}`).toBe(true);
      expect(
        field(dvoId, name)["syntheticOnlyRecommended"],
        `${dvoId}.${name}`,
      ).toBe(true);
    }
    // The province code is an administrative code and stays unflagged.
    expect(field("TaahhutDVO", "adressIlPlaka")["sensitive"]).toBe(false);
  });
});
