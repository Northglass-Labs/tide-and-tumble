import { afterEach, describe, expect, it, vi } from "vitest";
import forecast from "../fixtures/upstream/met-norway-jervis-bay.json";
import { json, stubUpstream, testApp } from "./helpers";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const MET = "https://api.met.no/weatherapi/locationforecast/2.0/complete";
const PACIOOS = "https://pae-paha.pacioos.hawaii.edu/";
const LAST_MODIFIED = "Sat, 26 Dec 2026 07:15:02 GMT";
/** 6:20 pm at Jervis Bay on the day the sample was read. */
const EVENING = Date.parse("2026-12-26T07:20:00Z");

interface Uv {
  from: number;
  hourly: number[];
}

/** MET Norway's answer, good until half an hour from the tests' clock unless a test says otherwise. */
const answer = (headers: Record<string, string> = {}, status = 200) =>
  json(forecast, { status, headers: { "Last-Modified": LAST_MODIFIED, Expires: new Date(EVENING + 30 * MINUTE).toUTCString(), ...headers } });

/** Runs the API with MET Norway answering `met`, in turn; the sea's models are down, which the UV index does not mind. */
function serve(...met: ((url: URL) => Response | Promise<Response>)[]) {
  let turn = 0;
  const upstream = stubUpstream([
    ["https://api.met.no/", (url) => met[Math.min(turn++, met.length - 1)]!(url)],
    [PACIOOS, () => new Response("down", { status: 503 })],
  ]);
  const t = testApp();
  t.clock.now = EVENING;
  return {
    t,
    asked: () => upstream.calls.filter((call) => call.url.hostname === "api.met.no"),
    uv: async (station = "au-hyams-beach-nsw") => {
      const response = await t.request(`/api/marine?station=${station}`);
      expect(response.status).toBe(200);
      const { uv } = await response.json<{ uv: Uv | null }>();
      await t.settle();
      return uv;
    },
  };
}

/** Keeps the Worker's log out of the test's, and gives what was written to it. */
function quiet() {
  const lines: unknown[] = [];
  vi.spyOn(console, "error").mockImplementation((...line) => void lines.push(...line));
  return () => lines.join(" ");
}

afterEach(() => vi.restoreAllMocks());

