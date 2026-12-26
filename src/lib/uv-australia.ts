// The UV index for the Australian beaches: MET Norway's forecast for a clear sky, hour by hour. (No service of Australia's
// own that this app may use gives it.) Read at the same points at sea as the waves, one for each stretch of coast.
//
// MET Norway's terms (https://api.met.no/doc/TermsOfService, as revised on 2026-11-05) are an agreement the owner has
// accepted, and this file is where the app keeps them. A change here that would break one needs the owner first:
// - every request names the app and a contact;
// - outside the Nordic countries the same request is made every third hour at most, never before the last answer's
//   Expires, and says which answer the app has (If-Modified-Since);
// - a refusal is taken at its word, and nothing is asked for a while;
// - a redirect is followed (one, on MET Norway's own host only);
// - it is credited, with its licence, where it is shown and on /credits.

import { USER_AGENT } from "./marine-australia";
import { fetchWithTimeout, readTextBounded } from "./upstream";
import type { UvForecast } from "./uv";

const ORIGIN = "https://api.met.no";
const PATH = "/weatherapi/locationforecast/2.0/complete";
const TIMEOUT_MS = 4_000;
/** An answer is about 64 KB. */
const MAX_BYTES = 512 * 1024;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The least time between two requests for the same point, by the forecast's own documentation. */
const LEAST_APART_MS = 3 * HOUR;
/** An Expires further off than this is a mistake, not an instruction. */
const MOST_APART_MS = 24 * HOUR;
/** How soon to try again when there was no answer at all. */
const RETRY_MS = 15 * MINUTE;
/** The highest index measured anywhere is 43, in the Andes. */
const HIGHEST = 50;

/** What a request came to when something about it needs a look; the route logs it. */
export type UvTrouble = "refused" | "failed" | "unreadable" | "deprecated";

export interface UvReading {
  /** Null when there is none to show. */
  forecast: UvForecast | null;
  /** As MET Norway wrote it, to be sent back as it is. */
  lastModified: string | null;
  /** MET Norway is not asked again before this. */
  due: number;
  trouble: UvTrouble | null;
}

/** One request, and one redirect if there is one to another address on the same host. */
async function ask(url: string, init: RequestInit): Promise<Response> {
  const response = await fetchWithTimeout(url, init, TIMEOUT_MS);
  const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("Location") : null;
  if (!location) return response;
  const next = URL.canParse(location, url) ? new URL(location, url) : null;
  if (next?.origin !== ORIGIN) return response;
  await response.body?.cancel();
  return fetchWithTimeout(next, init, TIMEOUT_MS);
}

interface Answer {
  properties?: { timeseries?: { time?: string; data?: { instant?: { details?: { ultraviolet_index_clear_sky?: unknown } } } }[] };
}

/** The index for each hour from the answer's first, up to the first that is missing or is not an index. */
function readHours(text: string): UvForecast | null {
  const steps = (JSON.parse(text) as Answer | null)?.properties?.timeseries;
  if (!Array.isArray(steps)) return null;
  const from = Date.parse(steps[0]?.time ?? "");
  if (!Number.isFinite(from)) return null;
  const hourly: number[] = [];
  for (const step of steps) {
    const index = step?.data?.instant?.details?.ultraviolet_index_clear_sky;
    if (Date.parse(step?.time ?? "") !== from + hourly.length * HOUR || typeof index !== "number" || !(index >= 0 && index <= HIGHEST)) break;
    hourly.push(index);
  }
  return hourly.length > 0 ? { from, hourly } : null;
}

/** When the same request may be made again, by the answer just given. */
function dueAfter(response: Response, now: number): number {
  const expires = Date.parse(response.headers.get("Expires") ?? "");
  return Math.max(now + LEAST_APART_MS, Math.min(Number.isFinite(expires) ? expires : 0, now + MOST_APART_MS));
}

/**
 * The forecast for a point, given what the last request came to. It never throws: when there is no new forecast, the
 * one at hand is kept, with the time before which nothing more is asked.
 */
export async function fetchUv(point: { lat: number; lng: number }, now: number, last?: UvReading, signal?: AbortSignal): Promise<UvReading> {
  const { forecast = null, lastModified = null } = last ?? {};
  const kept = (due: number, trouble: UvTrouble | null): UvReading => ({ forecast, lastModified, due, trouble });
  let response: Response;
  try {
    response = await ask(`${ORIGIN}${PATH}?lat=${point.lat}&lon=${point.lng}`, {
      signal,
      headers: { "User-Agent": USER_AGENT, ...(forecast && lastModified ? { "If-Modified-Since": lastModified } : {}) },
    });
    if (response.status === 304) return kept(dueAfter(response, now), null);
    if (!response.ok) {
      await response.body?.cancel();
      const refused = response.status === 403 || response.status === 429;
      return refused ? kept(now + LEAST_APART_MS, "refused") : kept(now + RETRY_MS, "failed");
    }
  } catch {
    return kept(now + RETRY_MS, "failed");
  }
  // From here on MET Norway has answered, so whatever the answer is, the same request waits its three hours.
  const due = dueAfter(response, now);
  try {
    const read = readHours(await readTextBounded(response, MAX_BYTES));
    if (read) return { forecast: read, lastModified: response.headers.get("Last-Modified"), due, trouble: response.status === 203 ? "deprecated" : null };
  } catch {
    // Not JSON, or far too long: no more use than an answer without the index.
  }
  return kept(due, "unreadable");
}
