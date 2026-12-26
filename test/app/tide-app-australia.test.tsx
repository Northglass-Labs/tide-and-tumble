/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MoonDisc } from "@/components/SkyIcon";
import TideApp from "@/components/TideApp";
import { findStation } from "@/lib/stations";
import met from "../fixtures/upstream/met-norway-jervis-bay.json";

/** The UV index as the API hands it on: 66 hours from 6 pm on Saturday, MET Norway's for a clear sky. */
const uv = {
  from: Date.parse(met.properties.timeseries[0]!.time),
  hourly: met.properties.timeseries.map((step) => (step.data.instant.details as Record<string, number>).ultraviolet_index_clear_sky!).filter((index) => index !== undefined),
};

const offshore = {
  uv,
  waterTempF: 71.06,
  windMph: 16.1,
  windDir: "NE",
  windGustMph: null,
  surfFt: 9.97,
  surfPeriodS: 10,
  source: "NOAA WaveWatch III, GFS and Coral Reef Watch, for the sea offshore (via PacIOOS)",
};

/** The addresses the page asks for; only the API's conditions answer. */
function recordRequests() {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return String(input).startsWith("/api/marine") ? Response.json(offshore) : Response.json({}, { status: 404 });
    }),
  );
  return calls;
}

const zone = (timeZone: string) => {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), timeZone };
  });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 09:00 on Sunday 27 December in Sydney; still Saturday evening in New York.
  vi.setSystemTime(new Date("2026-12-26T22:00:00Z"));
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TideApp at an Australian beach", () => {
  const hyams = findStation("au-hyams-beach-nsw")!;

  test("works its tides out on the device, in metres and on the beach's own clock", async () => {
    const calls = recordRequests();
    const { container } = render(<TideApp initialStation={hyams} seeded />);

    // The day's tides at Jervis Bay on 27 December 2026: high 11:28 am at 1.9 m, then low 6:20 pm at 0.1 m.
    expect(await screen.findByText("11:28 AM")).toBeTruthy();
    expect(screen.getByText("6:20 PM")).toBeTruthy();
    expect(screen.getByText("1.9 m · in 2h 28m")).toBeTruthy();
    expect(screen.getByText("0.1 m · in 9h 20m")).toBeTruthy();
    expect(screen.getByText(/^\+\d+ cm\/hr$/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/\d ft|mph|°F/);

    // Nothing asks NOAA or the National Weather Service about Australia: only the sea conditions are fetched.
    // (The scene's animated emoji are the page's own files.)
    const asked = () => calls.filter((url) => !url.startsWith("/emoji/"));
    await waitFor(() => expect(asked()).toEqual(["/api/marine?station=au-hyams-beach-nsw"]));
  });

  test("shows the sea conditions in metric, and says the surf is offshore", async () => {
    recordRequests();
    render(<TideApp initialStation={hyams} seeded />);
    expect(await screen.findByText("3.0 m")).toBeTruthy();
    expect(screen.getByText("offshore @ 10s")).toBeTruthy();
    expect(screen.getByText("22°C")).toBeTruthy();
    expect(screen.getByText("26 NE")).toBeTruthy();
    expect(screen.getByText("km/h")).toBeTruthy();
    expect(screen.getByText(new RegExp(`^Conditions: ${offshore.source.replace(/[()]/g, "\\$&")}`))).toBeTruthy();
  });

  test("shows the UV index by the hour, the next day's too, and whose it is", async () => {
    recordRequests();
    const { container } = render(<TideApp initialStation={hyams} seeded />);
    expect(await screen.findByText("UV index · 4 now, 12 (Extreme) about 1 PM")).toBeTruthy();
    expect(screen.getByText(`Conditions: ${offshore.source}. UV index: MET Norway, for a clear sky`)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(await screen.findByText("UV index · up to 13 (Extreme) about 1 PM")).toBeTruthy();
    // The sea conditions are this hour's, so only the UV index is credited there.
    expect(screen.getByText("UV index: MET Norway, for a clear sky")).toBeTruthy();
    expect(screen.queryByText(/offshore @/)).toBeNull();

    // The day after that is not covered to its peak.
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    await waitFor(() => expect(container.textContent).not.toMatch(/UV index|MET Norway/));
  });

  test("leaves the UV index out when there is none, and at night", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).startsWith("/api/marine") ? Response.json({ ...offshore, uv: null }) : Response.json({}, { status: 404 }))));
    const { container } = render(<TideApp initialStation={hyams} seeded />);
    expect(await screen.findByText("offshore @ 10s")).toBeTruthy();
    expect(screen.getByText(`Conditions: ${offshore.source}`)).toBeTruthy();
    expect(container.textContent).not.toMatch(/UV index|MET Norway/);
    cleanup();

    vi.setSystemTime(new Date("2026-12-27T10:00:00Z")); // 9 pm
    recordRequests();
    const night = render(<TideApp initialStation={hyams} seeded />);
    expect(await screen.findByText("offshore @ 10s")).toBeTruthy();
    expect(night.container.textContent).not.toMatch(/UV index|MET Norway/);
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(await screen.findByText("UV index · up to 13 (Extreme) about 1 PM")).toBeTruthy();
  });

  test("says where its tides are read, and that it has no beach warnings, never that there are none", async () => {
    recordRequests();
    const { container } = render(<TideApp initialStation={findStation("au-collingwood-beach-nsw")!} seeded />);
    expect(screen.getByText("Vincentia · tides from the Jervis Bay gauge, 8 km away")).toBeTruthy();
    expect(screen.getByText("This app has no beach warnings for Australia.")).toBeTruthy();
    expect(screen.queryByText(/This beach is in one of those entrances/)).toBeNull();
    await screen.findByText(/cm\/hr/);
    expect(container.textContent).not.toMatch(/NWS|NOAA CO-OPS|no warnings|unavailable/i);
    cleanup();
    render(<TideApp initialStation={findStation("au-bar-beach-merimbula-nsw")!} seeded />);
    expect(screen.getByText(/This beach is in one of those entrances/)).toBeTruthy();
  });

  // Duck borrows Corolla's gauge: its link is still its own page.
  test.each([
    ["au-hyams-beach-nsw", "hyams-beach-nsw"],
    ["8651370-duck", "duck"],
  ])("shares the beach's own page: %s", async (id, slug) => {
    recordRequests();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    render(<TideApp initialStation={findStation(id)!} seeded />);
    fireEvent.click(screen.getByRole("button", { name: /^Share/ }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0]![0].url).toBe(`https://tideandtumble.app/tides/${slug}`);
    Reflect.deleteProperty(navigator, "share");
  });

  test("draws the moon as it looks from there: after full, lit on the right, not on the left as in the north", async () => {
    recordRequests();
    render(<TideApp initialStation={hyams} seeded />);
    const moon = (await screen.findByText(/^Waning Gibbous/)).querySelector("svg")!;
    expect(moon.style.transform).toBe("");
    cleanup();
    expect(renderToStaticMarkup(<MoonDisc fraction={0.6} />)).toContain("scaleX(-1)");
    expect(renderToStaticMarkup(<MoonDisc fraction={0.1} southern />)).toContain("scaleX(-1)");
    expect(renderToStaticMarkup(<MoonDisc fraction={0.1} />)).not.toContain("scaleX");
  });

  test("opens from a link and from the last visit, with everything the list knows about it", async () => {
    recordRequests();
    // What an earlier visit saved, without the beach's gauge.
    localStorage.setItem("obx-tides:station", JSON.stringify({ id: hyams.id, label: hyams.label, lat: hyams.lat, lng: hyams.lng }));
    render(<TideApp />);
    expect(await screen.findByText("11:28 AM")).toBeTruthy();
    cleanup();

    localStorage.clear();
    window.history.replaceState(null, "", "/?beach=au-merimbula-beach-nsw");
    render(<TideApp />);
    expect(await screen.findByText(/Merimbula · tides from the Eden gauge/)).toBeTruthy();
    window.history.replaceState(null, "", "/");
  });
});

