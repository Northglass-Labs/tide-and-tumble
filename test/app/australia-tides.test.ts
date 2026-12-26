import { describe, expect, test } from "vitest";
import { predictExtrema } from "@/lib/australia-tides";
import { AU_BEACHES } from "@/lib/australia";
import { buildTideDay, stationNow, type Extremum } from "@/lib/tides";
import measured from "../fixtures/upstream/uhslc-port-kembla-2021-12.json";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const METRES = 0.3048;
const SYDNEY = "Australia/Sydney";
const beachAt = (gauge: string) => AU_BEACHES.find((beach) => beach.gauge === gauge)!;
const gauges = ["port-kembla", "jervis-bay", "ulladulla", "batemans-bay", "bermagui", "eden"];

describe("predictExtrema, against the sea level measured at Port Kembla in December 2021", () => {
  const start = Date.parse(measured.start);
  const hours = measured.millimetres.map((mm, i) => ({ at: start + i * HOUR, metres: mm / 1000 }));
  const extrema = predictExtrema(beachAt("port-kembla"), new Date(start + 2 * DAY), 2, 12);
  const wallClock = (at: number) => stationNow(new Date(at), SYDNEY);

  test("has a high or a low within half an hour of each one measured", () => {
    let compared = 0;
    for (const tide of extrema) {
      const near = hours.filter((hour) => Math.abs(wallClock(hour.at) - tide.time) <= 3 * HOUR);
      if (near.length < 6) continue;
      const sign = tide.type === "H" ? 1 : -1;
      const top = near.reduce((best, hour) => (sign * hour.metres > sign * best.metres ? hour : best));
      const at = near.indexOf(top);
      const [before, after] = [near[at - 1], near[at + 1]];
      if (!before || !after) continue;
      // Between the hourly readings: the top of the curve through the three highest.
      const bend = before.metres - 2 * top.metres + after.metres;
      const peak = wallClock(top.at) + (bend === 0 ? 0 : (0.5 * (before.metres - after.metres)) / bend) * HOUR;
      expect(Math.abs(peak - tide.time) / 60_000, new Date(tide.time).toISOString()).toBeLessThan(30);
      compared += 1;
    }
    expect(compared).toBeGreaterThan(40);
  });

  test("follows the measured level to within 10 cm, once the weather's share of the mean is taken out", () => {
    const pairs = hours.slice(DAY / HOUR, -DAY / HOUR).map((hour) => {
      const day = buildTideDay(extrema, wallClock(hour.at));
      return { measured: hour.metres, predicted: day.now.height * METRES };
    });
    const bias = pairs.reduce((sum, pair) => sum + pair.measured - pair.predicted, 0) / pairs.length;
    const rms = Math.sqrt(pairs.reduce((sum, pair) => sum + (pair.measured - pair.predicted - bias) ** 2, 0) / pairs.length);
    expect(rms).toBeLessThan(0.1);
  });
});

describe("predictExtrema", () => {
  const now = new Date("2026-12-26T08:00:00Z");

  test.each(gauges)("gives %s two highs and two lows a day, taking turns, for the page's whole month", (gauge) => {
    const extrema = predictExtrema(beachAt(gauge), now);
    for (const [i, tide] of extrema.slice(1).entries()) {
      const before = extrema[i]!;
      expect(tide.type).not.toBe(before.type);
      expect(tide.time - before.time).toBeGreaterThan(4 * HOUR);
      expect(tide.time - before.time).toBeLessThan(9 * HOUR);
      expect(tide.type === "H" ? tide.height > before.height : tide.height < before.height).toBe(true);
    }
    // From before yesterday's start to after the 30th day's end, as the API gives a US station.
    const today = Math.floor(stationNow(now, SYDNEY) / DAY) * DAY;
    expect(extrema[0]!.time).toBeLessThan(today - 12 * HOUR);
    expect(extrema.at(-1)!.time).toBeGreaterThan(today + 31 * DAY);
  });

  test.each(gauges)("measures %s's heights in feet above the lowest astronomical tide", (gauge) => {
    // The 2026 solstice spring tides: about as low as this coast's tide gets, and about 2 m at the top.
    const metres = predictExtrema(beachAt(gauge), now).map((tide) => tide.height * METRES);
    expect(Math.min(...metres)).toBeGreaterThan(-0.01);
    expect(Math.min(...metres)).toBeLessThan(0.15);
    expect(Math.max(...metres)).toBeGreaterThan(1.6);
    expect(Math.max(...metres)).toBeLessThan(2.1);
  });

  test("gives times on the beach's own clock, across the end of daylight saving", () => {
    // 2027-04-04 03:00 AEDT becomes 02:00 AEST: the tide's rhythm goes on, the clock steps back an hour.
    const extrema = predictExtrema(beachAt("jervis-bay"), new Date("2027-04-03T00:00:00Z"));
    const change = Date.UTC(2027, 3, 4, 3);
    const gaps = (list: Extremum[]) => list.slice(1).map((tide, i) => tide.time - list[i]!.time);
    const across = extrema.findIndex((tide) => tide.time > change);
    const around = gaps(extrema.slice(across - 1, across + 1))[0]!;
    const typical = gaps(extrema).sort((a, b) => a - b)[Math.floor(extrema.length / 2)]!;
    expect(typical - around).toBeGreaterThan(20 * 60_000);
  });

  test("puts the open coast's gauges within a quarter of an hour of each other, and Batemans Bay's later", () => {
    const highs = (gauge: string) => predictExtrema(beachAt(gauge), now).filter((tide) => tide.type === "H");
    const reference = highs("port-kembla");
    const lag = (gauge: string) =>
      highs(gauge).reduce((sum, tide) => sum + (tide.time - reference.reduce((a, b) => (Math.abs(b.time - tide.time) < Math.abs(a.time - tide.time) ? b : a)).time), 0) /
      highs(gauge).length / 60_000;
    for (const gauge of ["jervis-bay", "ulladulla", "bermagui", "eden"]) expect(Math.abs(lag(gauge)), gauge).toBeLessThan(15);
    expect(lag("batemans-bay")).toBeGreaterThan(10);
    expect(lag("batemans-bay")).toBeLessThan(35);
  });
});
