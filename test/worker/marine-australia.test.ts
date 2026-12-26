import { describe, expect, it } from "vitest";
import { json, stubUpstream, testApp } from "./helpers";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const ERDDAP = "https://pae-paha.pacioos.hawaii.edu/erddap/griddap/";

/** One row of a grid as PacIOOS's ERDDAP answers it (read on 2026-12-26). */
const grid = (columns: Record<string, string | number | null>) =>
  json({ table: { columnNames: Object.keys(columns), columnTypes: [], columnUnits: [], rows: [Object.values(columns)] } });

/** The tests' clock (helpers.ts, START) is 2026-11-27T15:00Z. */
const waves = (over = {}) => grid({ time: "2026-11-27T15:00:00Z", depth: 0, latitude: -35, longitude: 151, Thgt: 3.04, Tper: 10, ...over });
const wind = (over = {}) => grid({ time: "2026-11-27T15:00:00Z", latitude: -35, longitude: 151, ugrd10m: -5.185669, vgrd10m: -4.9926414, ...over });
const water = (over = {}) => grid({ time: "2026-11-25T12:00:00Z", latitude: -35.075, longitude: 150.925, CRW_SST: 21.69, ...over });

type Grid = () => Response;
const noaaAnswers = ({ sea = waves, air = wind, heat = water }: { sea?: Grid; air?: Grid; heat?: Grid } = {}) => {
  const { calls, spy } = stubUpstream([
    [`${ERDDAP}ww3_global.json`, () => sea()],
    [`${ERDDAP}ncep_global.json`, () => air()],
    [`${ERDDAP}dhw_5km.json`, () => heat()],
    // The UV index comes from elsewhere (uv-australia.test.ts), and is not counted here.
    ["https://api.met.no/", () => new Response("down", { status: 503 })],
  ]);
  return {
    get calls() {
      return calls.filter((call) => call.url.hostname !== "api.met.no");
    },
    spy,
  };
};

interface MarineBody {
  waterTempF: number | null;
  windMph: number | null;
  windDir: string | null;
  windGustMph: number | null;
  surfFt: number | null;
  surfPeriodS: number | null;
  source: string | null;
}

