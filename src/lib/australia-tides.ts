// Tide predictions for the Australian beaches, worked out from a gauge's tidal constants (australia-tides.json, rebuilt
// by scripts/australia-tides.mjs, which says where they come from). No request is made: the page loads this module on
// demand, so a beach's tides also work without a connection once it has been opened.
//
// Only the highs and lows are taken from the prediction, in the form NOAA's come in (tides.ts), so everything after
// this point treats both the same way.

import { createTidePredictor } from "@neaps/tide-predictor";
import gauges from "./australia-tides.json";
import type { AustralianBeach } from "./australia";
import { DAY_MS, stationNow, type Extremum } from "./tides";
import { stationTimeZone } from "./time-zones";
import { METRES_PER_FOOT } from "./units";

interface Gauge {
  /** Mean sea level above the lowest astronomical tide, in metres. */
  low: number;
  constants: [name: string, metres: number, degrees: number][];
}

/**
 * The highs and lows from `backDays` before `now` to `fwdDays` after it, with a day to spare on each side, on the
 * beach's own clock. Heights are in feet, as everywhere in the app, above the lowest astronomical tide.
 */
export function predictExtrema(
  beach: Pick<AustralianBeach, "gauge" | "lat" | "lng">,
  now: Date = new Date(),
  backDays = 1,
  fwdDays = 31,
): Extremum[] {
  const gauge = (gauges as unknown as Record<string, Gauge>)[beach.gauge];
  if (!gauge) throw new Error(`no tidal constants for the gauge ${beach.gauge}`);
  const timeZone = stationTimeZone(beach);
  return createTidePredictor(
    gauge.constants.map(([name, amplitude, phase]) => ({ name, amplitude, phase })),
    { offset: gauge.low },
  )
    .getExtremesPrediction({
      start: new Date(now.getTime() - (backDays + 1) * DAY_MS),
      end: new Date(now.getTime() + (fwdDays + 1) * DAY_MS),
    })
    .map((tide) => ({
      time: stationNow(tide.time, timeZone),
      height: tide.level / METRES_PER_FOOT,
      type: tide.high ? "H" : "L",
    }));
}
