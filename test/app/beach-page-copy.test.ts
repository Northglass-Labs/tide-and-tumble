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

  test("credits its tidal constants, gives their licence, and names whose measurements they come from", async () => {
    expect(beachCopy(beach("hyams-beach-nsw")).credit).toMatch(/TICON-4.+CC BY 4\.0/);
    expect(await pageText("hyams-beach-nsw")).toMatch(/Bureau of Meteorology's sea level records/);
  });

  test("names its gauge and how far off it is, and the month's range in metres", async () => {
    const week = await fetchBeachWeek(beach("collingwood-beach-nsw"), 30);
    const intro = beachIntro(beach("collingwood-beach-nsw"), week);
    expect(intro).toContain("the Jervis Bay gauge, 8 km away");
    expect(intro).toMatch(/between about 0\.\d m and [12]\.\d m .+ over the next 30 days/);
    expect(week.days).toHaveLength(30);
    expect(week.days.every((day) => day.highs.length >= 1 && day.lows.length >= 1)).toBe(true);
  });

  test("says how far the gauge's time can be from the beach's own, and claims it is close only where it is", () => {
    const intro = (slug: string) => beachIntro(beach(slug), null);
    expect(intro("hyams-beach-nsw")).toContain("the Jervis Bay gauge: the tide turns within about ten minutes of the same time all along the open coast here.");
    expect(intro("corrigans-beach-nsw")).toMatch(/at the head of the bay\. The tide turns there about 20 minutes later than on the open coast, and at this beach somewhere between the two\./);
    expect(intro("long-beach-nsw")).toMatch(/inside the bay the tide can turn up to 20 minutes later/);
    expect(intro("bar-beach-merimbula-nsw")).toMatch(/inside the entrance the tide turns later/);
    for (const each of AU_BEACHES) {
      if (each.exposure !== "inlet" && each.bay !== "Batemans Bay") continue;
      expect(beachIntro(BEACHES.find((candidate) => candidate.id === each.id)!, null), each.label).not.toMatch(/ten minutes/);
    }
  });

  test("sends nobody to the rock pools without a word about the swell, and to no swim at all", async () => {
    for (const slug of ["hyams-beach-nsw", "bar-beach-merimbula-nsw", "bingie-bingie-point-beach-nsw"]) {
      const text = await pageText(slug);
      expect(text).toMatch(/rock pools.+Stay off rock platforms when there is any swell: waves wash over them at low tide too\./);
      expect(text).not.toMatch(/time a swim/);
    }
    expect(await pageText("bar-beach-merimbula-nsw")).toMatch(/runs fast, above all on its way out to sea/);
    // Said on every page: Windang Beach is on the ocean, beside the mouth of Lake Illawarra.
    expect(await pageText("windang-beach-nsw")).toMatch(/keep out of river and lake entrances, above all as the tide goes out/);
  });

  test("says whose UV index it shows, that it is for a clear sky, and from when to cover up", async () => {
    expect(beachCopy(beach("hyams-beach-nsw")).conditions).toMatch(/The UV index is MET Norway's forecast for a clear sky; cloud usually lowers it, often by less than it seems\. Sun protection is advised from 3 up\./);
  });

  test("says that other tables measure heights from another level", async () => {
    expect(await pageText("horseshoe-bay-beach-nsw")).toMatch(/up to about 20 cm higher or lower/);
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
    expect(tideSource(beach("bar-beach-north-narooma-nsw"))).toMatch(/^North Narooma · tides from the Bermagui gauge, \d+ km away; inside the entrance the tide turns later$/);
    expect(tideSource(beach("long-beach-nsw"))).toMatch(/^Long Beach · tides from the Ulladulla gauge, \d+ km away; inside the bay the tide can turn up to 20 minutes later$/);
    expect(tideSource(beach("korners-park-beach-nsw"))).toBe("Batemans Bay · tides from the Batemans Bay gauge");
    expect(gaugeDistance(AU_BEACHES.find((each) => each.label === "Cape Howe Beach")!)).toBe("48 km");
    expect(tideSource(beach("corolla"))).toBe("Nearest ocean station (Duck Pier)");
  });

  test("answers for a beach it does not know, and for one saved without its gauge", () => {
    const saved = { label: "Hyams Beach", stationName: "Jervis Bay", lat: -35.1023, lng: 150.6908 };
    expect(tideSource({ id: "au-zzz", ...saved })).toBe("Jervis Bay");
    expect(tideSource({ id: "au-hyams-beach-nsw", ...saved })).toBe(tideSource(beach("hyams-beach-nsw")));
  });
});
