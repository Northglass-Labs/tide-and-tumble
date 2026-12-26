import { describe, expect, test } from "vitest";
import { moonPhase, moonTimes, sunTimes } from "@/lib/sun";
import { findStation } from "@/lib/stations";

const SYDNEY = "Australia/Sydney";
const hyams = findStation("au-hyams-beach-nsw")!;
const minutes = (clock: string | null) => {
  const [, h, m, half] = /^(\d+):(\d+) (AM|PM)$/.exec(clock ?? "")!;
  return (Number(h) % 12) * 60 + Number(m) + (half === "PM" ? 720 : 0);
};

describe("sun and moon at Jervis Bay, against the US Naval Observatory's times", () => {
  // aa.usno.navy.mil, "Rise/Set/Transit for one day" at 35.12°S 150.71°E, read 2026-12-26; summer's hour added.
  test.each([
    ["2026-12-27", { sunrise: "5:42 AM", sunset: "8:13 PM", rise: "10:57 PM", set: "8:58 AM" }],
    ["2027-06-21", { sunrise: "7:05 AM", sunset: "4:52 PM", rise: "6:43 PM", set: "8:43 AM" }],
  ])("%s", (date, expected) => {
    const midnight = Date.parse(`${date}T00:00:00Z`);
    const sun = sunTimes(hyams.lat, hyams.lng, new Date(midnight + 12 * 3_600_000), SYDNEY);
    const moon = moonTimes(hyams.lat, hyams.lng, midnight, SYDNEY);
    expect(Math.abs(minutes(sun.sunrise) - minutes(expected.sunrise))).toBeLessThanOrEqual(2);
    expect(Math.abs(minutes(sun.sunset) - minutes(expected.sunset))).toBeLessThanOrEqual(2);
    // The simplified moon is up to a quarter of an hour out, here as at the US beaches (compared on six dates).
    expect(Math.abs(minutes(moon.rise) - minutes(expected.rise))).toBeLessThanOrEqual(15);
    expect(Math.abs(minutes(moon.set) - minutes(expected.set))).toBeLessThanOrEqual(15);
  });

  test("the moon is drawn as it looks from the south: a waxing crescent is lit on the left", () => {
    const waxing = new Date("2027-01-11T12:00:00Z");
    expect(moonPhase(waxing, 36)).toMatchObject({ name: "Waxing Crescent", emoji: "🌒" });
    expect(moonPhase(waxing, -35)).toMatchObject({ name: "Waxing Crescent", emoji: "🌘" });
    const full = new Date("2026-12-24T01:00:00Z");
    expect(moonPhase(full, -35).emoji).toBe(moonPhase(full, 36).emoji);
  });
});
