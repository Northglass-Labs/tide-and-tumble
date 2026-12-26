// The beaches of Australia's South Coast: every beach the NSW Government's map names from the Royal National Park to
// Cape Howe (australia-beaches.json, rebuilt by scripts/australia-beaches.mjs, which says where it comes from).
//
// They differ from the US beaches in where their numbers come from, not in how they are shown: no NOAA station covers
// them, so their tides are worked out from the tidal constants of the nearest gauge (australia-tides.ts), on the
// device; and no service this app may use issues warnings for them, so the page says so (DataFreshnessNotice).

import rawBeaches from "./australia-beaches.json";
import gauges from "./australia-tides.json";
import type { Exposure, Station } from "./stations";

interface RawBeach {
  s: string; // slug, permanent
  n: string; // name
  t: string; // town
  p: number; // postcode
  a: number; // lat
  o: number; // lng
  g: string; // tide gauge
  x: string; // exposure
  r: string; // region
  k?: string[]; // other towns it touches, and its bay
}

export interface AustralianBeach extends Station {
  town: string;
  postcode: string;
  /** The gauge its tides are predicted for: a key of australia-tides.json. */
  gauge: string;
  /** Other towns it touches and the bay it is on, for the search. */
  alsoIn: string[];
}

/** The parts of the coast the beaches are listed under, by the key in the data: each has a page (slugs.ts). */
export const AU_REGION_NAMES: Record<string, string> = {
  illawarra: "Illawarra & Kiama, NSW",
  shoalhaven: "Shoalhaven & Jervis Bay, NSW",
  eurobodalla: "Batemans Bay & Eurobodalla, NSW",
  sapphire: "Sapphire Coast, NSW",
};

const ID_PREFIX = "au-";

/** Whether a station is one of these beaches rather than a NOAA station. */
export const isAustralian = (station: { id: string }): boolean => station.id.startsWith(ID_PREFIX);

/** The gauge's place and name. */
export function gaugeOf(beach: Pick<AustralianBeach, "gauge">): { name: string; lat: number; lng: number } {
  return gauges[beach.gauge as keyof typeof gauges];
}

/** Every beach, north to south. */
export const AU_BEACHES: AustralianBeach[] = (rawBeaches as RawBeach[]).map((beach) => ({
  id: `${ID_PREFIX}${beach.s}`,
  label: beach.n,
  stationName: gaugeOf({ gauge: beach.g }).name,
  lat: beach.a,
  lng: beach.o,
  type: "R",
  exposure: beach.x as Exposure,
  region: AU_REGION_NAMES[beach.r],
  town: beach.t,
  postcode: String(beach.p),
  gauge: beach.g,
  alsoIn: beach.k ?? [],
}));

const BY_ID = new Map(AU_BEACHES.map((beach) => [beach.id, beach]));

export const findAustralianBeach = (id: string): AustralianBeach | undefined => BY_ID.get(id);

/** Its page's slug: the id without its prefix. */
export const australianSlug = (beach: { id: string }): string => beach.id.slice(ID_PREFIX.length);

/** The state or territory it is in, as Australians write it: the Jervis Bay Territory is not part of NSW. */
export const australianState = (beach: { id: string }): string => (beach.id.endsWith("-jbt") ? "JBT" : "NSW");
