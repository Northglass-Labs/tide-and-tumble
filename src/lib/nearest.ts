// Nearest NOAA tide-prediction station to any US coordinate, from the full
// national dataset (~3,500 stations bundled in noaa-stations.json), or the
// nearest beach on Australia's South Coast when that is closer. Runs in the
// browser: the page imports this module on demand (about 70 KB gzipped, only
// when someone asks for the nearest beach), so a precise location never
// leaves the device.

import rawStations from "./noaa-stations.json";
import { AU_BEACHES } from "./australia";
import { activeFromNoaa, distanceMiles, type NearPlace } from "./stations";

interface RawStation {
  i: string; // id
  n: string; // name
  a: number; // lat
  o: number; // lng
  s: string; // state
  t: string; // type R/S
}

export interface NoaaStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  state: string;
  type: "R" | "S";
  distanceMi: number;
}

const STATIONS = rawStations as RawStation[];

/** Title-case an ALL-CAPS NOAA name; leave mixed-case names alone. */
function prettyName(n: string): string {
  if (n !== n.toUpperCase()) return n;
  return n
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bNc\b|\bSc\b|\bNj\b|\bNy\b|\bVa\b|\bMd\b|\bDe\b|\bMa\b|\bGa\b|\bFl\b|\bRi\b|\bCt\b/g, (s) => s.toUpperCase());
}

/** The N nearest stations to a coordinate, closest first. */
export function nearestStations(lat: number, lng: number, n = 6): NoaaStation[] {
  const scored = STATIONS.map((s) => ({
    s,
    d: distanceMiles(lat, lng, s.a, s.o),
  }));
  scored.sort((x, y) => x.d - y.d);
  return scored.slice(0, n).map(({ s, d }) => ({
    id: s.i,
    name: prettyName(s.n),
    lat: s.a,
    lng: s.o,
    state: s.s,
    type: (s.t === "R" ? "R" : "S") as "R" | "S",
    distanceMi: Math.round(d * 10) / 10,
  }));
}

/** The `n` nearest Australian beaches to a coordinate, closest first. */
export function nearestAustralianBeaches(lat: number, lng: number, n: number): NearPlace[] {
  return AU_BEACHES.map((beach) => ({ station: beach, distanceMi: distanceMiles(lat, lng, beach.lat, beach.lng) }))
    .sort((a, b) => a.distanceMi - b.distanceMi)
    .slice(0, n);
}

/** The closest place with tides to a coordinate, NOAA's or Australian, and how far it is. */
export function nearestPlace(lat: number, lng: number): NearPlace | null {
  const [noaa] = nearestStations(lat, lng, 1);
  const [beach] = nearestAustralianBeaches(lat, lng, 1);
  if (beach && (!noaa || beach.distanceMi < noaa.distanceMi)) return beach;
  return noaa ? { station: activeFromNoaa(noaa), distanceMi: noaa.distanceMi } : null;
}
