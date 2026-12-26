import { Hono } from "hono";
import {
  checkApiRateLimit,
  sharedCapacity,
  PRIVATE_NO_STORE_HEADERS,
  rateLimitHeaders,
  resolveStation,
  type FixedWindowRateLimiter,
} from "../../lib/api-guard";
import { findAustralianBeach } from "../../lib/australia";
import { fetchMarine, type Marine } from "../../lib/marine";
import { fetchMarineAustralia, seaPointFor } from "../../lib/marine-australia";
import { fetchUv, type UvReading } from "../../lib/uv-australia";
import type { AppDeps, AppEnv } from "../env";
import { CapacityReached, cacheKey, readThrough, type ReadThrough } from "../lib/cache";
import { fail, INVALID_STATION, logFailure } from "../lib/http";

const MINUTE = 60_000;
const DEADLINE_MS = 8_000;
/** How long past its due time a UV forecast is still given out, while the next one is fetched: it reaches days ahead. */
const UV_STALE_MS = 12 * 60 * MINUTE;

const EMPTY: Marine = {
  waterTempF: null,
  windMph: null,
  windDir: null,
  windGustMph: null,
  surfFt: null,
  surfPeriodS: null,
  source: null,
};

const isEmpty = (marine: Marine) => Object.values(marine).every((value) => value === null);

/** An Australian answer with all three of its readings: one that is missing is asked for again sooner. */
const isWhole = (marine: Marine) => marine.surfFt !== null && marine.windMph !== null && marine.waterTempF !== null;

/**
 * GET /api/marine?station=<id> - water temperature, wind and surf from the
 * nearest NDBC buoys, and the tide gauge's own sensors. NDBC does not allow
 * browser calls, so this must be a server. Keyed by station: the coordinates
 * are the station's, never the request's. Cached for 10 minutes, as Next's
 * data cache kept the buoy files; an answer with no readings at all is kept for
 * one minute only, so a failed upstream is asked again soon.
 *
 * An Australian beach's come from NOAA's global models, for the sea off its
 * stretch of coast: one answer for every beach there, kept for half an hour,
 * or five minutes when a reading is missing. With them goes the UV index, from
 * MET Norway, which is asked far less often and says itself when (uv-australia.ts).
 */
export function marineRoute(deps: AppDeps, limiter: FixedWindowRateLimiter) {
  return new Hono<AppEnv>().get("/", async (c) => {
    const now = deps.now();
    // An unknown station is refused before anything counts it.
    const asked = c.req.query("station");
    const australian = findAustralianBeach(asked ?? "");
    const station = australian ? null : resolveStation(asked);
    if (!australian && !station) {
      return fail(c, 400, "invalid_station", INVALID_STATION);
    }
    const budget = checkApiRateLimit(limiter, c.req.raw, "marine", now);
    if (!budget.allowed) {
      return fail(c, 429, "rate_limited", "Too many requests. Try again in a minute.", rateLimitHeaders(budget));
    }

    const signal = AbortSignal.timeout(DEADLINE_MS);
    const source = australian
      ? {
          key: `au-sea-${seaPointFor(australian).id}`,
          keptMs: (marine: Marine) => (isWhole(marine) ? 30 : 5) * MINUTE,
          read: () => fetchMarineAustralia(seaPointFor(australian), now, signal),
        }
      : {
          key: station!.id,
          keptMs: () => 10 * MINUTE,
          read: () => fetchMarine({ noaaId: station!.noaaId, lat: station!.lat, lng: station!.lng, signal, now }),
        };

    const kept = async <T>(what: Pick<ReadThrough<T>, "key" | "produce" | "lifetime">) =>
      readThrough<T>({
        cache: await deps.cache(),
        now,
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
        refreshing: deps.refreshing,
        admit: sharedCapacity(limiter, "marine", now),
        ...what,
      });
    // Asked at the same time as the sea, and never in its way: without it the page leaves the UV index out.
    const uv = australian
      ? kept<UvReading>({
          key: cacheKey(c.env.APP_ORIGIN, "uv", source.key),
          produce: async (last) => {
            const reading = await fetchUv(seaPointFor(australian), now, last, signal);
            if (reading.trouble) logFailure(`uv_${reading.trouble}`);
            return reading;
          },
          lifetime: ({ due, forecast }) => ({ freshMs: due - now, staleMs: forecast ? UV_STALE_MS : 0 }),
        }).then(({ forecast }) => forecast, () => null)
      : null;

    let marine = EMPTY;
    try {
      marine = await kept({
        key: cacheKey(c.env.APP_ORIGIN, "marine", source.key),
        produce: source.read,
        lifetime: (value) => ({ freshMs: isEmpty(value) ? MINUTE : source.keptMs(value), staleMs: 0 }),
      });
    } catch (error) {
      if (error instanceof CapacityReached) return fail(c, 429, "rate_limited", "Too many requests. Try again in a minute.", {
          "Retry-After": String(error.retryAfterSeconds),
        });
      // Every reading is optional: the page shows what it has.
      logFailure("marine_failed", error);
    }
    return c.json(uv ? { ...marine, uv: await uv } : marine, 200, PRIVATE_NO_STORE_HEADERS);
  });
}
