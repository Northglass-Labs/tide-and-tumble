// Rebuilds src/lib/australia-beaches.json: the beaches of Australia's South Coast (New South Wales).
//
//   node scripts/australia-beaches.mjs
//
// Every beach the NSW Government's topographic map names on the coast from the Royal National Park, south of Sydney,
// to Cape Howe on the Victorian border, the Jervis Bay Territory included, each with the town it is in.
//
// Sources, both CC BY 4.0:
// - NSW Spatial Services: "NSW Physiography Category" (the beach lines) and "NSW Administrative Boundaries Theme" (the
//   suburbs and councils). © State of New South Wales (Spatial Services, a business unit of the Department of Customer
//   Service NSW). For current information go to spatial.nsw.gov.au.
// - The Composite Gazetteer of Australia (Geoscience Australia), for the three places in ADDED.
//
// Names are the map's in title case, with its misspellings put right (RENAMED). A page's address (/tides/<slug>) is
// permanent, so a beach already in the file keeps its slug whatever happens to its name's rules here. Read the diff
// before committing it: this is run by hand, and nothing runs it in CI.

import { readFileSync, writeFileSync } from "node:fs";

const OUT = new URL("../src/lib/australia-beaches.json", import.meta.url);
const SERVICES = "https://portal.spatial.nsw.gov.au/server/rest/services";
const BOX = "149.70,-37.55,151.20,-34.10";

/** @typedef {[lng: number, lat: number]} Point */
/** @typedef {{ attributes: Record<string, string | number | null>, geometry: { x?: number, y?: number, paths?: Point[][], rings?: Point[][] } }} Feature */
/**
 * One beach in the file. `x`: what kind of water it is on; `b`: the bay it is on; `k`: the other towns it touches and the
 * other names it goes by, for the search.
 * @typedef {{ s: string, n: string, t: string, p: number, a: number, o: number, g: string, x: "ocean" | "bay" | "inlet", r: string, b?: string, k?: string[] }} Entry
 */

/** The map's names that are misspelt, joined with a slash or numbered by its makers, as the app shows them. */
/** @type {Record<string, string>} */
const RENAMED = {
  "BRICKYARDS/HEADLANDS BEACH": "Headlands Beach",
  "MCCAULEYS BEACH": "McCauleys Beach",
  "MM BEACH": "MM Beach",
  "BASS POINT NORTH": "Bass Point North Beach",
  "KIAMA DOWNS/JONES BEACH": "Jones Beach",
  "CROOKHAVEN/CULBURRA BEACH": "Culburra Beach",
  "TILBURRY COVE BEACH": "Tilbury Cove Beach",
  "SILICA COVE BEACJ": "Silica Cove Beach",
  "KITTY BEACH": "Kittys Beach",
  "RED HEAD/ONE TREE BEACH": "Red Head Beach",
  "BENDALONG/INYADDA BEACH": "Inyadda Beach",
  "ULLADULLA HARBOUR BEACH NORTH": "Ulladulla Harbour Beach",
  "O'HARA ISLAND BEACH": "O'Hara Island Beach",
  "OHARA (S2) BEACH": "O'Hara Beach 2",
  "OHARA (S3) BEACH": "O'Hara Beach 3",
  "MCKENZIES BEACH": "McKenzies Beach",
  "GUERILLA BAY NORTH": "Guerilla Bay North Beach",
  "BURREWARRA POINT BEACH": "Burrewarra Point Beach 1",
  "MORUA RIVER BEACH 1": "Moruya River Beach 1",
  "CONGO BEACH (S1)": "Congo South Beach 1",
  "CONGO BEACH (S2)": "Congo South Beach 2",
  "BINGLE POINT BEACH": "Bingie Bingie Point Beach",
  "GLASSHOUSE ROCKS/CEMETERY BEACH": "Glasshouse Rocks Beach 1",
  "BERMAGUI INLET BEACH": "Bermagui Inlet Beach 1",
  "BREMAGUI INLET BEACH 2": "Bermagui Inlet Beach 2",
  "BENGUNNU POINT BEACH": "Bengunnu Point Beach 1",
  "MUNGANO SOUTH BEACH": "Munganno South Beach",
  "ENDROM BEACH 1": "Edrom Beach 1",
  "ENDROM BEACH 2": "Edrom Beach 2",
  "BRIERLU POINT EAST BEACH 1": "Brierly Point East Beach 1",
  "BRIERLU POINT EAST BEACH 2": "Brierly Point East Beach 2",
  "SALTWATER BEACH NORTH": "Saltwater Creek North Beach",
  "LITTLE BATANGABEE BEACH": "Little Bittangabee Beach",
  "MERRICA (S1) BEACH": "Merrica South Beach 1",
  "MERRICA (S2) BEACH": "Merrica South Beach 2",
};

