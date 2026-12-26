/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import TideApp from "@/components/TideApp";
import { findStation } from "@/lib/stations";

const offshore = {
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
    expect(screen.getByText(`Conditions: ${offshore.source}`)).toBeTruthy();
  });

  test("says where its tides are read, and that it has no beach warnings, never that there are none", async () => {
    recordRequests();
    const { container } = render(<TideApp initialStation={findStation("au-collingwood-beach-nsw")!} seeded />);
    expect(screen.getByText("Vincentia · tides from the Jervis Bay gauge, 8 km away")).toBeTruthy();
    expect(screen.getByText("This app has no beach warnings for Australia.")).toBeTruthy();
    await screen.findByText(/cm\/hr/);
    expect(container.textContent).not.toMatch(/NWS|NOAA CO-OPS|no warnings|unavailable/i);
  });

  test("shares the beach's own page", async () => {
    recordRequests();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    render(<TideApp initialStation={hyams} seeded />);
    fireEvent.click(screen.getByRole("button", { name: /^Share/ }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0]![0].url).toBe("https://tideandtumble.app/tides/hyams-beach-nsw");
    Reflect.deleteProperty(navigator, "share");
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

  test("says so when nothing matches", async () => {
    const { search } = await openPicker();
    fireEvent.change(search, { target: { value: "bondi" } });
    expect(screen.getByText(/No beach by that name/)).toBeTruthy();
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
