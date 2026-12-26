import { describe, expect, test } from "vitest";
import { AU_BEACHES } from "@/lib/australia";
import { gaugeDistance, placeName, tideSource } from "@/lib/places";
import { beachCopy, beachFaq, beachIntro, fetchBeachWeek } from "@/lib/seo";
import { BEACHES, nearbyBeaches } from "@/lib/slugs";

const beach = (slug: string) => BEACHES.find((candidate) => candidate.slug === slug)!;

/** Everything a beach's page says about it. */
async function pageText(slug: string) {
  const place = beach(slug);
  const week = await fetchBeachWeek(place, 30);
  const copy = beachCopy(place);
  return [
    ...Object.values(copy).filter((value) => typeof value === "string"),
    beachIntro(place, week),
    ...beachFaq(place, week).flatMap((item) => [item.q, item.a]),
  ].join("\n");
}

describe("an Australian beach's page", () => {
  test("says nothing of NOAA's tide stations, feet, MLLW or the National Weather Service", async () => {
    for (const slug of ["hyams-beach-nsw", "murrays-beach-jbt", "shelly-beach-gerroa-nsw", "bar-beach-merimbula-nsw"]) {
      const text = await pageText(slug);
      expect(text, slug).not.toMatch(/NOAA CO-OPS|NOAA station|NOAA predictions|MLLW|\bft\b|feet|National Weather Service|buoys/);
      expect(text, slug).toMatch(/lowest astronomical tide/);
      expect(text, slug).toMatch(/not (?:suitable )?for navigation/i);
    }
  });

  test("credits its tidal constants and gives their licence", () => {
    expect(beachCopy(beach("hyams-beach-nsw")).credit).toMatch(/TICON-4.+CC BY 4\.0/);
  });

  test("names its gauge and how far off it is, and the month's range in metres", async () => {
    const week = await fetchBeachWeek(beach("collingwood-beach-nsw"), 30);
    const intro = beachIntro(beach("collingwood-beach-nsw"), week);
    expect(intro).toContain("the Jervis Bay gauge, 8 km away");
    expect(intro).toMatch(/between about 0\.\d m and [12]\.\d m .+ over the next 30 days/);
    expect(week.days).toHaveLength(30);
    expect(week.days.every((day) => day.highs.length >= 1 && day.lows.length >= 1)).toBe(true);
  });

  test("bakes no time of day into the text, which is as old as the build", async () => {
    expect(await pageText("hyams-beach-nsw")).not.toMatch(/\d{1,2}:\d{2}/);
  });

  test("is titled by its name, with its town where the name does not say it", () => {
    expect(placeName(beach("hyams-beach-nsw"))).toBe("Hyams Beach, NSW");
    expect(placeName(beach("shelly-beach-gerroa-nsw"))).toBe("Shelly Beach, Gerroa NSW");
    expect(placeName(beach("murrays-beach-jbt"))).toBe("Murrays Beach, Jervis Bay Territory");
    expect(placeName(beach("corolla"))).toBe("Corolla, NC");
    const titles = AU_BEACHES.map((each) => beachCopy(BEACHES.find((candidate) => candidate.id === each.id)!).title);
    expect(new Set(titles).size).toBe(AU_BEACHES.length);
  });

  test("lists the beaches around it, never one across the Pacific", () => {
    const near = nearbyBeaches(beach("hyams-beach-nsw"));
    expect(near.map(({ beach: each }) => each.slug)).toContain("chinamans-beach-hyams-beach-nsw");
    expect(near.every(({ miles }) => miles < 10)).toBe(true);
  });
});

describe("a US beach's page", () => {
  test("keeps its words: NOAA's station, feet above MLLW, the National Weather Service", () => {
    const corolla = beach("corolla");
    const copy = beachCopy(corolla);
    expect(copy.title).toBe("Corolla, NC Tide Chart — Today's High & Low Tide Times");
    expect(copy.description).toContain("NOAA predictions for Duck Pier.");
    expect(copy.heights).toContain("Heights in feet above MLLW. Source: NOAA CO-OPS, station 8651370 (Duck Pier).");
    expect(copy.conditions).toContain("National Weather Service");
    expect(beachFaq(corolla, null).at(-1)!.a).toContain("Heights are in feet above MLLW");
  });
});

describe("tideSource", () => {
  test("says when the tide turns later than at the gauge, and leaves out a distance that is nothing", () => {
    expect(tideSource(beach("bar-beach-north-narooma-nsw"))).toMatch(/^North Narooma · tides from the Bermagui gauge, \d+ km away; just inside the inlet they turn a little later$/);
    expect(tideSource(beach("korners-park-beach-nsw"))).toBe("Batemans Bay · tides from the Batemans Bay gauge");
    expect(gaugeDistance(AU_BEACHES.find((each) => each.label === "Cape Howe Beach")!)).toBe("48 km");
    expect(tideSource(beach("corolla"))).toBe("Nearest ocean station (Duck Pier)");
  });
});