/** Other names beaches go by, for the search: the map's second name for one, or how signs, councils and parks write it. */
/** @type {Record<string, string[]>} */
const ALSO_CALLED = {
  "Headlands Beach": ["Brickyards Beach"],
  "Jones Beach, Kiama Downs": ["Kiama Downs Beach"],
  "Culburra Beach": ["Crookhaven Beach"],
  "Red Head Beach": ["One Tree Beach"],
  "Inyadda Beach": ["Bendalong Beach"],
  "Glasshouse Rocks Beach 1": ["Cemetery Beach"],
  "Bingie Bingie Point Beach": ["Bingi Bingi Point"],
  "Bingie Bingie Beach": ["Bingi Bingi Beach"],
  "Moorehead Beach": ["Moorhead Beach"],
};

/** Left out, with why. */
/** @type {Record<string, string>} */
const LEFT_OUT = {
  "PARADISE BEACH": "on St Georges Basin, a lake with almost no tide",
  "SANCTUARY BEACH": "on St Georges Basin, a lake with almost no tide",
  "HOBART BEACH": "on Wallagoot Lake, which is usually closed to the sea",
  "GREYS BEACH": "far up the Shoalhaven River at Nowra, where no gauge says when the tide turns",
  "PULPIT ROCK": "a rock platform, not a beach",
};

/** Two small beaches near Potato Point left out by place, because the map's names for them are slurs. Potato Beach, about 1 km south, has the same tide. */
/** @type {Point[]} */
const LEFT_OUT_AT = [[150.1325, -36.0812], [150.1337, -36.0849]];

/** Places people swim that the map has no beach line for, from the Composite Gazetteer of Australia. */
/** @type {{ name: string, town: string, lat: number, lng: number }[]} */
const ADDED = [
  { name: "Honeymoon Bay", town: "Beecroft Peninsula", lat: -35.0651, lng: 150.7845 },
  { name: "Green Patch", town: "Jervis Bay Territory", lat: -35.1363, lng: 150.7208 },
  { name: "Bristol Point", town: "Jervis Bay Territory", lat: -35.1333, lng: 150.7333 },
];

/** Towns where the beach's middle falls in the wrong one for a visitor. */
/** @type {Record<string, string>} */
const TOWNS = { "SEVEN MILE BEACH": "Shoalhaven Heads", "BENGELLO BEACH": "Broulee" };

const JERVIS_BAY_TERRITORY = "Jervis Bay Territory";
const MONTAGUE_ISLAND = "Montague Island";

/** The tide gauges on the open coast (src/lib/australia-tides.json). A beach takes the nearest one's tide. */
/** @type {Record<string, Point>} */
const GAUGES = {
  "port-kembla": [150.91, -34.475],
  "jervis-bay": [150.7076, -35.122],
  ulladulla: [150.4765, -35.3577],
  bermagui: [150.0715, -36.4263],
  eden: [149.9083, -37.0712],
};

