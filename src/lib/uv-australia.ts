// The UV index for the Australian beaches: MET Norway's forecast for a clear sky, hour by hour. (No service of Australia's
// own that this app may use gives it.) Read at the same points at sea as the waves, one for each stretch of coast.
//
// MET Norway's terms (https://api.met.no/doc/TermsOfService, as revised on 2026-11-05) are an agreement the owner has
// accepted. This file and src/worker/lib/uv-forecast.ts, which decides when to ask, are where the app keeps them; the
// design note (A7) sets each beside what is done about it. A change that would break one needs the owner first:
// - every request names the app and a contact;
// - outside the Nordic countries the same request waits three hours, whatever came of the last, and longer when the
//   answer's Expires or Retry-After says so; it says which answer the app has (If-Modified-Since);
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
const HOUR = 3_600_000;

/** The least time between two requests for the same point, by the forecast's own documentation. */
export const LEAST_APART_MS = 3 * HOUR;
/** The forecast reaches nine days, so an answer that puts the next request off for longer than this has its date wrong. */
const MOST_APART_MS = 7 * 24 * HOUR;
/** The highest index measured anywhere is 43, in the Andes. */
const HIGHEST = 50;

/** What a request came to when something about it needs a look; it is logged. */
export type UvTrouble = "refused" | "failed" | "unreadable" | "deprecated";

export interface UvReading {
  /** Null when there is none to show. */
  forecast: UvForecast | null;
  /** As MET Norway wrote it, to be sent back as it is. */
  lastModified: string | null;
  /** MET Norway is not asked again before this. */
  due: number;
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

/** An answer's text, unless it is too long or takes too long to arrive. */
const readInTime = (response: Response): Promise<string> =>
  Promise.race([
    readTextBounded(response, MAX_BYTES),
    new Promise<never>((_, reject) => setTimeout(() => reject(new DOMException("Upstream body timed out", "TimeoutError")), TIMEOUT_MS)),
  ]);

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

/** When the same request may be made again: three hours on, or later if the answer says so. */
function dueAfter(now: number, headers?: Headers): number {
  const expires = Date.parse(headers?.get("Expires") ?? "");
  // A number of seconds, or a date.
  const wait = headers?.get("Retry-After") ?? "";
  const retryAfter = /^\d+$/.test(wait) ? now + Number(wait) * 1000 : Date.parse(wait);
  const told = Math.max(0, ...[expires, retryAfter].filter(Number.isFinite));
  return Math.max(now + LEAST_APART_MS, Math.min(told, now + MOST_APART_MS));
}

/**
 * Asks for a point's forecast, given what the last request came to. It never throws: when there is no new forecast, the
 * one at hand is kept. Whatever comes of it, the answer says when the next request may be made.
 */
export async function fetchUv(point: { lat: number; lng: number }, now: number, last: UvReading | null): Promise<UvReading & { trouble: UvTrouble | null }> {
  const { forecast, lastModified } = last ?? { forecast: null, lastModified: null };
  const kept = (trouble: UvTrouble | null, headers?: Headers) => ({ forecast, lastModified, due: dueAfter(now, headers), trouble });
  let response: Response;
  try {
    response = await ask(`${ORIGIN}${PATH}?lat=${point.lat}&lon=${point.lng}`, {
      headers: { "User-Agent": USER_AGENT, ...(forecast && lastModified ? { "If-Modified-Since": lastModified } : {}) },
    });
  } catch {
    return kept("failed");
  }
  const { headers, status } = response;
  if (status === 304) return kept(null, headers);
  if (!response.ok) {
    await response.body?.cancel();
    return kept(status === 403 || status === 429 ? "refused" : "failed", headers);
  }
  try {
    const read = readHours(await readInTime(response));
    if (read) return { forecast: read, lastModified: headers.get("Last-Modified") || null, due: dueAfter(now, headers), trouble: status === 203 ? "deprecated" : null };
  } catch {
    // Not JSON, too long or never finished: no more use than an answer without the index.
  }
  return kept("unreadable", headers);
}
