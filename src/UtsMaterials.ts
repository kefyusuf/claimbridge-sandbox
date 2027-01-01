/**
 * Unit-tracked materials of an episode (spec v0.20.0, guide s.48): the
 * service lines the ÜTS was notified about — they reach the sandbox as
 * material rows that carry a Kullanım Bildirim ID — and their confirmation
 * state. The episode keeps them as one snapshot: the service registration
 * writes it, the confirmation service and its cancellation update it, and
 * the invoice gate and the query read it.
 */
import type { EpisodeState } from "./EpisodeState.ts";

const SNAPSHOT_KEY = "utsMaterials";

export interface UtsMaterial {
  /** The takip the material was registered under. */
  takipNo: string;
  /** The caller's service-line reference (hizmetSunucuRefNo). */
  hizmetSunucuRefNo: string;
  /** The usage notification number ÜTS returned for the line. */
  kullanimBildirimID: string;
  seriNo: string | null;
  lotNo: string | null;
  saglikTesisKodu: number | null;
  /** Confirmed through the ÜTS service and not cancelled since. */
  confirmed: boolean;
}

/** The episode's unit-tracked materials, in registration order. */
export function readUtsMaterials(state: EpisodeState): UtsMaterial[] {
  const rows = state.snapshot(SNAPSHOT_KEY)["rows"];
  return Array.isArray(rows) ? (rows as UtsMaterial[]) : [];
}

export function writeUtsMaterials(
  state: EpisodeState,
  rows: UtsMaterial[],
): void {
  state.record(SNAPSHOT_KEY, { rows });
}

const text = (value: unknown): string | null =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

/**
 * The unit-tracked rows a service registration carries: every material
 * line with a Kullanım Bildirim ID, unconfirmed. Lines without one were
 * not notified to the ÜTS and are not tracked.
 */
export function trackedMaterialsOf(
  request: Record<string, unknown>,
): UtsMaterial[] {
  const entries = request["malzemeBilgileri"];
  if (!Array.isArray(entries)) return [];
  const rows: UtsMaterial[] = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const line = entry as Record<string, unknown>;
    const hizmetSunucuRefNo = text(line["hizmetSunucuRefNo"]);
    const kullanimBildirimID = text(line["kullanimBildirimID"]);
    if (hizmetSunucuRefNo === null || kullanimBildirimID === null) continue;
    rows.push({
      takipNo: text(request["takipNo"]) ?? "",
      hizmetSunucuRefNo,
      kullanimBildirimID,
      seriNo: text(line["seriNo"]),
      lotNo: text(line["lotNo"]),
      saglikTesisKodu:
        typeof request["saglikTesisKodu"] === "number"
          ? request["saglikTesisKodu"]
          : null,
      confirmed: false,
    });
  }
  return rows;
}
