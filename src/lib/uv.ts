// What the page says of the UV index at an Australian beach, from the hour-by-hour forecast the API hands on
// (uv-australia.ts reads it). A US beach's is one word a day from the National Weather Service (safety.ts).

import { DAY_MS, fmtClock, stationNow } from "./tides";

const HOUR_MS = 3_600_000;

/** The UV index for each hour from `from` (UTC, ms), were the sky clear. */
export interface UvForecast {
  from: number;
  hourly: number[];
}

/** The World Health Organization's bands, by the whole number the index is given as. */
const BANDS: [least: number, level: string][] = [
  [11, "Extreme"],
  [8, "Very High"],
  [6, "High"],
  [3, "Moderate"],
  [0, "Low"],
];

export const uvLevel = (index: number): string => BANDS.find(([least]) => Math.round(index) >= least)?.[1] ?? "Low";

/** One day at the beach, on its own clock (tides.ts); `now` only when it is today. */
export interface UvDay {
  start: number;
  rise: number;
  set: number;
  now?: number;
}

/**
 * What to say of a day's UV index, and the highest band in what is said: the index now and any higher peak to come, or
 * the day's peak before sunrise and for another day. Null after sunset, and whenever the forecast does not cover what
 * would be said: the highest value of half a day is not the day's peak.
 */
export function uvOfDay(forecast: UvForecast, timeZone: string, day: UvDay): { text: string; level: string } | null {
  const { now } = day;
  if (now !== undefined && now >= day.set) return null;
  const hours = forecast.hourly.map((index, i) => ({ at: stationNow(new Date(forecast.from + i * HOUR_MS), timeZone), index }));
  const covers = (from: number, to: number) => hours.some((hour) => hour.at <= from) && hours.some((hour) => hour.at >= to);
  /** "12 (Extreme) about 1 PM": the highest from a time to the end of the day, or null when not all of it is known. */
  const peakFrom = (from: number) => {
    if (!covers(from, day.set)) return null;
    const { at, index } = hours.filter((hour) => hour.at >= from && hour.at < day.start + DAY_MS).reduce((best, hour) => (hour.index > best.index ? hour : best));
    return { index: Math.round(index), level: uvLevel(index), text: `${Math.round(index)} (${uvLevel(index)}) about ${fmtClock(at).replace(":00", "")}` };
  };

  if (now === undefined || now < day.rise) {
    const peak = peakFrom(day.rise);
    return peak && { text: `up to ${peak.text}`, level: peak.level };
  }

  const next = hours.findIndex((hour) => hour.at > now);
  const [before, after] = [hours[next - 1], hours[next]];
  if (!before || !after) return null;
  const index = before.index + ((after.index - before.index) * (now - before.at)) / (after.at - before.at);
  const peak = peakFrom(now);
  return peak && peak.index > Math.round(index)
    ? { text: `${Math.round(index)} now, ${peak.text}`, level: peak.level }
    : { text: `${Math.round(index)} now (${uvLevel(index)})`, level: uvLevel(index) };
}
