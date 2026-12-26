import { afterEach, describe, expect, it, vi } from "vitest";
import forecast from "../fixtures/upstream/met-norway-jervis-bay.json";
import { uvForecast } from "../../src/worker/lib/uv-forecast";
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
    t.clock.now += 3 * HOUR - 1;
    expect(await uv()).toEqual(first);
    expect(asked()).toHaveLength(1);
    t.clock.now += 1;
    await uv();
    expect(asked()).toHaveLength(2);
  });

  it.each([
    ["Expires", { Expires: new Date(EVENING + 5 * HOUR).toUTCString() }, 5],
    ["Expires, a day and more ahead", { Expires: new Date(EVENING + 30 * HOUR).toUTCString() }, 30],
    ["Retry-After", { "Retry-After": String(4 * 3600) }, 4],
    ["Retry-After, as a date", { "Retry-After": new Date(EVENING + 12 * HOUR).toUTCString() }, 12],
    // The forecast itself reaches nine days: a date years ahead is a mistake, and must not switch the index off for good.
    ["a date that cannot be meant", { Expires: "Thu, 01 Jan 2099 00:00:00 GMT" }, 7 * 24],
    ["a wait that cannot be meant", { "Retry-After": "99999999999" }, 7 * 24],
  ])("is not asked for again before the time MET Norway gives, when that is later: %s", async (_, headers, hours) => {
    const { t, uv, asked } = serve(() => answer(headers));
    await uv();
    t.clock.now += hours * HOUR - MINUTE;
    await uv();
    expect(asked()).toHaveLength(1);
    t.clock.now += 2 * MINUTE;
    await uv();
    expect(asked()).toHaveLength(2);
  });

  it.each([
    ["no dates at all", { Expires: "", "Last-Modified": "" }],
    ["a date that is none", { Expires: "0" }],
    ["one long past", { Expires: "Thu, 01 Jan 1970 00:00:00 GMT", "Retry-After": "-5" }],
  ])("still waits its three hours after an answer with %s", async (_, headers) => {
    const { t, uv, asked } = serve(() => answer(headers));
    expect((await uv())?.hourly[19]).toBe(11.9);
    t.clock.now += 2 * HOUR + 59 * MINUTE;
    await uv();
    expect(asked()).toHaveLength(1);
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
    // And the date it goes by is still known the time after.
    t.clock.now += 3 * MINUTE;
    await uv();
    expect(asked()[2]!.headers.get("If-Modified-Since")).toBe(LAST_MODIFIED);
  });

  it("is each stretch of coast's own", async () => {
    const south = structuredClone(forecast);
    for (const step of south.properties.timeseries) (step.data.instant.details as Record<string, number>).ultraviolet_index_clear_sky = 2;
    const { uv, asked } = serve((url) => (url.searchParams.get("lat") === "-37" ? json(south) : answer()), (url) => (url.searchParams.get("lat") === "-37" ? json(south) : answer()));
    expect((await uv("au-hyams-beach-nsw"))!.hourly[19]).toBe(11.9);
    expect((await uv("au-merimbula-beach-nsw"))!.hourly[19]).toBe(2);
    expect((await uv("au-hyams-beach-nsw"))!.hourly[19]).toBe(11.9);
    expect(asked()).toHaveLength(2);
  });

  it("is asked for once by visitors who come at the same moment, the first time and every time it is due", async () => {
    const { t, asked } = serve(() => answer());
    const crowd = async () => {
      const visit = async () => (await t.request("/api/marine?station=au-hyams-beach-nsw")).json<{ uv: Uv | null }>();
      const answers = await Promise.all(Array.from({ length: 8 }, visit));
      await t.settle();
      return answers.map((each) => each.uv?.hourly[19] ?? null);
    };
    const first = await crowd();
    expect(asked()).toHaveLength(1);
    // Whoever asks gets it; the others do without this once, rather than ask again.
    expect(first.filter((index) => index === 11.9)).toHaveLength(1);
    expect(first.every((index) => index === 11.9 || index === null)).toBe(true);
    t.clock.now += 3 * HOUR + MINUTE;
    expect((await crowd()).every((index) => index === 11.9)).toBe(true);
    expect(asked()).toHaveLength(2);
  });

  it("is claimed in the cache before it is asked for, so that another instance of the Worker does not ask too", async () => {
    let answerNow: (response: Response) => void = () => undefined;
    const { t, asked } = serve(() => new Promise<Response>((resolve) => (answerNow = resolve)));
    const first = t.request("/api/marine?station=au-hyams-beach-nsw");
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    // The same cache, a new instance: it knows nothing of the request under way but what the cache says.
    const other = await t.elsewhere("/api/marine?station=au-hyams-beach-nsw");
    expect((await other.json<{ uv: Uv | null }>()).uv).toBeNull();
    expect(asked()).toHaveLength(1);
    answerNow(answer());
    expect((await (await first).json<{ uv: Uv | null }>()).uv?.hourly[19]).toBe(11.9);
    await t.settle();
    const others = async () => (await (await t.elsewhere("/api/marine?station=au-hyams-beach-nsw")).json<{ uv: Uv | null }>()).uv?.hourly[19];
    expect(await others()).toBe(11.9);
    expect(asked()).toHaveLength(1);

    // While the next one is asked for, everyone still has the last, whichever instance they reach.
    t.clock.now += 3 * HOUR + MINUTE;
    expect(await others()).toBe(11.9);
    await vi.waitFor(() => expect(asked()).toHaveLength(2));
    expect(await others()).toBe(11.9);
    expect(asked()).toHaveLength(2);
    answerNow(answer());
    await t.settle();
  });

  // Three hours whatever came of it: the terms make no exception for a request that failed.
  it.each([
    ["refused", 429], ["refused", 403], ["failed", 400], ["failed", 404], ["failed", 500], ["failed", 503], ["failed", null],
  ])("is not asked for again for three hours once a request was %s (%s)", async (trouble, status) => {
    const log = quiet();
    const { t, uv, asked } = serve(() => (status === null ? Promise.reject(new TypeError("no route")) : new Response("no", { status })), () => answer());
    expect(await uv()).toBeNull();
    for (let i = 0; i < 11; i += 1) {
      t.clock.now += 16 * MINUTE;
      expect(await uv()).toBeNull();
    }
    expect(asked()).toHaveLength(1);
    expect(log()).toContain(`uv_${trouble}`);
    t.clock.now += 5 * MINUTE;
    expect((await uv())?.hourly[19]).toBe(11.9);
    expect(asked()).toHaveLength(2);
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

  it("is not asked for again for three hours when a request is never heard of again", async () => {
    // The Worker stopped, or the network: nothing comes of the request, not even a failure.
    const waiting: ((response: Response) => void)[] = [];
    const { t, asked } = serve(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    const visit = async () => (await (await t.elsewhere("/api/marine?station=au-hyams-beach-nsw")).json<{ uv: Uv | null }>()).uv;
    expect(await visit()).toBeNull();
    t.clock.now += 3 * HOUR - 1;
    expect(await visit()).toBeNull();
    expect(asked()).toHaveLength(1);
    t.clock.now += 1;
    expect(await visit()).toBeNull();
    expect(asked()).toHaveLength(2);
    for (const finish of waiting) finish(answer());
    await t.settle();
  }, 15_000);

  it("is kept half a day past its time, and is not asked for when the instance's shared cap is used up", async () => {
    const { asked } = serve(() => answer());
    const cache = await caches.open(crypto.randomUUID());
    const key = "https://tide.test/api/cache/v1/uv/x";
    const running: Promise<unknown>[] = [];
    const get = (now: number, allowed: boolean) =>
      uvForecast({ cache, key, point: { lat: -35, lng: 151 }, now, waitUntil: (promise) => void running.push(promise), refreshing: new Map(), admit: () => ({ allowed }) });
    expect(await get(EVENING, false)).toBeNull();
    expect(asked()).toHaveLength(0);
    expect((await get(EVENING, true))?.hourly[19]).toBe(11.9);
    await Promise.all(running);
    expect((await cache.match(key))?.headers.get("Cache-Control")).toBe(`public, max-age=${15 * 3600}`);
    expect((await get(EVENING + 4 * HOUR, false))?.hourly[19]).toBe(11.9);
    expect(asked()).toHaveLength(1);
  });

  it("never keeps the sea conditions waiting: a slow answer is kept for the next visitor", async () => {
    let answerNow: (response: Response) => void = () => undefined;
    const { t, uv, asked } = serve(() => new Promise<Response>((resolve) => (answerNow = resolve)));
    const started = performance.now();
    const response = await t.request("/api/marine?station=au-hyams-beach-nsw");
    expect((await response.json<{ uv: Uv | null }>()).uv).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_500);
    answerNow(answer());
    await t.settle();
    expect((await uv())?.hourly[19]).toBe(11.9);
    expect(asked()).toHaveLength(1);
  });

  it("gives up on an answer that begins and never ends", async () => {
    const log = quiet();
    const endless = () => new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode('{"properties":')) }), { headers: { "Content-Type": "application/json" } });
    const { t, asked } = serve(endless);
    const response = await t.request("/api/marine?station=au-hyams-beach-nsw");
    expect((await response.json<{ uv: Uv | null }>()).uv).toBeNull();
    await t.settle();
    expect(log()).toContain("uv_unreadable");
    expect(asked()).toHaveLength(1);
  }, 15_000);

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
      () => json({ properties: { timeseries: "x" } }),
      // In order, and far longer than any real one.
      () => json({ padding: "x".repeat(600_000), ...forecast }),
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