describe("the UV index GET /api/marine answers for an Australian beach", () => {
  it("is MET Norway's for a clear sky, hour by hour for as far as it goes hour by hour", async () => {
    const { uv, asked } = serve(() => answer());
    const given = (await uv())!;
    expect(new Date(given.from).toISOString()).toBe("2026-12-26T07:00:00.000Z");
    expect(given.hourly.slice(0, 4)).toEqual([1.2, 0.3, 0, 0]);
    // 1 pm the next day in Sydney; the sample is hourly up to 00:00Z on the 29th, then every six hours without the index.
    expect(given.hourly[19]).toBe(11.9);
    expect(given.hourly).toHaveLength(66);

    // For the point at sea the beach's conditions are read at, never for the beach or the visitor.
    expect(asked().map((call) => call.url.href)).toEqual([`${MET}?lat=-35&lon=151`]);
    expect(asked()[0]!.headers.get("User-Agent")).toBe("TideAndTumble/1.0 (tideandtumble.app, hello@northglass.io)");
    expect(asked()[0]!.redirect).toBe("manual");
    expect(asked()[0]!.headers.has("If-Modified-Since")).toBe(false);
  });

  it("is asked for once in three hours at most, however many beaches and visitors share it", async () => {
    const { t, uv, asked } = serve(() => answer());
    const first = await uv();
    expect(await uv("au-huskisson-beach-nsw")).toEqual(first);
    // The sea conditions are read again after minutes; the forecast is not, though its Expires has passed.
    t.clock.now += 2 * HOUR + 59 * MINUTE;
    expect(await uv()).toEqual(first);
    expect(asked()).toHaveLength(1);
  });

  it("is not asked for again before the time MET Norway gives, when that is later", async () => {
    const { t, uv, asked } = serve(() => answer({ Expires: new Date(EVENING + 5 * HOUR).toUTCString() }));
    await uv();
    t.clock.now += 4 * HOUR + 59 * MINUTE;
    await uv();
    expect(asked()).toHaveLength(1);
    t.clock.now += 2 * MINUTE;
    await uv();
    expect(asked()).toHaveLength(2);
  });

  it("is then asked for only if it changed, while the visitor is given the one at hand", async () => {
    const { t, uv, asked } = serve(
      () => answer(),
      () => new Response(null, { status: 304, headers: { Expires: new Date(EVENING + 4 * HOUR).toUTCString() } }),
    );
    const first = await uv();
    t.clock.now += 3 * HOUR + MINUTE;
    expect(await uv()).toEqual(first);
    expect(asked()).toHaveLength(2);
    expect(asked()[1]!.headers.get("If-Modified-Since")).toBe(LAST_MODIFIED);
    // Not modified: the same forecast is good for another three hours, with nothing more asked.
    t.clock.now += 2 * HOUR + 58 * MINUTE;
    expect(await uv()).toEqual(first);
    expect(asked()).toHaveLength(2);
  });

  it.each([429, 403])("is not asked for again for three hours once MET Norway refuses (%i)", async (status) => {
    const log = quiet();
    const { t, uv, asked } = serve(() => new Response("slow down", { status }));
    expect(await uv()).toBeNull();
    t.clock.now += 2 * HOUR + 59 * MINUTE;
    expect(await uv()).toBeNull();
    expect(asked()).toHaveLength(1);
    expect(log()).toContain("uv_refused");
  });

  it("keeps the forecast it has when a later request is refused or fails, and leaves MET Norway alone", async () => {
    quiet();
    const { t, uv, asked } = serve(() => answer(), () => new Response("slow down", { status: 429 }));
    const first = await uv();
    t.clock.now += 3 * HOUR + MINUTE;
    expect(await uv()).toEqual(first);
    for (let i = 0; i < 5; i += 1) {
      t.clock.now += 30 * MINUTE;
      expect(await uv()).toEqual(first);
    }
    expect(asked()).toHaveLength(2);
  });

  it("is tried again after a quarter of an hour when MET Norway did not answer", async () => {
    quiet();
    const { t, uv, asked } = serve(() => new Response("down", { status: 503 }), () => Promise.reject(new TypeError("no route")), () => answer());
    expect(await uv()).toBeNull();
    t.clock.now += 14 * MINUTE;
    expect(await uv()).toBeNull();
    expect(asked()).toHaveLength(1);
    t.clock.now += 2 * MINUTE;
    expect(await uv()).toBeNull();
    expect(asked()).toHaveLength(2);
    t.clock.now += 16 * MINUTE;
    expect((await uv())?.hourly[19]).toBe(11.9);
  });

  it("is left out, and not asked for again for three hours, when the answer is not what it should be", async () => {
    quiet();
    const hour = (time: string, index: unknown) => ({ time, data: { instant: { details: { ultraviolet_index_clear_sky: index } } } });
    const nonsense = [
      () => new Response("<html>", { status: 200 }),
      () => json({ properties: {} }),
      () => json({ properties: { timeseries: [] } }),
      () => json({ properties: { timeseries: [hour("soon", 3)] } }),
      () => json({ properties: { timeseries: [hour("2026-12-26T07:00:00Z", "3")] } }),
      () => json({ properties: { timeseries: [hour("2026-12-26T07:00:00Z", -1)] } }),
      () => json({ properties: { timeseries: [hour("2026-12-26T07:00:00Z", 1000)] } }),
      () => json({ properties: { timeseries: "x".repeat(600_000) } }),
    ];
    for (const [i, bad] of nonsense.entries()) {
      const { t, uv, asked } = serve(bad);
      expect(await uv(), String(i)).toBeNull();
      t.clock.now += 2 * HOUR + 59 * MINUTE;
      await uv();
      expect(asked(), String(i)).toHaveLength(1);
      vi.mocked(globalThis.fetch).mockRestore();
    }
  });

  it("stops at the first hour that is missing or has no value, and never fills one in", async () => {
    const hours = (forecast.properties.timeseries as { time: string }[]).slice(0, 10);
    const { uv } = serve(() => json({ properties: { timeseries: [...hours.slice(0, 4), ...hours.slice(5)] } }));
    expect((await uv())!.hourly).toHaveLength(4);
  });

  it("follows one redirect, as MET Norway's terms ask, and only on its own host", async () => {
    const moved = (to: string) => () => new Response(null, { status: 301, headers: { Location: to } });
    const { uv, asked } = serve(moved("/weatherapi/locationforecast/2.1/complete?lat=-35&lon=151"), () => answer());
    expect((await uv())?.hourly[19]).toBe(11.9);
    expect(asked().map((call) => call.url.pathname)).toEqual(["/weatherapi/locationforecast/2.0/complete", "/weatherapi/locationforecast/2.1/complete"]);
    expect(asked()[1]!.headers.get("User-Agent")).toContain("tideandtumble.app");
    vi.restoreAllMocks();

    quiet();
    for (const elsewhere of ["https://example.com/", "http://api.met.no/x", "//example.com/x", "not a:url//"]) {
      const other = serve(moved(elsewhere));
      expect(await other.uv(), elsewhere).toBeNull();
      expect(other.asked().length, elsewhere).toBeLessThanOrEqual(2);
      expect(vi.mocked(globalThis.fetch).mock.calls.map(([input]) => new URL(String(input instanceof Request ? input.url : input)).origin)).not.toContain("https://example.com");
      vi.mocked(globalThis.fetch).mockRestore();
    }
  });

  it("is still shown, and the log says so, when MET Norway marks the version as on its way out (203)", async () => {
    const log = quiet();
    const { uv } = serve(() => answer({}, 203));
    expect((await uv())?.hourly[19]).toBe(11.9);
    expect(log()).toContain("uv_deprecated");
  });

  it("does not hold up or empty the sea conditions when it fails", async () => {
    quiet();
    const upstream = stubUpstream([
      ["https://api.met.no/", () => new Response("down", { status: 503 })],
      [/ww3_global/, () => json({ table: { columnNames: ["time", "Thgt", "Tper"], rows: [["2026-12-26T07:00:00Z", 3.04, 10]] } })],
      [PACIOOS, () => new Response("down", { status: 503 })],
    ]);
    const t = testApp();
    t.clock.now = EVENING;
    const body = await (await t.request("/api/marine?station=au-hyams-beach-nsw")).json<{ surfPeriodS: number; uv: Uv | null }>();
    expect(body).toMatchObject({ surfPeriodS: 10, uv: null });
    expect(upstream.calls).toHaveLength(4);
  });

  it("is never asked for a US beach, whose UV index is the National Weather Service's", async () => {
    const upstream = stubUpstream([[/./, () => new Response("", { status: 404 })]]);
    const body = await (await testApp().request("/api/marine?station=8651370")).json<Record<string, unknown>>();
    expect(body).not.toHaveProperty("uv");
    expect(upstream.calls.some((call) => call.url.hostname === "api.met.no")).toBe(false);
  });
});
