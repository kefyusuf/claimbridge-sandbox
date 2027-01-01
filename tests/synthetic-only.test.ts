import { beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";

let bundle: ReturnType<typeof loadBundle>;

beforeAll(() => {
  bundle = loadBundle("fixtures/bundle.json");
});

type Field = Record<string, unknown>;

const fields = (): Array<[string, Field]> =>
  bundle.dvos.flatMap((d: Record<string, unknown>) =>
    ((d["fields"] as Array<Record<string, unknown>>) ?? []).map(
      (f) => [String(d["id"]), f as Field] as [string, Field],
    ),
  );

const description = (dvoId: string, name: string): string => {
  const match = fields().find(([id, f]) => id === dvoId && f["name"] === name);
  expect(match, `${dvoId}.${name} must exist`).toBeTruthy();
  return String(match?.[1]["description"]);
};

describe("sensitive fields contract (spec v0.19.1, re-pinned at v0.20.1)", () => {
  it("carries the contract on the bundle synced at spec v0.20.1", () => {
    expect(bundle.specVersion).toBe("0.20.1");
  });

  it("recommends synthetic-only values on every sensitive field", () => {
    // The sandbox serves synthetic data only; the synced bundle now says
    // so on every sensitive field (sensitive ⇒ syntheticOnlyRecommended).
    // 88 = the 67 of v0.19.1, the two ÜTS identity columns of v0.20.0 and
    // the nineteen identity, name, contact and address columns of v0.20.1.
    const sensitive = fields().filter(([, f]) => f["sensitive"] === true);
    expect(sensitive).toHaveLength(88);
    expect(
      sensitive
        .filter(([, f]) => f["syntheticOnlyRecommended"] !== true)
        .map(([id, f]) => `${id}.${String(f["name"])}`),
    ).toEqual([]);
  });

  it("carries the two guide-slip annotations of spec v0.19.1", () => {
    expect(description("TakipBilgisiCevapDVO", "evrakRefNo")).toContain(
      "repeat the first two rows of Tablo 4.5.8.a",
    );
    expect(
      description("KemikIligiTCIleOkuCevapDVO", "kemikIligiCevapDVO"),
    ).toContain("the item table is Tablo 4.1.18.b");
  });
});
