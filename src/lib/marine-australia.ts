// Live marine conditions for the Australian beaches (marine.ts does the US ones). NOAA's global products, as PacIOOS
// (the Pacific Islands Ocean Observing System, a NOAA partner) serves them: free, keyless, and free to reuse. They are
// not a buoy's readings but this hour's value of a wave model and a weather model, and the newest satellite reading of
// the water, for a point at sea. The page says "offshore": the surf inside a bay is smaller.
//
// Read at seven points, one for each stretch of coast, so all the beaches of a stretch share one answer.

import type { Marine } from "./marine";
import { compass } from "./marine";
import { fetchWithTimeout, readJsonBounded } from "./upstream";

const ERDDAP = "https://pae-paha.pacioos.hawaii.edu/erddap/griddap";
export const USER_AGENT = "TideAndTumble/1.0 (tideandtumble.app, hello@northglass.io)";
const TIMEOUT_MS = 6_000;
/** One row of one grid is under 500 bytes. */
const MAX_BYTES = 8 * 1024;
const HOUR = 3_600_000;
/** The models have a value every hour (waves) or three (wind); the satellite's daily one is two or three days old. */
const MODEL_STALE_MS = 3 * HOUR;
const WATER_STALE_MS = 6 * 24 * HOUR;

/** Where a stretch's waves and wind are read (both models' grid is half a degree), and its water, closer in. */
export interface SeaPoint {
  id: string;
  lat: number;
  lng: number;
  water: { lat: number; lng: number };
}

/** Each checked on 2026-12-26 to have values in all three grids. */
const SEA_POINTS: SeaPoint[] = [
  { id: "illawarra", lat: -34.5, lng: 151, water: { lat: -34.45, lng: 151.05 } },
  { id: "jervis-bay", lat: -35, lng: 151, water: { lat: -35, lng: 150.95 } },
  { id: "ulladulla", lat: -35.5, lng: 150.5, water: { lat: -35.5, lng: 150.55 } },
  { id: "batemans-bay", lat: -36, lng: 150.5, water: { lat: -36, lng: 150.25 } },
  { id: "bermagui", lat: -36.5, lng: 150.5, water: { lat: -36.5, lng: 150.2 } },
  { id: "merimbula", lat: -37, lng: 150, water: { lat: -37, lng: 150.05 } },
  { id: "cape-howe", lat: -37.5, lng: 150, water: { lat: -37.4, lng: 150.1 } },
];

/** The point for a beach: the one nearest along the coast, which runs north to south here. */
export function seaPointFor(beach: { lat: number }): SeaPoint {
  return SEA_POINTS.reduce((best, point) => (Math.abs(point.lat - beach.lat) < Math.abs(best.lat - beach.lat) ? point : best));
}

interface GridAnswer {
  table?: { columnNames?: string[]; rows?: unknown[][] };
}

/**
 * The one row a grid answers, as numbers by column: null when it does not answer, or when the row's own time is more
 * than `staleMs` from now, so an old value never passes for a current one.
 */
async function readGrid(
  query: string,
  now: number,
  staleMs: number,
  signal?: AbortSignal,
): Promise<((column: string) => number | null) | null> {
  try {
    const url = `${ERDDAP}/${query.replaceAll("[", "%5B").replaceAll("]", "%5D")}`;
    const response = await fetchWithTimeout(url, { signal, headers: { "User-Agent": USER_AGENT } }, TIMEOUT_MS);
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const { table } = await readJsonBounded<GridAnswer>(response, MAX_BYTES);
    const row = table?.rows?.[0];
    const value = (column: string) => row?.[table?.columnNames?.indexOf(column) ?? -1];
    const time = Date.parse(String(value("time")));
    if (!row || !(Math.abs(now - time) <= staleMs)) return null;
    return (column) => {
      const read = value(column);
      return typeof read === "number" && Number.isFinite(read) ? read : null;
    };
  } catch {
    return null;
  }
}

/** Surf, wind and water temperature off a stretch of coast, in the API's US units; each null when it is not known. */
export async function fetchMarineAustralia(point: SeaPoint, now: number, signal?: AbortSignal): Promise<Marine> {
  const hour = `[(${new Date(Math.floor(now / HOUR) * HOUR).toISOString().replace(".000", "")})]`;
  const at = `[(${point.lat})][(${point.lng})]`;
  const [waves, wind, water] = await Promise.all([
    readGrid(`ww3_global.json?Thgt${hour}[(0.0)]${at},Tper${hour}[(0.0)]${at}`, now, MODEL_STALE_MS, signal),
    readGrid(`ncep_global.json?ugrd10m${hour}${at},vgrd10m${hour}${at}`, now, MODEL_STALE_MS, signal),
    readGrid(`dhw_5km.json?CRW_SST[(last)][(${point.water.lat})][(${point.water.lng})]`, now, WATER_STALE_MS, signal),
  ]);

  const height = waves?.("Thgt") ?? null;
  // Metres a second towards the east and the north; a wind is named for where it comes from.
  const [east, north] = [wind?.("ugrd10m") ?? null, wind?.("vgrd10m") ?? null];
  const blowing = east !== null && north !== null;
  const celsius = water?.("CRW_SST") ?? null;

  const used = [height !== null && "WaveWatch III", blowing && "GFS", celsius !== null && "Coral Reef Watch"].filter(Boolean);
  const names = used.length > 1 ? `${used.slice(0, -1).join(", ")} and ${used.at(-1)}` : used[0];
  return {
    waterTempF: celsius === null ? null : (celsius * 9) / 5 + 32,
    windMph: blowing ? Math.hypot(east, north) * 2.23694 : null,
    windDir: blowing ? compass((Math.atan2(-east, -north) * 180) / Math.PI + 360) : null,
    windGustMph: null,
    surfFt: height === null ? null : height * 3.28084,
    surfPeriodS: height === null ? null : (waves?.("Tper") ?? null),
    source: names ? `NOAA ${names}, for the sea offshore (via PacIOOS)` : null,
  };
}
