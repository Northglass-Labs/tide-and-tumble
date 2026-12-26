import { describe, expect, test } from "vitest";
import { nearestPlace } from "@/lib/nearest";
import { searchBeaches } from "@/lib/search";

const names = (query: string) => searchBeaches(query).map((beach) => `${beach.label}${beach.town ? `, ${beach.town}` : ""}`);

describe("searchBeaches", () => {
  test("finds a beach by its name, in any case, from its first letters", () => {
    expect(names("hyams b")[0]).toBe("Hyams Beach, Hyams Beach");
    expect(names("HUSKISSON")[0]).toBe("Huskisson Beach, Huskisson");
    expect(names("nags")).toEqual(["Nags Head"]);
    expect(names("ohara island")).toEqual(["O'Hara Island Beach, Pretty Beach"]);
  });

  test("finds the beaches of a town, of a bay and of a postcode", () => {
    expect(names("vincentia")).toEqual(expect.arrayContaining(["Collingwood Beach, Vincentia", "Nelsons Beach, Vincentia"]));
    expect(names("shoalhaven heads")[0]).toBe("Seven Mile Beach, Shoalhaven Heads");
    expect(names("jervis bay")).toEqual(expect.arrayContaining(["Murrays Beach, Jervis Bay Territory", "Hyams Beach, Hyams Beach", "Callala Beach, Callala Beach"]));
    expect(searchBeaches("2548").every((beach) => (beach as { postcode?: string }).postcode === "2548")).toBe(true);
    expect(names("2548")).toContain("Merimbula Beach, Merimbula");
    expect(names("outer banks")).toContain("Corolla");
  });

  test("finds a beach by the other name it goes by", () => {
    expect(names("moorehead")).toEqual(["Moorehead Beach, Bermagui"]);
    expect(names("moorhead")).toEqual(["Moorehead Beach, Bermagui"]);
    expect(names("cemetery")).toEqual(["Glasshouse Rocks Beach 1, Narooma"]);
    expect(names("bendalong beach")).toContain("Inyadda Beach, Bendalong");
    expect(names("bingi bingi").slice(0, 2)).toEqual(["Bingie Bingie Point Beach, Bingie", "Bingie Bingie Beach, Bingie"]);
    // The one of that name first, then the one that also goes by it.
    expect(names("one tree")).toEqual(["One Tree Beach, Tuross Head", "Red Head Beach, Bendalong"]);
    expect(names("kiama downs beach")).toContain("Jones Beach, Kiama Downs");
  });

  test("puts the beach of that name before beaches that only share its town", () => {
    expect(names("mollymook")[0]).toBe("Mollymook Beach, Mollymook Beach");
    expect(names("pebbly beach").slice(0, 3).every((name) => name.startsWith("Pebbly Beach"))).toBe(true);
  });

  test("lists every beach that shares a name, told apart by town", () => {
    expect(names("shelly beach")).toEqual(
      expect.arrayContaining(["Shelly Beach, Gerroa", "Shelly Beach, Kioloa", "Shelly Beach, Moruya Heads", "Shelly Beach, Eden"]),
    );
  });

  test("finds nothing for nothing, for punctuation, or for a place it does not have", () => {
    for (const query of ["", "  ", "-", "bondi", "zzz"]) expect(searchBeaches(query), query).toEqual([]);
  });
});

describe("nearestPlace", () => {
  test("finds an Australian beach from a town near it", () => {
    // Worrigee, inland: the closest sand is across the river mouth, not the lake or river beaches left out of the list.
    const nearest = nearestPlace(-34.9, 150.62)!;
    expect(nearest.station.id).toMatch(/^au-/);
    expect(nearest.distanceMi).toBeLessThan(10);
    expect(nearestPlace(-35.0405, 150.672)!.station.id).toBe("au-shark-net-beach-nsw");
    expect(nearestPlace(-33.8688, 151.2093)!.station.id).toBe("au-marley-beach-nsw");
  });

  test("still finds the nearest NOAA station everywhere NOAA covers", () => {
    expect(nearestPlace(26.70528, -80.03642)!.station.id).toBe("8722621");
    expect(nearestPlace(35.91, -75.5917)!.station.id).toBe("8652226");
    expect(nearestPlace(-14.28, -170.7)!.station.id).not.toMatch(/^au-/);
  });
});
