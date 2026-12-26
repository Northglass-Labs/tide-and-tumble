// Rebuilds src/lib/australia-tides.json: the tidal constants of the South Coast's gauges, which the app predicts from.
//
//   node scripts/australia-tides.mjs
//
// Source: TICON-4, tidal constants worked out from GESLA-4's tide gauge records (here the Bureau of Meteorology's, up to
// 2023). Hart-Davis, Dettmering and Seitz (2025), SEANOE, https://doi.org/10.17882/109129,
// CC BY 4.0. The dataset is one 47 MB file, read as it arrives and never stored; only these gauges' rows are kept,
// rounded to 0.1 mm and 0.01 degrees, without the constants under 1 mm.
//
// `low` is how far mean sea level is above the lowest tide predicted from 2017 to 2036, a full 18.6-year cycle and
// more: the lowest astronomical tide, which Australian tide tables measure heights from. This is run by hand, and
// nothing runs it in CI.

import { writeFileSync } from "node:fs";
import { createTidePredictor } from "@neaps/tide-predictor";

const OUT = new URL("../src/lib/australia-tides.json", import.meta.url);
const DATASET = "https://www.seanoe.org/data/00980/109129/data/122848.csv";

/** The dataset's gauge names, by the key and name the app knows them by. */
/** @type {Record<string, { key: string, name: string }>} */
const GAUGES = {
  "port_kembla-60420-aus-bom": { key: "port-kembla", name: "Port Kembla" },
  "jervis_bay-216470-aus-bom": { key: "jervis-bay", name: "Jervis Bay" },
  "ulladulla-216471-aus-bom": { key: "ulladulla", name: "Ulladulla" },
  "batemans_bay_princess_jetty-216410-aus-bom": { key: "batemans-bay", name: "Batemans Bay" },
  "bermagui-219470-aus-bom": { key: "bermagui", name: "Bermagui" },
  "eden-60530-aus-bom": { key: "eden", name: "Eden" },
};

/** @typedef {[name: string, metres: number, degrees: number]} Constant */
/** @type {Map<string, { name: string, lat: number, lng: number, constants: Constant[] }>} */
const gauges = new Map();

const response = await fetch(DATASET, { signal: AbortSignal.timeout(600_000) });
if (!response.ok || !response.body) throw new Error(`TICON-4: HTTP ${response.status}`);
const decoder = new TextDecoder();
let pending = "";
/** @type {string[]} */
let columns = [];
/** @param {string} line */
function read(line) {
  const cells = line.split(",");
  if (columns.length === 0) {
    columns = cells;
    return;
  }
  const row = (/** @type {string} */ column) => cells[columns.indexOf(column)] ?? "";
  const gauge = GAUGES[row("tide_gauge_name")];
  if (!gauge) return;
  const entry = gauges.get(gauge.key) ?? { name: gauge.name, lat: Number(Number(row("lat")).toFixed(4)), lng: Number(Number(row("lon")).toFixed(4)), constants: [] };
  gauges.set(gauge.key, entry);
  // Centimetres in the dataset; phases are Greenwich lags, some written below zero.
  const metres = Number((Number(row("amp")) / 100).toFixed(4));
  if (metres >= 0.001) entry.constants.push([row("con"), metres, Number(((Number(row("pha")) + 360) % 360).toFixed(2))]);
}
for await (const chunk of response.body) {
  const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) read(line.trim());
}
read(pending.trim());

/** @type {Record<string, unknown>} */
const file = {};
for (const { key } of Object.values(GAUGES)) {
  const gauge = gauges.get(key);
  if (!gauge || gauge.constants.length < 20) throw new Error(`${key}: ${gauge?.constants.length ?? 0} constants in the dataset`);
  gauge.constants.sort((a, b) => b[1] - a[1]);
  const predictor = createTidePredictor(gauge.constants.map(([name, amplitude, phase]) => ({ name, amplitude, phase })));
  let lowest = 0;
  for (let year = 2017; year <= 2036; year += 1) {
    for (const tide of predictor.getExtremesPrediction({ start: new Date(Date.UTC(year, 0, 1)), end: new Date(Date.UTC(year + 1, 0, 1)) })) {
      lowest = Math.min(lowest, tide.level);
    }
  }
  file[key] = { name: gauge.name, lat: gauge.lat, lng: gauge.lng, low: Number((-lowest).toFixed(3)), constants: gauge.constants };
  console.log(`${gauge.name}: ${gauge.constants.length} constants, mean sea level ${(-lowest).toFixed(3)} m above the lowest tide`);
}
writeFileSync(OUT, `{\n${Object.entries(file).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n")}\n}\n`);
