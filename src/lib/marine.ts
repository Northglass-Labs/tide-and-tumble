// Live marine conditions — surf (wave height + period), wind, and ocean water
// temperature — for ANY US beach. Finds the nearest NDBC buoys to the beach and
// reads their realtime feed; falls back to NOAA CO-OPS wind/water-temp where the
// tide station has sensors. Every field degrades gracefully.

import type { UvForecast } from "./uv";
import ndbcRaw from "./ndbc-stations.json";
import { distanceMiles } from "./stations";
import {
  fetchWithTimeout,
  readDataLines,
  readJsonBounded,
} from "./upstream";

const UPSTREAM_TIMEOUT_MS = 4_000;
/** Two hours of ten-minute rows and the header fit well within this; the rest is never read. */
const NDBC_HEAD_BYTES = 32 * 1024;
/** How far back rows are read: moored buoys measure waves every 30 to 60 minutes. */
const NDBC_LOOKBACK_MS = 2 * 3_600_000;
/** A buoy whose newest row is older than this has stopped reporting, and shows nothing. */
const NDBC_STALE_MS = 3 * 3_600_000;
/** Connections a Worker request may hold open at once. */
const NDBC_CONCURRENCY = 6;

/** A row's time, from its "YYYY MM DD hh mm" prefix (UTC); null for a row without one. */
function rowTime(row: string): number | null {
  const m = row.match(/^(\d{4}) (\d{2}) (\d{2}) (\d{2}) (\d{2})\s/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null;
}

/** Runs `work` over `items` with at most `limit` running at once, results in order. */
async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    }),
  );
  return results;
}
const COOPS_MAX_BYTES = 256 * 1024;

export interface Marine {
  waterTempF: number | null;
  windMph: number | null;
  windDir: string | null;
  windGustMph: number | null;
  surfFt: number | null;
  surfPeriodS: number | null;
  source: string | null;
  /** The UV index to come, in an Australian beach's answer only (uv-australia.ts); null when there is none to show. */
  uv?: UvForecast | null;
}

interface NdbcRaw {
  i: string;
  a: number;
  o: number;
  t: "b" | "f";
}
const NDBC = ndbcRaw as NdbcRaw[];
const MAX_MI = 170; // don't attribute far-away buoy conditions to a beach

/** An NDBC station to ask, nearest first: its id, whether it is a buoy with wave sensors, its file. */
export interface BuoyCandidate {
  id: string;
  wave: boolean;
  d: number;
  url: string;
}

/**
 * The stations asked for a beach: the five nearest of any kind (water
 * temperature, wind), and the three nearest buoys, which alone measure waves:
 * almost every fixed (C-MAN) station has no wave sensor, and near a harbor
 * the five nearest are often all fixed ones. Within MAX_MI, nearest first.
 * NDBC names its files by upper-case id.
 */
export function buoyCandidates(lat: number, lng: number): BuoyCandidate[] {
  const ranked = NDBC.map((s) => ({ s, d: distanceMiles(lat, lng, s.a, s.o) }))
    .filter((c) => c.d <= MAX_MI)
    .sort((x, y) => x.d - y.d);
  const chosen = new Set([...ranked.slice(0, 5), ...ranked.filter((c) => c.s.t === "b").slice(0, 3)]);
  return ranked
    .filter((c) => chosen.has(c))
    .map((c) => ({
      id: c.s.i,
      wave: c.s.t === "b",
      d: c.d,
      url: `https://www.ndbc.noaa.gov/data/realtime2/${c.s.i.toUpperCase()}.txt`,
    }));
}

const COMPASS = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
];
export const compass = (deg: number) => COMPASS[Math.round(deg / 22.5) % 16];
const num = (s: string | undefined): number | null => {
  if (s == null || s === "MM" || s === "") return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};

interface Buoy {
  waveFt: number | null;
  periodS: number | null;
  waterTempF: number | null;
  windMph: number | null;
  windDir: string | null;
  windGustMph: number | null;
}

async function fetchBuoy(
  url: string,
  now: number,
  signal?: AbortSignal,
): Promise<Buoy | null> {
  try {
    const res = await fetchWithTimeout(url, { signal }, UPSTREAM_TIMEOUT_MS);
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    // Rows are newest first, each dated; only the last two hours are read,
    // and a buoy whose newest row is three hours old shows nothing.
    let newest: number | null = null;
    const rows = await readDataLines(res, NDBC_HEAD_BYTES, (line) => {
      const at = rowTime(line);
      if (at === null) return true; // read past it, and drop it below
      newest ??= at;
      return at >= newest - NDBC_LOOKBACK_MS;
    });
    const recent = rows
      .filter((row) => {
        const at = rowTime(row);
        return at !== null && now - at <= NDBC_STALE_MS;
      })
      .map((row) => row.trim().split(/\s+/));
    if (recent.length === 0) return null;
    // Each field from the newest row that has it: waves are measured less
    // often than wind. Columns: 5=WDIR 6=WSPD 7=GST 8=WVHT 9=DPD ... 14=WTMP.
    const field = (column: number) => recent.map((c) => num(c[column])).find((value) => value != null) ?? null;
    const wvht = field(8);
    const wtmp = field(14);
    const wspd = field(6);
    const wdir = field(5);
    const gst = field(7);
    return {
      waveFt: wvht != null ? wvht * 3.28084 : null,
      periodS: field(9),
      waterTempF: wtmp != null ? (wtmp * 9) / 5 + 32 : null,
      windMph: wspd != null ? wspd * 2.23694 : null,
      windDir: wdir != null ? compass(wdir) : null,
      windGustMph: gst != null ? gst * 2.23694 : null,
    };
  } catch {
    return null;
  }
}

