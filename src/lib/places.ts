// How a beach and the gauge its tides come from are named on the page.

import { findAustralianBeach, gaugeOf, type AustralianBeach } from "./australia";
import { distanceMiles, type ActiveStation } from "./stations";
import { fmtDistance } from "./units";

/**
 * "Corolla, NC"; "Hyams Beach, NSW"; "Shelly Beach, Gerroa NSW". Several Australian beaches share a name, so the town
 * is given wherever the name does not already say it.
 */
export function placeName(beach: ActiveStation & { state: string }): string {
  const town = findAustralianBeach(beach.id)?.town;
  if (!town || beach.label.startsWith(town)) return `${beach.label}, ${beach.state}`;
  return `${beach.label}, ${town}${town === "Jervis Bay Territory" ? "" : ` ${beach.state}`}`;
}

/** How far an Australian beach is from its gauge, or null when it is beside it. */
export function gaugeDistance(beach: AustralianBeach): string | null {
  const gauge = gaugeOf(beach);
  const miles = distanceMiles(beach.lat, beach.lng, gauge.lat, gauge.lng);
  return miles < 1 ? null : fmtDistance(miles, "metric");
}

/** How much later the tide turns at an Australian beach than at its gauge, or null when it is minutes at most. */
export function turnsLater(beach: AustralianBeach): string | null {
  if (beach.exposure === "inlet") return "inside the entrance the tide turns later";
  if (beach.bay === "Batemans Bay" && beach.gauge !== "batemans-bay") return "inside the bay the tide can turn up to 20 minutes later";
  return null;
}

/** The line under a beach's name: the gauge its tides are for, and what is particular about the place. */
export function tideSource(station: ActiveStation): string {
  // From the list, never from what was handed in: a beach saved by an earlier visit has no gauge.
  const beach = findAustralianBeach(station.id);
  if (beach) {
    const away = gaugeDistance(beach);
    const later = turnsLater(beach);
    return `${beach.town} · tides from the ${beach.stationName} gauge${away ? `, ${away} away` : ""}${later ? `; ${later}` : ""}`;
  }
  // Notes usually name the station already — don't say it twice.
  if (station.note?.includes(station.stationName)) return station.note;
  return `${station.stationName}${station.note ? ` · ${station.note}` : ""}`;
}
