// Builders for the SEO beach pages: the tide table model, the location-specific
// intro paragraph, and data-driven FAQ copy. They run when the static pages are
// built; `buildBeachWeek` also runs in the browser, which rebuilds the table for
// today from the predictions the live chart loads (BeachTideTable).

import {
  fetchExtrema,
  buildTideDay,
  stationNow,
  startOfDay,
  fmtDayLabel,
  DAY_MS,
  type Extremum,
  type TideNow,
} from "./tides";
import { sunTimes, moonPhase, moonTimes } from "./sun";
import type { Beach } from "./slugs";
import { stationTimeZone } from "./time-zones";
import type { Exposure } from "./stations";
import { noaaId } from "./stations";
import { findAustralianBeach, type AustralianBeach } from "./australia";
import { gaugeDistance, placeName, turnsLater } from "./places";
import { fmtHeight } from "./units";

export interface BeachDay {
  dayStartMs: number;
  /** e.g. "Wed, Jul 9" */
  label: string;
  highs: Extremum[];
  lows: Extremum[];
  sunrise: string | null;
  sunset: string | null;
  moonrise: string | null;
  moonset: string | null;
  moonEmoji: string;
  moonName: string;
}

export interface BeachWeek {
  days: BeachDay[];
  now: TideNow;
  /** ms the model was computed for (station wall clock) */
  computedFor: number;
  /** min/max across the whole week, ft (MLLW; an Australian beach's above the lowest astronomical tide) */
  weekMin: number;
  weekMax: number;
}

/** Build-time NOAA calls get three tries: one failed call would leave a page without its table for a day. */
const BUILD_ATTEMPTS = 3;
const BUILD_RETRY_MS = 2_000;

/**
 * Fetch NOAA extrema and shape them into a server-renderable table model.
 * Throws on NOAA failure after three tries — caller decides the fallback rendering.
 * An Australian beach's are worked out here, with nothing to ask and nothing to fail.
 */
export async function fetchBeachWeek(beach: Beach, days = 7): Promise<BeachWeek> {
  const australian = findAustralianBeach(beach.id);
  if (australian) {
    // Loaded only here, so that the browser, which uses the rest of this module, gets the predictor only when it predicts.
    const { predictExtrema } = await import("./australia-tides");
    const now = new Date();
    return buildBeachWeek(predictExtrema(australian, now, 1, days + 1), beach, stationNow(now, stationTimeZone(beach)), days);
  }
  let failure: unknown;
  for (let attempt = 1; attempt <= BUILD_ATTEMPTS; attempt += 1) {
    try {
      const extrema = await fetchExtrema(noaaId(beach), new Date(), 1, days + 1, undefined, stationTimeZone(beach));
      return buildBeachWeek(extrema, beach, stationNow(new Date(), stationTimeZone(beach)), days);
    } catch (error) {
      failure = error;
      if (attempt < BUILD_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, BUILD_RETRY_MS * attempt));
      }
    }
  }
  throw failure;
}

/** Shape NOAA extrema into the table model for `days` days from the station's day containing `nowMs`. */
export function buildBeachWeek(
  extrema: Extremum[],
  beach: Pick<Beach, "lat" | "lng"> & { state?: string },
  nowMs: number,
  days = 7,
): BeachWeek {
  const todayStart = startOfDay(nowMs);

  const out: BeachDay[] = [];
  let weekMin = Infinity;
  let weekMax = -Infinity;

  for (let i = 0; i < days; i++) {
    const dayStart = todayStart + i * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    const inDay = extrema.filter((e) => e.time >= dayStart && e.time < dayEnd);
    for (const e of inDay) {
      if (e.height < weekMin) weekMin = e.height;
      if (e.height > weekMax) weekMax = e.height;
    }
    const noon = new Date(dayStart + 12 * 3_600_000);
    const sun = sunTimes(beach.lat, beach.lng, noon, stationTimeZone(beach));
    const moonRS = moonTimes(beach.lat, beach.lng, dayStart, stationTimeZone(beach));
    const moon = moonPhase(noon, beach.lat);
    out.push({
      dayStartMs: dayStart,
      label: fmtDayLabel(dayStart + 12 * 3_600_000),
      highs: inDay.filter((e) => e.type === "H"),
      lows: inDay.filter((e) => e.type === "L"),
      sunrise: sun.sunrise,
      sunset: sun.sunset,
      moonrise: moonRS.rise ?? (moonRS.alwaysUp ? "up all day" : null),
      moonset: moonRS.set ?? (moonRS.alwaysDown ? "down all day" : null),
      moonEmoji: moon.emoji,
      moonName: moon.name,
    });
  }
  if (!Number.isFinite(weekMin)) weekMin = 0;
  if (!Number.isFinite(weekMax)) weekMax = 0;

  const model = buildTideDay(extrema, nowMs);
  return { days: out, now: model.now, computedFor: nowMs, weekMin, weekMax };
}

