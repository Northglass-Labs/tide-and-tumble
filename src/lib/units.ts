// How numbers are written for a beach. Everything is kept in US units, as NOAA gives it; an Australian beach's are
// turned into the metric ones on its signs and tide tables only here, where they are shown.

import { isAustralian } from "./australia";

export const METRES_PER_FOOT = 0.3048;
const KM_PER_MILE = 1.609344;

export type Units = "us" | "metric";

export const unitsFor = (station: { id: string }): Units => (isAustralian(station) ? "metric" : "us");

/** One decimal with a clean zero (never "-0.0"). */
function oneDecimal(n: number): string {
  const text = n.toFixed(1);
  return text === "-0.0" ? "0.0" : text;
}

/** A height, without its unit: "6.3" (feet) or "1.9" (metres). */
export const heightNumber = (feet: number, units: Units): string =>
  oneDecimal(units === "metric" ? feet * METRES_PER_FOOT : feet);

export const heightUnit = (units: Units): string => (units === "metric" ? "m" : "ft");

/** "6.3 ft" or "1.9 m". */
export const fmtHeight = (feet: number, units: Units): string => `${heightNumber(feet, units)} ${heightUnit(units)}`;

/** How fast the water is rising or falling: "+0.9 ft/hr" or "+27 cm/hr". */
export function fmtRate(feetPerHour: number, units: Units): string {
  const sign = feetPerHour > 0 ? "+" : "−";
  if (units === "metric") {
    const cm = Math.round(Math.abs(feetPerHour) * METRES_PER_FOOT * 100);
    return cm === 0 ? "±0 cm/hr" : `${sign}${cm} cm/hr`;
  }
  return Math.abs(feetPerHour) < 0.05 ? "±0.0 ft/hr" : `${sign}${Math.abs(feetPerHour).toFixed(1)} ft/hr`;
}

/** "72°F" or "22°C". */
export const fmtTemperature = (fahrenheit: number, units: Units): string =>
  units === "metric" ? `${Math.round(((fahrenheit - 32) * 5) / 9)}°C` : `${Math.round(fahrenheit)}°F`;

/** A wind speed and its unit, apart: the number is shown large and the unit under it. */
export const windSpeed = (mph: number, units: Units): { value: string; unit: string } =>
  units === "metric"
    ? { value: String(Math.round(mph * KM_PER_MILE)), unit: "km/h" }
    : { value: String(Math.round(mph)), unit: "mph" };

/** "4 mi" or "6 km". */
export const fmtDistance = (miles: number, units: Units): string =>
  units === "metric" ? `${Math.round(miles * KM_PER_MILE)} km` : `${Math.round(miles)} mi`;
