import { fetchUv, LEAST_APART_MS, type UvReading } from "../../lib/uv-australia";
import type { UvForecast } from "../../lib/uv";
import { logFailure } from "./http";

/** How long a visitor waits for the first forecast; it is kept for the next one all the same. */
const WAIT_MS = 1_500;
/** How long past its time a forecast is still given out while the next is fetched: it reaches days ahead. */
const STALE_MS = 12 * 3_600_000;

export interface UvRequest {
  cache: Cache;
  /** One URL per point at sea. */
  key: string;
  point: { lat: number; lng: number };
  now: number;
  /** Keeps a request running after the visitor's answer has gone (`ctx.waitUntil`). */
  waitUntil: (promise: Promise<unknown>) => void;
  /** What is being fetched in this instance of the Worker, by key. */
  refreshing: Map<string, Promise<void>>;
  /** The instance's shared cap of upstream calls. */
  admit: () => { allowed: boolean };
}

/**
 * The UV forecast for a point, from this Cloudflare location's cache, with a request to MET Norway when one is due.
 *
 * Not `readThrough`, because what counts here is not how old the answer is but when MET Norway's terms allow the next
 * request (`due`), and that holds for a request that failed as well. So a request is claimed in the cache, for the full
 * three hours, before it is made: visitors who come at the same moment, to this instance or another, find it claimed
 * and do without rather than ask too, and nothing is asked again even if this request is never heard of again.
 */
export async function uvForecast({ cache, key, point, now, waitUntil, refreshing, admit }: UvRequest): Promise<UvForecast | null> {
  const last = await read(cache, key);
  const atHand = last?.forecast ?? null;
  if ((last && now < last.due) || refreshing.has(key) || !admit().allowed) return atHand;

  const asked = (async () => {
    await keep(cache, key, now, { forecast: atHand, lastModified: last?.lastModified ?? null, due: now + LEAST_APART_MS });
    const { trouble, ...reading } = await fetchUv(point, now, last);
    if (trouble) logFailure(`uv_${trouble}`);
    await keep(cache, key, now, reading);
    return reading.forecast;
  })();
  const done = asked.then(() => undefined, (error) => logFailure("uv_failed", error)).finally(() => refreshing.delete(key));
  refreshing.set(key, done);
  waitUntil(done);
  return atHand ?? Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS))]);
}

async function read(cache: Cache, key: string): Promise<UvReading | null> {
  const hit = await cache.match(key);
  if (!hit) return null;
  const reading = (await hit.json().catch(() => null)) as UvReading | null;
  return typeof reading?.due === "number" ? reading : null;
}

async function keep(cache: Cache, key: string, now: number, reading: UvReading): Promise<void> {
  const seconds = Math.ceil((reading.due - now + STALE_MS) / 1000);
  await cache.put(key, new Response(JSON.stringify(reading), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${seconds}` } }));
}