const EXPOSURE_COPY: Record<Exposure, string> = {
  ocean:
    "an open-ocean beach, so the tide here is the surf-side tide — the one that matters for swimming, surfing, shelling, and how much dry sand you get",
  inlet:
    "an inlet station, where tides run strong and boaters and anglers time their day around the current as much as the height",
  sound:
    "on the sound side, where tides are gentler and wind-driven — expect smaller ranges than the ocean beaches across the island",
  bay: "a river/bay station, where the tide arrives later and gentler than on the open coast",
};

const AU_EXPOSURE_COPY: Record<Exposure, string> = {
  ocean: "is an open-ocean beach, so the tide decides how much sand there is to walk on and how the waves break",
  bay: "is on a bay, sheltered from most of the ocean's swell but with the same rise and fall as the open coast",
  inlet: "is just inside a river or lake entrance, where the tide runs fast, above all on its way out to sea",
  sound: "is on sheltered water",
};

/** Where an Australian beach's heights are measured from. */
const LAT = "the lowest astronomical tide";

/** "the Jervis Bay gauge, 8 km away" */
function gaugeName(beach: AustralianBeach): string {
  const away = gaugeDistance(beach);
  return `the ${beach.stationName} gauge${away ? `, ${away} away` : ""}`;
}

/** How close the gauge's times are to the beach's own: said for each kind of place, since it is not the same for all. */
function timing(beach: AustralianBeach): string {
  const later = turnsLater(beach);
  if (later) return `; ${later}`;
  return beach.gauge === "batemans-bay"
    ? ", at the head of the bay. The tide turns there about 20 minutes later than on the open coast, and at this beach somewhere between the two"
    : ": the tide turns within about ten minutes of the same time all along the open coast here";
}

/** Said wherever the page speaks of rock pools: people are swept off rock platforms in a swell, whatever the tide. */
const ROCKS = "Stay off rock platforms when there is any swell: waves wash over them at low tide too.";

/** What a beach's page says about it besides its tides: each depends on where its numbers come from. */
export interface BeachCopy {
  title: string;
  description: string;
  heading: string;
  /** Under the table: what its heights are measured from, and whose they are. */
  heights: string;
  /** Where the live conditions come from. */
  conditions: string;
  credit: string;
}

export function beachCopy(beach: Beach): BeachCopy {
  const place = placeName(beach);
  const australian = findAustralianBeach(beach.id);
  if (australian) {
    return {
      title: `${place} Tide Times — Today's High & Low Tides`,
      description: `Live tide chart for ${place}: today's high and low tide times with heights in metres, a 30-day tide forecast table, sunrise and sunset, moon phase, the UV index, and the surf, wind and water temperature offshore. Predicted for the ${beach.stationName} tide gauge.`,
      heading: `Tides Today & Tomorrow at ${place}`,
      heights: `Times are local (${beach.label}). Heights in metres above ${LAT}. Predicted for ${gaugeName(australian)}, from the TICON-4 tidal constants. Not an official tide table.`,
      conditions: `Surf, wind and water temperature in the chart above are NOAA's figures for the open sea off this stretch of coast: its wave and weather models for this hour, and the newest satellite reading of the water. Inside a bay the surf is smaller. The UV index is MET Norway's forecast for a clear sky; cloud usually lowers it, often by less than it seems. Sun protection is advised from 3 up. This app has no beach warnings for Australia. Check BeachSafe for patrol times and the Bureau of Meteorology for surf warnings before you swim, and keep out of river and lake entrances, above all as the tide goes out.`,
      credit: "Tides predicted from TICON-4 tidal constants (CC BY 4.0)",
    };
  }
  return {
    title: `${place} Tide Chart — Today's High & Low Tide Times`,
    description: `Live tide chart for ${place}: today's high and low tide times with heights, a 30-day tide forecast table, sunrise/sunset, moon phase, and surf conditions. NOAA predictions for ${beach.stationName}.`,
    heading: `Tides Today & Tomorrow in ${place}`,
    heights: `Times are local (${beach.label}). Heights in feet above MLLW. Source: NOAA CO-OPS, station ${noaaId(beach)} (${beach.stationName}).`,
    conditions: `Water temperature, wind and surf in the chart above come from the nearest NOAA NDBC buoys and NOAA's gauge at ${beach.stationName}. The day's rip current risk and UV index come from the National Weather Service, checked each time the page loads.`,
    credit: "Tide predictions courtesy of NOAA CO-OPS",
  };
}