/** Inside Batemans Bay, near the gauge at the river's mouth, where the tide turns about 20 minutes later than outside. */
const INNER_BATEMANS_BAY = new Set(["Korners Park Beach", "Surfside Beach", "Cullendulla Beach", "Corrigans Beach"]);

/** Beaches just inside a river or lake entrance. */
const INLETS = new Set([
  "Sussex Inlet Beach", "Moruya River Beach 1", "Moruya River Beach 2", "Tuross Entrance Beach", "Wagonga Inlet Beach",
  "Bermagui Inlet Beach 1", "Bermagui Inlet Beach 2", "Bithry Inlet Beach", "Mogareeka Inlet Beach", "Mitchies Beach",
  "Bar Mouth North Beach", "Bar Mouth South Beach", "Figtree Inlet Beach",
]);
/** Named with their town, since each name is also another beach's. */
const INLETS_BY_TOWN = new Set(["Bar Beach, North Narooma", "Bar Beach, Merimbula"]);

/** The sheltered bays, as rings: a beach inside one is on that bay. */
/** @type {{ name: string, ring: Point[] }[]} */
const BAYS = [
  // inside its heads
  { name: "Jervis Bay", ring: [[150.66, -34.98], [150.779, -34.98], [150.779, -35.02], [150.8, -35.03], [150.8, -35.1], [150.765, -35.13], [150.765, -35.145], [150.66, -35.145], [150.66, -34.98]] },
  // west of its northern head
  { name: "Batemans Bay", ring: [[150.17, -35.69], [150.258, -35.69], [150.258, -35.722], [150.215, -35.745], [150.17, -35.745], [150.17, -35.69]] },
  // at Eden
  { name: "Twofold Bay", ring: [[149.86, -37.066], [149.931, -37.066], [149.931, -37.1135], [149.86, -37.1135], [149.86, -37.066]] },
];

/** Which part of the coast a council's beaches are listed under (src/lib/australia.ts). */
/** @type {Record<string, string>} */
const REGION_BY_COUNCIL = {
  "SUTHERLAND SHIRE": "illawarra",
  WOLLONGONG: "illawarra",
  SHELLHARBOUR: "illawarra",
  KIAMA: "illawarra",
  SHOALHAVEN: "shoalhaven",
  EUROBODALLA: "eurobodalla",
  "BEGA VALLEY": "sapphire",
};

const KM = 111.32;
/** @param {Point} a @param {Point} b */
const km = (a, b) => Math.hypot((a[0] - b[0]) * KM * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * KM);

/** The point halfway along a beach's longest line, and that line's length in km. @param {Feature} feature @returns {{ at: Point, length: number, line: Point[] }} */
function middle({ geometry }) {
  if (!geometry.paths) {
    const at = /** @type {Point} */ ([geometry.x, geometry.y]);
    return { at, length: 0, line: [at] };
  }
  const lengths = geometry.paths.map((path) => path.slice(1).reduce((sum, point, i) => sum + km(/** @type {Point} */ (path[i]), point), 0));
  const length = Math.max(...lengths);
  const line = /** @type {Point[]} */ (geometry.paths[lengths.indexOf(length)]);
  let left = length / 2;
  for (let i = 1; i < line.length; i += 1) {
    const [from, to] = /** @type {[Point, Point]} */ ([line[i - 1], line[i]]);
    const step = km(from, to);
    if (step >= left && step > 0) {
      const part = left / step;
      return { at: [from[0] + part * (to[0] - from[0]), from[1] + part * (to[1] - from[1])], length, line };
    }
    left -= step;
  }
  return { at: /** @type {Point} */ (line[0]), length, line };
}

/** @param {Point} point @param {Point[][]} rings */
function inside([x, y], rings) {
  let within = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const [[x1, y1], [x2, y2]] = /** @type {[Point, Point]} */ ([ring[i - 1], ring[i]]);
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) within = !within;
    }
  }
  return within;
}