describe("GET /api/marine for an Australian beach", () => {
  it("answers NOAA's waves, wind and water temperature for the sea off that part of the coast", async () => {
    const upstream = noaaAnswers();
    const t = testApp();
    const response = await t.request("/api/marine?station=au-hyams-beach-nsw");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store, max-age=0");
    const body = await response.json<MarineBody>();
    expect(body.surfFt).toBeCloseTo(3.04 * 3.28084, 4);
    expect(body.surfPeriodS).toBe(10);
    expect(body.waterTempF).toBeCloseTo((21.69 * 9) / 5 + 32, 4);
    // Blowing towards the south-west, so it is a north-easterly.
    expect(body.windMph).toBeCloseTo(Math.hypot(5.185669, 4.9926414) * 2.23694, 4);
    expect(body.windDir).toBe("NE");
    expect(body.windGustMph).toBeNull();
    expect(body.source).toBe("NOAA WaveWatch III, GFS and Coral Reef Watch, for the sea offshore (via PacIOOS)");

    // Three requests: this hour's waves and wind off Jervis Bay, and the newest satellite reading of the water.
    expect(upstream.calls).toHaveLength(3);
    const asked = upstream.calls.map((call) => decodeURIComponent(call.url.search));
    expect(asked).toEqual([
      "?Thgt[(2026-11-27T15:00:00Z)][(0.0)][(-35)][(151)],Tper[(2026-11-27T15:00:00Z)][(0.0)][(-35)][(151)]",
      "?ugrd10m[(2026-11-27T15:00:00Z)][(-35)][(151)],vgrd10m[(2026-11-27T15:00:00Z)][(-35)][(151)]",
      "?CRW_SST[(last)][(-35)][(150.95)]",
    ]);
    for (const call of upstream.calls) {
      expect(call.redirect).toBe("manual");
      expect(call.headers.get("User-Agent")).toContain("tideandtumble.app");
    }
  });

  it("asks once for every beach on the same stretch of coast, and again after half an hour", async () => {
    const upstream = noaaAnswers();
    const t = testApp();
    const first = await (await t.request("/api/marine?station=au-hyams-beach-nsw")).text();
    expect(await (await t.request("/api/marine?station=au-huskisson-beach-nsw")).text()).toBe(first);
    expect(upstream.calls).toHaveLength(3);

    await t.request("/api/marine?station=au-merimbula-beach-nsw");
    expect(upstream.calls).toHaveLength(6);

    t.clock.now += 29 * MINUTE;
    await t.request("/api/marine?station=au-hyams-beach-nsw");
    expect(upstream.calls).toHaveLength(6);
    t.clock.now += 2 * MINUTE;
    await t.request("/api/marine?station=au-hyams-beach-nsw");
    expect(upstream.calls).toHaveLength(9);
  });

  it("shows what did arrive when one of the three does not answer, answers nonsense, or has no value there", async () => {
    const cases: [Parameters<typeof noaaAnswers>[0], Partial<MarineBody>][] = [
      [{ sea: () => new Response("down", { status: 503 }) }, { surfFt: null, surfPeriodS: null, windDir: "NE" }],
      [{ air: () => new Response("<html>", { status: 200 }) }, { windMph: null, windDir: null, surfPeriodS: 10 }],
      [{ heat: () => water({ CRW_SST: null }) }, { waterTempF: null, windDir: "NE", surfPeriodS: 10 }],
      [{ heat: () => json({ table: { columnNames: ["time"], rows: [] } }) }, { waterTempF: null, surfPeriodS: 10 }],
    ];
    for (const [answers, expected] of cases) {
      const upstream = noaaAnswers(answers);
      const body = await (await testApp().request("/api/marine?station=au-hyams-beach-nsw")).json<MarineBody>();
      expect(body).toMatchObject(expected);
      upstream.spy.mockRestore();
    }
  });

  it("names only the sources it used", async () => {
    noaaAnswers({ sea: () => new Response("down", { status: 503 }), air: () => new Response("down", { status: 503 }) });
    const body = await (await testApp().request("/api/marine?station=au-hyams-beach-nsw")).json<MarineBody>();
    expect(body.source).toBe("NOAA Coral Reef Watch, for the sea offshore (via PacIOOS)");
  });

  // The models run days ahead, so a value for tomorrow is as wrong as yesterday's.
  it.each([
    ["old value", "2026-11-27T03:00:00Z", "2026-11-26T15:00:00Z", "2026-11-15T12:00:00Z"],
    ["forecast for later", "2026-11-28T03:00:00Z", "2026-11-28T15:00:00Z", "2026-12-15T12:00:00Z"],
    ["value with no time", "", "soon", "NaN"],
  ])("never passes off an %s as now's", async (_, sea, air, heat) => {
    noaaAnswers({ sea: () => waves({ time: sea }), air: () => wind({ time: air }), heat: () => water({ time: heat }) });
    const body = await (await testApp().request("/api/marine?station=au-hyams-beach-nsw")).json<MarineBody>();
    expect(Object.values(body).every((value) => value === null)).toBe(true);
  });

  it("asks again after five minutes when one of the three was missing, not after the usual half hour", async () => {
    let up = false;
    const upstream = noaaAnswers({ air: () => (up ? wind() : new Response("down", { status: 503 })) });
    const t = testApp();
    const ask = async () => (await t.request("/api/marine?station=au-hyams-beach-nsw")).json<MarineBody>();
    expect(await ask()).toMatchObject({ windMph: null, surfPeriodS: 10 });
    up = true;
    t.clock.now += 4 * MINUTE;
    expect(await ask()).toMatchObject({ windMph: null });
    expect(upstream.calls).toHaveLength(3);
    t.clock.now += 2 * MINUTE;
    expect(await ask()).toMatchObject({ windDir: "NE", surfPeriodS: 10 });
    expect(upstream.calls).toHaveLength(6);
  });

  it("counts against the same per-visitor limit as every other beach", async () => {
    noaaAnswers();
    const t = testApp();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await t.request("/api/marine?station=au-hyams-beach-nsw")).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("asks for the hour it is, not the hour the answer was first kept", async () => {
    const upstream = noaaAnswers();
    const t = testApp();
    t.clock.now += 2 * HOUR + 20 * MINUTE;
    await t.request("/api/marine?station=au-hyams-beach-nsw");
    expect(decodeURIComponent(upstream.calls[0]!.url.search)).toContain("[(2026-11-27T17:00:00Z)]");
  });

  it("refuses an Australian beach it does not have before asking anyone", async () => {
    const upstream = noaaAnswers();
    const t = testApp();
    for (const id of ["au-bondi-beach-nsw", "au-", "au", "au-hyams-beach-nsw/../x", "AU-HYAMS-BEACH-NSW%00"]) {
      const response = await t.request(`/api/marine?station=${id}`);
      expect(response.status, id).toBe(400);
      expect(await response.json<{ error: string }>()).toMatchObject({ error: "invalid_station" });
    }
    expect(upstream.calls).toEqual([]);
  });
});

describe("the other data routes, which only NOAA and the National Weather Service answer", () => {
  it.each(["tides", "alerts"])("/api/%s refuses an Australian beach and asks nobody", async (route) => {
    const upstream = noaaAnswers();
    const response = await testApp().request(`/api/${route}?station=au-hyams-beach-nsw`);
    expect(response.status).toBe(400);
    expect(await response.json<{ error: string }>()).toMatchObject({ error: "invalid_station" });
    expect(upstream.calls).toEqual([]);
  });
});
