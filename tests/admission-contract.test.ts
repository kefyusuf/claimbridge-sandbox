import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBundle } from "../src/loadBundle.js";
import { EpisodeState } from "../src/EpisodeState.js";
import { Sandbox } from "../src/Sandbox.js";
import { startSandboxServer } from "../src/SandboxServer.ts";

const BUNDLE = "fixtures/bundle.json";
const ADMISSION = "medula.hastane.hasta-kabul.hasta-kabul";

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

// Tablo 4.1.1.b.1 (s.161), guide order.
const HISTORY_COLUMNS = [
  "tckNo",
  "provTipi",
  "provTarihi",
  "vakaTarihi",
  "plakaNo",
  "vakaIl",
  "vakaIlce",
];

const baseRequest = () => ({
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
});

const accidentRequest = () => ({
  ...baseRequest(),
  provizyonTipi: "T",
  vakaTarihi: "10.12.2026",
  plakaNo: "SYNTHETIC_PLAKA",
  vakaIl: 34,
  vakaIlce: 11,
});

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

describe("admission contract composites (G63)", () => {
  it("carries the registered composites in the synced bundle (spec v0.14.0)", () => {
    const bundle = loadBundle(BUNDLE);
    const columns = (id: string) =>
      (
        bundle.dvos.find((d) => d["id"] === id)?.["fields"] as Array<{
          name: string;
        }>
      ).map((f) => f.name);
    expect(columns("HastaBilgileriDVO")).toEqual(HASTA_COLUMNS);
    expect(columns("SigortaliAdliGecmisDVO")).toEqual(HISTORY_COLUMNS);
  });

  it("composes the patient composite with the guide's ten columns", () => {
    const sandbox = new Sandbox(loadBundle(BUNDLE), new EpisodeState());
    const result = sandbox.call(ADMISSION, baseRequest());
    expect(result["sonucKodu"]).toBe("0000");
    const hasta = result["hastaBilgileri"] as Record<string, unknown>;
    expect(Object.keys(hasta).sort()).toEqual([...HASTA_COLUMNS].sort());
    // Enum-bound columns echo the admission request.
    expect(hasta["sigortaliTuru"]).toBe("1");
    expect(hasta["devredilenKurum"]).toBe("1");
    // The name columns are never derived from the caller's input.
    expect(hasta["ad"]).toBe("SYNTHETIC_AD");
    expect(hasta["soyad"]).toBe("SYNTHETIC_SOYAD");
    expect(hasta["tcKimlikNo"]).toBe("SYNTHETIC_TC_000000001");
  });

  it("returns no forensic history for a plain admission", () => {
    const sandbox = new Sandbox(loadBundle(BUNDLE), new EpisodeState());
    const result = sandbox.call(ADMISSION, baseRequest());
    expect(result["sigortaliAdliGecmisi"]).toEqual([]);
  });

  it("returns one history row echoing the accident columns", () => {
    const sandbox = new Sandbox(loadBundle(BUNDLE), new EpisodeState());
    const result = sandbox.call(ADMISSION, accidentRequest());
    expect(result["sonucKodu"]).toBe("0000");
    const rows = result["sigortaliAdliGecmisi"] as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([...HISTORY_COLUMNS].sort());
    expect(rows[0]?.["provTipi"]).toBe("T");
    expect(rows[0]?.["vakaTarihi"]).toBe("10.12.2026");
    expect(rows[0]?.["plakaNo"]).toBe("SYNTHETIC_PLAKA");
    expect(rows[0]?.["vakaIl"]).toBe(34);
    expect(rows[0]?.["vakaIlce"]).toBe(11);
  });

  it("serves the composites over http like every other call", async () => {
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
        body: JSON.stringify({ methodId: ADMISSION, request: baseRequest() }),
      },
    );
    const result = (await callRes.json()) as Record<string, unknown>;
    expect(result["sonucKodu"]).toBe("0000");
    const hasta = result["hastaBilgileri"] as Record<string, unknown>;
    expect(Object.keys(hasta).sort()).toEqual([...HASTA_COLUMNS].sort());
  });
});
