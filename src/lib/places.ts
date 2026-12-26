// How a beach and the gauge its tides come from are named on the page.

import { gaugeOf, isAustralian, type AustralianBeach } from "./australia";
import { distanceMiles, type ActiveStation } from "./stations";
import { fmtDistance } from "./units";

/** The beach as one of the Australian ones, or null for a NOAA station. */
const asAustralian = (station: ActiveStation) => (isAustralian(station) ? (station as AustralianBeach) : null);

/**
 * "Corolla, NC"; "Hyams Beach, NSW"; "Shelly Beach, Gerroa NSW". Several Australian beaches share a name, so the town
 * is given wherever the name does not already say it.
 */
export function placeName(beach: ActiveStation & { state: string }): string {
  const town = asAustralian(beach)?.town;
  if (!town || beach.label.startsWith(town)) return `${beach.label}, ${beach.state}`;
  return `${beach.label}, ${town}${town === "Jervis Bay Territory" ? "" : ` ${beach.state}`}`;
}

/** How far an Australian beach is from its gauge, or null when it is beside it. */
export function gaugeDistance(beach: AustralianBeach): string | null {
  const gauge = gaugeOf(beach);
  const miles = distanceMiles(beach.lat, beach.lng, gauge.lat, gauge.lng);
  return miles < 1 ? null : fmtDistance(miles, "metric");
}

/** The line under a beach's name: the gauge its tides are for, and what is particular about the place. */
export function tideSource(station: ActiveStation): string {
  const beach = asAustralian(station);
  if (beach) {
    const away = gaugeDistance(beach);
    const later = beach.exposure === "inlet" ? "; just inside the inlet they turn a little later" : "";
    return `${beach.town} · tides from the ${beach.stationName} gauge${away ? `, ${away} away` : ""}${later}`;
  }
  // Notes usually name the station already — don't say it twice.
  if (station.note?.includes(station.stationName)) return station.note;
  return `${station.stationName}${station.note ? ` · ${station.note}` : ""}`;
}
