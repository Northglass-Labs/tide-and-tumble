import { describe, expect, test } from "vitest";
import sample from "../fixtures/upstream/met-norway-jervis-bay.json";
import { uvLevel, uvOfDay, type UvForecast } from "@/lib/uv";

const HOUR = 3_600_000;
const SYDNEY = "Australia/Sydney";

/** The sample as the API hands it on: 66 hours from 6 pm on Saturday 26 December in Sydney. */
const forecast: UvForecast = {
  from: Date.parse(sample.properties.timeseries[0]!.time),
  hourly: sample.properties.timeseries.map((step) => (step.data.instant.details as Record<string, number>).ultraviolet_index_clear_sky!).filter((index) => index !== undefined),
};

/** A clock time on a day in December 2026, as the app keeps it: the wall clock written as if it were UTC. */
const at = (day: number, clock: string) => Date.parse(`2026-12-${day}T${clock}:00Z`);
const day = (date: number, now?: string) => ({ start: at(date, "00:00"), rise: at(date, "05:42"), set: at(date, "20:13"), now: now ? at(date, now) : undefined });
const says = (date: number, now?: string) => uvOfDay(forecast, SYDNEY, day(date, now));

describe("uvLevel", () => {
  test.each([
    [0, "Low"], [2.4, "Low"], [2.5, "Moderate"], [5.4, "Moderate"], [5.5, "High"], [7.4, "High"], [7.5, "Very High"], [10.4, "Very High"], [10.5, "Extreme"], [16, "Extreme"],
  ])("%d is %s, by the whole number it is given as", (index, level) => {
    expect(uvLevel(index)).toBe(level);
  });
});

describe("uvOfDay", () => {
  test("says today's index now, and the peak still to come", () => {
    // The band is the peak's, which colours the dot: a green one at seven in the morning would say the wrong thing.
    expect(says(27, "07:00")).toEqual({ text: "1 now, 12 (Extreme) about 1 PM", level: "Extreme" });
    expect(says(27, "09:00")).toEqual({ text: "4 now, 12 (Extreme) about 1 PM", level: "Extreme" });
    // Between two hours, the value between them: 9.4 at 11 am and 11.4 at noon.
    expect(says(27, "11:30")).toEqual({ text: "10 now, 12 (Extreme) about 1 PM", level: "Extreme" });
  });

  test("says only the index now once it is as high as it gets, and after", () => {
    expect(says(27, "12:40")).toEqual({ text: "12 now (Extreme)", level: "Extreme" });
    expect(says(27, "16:00")).toEqual({ text: "6 now (High)", level: "High" });
    expect(says(27, "20:00")).toEqual({ text: "0 now (Low)", level: "Low" });
  });

  test("before sunrise gives the day's peak, and after sunset nothing", () => {
    expect(says(27, "04:30")).toEqual({ text: "up to 12 (Extreme) about 1 PM", level: "Extreme" });
    expect(says(27, "20:12")).toEqual({ text: "0 now (Low)", level: "Low" });
    expect(says(27, "20:13")).toBeNull();
    expect(says(27, "20:30")).toBeNull();
    expect(says(26, "20:32")).toBeNull();
  });

  test("gives another day its peak, as long as the forecast covers its daylight hour by hour", () => {
    expect(says(28)).toEqual({ text: "up to 13 (Extreme) about 1 PM", level: "Extreme" });
    // The sample ends at 11 am on the 29th, before the day's peak.
    expect(says(29)).toBeNull();
    expect(says(30)).toBeNull();
  });

  test("claims no peak when the forecast ends before the sun goes down", () => {
    const short = { from: forecast.from, hourly: forecast.hourly.slice(0, 18) }; // Up to 11 am on the 27th.
    expect(uvOfDay(short, SYDNEY, day(27, "09:00"))).toEqual({ text: "4 now (Moderate)", level: "Moderate" });
    expect(uvOfDay(short, SYDNEY, day(27, "04:00"))).toBeNull();
  });

  test("on a day whose peak was before the forecast began, never calls what is left the day's peak", () => {
    // Read at 6 pm: the day's own peak is not in it.
    expect(says(26, "18:00")).toEqual({ text: "1 now (Low)", level: "Low" });
    expect(uvOfDay(forecast, SYDNEY, { ...day(26), now: at(26, "04:00") })).toBeNull();
  });

  test("says nothing of now when the forecast is all in the past or all to come", () => {
    const old = { from: forecast.from - 100 * 24 * HOUR, hourly: forecast.hourly };
    expect(uvOfDay(old, SYDNEY, day(27, "12:00"))).toBeNull();
    expect(uvOfDay({ from: forecast.from, hourly: [] }, SYDNEY, day(27, "12:00"))).toBeNull();
    // Begins at 2 pm on the 27th: nothing is known at noon.
    expect(uvOfDay({ from: at(27, "03:00"), hourly: [10.9, 8.7] }, SYDNEY, day(27, "12:00"))).toBeNull();
  });

  test("keeps to the beach's clock on the day the clocks go back", () => {
    // 4 April 2027: 2 am comes twice, so 1 pm in Sydney is 03:00Z, not 02:00Z.
    const from = Date.parse("2027-04-03T12:00:00Z");
    const hourly = Array.from({ length: 30 }, (_, i) => (from + i * HOUR === Date.parse("2027-04-04T02:00:00Z") ? 7 : 0));
    const start = Date.parse("2027-04-04T00:00:00Z");
    expect(uvOfDay({ from, hourly }, SYDNEY, { start, rise: start + 6 * HOUR, set: start + 18 * HOUR })).toEqual({ text: "up to 7 (High) about 12 PM", level: "High" });
  });
});
