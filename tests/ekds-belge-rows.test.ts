import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";
import { EpisodeState } from "../src/EpisodeState.js";
import { Sandbox } from "../src/Sandbox.js";
import { startSandboxServer } from "../src/SandboxServer.ts";

const BUNDLE = "fixtures/bundle.json";
const METHOD = "medula.hastane.hasta-kabul.ekds-belge-gereken-takip-sorgu";
const ROW_DVO = "EKDSBelgeGerekenTakipDVO";

// Tablo 4.1.22.c (s.188), guide order.
const GUIDE_COLUMNS = [
  "siraNo",
  "dogrulananTCKimlikNo",
  "dogrulamaSaati",
  "dogrulamaTarihi",
  "araciTCKimlikNo",
  "dogrulayanTCKimlikNo",
  "dogrulamaYontemi",
  "brans",
  "takipReceteNo",
  "evrakID",
  "bkdsBelgeYuklendi",
  "sonucKodu",
  "sonucMesaji",
];

const IDENTITY_COLUMNS = [
  "dogrulananTCKimlikNo",
  "araciTCKimlikNo",
  "dogrulayanTCKimlikNo",
];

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

describe("EKDS belge gereken takip rows (G62)", () => {
  it("carries the registered row DVO in the synced bundle (spec v0.13.0)", () => {
    const bundle = loadBundle(BUNDLE);
    const row = bundle.dvos.find((d) => d["id"] === ROW_DVO);
    expect(row, `${ROW_DVO} must exist in the bundle`).toBeTruthy();
    const names = (row!["fields"] as Array<{ name: string }>).map(
      (f) => f.name,
    );
    expect(names).toEqual(GUIDE_COLUMNS);
  });

  it("returns one document-required row echoing the queried evrakID (s.188)", () => {
    const sandbox = new Sandbox(loadBundle(BUNDLE), new EpisodeState());
    const result = sandbox.call(METHOD, { tesisKodu: 1, evrakID: 202611 });
    expect(result["sonucKodu"]).toBe("0000");
    const rows = result["ekdsBelgeGerekenTakipDVO"] as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    // The row carries exactly the guide's columns.
    expect(Object.keys(rows[0]!).sort()).toEqual([...GUIDE_COLUMNS].sort());
    expect(rows[0]?.["siraNo"]).toBe(1);
    expect(rows[0]?.["evrakID"]).toBe(202611);
    expect(rows[0]?.["sonucKodu"]).toBe("0000");
    expect(String(rows[0]?.["sonucMesaji"])).toBeTruthy();
  });

  it("keeps every identity column synthetic", () => {
    const sandbox = new Sandbox(loadBundle(BUNDLE), new EpisodeState());
    const result = sandbox.call(METHOD, { tesisKodu: 1, evrakID: 202611 });
    const row = (
      result["ekdsBelgeGerekenTakipDVO"] as Array<Record<string, unknown>>
    )[0]!;
    for (const name of IDENTITY_COLUMNS) {
      expect(String(row[name]), name).toMatch(/^SYNTHETIC_/);
    }
  });

  it("serves the rows over http like every other call", async () => {
    const sessionRes = await fetch(`http://127.0.0.1:${port}/sessions`, {
      method: "POST",
    });
    const { sessionId } = (await sessionRes.json()) as {
      sessionId: string;
    };
    const callRes = await fetch(
      `http://127.0.0.1:${port}/sessions/${sessionId}/call`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          methodId: METHOD,
          request: { tesisKodu: 1, evrakID: 202612 },
        }),
      },
    );
    const result = (await callRes.json()) as Record<string, unknown>;
    expect(result["sonucKodu"]).toBe("0000");
    const rows = result["ekdsBelgeGerekenTakipDVO"] as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([...GUIDE_COLUMNS].sort());
    expect(rows[0]?.["evrakID"]).toBe(202612);
  });
});