const COOPS = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";

async function fetchCoopsWind(id: string, signal?: AbortSignal) {
  try {
    const p = new URLSearchParams({
      product: "wind", date: "latest", station: id,
      units: "english", time_zone: "lst_ldt", format: "json", application: "obx-tides",
    });
    const res = await fetchWithTimeout(
      `${COOPS}?${p}`,
      { signal },
      UPSTREAM_TIMEOUT_MS,
    );
    if (!res.ok) return null;
    const d = await readJsonBounded<Record<string, unknown>>(res, COOPS_MAX_BYTES);
    const data = Array.isArray(d.data) ? d.data : [];
    const row = data[0] as Record<string, string | undefined> | undefined;
    if (!row) return null;
    const KT = 1.15078;
    const s = num(row.s);
    const g = num(row.g);
    return {
      windMph: s != null ? s * KT : null,
      windDir: typeof row.dr === "string" ? row.dr : null,
      windGustMph: g != null ? g * KT : null,
    };
  } catch {
    return null;
  }
}

async function fetchCoopsWaterTemp(
  id: string,
  signal?: AbortSignal,
): Promise<number | null> {
  try {
    const p = new URLSearchParams({
      product: "water_temperature", date: "latest", station: id,
      units: "english", time_zone: "lst_ldt", format: "json", application: "obx-tides",
    });
    const res = await fetchWithTimeout(
      `${COOPS}?${p}`,
      { signal },
      UPSTREAM_TIMEOUT_MS,
    );
    if (!res.ok) return null;
    const d = await readJsonBounded<Record<string, unknown>>(res, COOPS_MAX_BYTES);
    const data = Array.isArray(d.data) ? d.data : [];
    const row = data[0] as Record<string, string | undefined> | undefined;
    return num(row?.v);
  } catch {
    return null;
  }
}

const EMPTY: Marine = {
  waterTempF: null, windMph: null, windDir: null, windGustMph: null,
  surfFt: null, surfPeriodS: null, source: null,
};

export async function fetchMarine(opts: {
  noaaId?: string;
  lat: number;
  lng: number;
  signal?: AbortSignal;
  /** The current time, for telling a buoy that stopped reporting; now by default. */
  now?: number;
}): Promise<Marine> {
  if (!Number.isFinite(opts.lat) || !Number.isFinite(opts.lng)) return EMPTY;

  const cands = buoyCandidates(opts.lat, opts.lng);
  const now = opts.now ?? Date.now();
  // fetchBuoy never throws; at most six run at once, each timed from its own start.
  const values = await mapLimit(cands, NDBC_CONCURRENCY, (c) => fetchBuoy(c.url, now, opts.signal));
  const readings = cands.map((c, i) => ({ id: c.id, d: c.d, r: values[i] }));

  const surf = readings.find((x) => x.r?.waveFt != null);
  const temp = readings.find((x) => x.r?.waterTempF != null);

  // Wind: prefer the tide station's own CO-OPS sensor, else nearest buoy.
  let windMph: number | null = null;
  let windDir: string | null = null;
  let windGustMph: number | null = null;
  let windSrc: string | null = null;
  if (opts.noaaId) {
    const cw = await fetchCoopsWind(opts.noaaId, opts.signal);
    if (cw?.windMph != null) {
      windMph = cw.windMph;
      windDir = cw.windDir;
      windGustMph = cw.windGustMph;
      windSrc = `NOAA ${opts.noaaId}`;
    }
  }
  if (windMph == null) {
    const bw = readings.find((x) => x.r?.windMph != null);
    if (bw?.r) {
      windMph = bw.r.windMph;
      windDir = bw.r.windDir;
      windGustMph = bw.r.windGustMph;
      windSrc = `NDBC ${bw.id}`;
    }
  }

  // Water temp: ocean buoy first, else the tide station's CO-OPS sensor.
  let waterTempF = temp?.r?.waterTempF ?? null;
  if (waterTempF == null && opts.noaaId) {
    waterTempF = await fetchCoopsWaterTemp(opts.noaaId, opts.signal);
  }

  const sources: string[] = [];
  if (surf) sources.push(`NDBC ${surf.id}`);
  if (windSrc && !sources.includes(windSrc)) sources.push(windSrc);

  return {
    waterTempF,
    windMph,
    windDir,
    windGustMph,
    surfFt: surf?.r?.waveFt ?? null,
    surfPeriodS: surf?.r?.periodS ?? null,
    source: sources.length ? sources.join(" · ") : null,
  };
}
