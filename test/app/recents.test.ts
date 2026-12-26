/** @vitest-environment jsdom */

import { beforeEach, describe, expect, test } from "vitest";
import { getRecents, pushRecent } from "@/lib/recents";
import { findStation, noaaId, stationFrom } from "@/lib/stations";

const save = (list: unknown) => localStorage.setItem("tnt:recent-beaches", JSON.stringify(list));

beforeEach(() => localStorage.clear());

describe("recently viewed beaches", () => {
  test("come back as the list has them now, not as they were saved", () => {
    const hyams = findStation("au-hyams-beach-nsw")!;
    pushRecent(hyams);
    // The saved copy is slimmer than the entry: it has no town or gauge.
    expect(getRecents()).toEqual([hyams]);
    save([{ id: "8651370", label: "An old name", lat: 1, lng: 1 }]);
    expect(getRecents()).toEqual([findStation("8651370")]);
  });

  test("keep a NOAA station from outside the list, and drop an Australian beach that is no longer in it", () => {
    const palmBeach = { id: "8722621", label: "Palm Beach", stationName: "Palm Beach", lat: 26.7, lng: -80.03 };
    save([{ id: "au-zzz", label: "Gone Beach", stationName: "Gone Beach", lat: -35, lng: 150 }, palmBeach]);
    expect(getRecents()).toEqual([palmBeach]);
  });

  test("are none when what was saved is not a list of beaches", () => {
    for (const saved of [null, "x", { id: 1 }, [null, 5, { id: 7, label: "x", lat: 1, lng: 1 }, { id: "8651370x" }]]) {
      save(saved);
      expect(getRecents()).toEqual([]);
    }
  });
});

describe("stationFrom, which reads what a link or an earlier visit left", () => {
  const palmBeach = { id: "8722621", label: "Palm Beach", stationName: "Lake Worth Pier", lat: 26.7, lng: -80.03, state: "FL" };

  test("gives the list's entry for a beach in it, whatever else was said of it", () => {
    expect(stationFrom({ id: "au-hyams-beach-nsw", label: { a: 1 }, lat: 0, lng: 0, note: 5 })).toBe(findStation("au-hyams-beach-nsw"));
  });

  test("keeps what it can show of a NOAA station from outside it, and nothing of another type", () => {
    expect(stationFrom(palmBeach)).toEqual(palmBeach);
    expect(stationFrom({ ...palmBeach, stationName: undefined })).toEqual({ ...palmBeach, stationName: "Palm Beach" });
    // Each of these once crashed the page, at every visit until the browser's storage was cleared.
    expect(stationFrom({ ...palmBeach, note: 5, state: { a: 1 }, region: [], exposure: 3, more: "x" })).toEqual({
      id: "8722621",
      label: "Palm Beach",
      stationName: "Lake Worth Pier",
      lat: 26.7,
      lng: -80.03,
    });
  });

  test.each([
    ["nothing", null],
    ["text", "8722621"],
    ["a list", [palmBeach]],
    ["an id that is not text", { ...palmBeach, id: 8722621 }],
    ["no id", { ...palmBeach, id: "" }],
    ["a name that is not text", { ...palmBeach, label: { a: 1 } }],
    ["no latitude", { ...palmBeach, lat: null }],
    ["no longitude", { ...palmBeach, lng: undefined }],
    ["a longitude that is not a number", { ...palmBeach, lng: "-80.03" }],
    ["a place off the Earth", { ...palmBeach, lat: 999 }],
    ["an Australian beach the list does not have", { ...palmBeach, id: "au-zzz" }],
  ])("is null for %s", (_, given) => {
    expect(stationFrom(given)).toBeNull();
  });
});

describe("noaaId", () => {
  test("drops this app's own suffix, and leaves an Australian beach's id whole", () => {
    expect(noaaId({ id: "8651370-duck" })).toBe("8651370");
    expect(noaaId({ id: "au-hyams-beach-nsw" })).toBe("au-hyams-beach-nsw");
  });
});