/** Kilometres from a point to an area: 0 inside it. @param {Point} point @param {Point[][]} rings */
function distanceTo(point, rings) {
  if (inside(point, rings)) return 0;
  const east = KM * Math.cos((point[1] * Math.PI) / 180);
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const [from, to] = /** @type {[Point, Point]} */ ([ring[i - 1], ring[i]]);
      const [ax, ay] = [(from[0] - point[0]) * east, (from[1] - point[1]) * KM];
      const [dx, dy] = [(to[0] - from[0]) * east, (to[1] - from[1]) * KM];
      const along = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(ax + along * dx, ay + along * dy));
    }
  }
  return best;
}

/** @param {string} text */
const titleCase = (text) => text.toLowerCase().replace(/(^|[\s'/-])([a-z])/g, (_, before, letter) => before + letter.toUpperCase()).replace(/'S\b/g, "'s").replace(/ And /g, " and ");
/** @param {string} text */
const slugOf = (text) => text.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** @param {string} layer @param {Record<string, string>} query @returns {Promise<Feature[]>} */
async function ask(layer, query) {
  const params = new URLSearchParams({
    where: "1=1",
    geometry: BOX,
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    outSR: "4326",
    geometryPrecision: "5",
    returnGeometry: "true",
    f: "json",
    ...query,
  });
  const response = await fetch(`${SERVICES}/${layer}/query?${params}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${layer}: HTTP ${response.status}`);
  const answer = /** @type {{ features?: Feature[], exceededTransferLimit?: boolean, error?: { message: string } }} */ (await response.json());
  if (!answer.features || answer.exceededTransferLimit) throw new Error(`${layer}: ${answer.error?.message ?? "more records than one answer holds"}`);
  return answer.features;
}

const beachLayer = "NSW_Physiography_Category_multiCRS/MapServer";
const areaLayer = "NSW_Administrative_Boundaries_Theme/MapServer";
const [lines, points, suburbs, councils] = await Promise.all([
  ask(`${beachLayer}/2`, { where: "fuzzylinefeaturetype=2", outFields: "generalname" }),
  ask(`${beachLayer}/0`, { where: "fuzzypointfeaturetype=2", outFields: "generalname" }),
  ask(`${areaLayer}/2`, { outFields: "suburbname,postcode", maxAllowableOffset: "0.0002" }),
  ask(`${areaLayer}/8`, { outFields: "lganame", maxAllowableOffset: "0.0002" }),
]);

const towns = suburbs
  // "Jervis Bay" is the bay's own water, not a place to be in.
  .filter((suburb) => suburb.attributes.suburbname !== "JERVIS BAY")
  .map((suburb) => ({ name: titleCase(String(suburb.attributes.suburbname)), postcode: Number(suburb.attributes.postcode), rings: suburb.geometry.rings ?? [] }));

/** The towns within `reach` km of a point, nearest first. @param {Point} at @param {number} reach */
const townsNear = (at, reach) =>
  towns
    .map((town) => ({ ...town, away: distanceTo(at, town.rings) }))
    .filter((town) => town.away <= reach)
    .sort((a, b) => a.away - b.away);

/** Each beach found, with the length of its line. */
/** @type {{ beach: Omit<Entry, "s">, length: number }[]} */
const found = [];
/** @param {string} name @param {Point} at @param {number} length @param {Point[]} line @param {string} [setTown] */
function add(name, at, length, line, setTown) {
  const touched = new Map(line.flatMap((point) => townsNear(point, 0.15)).map((town) => [town.name, town]));
  const nearest = townsNear(at, 0.6)[0];
  // A beach named for a town it touches is in that town, wherever its middle falls.
  const own = touched.get(name) ?? touched.get(name.replace(/ Beach$/, "")) ?? nearest;
  const council = councils.map((area) => ({ name: String(area.attributes.lganame), away: distanceTo(at, area.geometry.rings ?? []) })).sort((a, b) => a.away - b.away)[0];
  const town = setTown ?? own?.name ?? (at[1] < -36 ? MONTAGUE_ISLAND : JERVIS_BAY_TERRITORY);
  // Two towns can share a name, so the postcode is that of the one touched here; the two places with no suburb have their own.
  const postcode = [own, ...touched.values()].find((area) => area?.name === town)?.postcode ?? (town === MONTAGUE_ISLAND ? 2546 : 2540);
  const bay = BAYS.find(({ ring }) => inside(at, [ring]))?.name;
  const otherTowns = [...touched.keys()].filter((other) => other !== town).sort();
  const others = [...otherTowns, ...(ALSO_CALLED[name] ?? ALSO_CALLED[`${name}, ${town}`] ?? [])];
  const gauge = INNER_BATEMANS_BAY.has(name)
    ? "batemans-bay"
    : /** @type {[string, Point]} */ (Object.entries(GAUGES).sort((a, b) => km(at, a[1]) - km(at, b[1]))[0])[0];
  const region = REGION_BY_COUNCIL[council?.name ?? ""];
  if (!region) throw new Error(`${name}: no region for ${council?.name}`);
  const inlet = INLETS.has(name) || INLETS_BY_TOWN.has(`${name}, ${town}`);
  /** @type {Omit<Entry, "s">} */
  const beach = {
    n: name,
    t: town,
    p: postcode,
    a: Number(at[1].toFixed(4)),
    o: Number(at[0].toFixed(4)),
    g: gauge,
    x: inlet ? "inlet" : bay ? "bay" : "ocean",
    r: region,
    ...(bay ? { b: bay } : {}),
    ...(others.length > 0 ? { k: others } : {}),
  };
  found.push({ beach, length });
}

for (const feature of [...lines, ...points]) {
  const raw = String(feature.attributes.generalname ?? "");
  const { at, length, line } = middle(feature);
  if (raw === "" || at[1] > -34.1 || LEFT_OUT[raw] || LEFT_OUT_AT.some((place) => km(place, at) < 0.1)) continue;
  add(RENAMED[raw] ?? titleCase(raw), at, length, line, TOWNS[raw]);
}
for (const place of ADDED) add(place.name, [place.lng, place.lat], 0, [[place.lng, place.lat]], place.town);

// The map draws two beaches as two lines each: the longer one stands for both.
const beaches = found
  .sort((a, b) => b.length - a.length)
  .map(({ beach }) => beach)
  .filter((beach, at, all) => !all.slice(0, at).some((longer) => longer.n === beach.n && km([longer.o, longer.a], [beach.o, beach.a]) < 3))
  .sort((a, b) => b.a - a.a || a.o - b.o);

/** @type {Entry[]} */
let before = [];
try {
  before = JSON.parse(readFileSync(OUT, "utf8"));
} catch {
  // The first run.
}
const taken = new Set(before.map((entry) => entry.s));
const state = (/** @type {string} */ town) => (town === JERVIS_BAY_TERRITORY ? "jbt" : "nsw");
const entries = beaches.map((beach) => {
  const kept = before.find((entry) => entry.n === beach.n && km([entry.o, entry.a], [beach.o, beach.a]) < 2);
  const shared = beaches.some((other) => other.n === beach.n && (other.a !== beach.a || other.o !== beach.o));
  const slug = kept?.s ?? slugOf(`${beach.n} ${shared && slugOf(beach.t) !== slugOf(beach.n) ? beach.t : ""} ${state(beach.t)}`);
  if (!kept && taken.has(slug)) throw new Error(`${beach.n}, ${beach.t}: the slug ${slug} is another beach's`);
  taken.add(slug);
  return { s: slug, ...beach };
});

writeFileSync(OUT, `[\n${entries.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`);
console.log(`${entries.length} beaches (${before.length} before)`);