describe("a beach the list does not have", () => {
  const asksForCorolla = (calls: string[]) =>
    waitFor(() => expect(calls).toContain("/api/tides?station=8651370"));

  test("in a link is passed over, and never saved for the next visit", async () => {
    const calls = recordRequests();
    window.history.replaceState(null, "", "/?beach=au-zzz&lat=-35&lng=150&n=Evil");
    render(<TideApp />);
    await asksForCorolla(calls);
    await screen.findByText("Couldn't load tides");
    expect(screen.queryByText(/Evil/)).toBeNull();
    expect(localStorage.getItem("obx-tides:station")).toBeNull();
    window.history.replaceState(null, "", "/");
  });

  test("left by an earlier visit is passed over too, and is not among the recent ones", async () => {
    const gone = { id: "au-zzz", label: "Gone Beach", stationName: "Gone Beach", lat: -35, lng: 150 };
    localStorage.setItem("obx-tides:station", JSON.stringify(gone));
    localStorage.setItem("tnt:recent-beaches", JSON.stringify([gone]));
    const calls = recordRequests();
    render(<TideApp />);
    await asksForCorolla(calls);
    fireEvent.click(screen.getByText("change ›"));
    expect(await screen.findByRole("searchbox")).toBeTruthy();
    expect(screen.queryByText(/Gone Beach/)).toBeNull();
  });

  test("still opens a NOAA station that is not in it, from a link", async () => {
    const calls = recordRequests();
    window.history.replaceState(null, "", "/?beach=8722621&lat=26.7&lng=-80.03&n=Palm+Beach");
    render(<TideApp />);
    await waitFor(() => expect(calls).toContain("/api/tides?station=8722621"));
    expect(screen.getByText(/🏖️ Palm Beach/)).toBeTruthy();
    window.history.replaceState(null, "", "/");
  });
});

