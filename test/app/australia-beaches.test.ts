import { describe, expect, test } from "vitest";
import { AU_BEACHES, isAustralian } from "@/lib/australia";
import { BEACHES, REGIONS, beachesInRegion, regionOf } from "@/lib/slugs";
import { findStation, STATIONS } from "@/lib/stations";
import { stationTimeZone } from "@/lib/time-zones";
import gauges from "@/lib/australia-tides.json";

const named = (label: string, town?: string) =>
  AU_BEACHES.filter((beach) => beach.label === label && (town === undefined || beach.town === town));

describe("the beaches of the NSW South Coast (src/lib/australia-beaches.json)", () => {
  test("cover the coast from the Royal National Park to Cape Howe, north to south", () => {
    expect(AU_BEACHES.length).toBeGreaterThan(400);
    expect(AU_BEACHES[0]!.label).toBe("Marley Beach");
    expect(AU_BEACHES.at(-1)!.label).toBe("Cape Howe Beach");
    // No stretch of coast without a beach: the longest real gap, under 7 km, is the cliffs north of Eden.
    for (const [i, beach] of AU_BEACHES.slice(1).entries()) {
      expect(AU_BEACHES[i]!.lat - beach.lat, beach.label).toBeGreaterThanOrEqual(0);
      expect(AU_BEACHES[i]!.lat - beach.lat, beach.label).toBeLessThan(0.07);
    }
  });

  test.each([
    ["Stanwell Park Beach", "Stanwell Park"],
    ["Wollongong City Beach", "Wollongong"],
    ["Kiama Surf Beach", "Kiama"],
    ["Seven Mile Beach", "Shoalhaven Heads"],
    ["Culburra Beach", "Culburra Beach"],
    ["Callala Beach", "Callala Beach"],
    ["Huskisson Beach", "Huskisson"],
    ["Collingwood Beach", "Vincentia"],
    ["Hyams Beach", "Hyams Beach"],
    ["Green Patch", "Jervis Bay Territory"],
    ["Murrays Beach", "Jervis Bay Territory"],
    ["Mollymook Beach", "Mollymook Beach"],
    ["Pebbly Beach", "Pebbly Beach"],
    ["Malua Bay Beach", "Malua Bay"],
    ["Broulee Beach", "Broulee"],
    ["Narooma Surf Beach", "Narooma"],
    ["Horseshoe Bay Beach", "Bermagui"],
    ["Tathra Beach", "Tathra"],
    ["Merimbula Beach", "Merimbula"],
    ["Aslings Beach", "Eden"],
  ])("include %s, in %s", (label, town) => {
    expect(named(label, town)).toHaveLength(1);
  });

  test("each have an address of their own, a town, a postcode, a gauge and a place on this coast", () => {
    const slugs = new Set(BEACHES.map((beach) => beach.slug));
    expect(slugs.size).toBe(BEACHES.length);
    for (const beach of AU_BEACHES) {
      expect(beach.id, beach.label).toMatch(/^au-[a-z0-9]+(?:-[a-z0-9]+)*-(?:nsw|jbt)$/);
      expect(beach.town.length, beach.label).toBeGreaterThan(2);
      expect(beach.postcode, beach.label).toMatch(/^2[25]\d\d$/);
      expect(Object.keys(gauges), beach.label).toContain(beach.gauge);
      expect(beach.lat).toBeGreaterThan(-37.51);
      expect(beach.lat).toBeLessThan(-34.1);
      expect(beach.lng).toBeGreaterThan(149.7);
      expect(beach.lng).toBeLessThan(151.2);
    }
  });

  test("two with one name are told apart by their towns", () => {
    const seen = new Set<string>();
    for (const beach of AU_BEACHES) {
      const name = `${beach.label}, ${beach.town}`;
      expect(seen.has(name), name).toBe(false);
      seen.add(name);
    }
    expect(named("Shelly Beach").map((beach) => beach.town)).toEqual(["Gerroa", "Kioloa", "Moruya Heads", "Eden"]);
  });

  test("carry readable names: no capitals, misspellings or map-maker's codes left over", () => {
    for (const { label } of AU_BEACHES) {
      expect(label).toMatch(/^[A-Z][A-Za-z0-9' ]+$/);
      expect(label).not.toMatch(/Beacj|Brema|Morua |Bingle|Endrom|Brierlu|\(S\d\)|\/|And /);
      if (label !== "MM Beach") expect(label).not.toMatch(/[A-Z]{2}/);
    }
  });

  test("know the bay they are on", () => {
    const bays = Map.groupBy(AU_BEACHES, (beach) => beach.bay);
    expect([...bays.keys()].filter(Boolean).sort()).toEqual(["Batemans Bay", "Jervis Bay", "Twofold Bay"]);
    expect(named("Hyams Beach")[0]!.bay).toBe("Jervis Bay");
    expect(named("Culburra Beach")[0]!.bay).toBeUndefined();
    // The gauge at the head of Batemans Bay serves the beaches around it, and none elsewhere.
    expect(AU_BEACHES.filter((beach) => beach.gauge === "batemans-bay").map((beach) => beach.label)).toEqual([
      "Cullendulla Beach",
      "Korners Park Beach",
      "Surfside Beach",
      "Corrigans Beach",
    ]);
  });

  test("leave out the lakes and the river where an ocean tide would be wrong", () => {
    for (const label of ["Paradise Beach", "Sanctuary Beach", "Hobart Beach", "Greys Beach"]) {
      expect(named(label), label).toHaveLength(0);
    }
  });

  test("are listed in four regions with a page each, and are found by id like every other beach", () => {
    const regions = REGIONS.filter((region) => region.country === "AU");
    expect(regions.map((region) => region.slug)).toEqual([
      "illawarra-kiama-nsw",
      "shoalhaven-jervis-bay-nsw",
      "batemans-bay-eurobodalla-nsw",
      "sapphire-coast-nsw",
    ]);
    expect(regions.flatMap((region) => beachesInRegion(region))).toHaveLength(AU_BEACHES.length);
    const hyams = findStation("au-hyams-beach-nsw")!;
    expect(isAustralian(hyams)).toBe(true);
    expect(STATIONS).toContain(hyams);
    expect(regionOf(BEACHES.find((beach) => beach.id === hyams.id)!).slug).toBe("shoalhaven-jervis-bay-nsw");
    expect(isAustralian(findStation("8651370")!)).toBe(false);
  });

  test("keep Sydney time, daylight saving included", () => {
    for (const beach of AU_BEACHES) expect(stationTimeZone(beach)).toBe("Australia/Sydney");
  });
});