/** ~120-word location-specific intro assembled from real station facts. */
export function beachIntro(beach: Beach, week: BeachWeek | null): string {
  const australian = findAustralianBeach(beach.id);
  if (australian) {
    const range = week
      ? ` Tides here swing between about ${fmtHeight(week.weekMin, "metric")} and ${fmtHeight(week.weekMax, "metric")} above ${LAT} over the next ${week.days.length} days.`
      : "";
    return (
      `${placeName(beach)} ${AU_EXPOSURE_COPY[beach.exposure]}. ` +
      `Its tide times are predicted for ${gaugeName(australian)}${timing(australian)}.${range} ` +
      `The chart above is live, and the 30-day tide forecast below lists every high and low with heights, ` +
      `plus sunrise, sunset, and the moon, to help you time a surf or a low-tide walk.`
    );
  }
  const range =
    week && week.weekMax > week.weekMin
      ? ` Tides here swing between about ${fmtHeight(week.weekMin, "us")} and ${fmtHeight(week.weekMax, "us")} (MLLW) over the next ${week.days.length} days.`
      : "";
  const tableSpan =
    week && week.days.length > 7 ? `${week.days.length}-day tide forecast` : "seven days of highs and lows";
  const src =
    beach.type === "R"
      ? "a harmonic NOAA reference station, so predictions come straight from its own published constituents"
      : "a NOAA subordinate station, so highs and lows are offset from a nearby reference gauge";
  return (
    `${beach.label}, ${beach.state} sits in the ${beach.region} region. ` +
    `Its tide predictions come from the ${beach.stationName} station (NOAA ${noaaId(beach)}), ${src}. ` +
    `This spot is ${EXPOSURE_COPY[beach.exposure]}.${range} ` +
    `The chart above is live, and the ${tableSpan} below lists every high and low with heights, ` +
    `plus sunrise, sunset, and the moon — everything you need to time a beach day, a surf session, or a low-tide walk.`
  );
}

export interface FaqItem {
  q: string;
  a: string;
}

/**
 * Data-driven FAQ copy (rendered as plain content — no FAQPage schema on
 * purpose). It is baked into the static page, which is up to a day old, so it
 * states nothing as today's: no times and no moon phase. The question people
 * ask about today is answered by pointing at the table, which the browser
 * rebuilds for today (BeachTideTable).
 */
export function beachFaq(beach: Beach, week: BeachWeek | null): FaqItem[] {
  const australian = findAustralianBeach(beach.id);
  if (australian) return australianFaq(australian, placeName(beach), week);
  const faqs: FaqItem[] = [];

  faqs.push({
    q: `What time are high and low tide in ${beach.label} today?`,
    a: `The tide table on this page lists today's high and low tides in ${beach.label}, ${beach.state}, with their heights, from NOAA predictions for ${beach.stationName}. Your browser builds it for today's date when the page opens. Low tide is the best window for shelling, tide pools, and wide-beach walks.`,
  });
  faqs.push({
    q: `Is the tide coming in or going out in ${beach.label} right now?`,
    a: `The live chart at the top of this page shows the current direction — chevrons flow shoreward when the tide is coming in and seaward when it's going out, with the live rate in ft/hr. Tides here reverse roughly every six hours.`,
  });
  if (week && week.weekMax > week.weekMin) {
    faqs.push({
      q: `How big are the tides in ${beach.label}?`,
      a: `Over a month of NOAA predictions, ${beach.label} ranges from about ${fmtHeight(week.weekMin, "us")} at the lowest lows to ${fmtHeight(week.weekMax, "us")} at the highest highs (MLLW datum). Tides run largest near full and new moons (spring tides) and smallest near the quarters (neap tides).`,
    });
  }
  faqs.push({
    q: `Where does this tide data come from?`,
    a: `Predictions are published by NOAA CO-OPS for the ${beach.stationName} station (ID ${noaaId(beach)}), refreshed continuously. Heights are in feet above MLLW (mean lower low water). Predictions are not suitable for navigation.`,
  });
  return faqs;
}

function australianFaq(beach: AustralianBeach, place: string, week: BeachWeek | null): FaqItem[] {
  return [
    {
      q: `What time are high and low tide at ${beach.label} today?`,
      a: `The tide table on this page lists today's high and low tides at ${place}, with their heights in metres, predicted for ${gaugeName(beach)}. Your browser builds it for today's date when the page opens. Low tide is the best window for shelling, rock pools, and wide-beach walks. ${ROCKS}`,
    },
    {
      q: `Is the tide coming in or going out at ${beach.label} right now?`,
      a: `The live chart at the top of this page shows the current direction — chevrons flow shoreward when the tide is coming in and seaward when it's going out, with the live rate in cm/hr. Tides here turn roughly every six hours.`,
    },
    ...(week
      ? [
          {
            q: `How big are the tides at ${beach.label}?`,
            a: `Over the coming month ${beach.label} ranges from about ${fmtHeight(week.weekMin, "metric")} at the lowest lows to ${fmtHeight(week.weekMax, "metric")} at the highest highs, measured from ${LAT}. Tides run largest near full and new moons (spring tides) and smallest near the quarters (neap tides).`,
          },
        ]
      : []),
    {
      q: `Where does this tide data come from?`,
      a: `The tides are worked out from the tidal constants of the ${beach.stationName} gauge in the TICON-4 dataset (CC BY 4.0), which come from years of the Bureau of Meteorology's sea level records. Heights are in metres above ${LAT}. Other tide tables measure from levels of their own, so theirs can be up to about 20 cm higher or lower, and wind and weather can move the real water by 10 cm or more. This is not an official tide table, and the predictions are not suitable for navigation.`,
    },
  ];
}