describe("choosing a beach", () => {
  const openPicker = async (station = "8651370") => {
    const calls = recordRequests();
    render(<TideApp initialStation={findStation(station)!} seeded />);
    fireEvent.click(screen.getByText("change ›"));
    return { calls, search: await screen.findByRole("searchbox") };
  };

  test("finds an Australian beach by typing, told apart by its town, and nothing typed is sent anywhere", async () => {
    const { calls, search } = await openPicker();
    const before = calls.length;
    fireEvent.change(search, { target: { value: "shelly" } });
    const results = screen.getByRole("list", { name: "Matching beaches" });
    expect(within(results).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Shelly BeachGerroa",
      "Shelly BeachKioloa",
      "Shelly BeachMoruya Heads",
      "Shelly BeachEden",
    ]);
    expect(calls.slice(before)).toEqual([]);

    fireEvent.click(within(results).getByText("Kioloa"));
    expect(await screen.findByText(/^Kioloa · tides from the Ulladulla gauge/)).toBeTruthy();
    await waitFor(() => expect(calls).toContain("/api/marine?station=au-shelly-beach-kioloa-nsw"));
  });

  test("takes an Australian postcode, and picks the only match on Go", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "2548" } });
    expect(within(screen.getByRole("list", { name: "Matching beaches" })).getByText("Merimbula Beach")).toBeTruthy();
    fireEvent.change(search, { target: { value: "cape howe" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(await screen.findByText(/^Nadgee · tides from the Eden gauge/)).toBeTruthy();
  });

  test("still looks a US ZIP code up", async () => {
    const { calls, search } = await openPicker();
    fireEvent.change(search, { target: { value: "27959" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(calls).toContain("https://api.zippopotam.us/us/27959"));
  });

  test("leaves a US beach's warning, UV index and rip current note behind", async () => {
    const now = Date.UTC(2026, 11, 26, 15, 0); // 3 pm at Corolla, as its wall clock reads
    const turns = Array.from({ length: 24 }, (_, i) => ({ time: now + (i - 6) * 6.2 * 3_600_000, height: i % 2 ? 3 : 0, type: i % 2 ? "H" : "L" }));
    vi.setSystemTime(new Date("2026-12-26T20:00:00Z")); // Day in both places, since the UV index shows only by day.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/tides")) return Response.json({ extrema: turns });
        // Only an Australian beach's answer has a UV forecast in it.
        if (url.startsWith("/api/marine")) return Response.json(url.includes("station=au-") ? offshore : { ...offshore, uv: undefined });
        if (!url.startsWith("/api/alerts")) return Response.json({}, { status: 404 });
        return Response.json({
          alerts: [{ id: "a", event: "High Surf Advisory", severity: "Moderate", summary: "Large breaking waves." }],
          ripRisk: null,
          ripForecast: "out-of-season",
          uvIndex: "9 (Very High)",
          source: "NWS (MHX)",
          complete: true,
        });
      }),
    );
    const { container } = render(<TideApp initialStation={findStation("8651370")!} seeded />);
    expect(await screen.findByText(/High Surf Advisory/)).toBeTruthy();
    expect(await screen.findByText(/UV index/)).toBeTruthy();
    expect(screen.getByText(/No NWS rip-current forecasts/)).toBeTruthy();
    expect(container.textContent).not.toContain("no beach warnings for Australia");

    fireEvent.click(screen.getByText("change ›"));
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "hyams beach" } });
    fireEvent.click(within(screen.getByRole("list", { name: "Matching beaches" })).getAllByRole("button")[0]!);
    expect(await screen.findByText(/^Hyams Beach · tides from the Jervis Bay gauge/)).toBeTruthy();
    await screen.findByText(/cm\/hr/);
    expect(container.textContent).not.toMatch(/High Surf Advisory|9 \(Very High\)|No NWS rip-current|NWS/);
    expect(await screen.findByText(/^UV index · \d+ now/)).toBeTruthy();
    expect(screen.getByText("This app has no beach warnings for Australia.")).toBeTruthy();
  });

  test("says so when nothing matches", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "bondi" } });
    expect(screen.getByText(/No beach by that name/)).toBeTruthy();
  });

  test("says what a number that finds nothing could have been", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByText("US ZIP codes have 5 digits, and no beach here has that Australian postcode.")).toBeTruthy();
  });

  test("says when it shows only the first of many", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "beach" } });
    expect(within(screen.getByRole("list", { name: "Matching beaches" })).getAllByRole("button")).toHaveLength(60);
    expect(screen.getByText(/^The first 60 of \d{3}\. Type more of the name\.$/)).toBeTruthy();
    fireEvent.change(search, { target: { value: "shelly" } });
    expect(screen.queryByText(/^The first/)).toBeNull();
  });

  test("starts afresh each time it is opened", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "shelly" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByText("change ›"));
    expect((await screen.findByRole<HTMLInputElement>("searchbox")).value).toBe("");
    expect(screen.queryByRole("list", { name: "Matching beaches" })).toBeNull();
  });

  test("shows one country's list at a time: the current beach's, or Australia's to a phone on Australian time", async () => {
    await openPicker();
    expect(screen.getByRole("button", { name: "United States" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /Kitty Hawk/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Australia" }));
    expect(screen.queryByRole("button", { name: /Kitty Hawk/ })).toBeNull();
    expect(screen.getByText("Shoalhaven & Jervis Bay, NSW")).toBeTruthy();
    cleanup();

    await openPicker("au-hyams-beach-nsw");
    expect(screen.getByRole("button", { name: "Australia" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();

    zone("Australia/Sydney");
    await openPicker();
    expect(screen.getByRole("button", { name: "Australia" }).getAttribute("aria-pressed")).toBe("true");
  });

  const standAt = (latitude: number, longitude: number) =>
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({ coords: { latitude, longitude, accuracy: 5 } } as unknown as GeolocationPosition),
      },
    });

  test("'Near me' in a town back from the coast offers the closest beaches, nearest first, and sends nothing", async () => {
    const { calls } = await openPicker();
    standAt(-34.90012, 150.62034);
    const before = calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Near me/ }));
    const list = await screen.findByRole("list", { name: "Beaches near you" });
    const offered = within(list).getAllByRole("button").map((button) => button.textContent);
    expect(offered).toHaveLength(6);
    expect(offered[0]).toBe("Comerong Island Beach12 km");
    expect(offered).toEqual(expect.arrayContaining([expect.stringMatching(/^Culburra Beach\d+ km$/), expect.stringMatching(/^Seven Mile Beach\d+ km$/)]));
    const kilometres = offered.map((text) => Number(/(\d+) km$/.exec(text!)![1]));
    expect(kilometres).toEqual([...kilometres].sort((a, b) => a - b));
    expect(calls.slice(before)).toEqual([]);

    fireEvent.click(within(list).getByText("Culburra Beach"));
    expect(await screen.findByText(/^Culburra Beach · tides from the Jervis Bay gauge/)).toBeTruthy();
    Reflect.deleteProperty(navigator, "geolocation");
  });

  test("'Near me' says so when the list of places cannot be loaded, and can be tried again", async () => {
    await openPicker();
    standAt(-34.90012, 150.62034);
    vi.doMock("@/lib/nearest", () => {
      throw new Error("offline");
    });
    const nearMe = screen.getByRole<HTMLButtonElement>("button", { name: /Near me/ });
    fireEvent.click(nearMe);
    expect(await screen.findByText(/^Couldn't find a nearby beach/)).toBeTruthy();
    expect(nearMe.disabled).toBe(false);

    vi.doUnmock("@/lib/nearest");
    fireEvent.click(nearMe);
    expect(await screen.findByRole("list", { name: "Beaches near you" })).toBeTruthy();
    Reflect.deleteProperty(navigator, "geolocation");
  });

  test("a location that arrives after another beach was picked, or the sheet closed, changes nothing", async () => {
    let arrive: PositionCallback = () => undefined;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => (arrive = success) },
    });
    const atHuskisson = { coords: { latitude: -35.04051, longitude: 150.67212, accuracy: 5 } } as unknown as GeolocationPosition;
    const { search } = await openPicker();
    fireEvent.click(screen.getByRole("button", { name: /Near me/ }));
    fireEvent.change(search, { target: { value: "merimbula beach" } });
    fireEvent.click(within(screen.getByRole("list", { name: "Matching beaches" })).getAllByRole("button")[0]!);
    expect(await screen.findByText(/^Merimbula · tides from the Eden gauge/)).toBeTruthy();
    arrive(atHuskisson);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(/^Merimbula · tides from the Eden gauge/)).toBeTruthy();

    fireEvent.click(screen.getByText("change ›"));
    fireEvent.click(await screen.findByRole("button", { name: /Near me/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    arrive(atHuskisson);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(/^Merimbula · tides from the Eden gauge/)).toBeTruthy();
    // And the next opening can look again.
    fireEvent.click(screen.getByText("change ›"));
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: /Near me/ })).disabled).toBe(false);
    Reflect.deleteProperty(navigator, "geolocation");
  });

  test("a ZIP code's answer that arrives after the sheet was closed changes nothing", async () => {
    let answer: (response: Response) => void = () => undefined;
    const { search } = await openPicker();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    fireEvent.change(search, { target: { value: "27959" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    answer(Response.json({ places: [{ latitude: "35.94", longitude: "-75.62", "place name": "Nags Head", "state abbreviation": "NC" }] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(/🏖️ Corolla/)).toBeTruthy();
  });

  test("links the credits from the sheet too", async () => {
    await openPicker("au-hyams-beach-nsw");
    expect(screen.getByRole("link", { name: "Credits" }).getAttribute("href")).toBe("/credits");
  });

  test("'Near me' beside an Australian beach picks it, on the device", async () => {
    const { calls } = await openPicker();
    standAt(-35.04051, 150.67212);
    const before = calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Near me/ }));
    expect(await screen.findByText(/^Huskisson · tides from the Jervis Bay gauge/)).toBeTruthy();
    await waitFor(() => expect(calls.slice(before)).toEqual(["/api/marine?station=au-shark-net-beach-nsw"]));
    Reflect.deleteProperty(navigator, "geolocation");
  });
});
