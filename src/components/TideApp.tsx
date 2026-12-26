"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  buildTideDay,
  stationNow,
  startOfDay,
  fmtClock,
  fmtDayLabel,
  DAY_MS,
  type Extremum,
  type TideDay,
} from "@/lib/tides";
import {
  STATIONS,
  findStation,
  noaaId,
  stationFrom,
  type ActiveStation,
} from "@/lib/stations";
import { findAustralianBeach, isAustralian } from "@/lib/australia";
import { tideSource } from "@/lib/places";
import { fmtHeight, fmtRate, fmtTemperature, unitsFor, windSpeed } from "@/lib/units";
import { uvOfDay } from "@/lib/uv";
import { BEACHES, SITE_URL } from "@/lib/slugs";
import { pushRecent } from "@/lib/recents";
import { publishExtrema } from "@/lib/tide-feed";
import { readSafety } from "@/lib/safety";
import { stationTimeZone } from "@/lib/time-zones";

/** How long the page waits for the beach-safety answer before saying it is unavailable. */
const ALERTS_TIMEOUT_MS = 10_000;
import type { BeachAlert } from "@/lib/alerts";
import type { Marine } from "@/lib/marine";
import { statusLine } from "@/lib/copy";
import { sunTimes, moonPhase, moonTimes } from "@/lib/sun";
import TideHero from "@/components/TideHero";
import TideCurve from "@/components/TideCurve";
import BeachPicker from "@/components/BeachPicker";
import DayStrip from "@/components/DayStrip";
import AmbientToggle from "@/components/AmbientToggle";
import StatIcon from "@/components/StatIcon";
import DataFreshnessNotice, {
  type SafetyStatus,
} from "@/components/DataFreshnessNotice";
import { Sunrise, Sunset, Moonrise, Moonset, MoonDisc } from "@/components/SkyIcon";

const MAX_DAY_OFFSET = 30; // 30-day forward window

const DEFAULT_ID = "8651370"; // Public default: Corolla, North Carolina
const LS_KEY = "obx-tides:station";
const TIDE_CACHED_AT_HEADER = "X-Tide-Cached-At";
const TIDE_OFFLINE_HEADER = "X-Tide-Offline";

function subscribeOnlineStatus(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

const getOnlineStatus = () => navigator.onLine;
const getServerOnlineStatus = () => true;

interface ApiResp {
  station: { id: string; label: string };
  extrema: Extremum[];
  /** On failure: a stable code and a sentence for people. */
  error?: string;
  message?: string;
}

/** A beach's highs and lows, and when they were saved if this is the offline copy of an earlier answer. */
async function loadTides(station: ActiveStation): Promise<{ extrema: Extremum[]; cachedAt: number | null }> {
  const beach = findAustralianBeach(station.id);
  if (beach) {
    // Worked out on the device, so there is no request to fail and no saved copy to be out of date.
    const { predictExtrema } = await import("@/lib/australia-tides");
    return { extrema: predictExtrema(beach), cachedAt: null };
  }
  const r = await fetch(`/api/tides?station=${encodeURIComponent(station.id)}`);
  const data: ApiResp = await r.json();
  if (!r.ok) throw new Error(data.message || "Failed to load tides");
  const cachedAt = Number(r.headers.get(TIDE_CACHED_AT_HEADER));
  return {
    extrema: data.extrema,
    cachedAt: r.headers.get(TIDE_OFFLINE_HEADER) === "1" && Number.isFinite(cachedAt) ? cachedAt : null,
  };
}

function fmtCountdown(fromMs: number, toMs: number): string {
  const mins = Math.max(0, Math.round((toMs - fromMs) / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `in ${m}m`;
  return `in ${h}h ${String(m).padStart(2, "0")}m`;
}

type Phase = "dawn" | "day" | "golden" | "dusk" | "night";
const PHASE_ORDER: Phase[] = ["dawn", "day", "golden", "dusk", "night"];
const PHASE_ICON: Record<Phase, string> = {
  dawn: "🌅",
  day: "☀️",
  golden: "🌇",
  dusk: "🌆",
  night: "🌙",
};

/** Which time-of-day phase we're in, from the station clock + today's sun times. */
function computePhase(
  nowMin: number,
  sunriseMin: number | null,
  sunsetMin: number | null,
): Phase {
  if (sunriseMin == null || sunsetMin == null) return "day";
  if (nowMin < sunriseMin - 50 || nowMin > sunsetMin + 75) return "night";
  if (nowMin < sunriseMin + 55) return "dawn";
  if (nowMin > sunsetMin + 12) return "dusk";
  if (nowMin > sunsetMin - 70) return "golden";
  return "day";
}

/** EPA UV-index color scale (Low→Extreme). */
function uvColor(level: string): string {
  const l = level.toLowerCase();
  if (l.includes("extreme")) return "#8b5cf6";
  if (l.includes("very high")) return "#ef4444";
  if (l.includes("high")) return "#f97316";
  if (l.includes("moderate")) return "#eab308";
  return "#22c55e"; // Low / unknown
}

/** minutes-since-midnight for a "H:MM AM/PM" string */
function clockToMinutes(s: string | null): number | null {
  if (!s) return null;
  const m = s.match(/(\d+):(\d+)\s*(AM|PM)/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toUpperCase() === "PM") h += 12;
  return h * 60 + Number(m[2]);
}

interface TideAppProps {
  /** Seed the app to a specific beach (SEO pages) instead of the default. */
  initialStation?: ActiveStation;
  /**
   * Seeded mode (beach pages): skip localStorage restore + geolocation so the
   * page always shows ITS beach, and hide the brand header (the page supplies
   * its own H1). The picker still works for on-page exploration.
   */
  seeded?: boolean;
}

export default function TideApp({
  initialStation,
  seeded = false,
}: TideAppProps) {
  const [station, setStation] = useState<ActiveStation>(
    () => initialStation ?? findStation(DEFAULT_ID) ?? STATIONS[0],
  );
  const [extrema, setExtrema] = useState<Extremum[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The station's own zone: NOAA's times are its local wall clock (src/lib/time-zones.ts).
  const timeZone = useMemo(() => stationTimeZone(station), [station]);
  const australian = findAustralianBeach(station.id);
  const units = unitsFor(station);
  const [nowMs, setNowMs] = useState<number>(() => stationNow(new Date(), timeZone));
  const [dayOffset, setDayOffset] = useState(0);
  const [marine, setMarine] = useState<Marine | null>(null);
  const [manualTheme, setManualTheme] = useState<Phase | null>(null);

  const [shareMsg, setShareMsg] = useState<string | null>(null);
  // NWS safety data is always fetched live, never baked into a static page:
  // this is the single alert strip for the page.
  const [alerts, setAlerts] = useState<BeachAlert[]>([]);
  const [uvIndex, setUvIndex] = useState<string | null>(null);
  const [ripNote, setRipNote] = useState<{ text: string; href: string | null } | null>(null);
  const [tideCachedAt, setTideCachedAt] = useState<number | null>(null);
  const [safetyStatus, setSafetyStatus] = useState<SafetyStatus>("loading");
  const online = useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineStatus,
    getServerOnlineStatus,
  );

  const selectStation = useCallback((s: ActiveStation) => {
    setExtrema(null);
    setError(null);
    setLoading(true);
    setMarine(null);
    setAlerts([]);
    setUvIndex(null);
    setRipNote(null);
    setTideCachedAt(null);
    setSafetyStatus("loading");
    setStation(s);
    setDayOffset(0);
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(s));
    } catch {}
    pushRecent(s);
  }, []);

  /** Best shareable URL for a beach: its SEO page if curated, else a self-contained home link. */
  const shareUrl = useCallback((s: ActiveStation): string => {
    const curated = BEACHES.find((b) => b.id === s.id) ?? BEACHES.find((b) => noaaId(b) === noaaId(s));
    if (curated) return `${SITE_URL}/tides/${curated.slug}`;
    const q = new URLSearchParams({
      beach: s.id,
      lat: String(s.lat),
      lng: String(s.lng),
      n: s.label,
    });
    return `${SITE_URL}/?${q.toString()}`;
  }, []);

  const share = useCallback(async () => {
    const url = shareUrl(station);
    const title = `${station.label} tide chart`;
    try {
      if (navigator.share) {
        await navigator.share({ title, text: `${title} · Tide & Tumble`, url });
        return;
      }
    } catch {
      return; // user cancelled the native sheet
    }
    try {
      await navigator.clipboard.writeText(url);
      setShareMsg("Link copied!");
      setTimeout(() => setShareMsg(null), 1800);
    } catch {
      setShareMsg(url);
      setTimeout(() => setShareMsg(null), 4000);
    }
  }, [station, shareUrl]);

  // Restore last-picked beach, or auto-locate the nearest beach on first visit.
  // Seeded pages skip both — they must always show their own beach.
  useEffect(() => {
    if (seeded) return;
    let cancelled = false;

    const restore = async () => {
      // Browser state is unavailable to SSR. Defer the state response until after
      // hydration rather than synchronously cascading from the effect body.
      await Promise.resolve();
      if (cancelled) return;

      // Shareable deep link: ?beach=<id> (+ lat/lng/n for non-curated beaches).
      try {
        const p = new URLSearchParams(window.location.search);
        const bid = p.get("beach");
        if (bid) {
          const linked =
            findStation(bid) ??
            BEACHES.find((b) => noaaId(b) === bid) ??
            stationFrom({
              id: bid,
              label: p.get("n") ?? undefined,
              lat: parseFloat(p.get("lat") ?? ""),
              lng: parseFloat(p.get("lng") ?? ""),
            });
          if (linked) {
            selectStation(linked);
            return;
          }
        }
      } catch {}

      let saved: string | null = null;
      try {
        saved = localStorage.getItem(LS_KEY);
      } catch {}
      if (saved) {
        try {
          // As the list has it now: the saved copy may be from before a beach's entry changed.
          const restored = stationFrom(JSON.parse(saved));
          if (restored) {
            setStation(restored);
            return;
          }
        } catch {}
      }

      // First visit → try to find the beach closest to the user automatically.
      // Computed on the device: the station list loads on demand, and the
      // coordinates never leave the browser.
      if ("geolocation" in navigator) {
        navigator.geolocation.getCurrentPosition(
          async (position) => {
            try {
              const { nearestPlace } = await import("@/lib/nearest");
              const nearest = nearestPlace(position.coords.latitude, position.coords.longitude);
              if (!cancelled && nearest) {
                selectStation(nearest.station);
              }
            } catch {}
          },
          () => {},
          { timeout: 8000, maximumAge: 600_000 },
        );
      }
    };

    void restore();
    return () => {
      cancelled = true;
    };
  }, [selectStation, seeded]);

  // Fetch tide extrema whenever the station changes.
  useEffect(() => {
    let cancelled = false;
    loadTides(station)
      .then(({ extrema: loaded, cachedAt }) => {
        publishExtrema(station.id, loaded);
        if (!cancelled) {
          setTideCachedAt(cachedAt);
          setExtrema(loaded);
          setNowMs(stationNow(new Date(), stationTimeZone(station)));
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setTideCachedAt(null);
          setError(e instanceof Error ? e.message : "Something went wrong");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [station]);

  // Live marine conditions (surf / wind / water temp) for the selected beach.
  useEffect(() => {
    let cancelled = false;
    // By station only: the Worker knows each station's coordinates.
    fetch(`/api/marine?station=${encodeURIComponent(station.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (!cancelled && m) setMarine(m as Marine);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [station]);

  // Beach safety (NWS): formal alerts + daily rip-current risk + UV index.
  useEffect(() => {
    // The National Weather Service covers the US only; the notice says where Australia's warnings are.
    if (isAustralian(station)) return;
    let cancelled = false;
    // A station change clears the previous beach's advisory at once
    // (selectStation) — it must never linger.
    // A request NWS's answer never ends would leave "Checking…" up for good:
    // after ten seconds it is given up, and the page says the data is unavailable.
    fetch(`/api/alerts?station=${encodeURIComponent(station.id)}`, {
      signal: AbortSignal.timeout(ALERTS_TIMEOUT_MS),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error("Beach safety request failed");
        return r.json();
      })
      .then((d) => {
        if (cancelled) return;
        // "fresh" only when NWS answered in full: a failed lookup must never
        // read as "no warnings". Whatever warnings did arrive are still shown.
        const safety = readSafety(d);
        setAlerts(safety.alerts);
        setUvIndex(safety.uvIndex);
        setRipNote(safety.ripNote);
        setSafetyStatus(safety.status);
      })
      .catch(() => {
        if (!cancelled) setSafetyStatus("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [station]);

  // Live clock: recompute "now" every 30s so the marker + creatures stay current.
  useEffect(() => {
    // A new station's zone is applied by its tides load (setNowMs above) and every 30 s here.
    const id = setInterval(() => setNowMs(stationNow(new Date(), timeZone)), 30_000);
    return () => clearInterval(id);
  }, [timeZone]);

  const isToday = dayOffset === 0;
  const todayStartMs = useMemo(() => startOfDay(nowMs), [nowMs]);
  // Same time-of-day on the selected day (== now for today), so the hero preview
  // and creatures stay meaningful for any day.
  const focusMs = useMemo(() => nowMs + dayOffset * DAY_MS, [nowMs, dayOffset]);

  const day: TideDay | null = useMemo(
    () => (extrema ? buildTideDay(extrema, focusMs) : null),
    [extrema, focusMs],
  );

  // Sun/moon for the selected calendar day (noon UTC of that day, DST-safe).
  const sunMoonDate = useMemo(
    () => new Date(startOfDay(focusMs) + 12 * 60 * 60 * 1000),
    [focusMs],
  );
  const sun = useMemo(
    () => sunTimes(station.lat, station.lng, sunMoonDate, timeZone),
    [station, sunMoonDate, timeZone],
  );
  const moon = useMemo(() => moonPhase(sunMoonDate), [sunMoonDate]);
  const moonRS = useMemo(
    () => moonTimes(station.lat, station.lng, startOfDay(focusMs), timeZone),
    [station, focusMs, timeZone],
  );

  /** The UV index to show, and the band its dot is coloured by: the worst still to come. At night it would be noise. */
  const uv = useMemo(() => {
    const start = startOfDay(focusMs);
    const [rise, set] = [clockToMinutes(sun.sunrise), clockToMinutes(sun.sunset)];
    if (australian) {
      // An hourly forecast, so it can say what the index is now, and what tomorrow's will be.
      if (!marine?.uv || rise == null || set == null) return null;
      return uvOfDay(marine.uv, timeZone, { start, rise: start + rise * 60_000, set: start + set * 60_000, now: isToday ? nowMs : undefined });
    }
    // The National Weather Service gives one band for today.
    if (!isToday || !uvIndex) return null;
    const minutes = Math.floor((nowMs - start) / 60_000);
    return rise == null || set == null || (minutes >= rise && minutes <= set) ? { text: uvIndex, level: uvIndex } : null;
  }, [australian, marine, uvIndex, timeZone, focusMs, nowMs, isToday, sun]);

  const autoTheme = useMemo(() => {
    const d = new Date(nowMs);
    const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
    return computePhase(
      nowMin,
      clockToMinutes(sun.sunrise),
      clockToMinutes(sun.sunset),
    );
  }, [nowMs, sun]);
  const theme = manualTheme ?? autoTheme;

  // Apply the phase to <html data-theme>.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Whose numbers the conditions are. MET Norway's licence asks to be named wherever its data is shown.
  const sources = [
    isToday && marine?.source && `Conditions: ${marine.source}`,
    australian && uv && "UV index: MET Norway, for a clear sky",
  ]
    .filter(Boolean)
    .join(". ");

  const cycleTheme = () => {
    setManualTheme(
      PHASE_ORDER[(PHASE_ORDER.indexOf(theme) + 1) % PHASE_ORDER.length],
    );
  };

  const stepDay = useCallback((dir: number) => {
    setDayOffset((o) => Math.min(MAX_DAY_OFFSET, Math.max(0, o + dir)));
  }, []);

  // Swipe the hero left/right to change days.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const onHeroPointerDown = (e: React.PointerEvent) => {
    swipeStart.current = { x: e.clientX, y: e.clientY };
  };
  const onHeroPointerUp = (e: React.PointerEvent) => {
    const s = swipeStart.current;
    swipeStart.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      stepDay(dx < 0 ? 1 : -1); // swipe left → next day
    }
  };

  return (
    // On phones: one column, in reading order. On lg+ desktops: a two-column
    // dashboard — the animated scene (sticky) on the left, the numbers on the
    // right — so the app uses the width instead of floating as a phone column.
    // Root is a <div>, not <main>: the page that renders TideApp owns <main>.
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] lg:items-start lg:gap-x-10 lg:px-8">
      <div className="flex flex-col lg:sticky lg:top-4">
        {/* Header — on seeded (SEO) pages the page supplies its own H1 */}
        {!seeded && (
          <header className="flex items-center justify-between px-5 pt-5 pb-3">
            <div>
              <h1 className="font-brand text-2xl leading-none text-ocean-deep">
                Tide &amp; Tumble
              </h1>
              <p className="mt-1 font-body text-xs text-ink-soft">
                Beach tides, alive
              </p>
            </div>
            <button
              onClick={cycleTheme}
              className="grid h-10 w-10 place-items-center rounded-full bg-shell/70 text-lg shadow-[var(--shadow-float)] active:scale-95"
              aria-label="Change time of day"
              title="Change time of day"
            >
              {PHASE_ICON[theme]}
            </button>
          </header>
        )}

        {/* Beach selector + share */}
        <div className="mx-5 mb-1 flex items-center gap-2">
          <button
            onClick={() => setPickerOpen(true)}
            className="flex flex-1 items-center justify-between rounded-2xl bg-shell/70 px-4 py-2.5 shadow-[var(--shadow-float)] active:scale-[0.99]"
          >
            <span className="flex items-center gap-2 font-display text-lg font-semibold text-ink">
              🏖️ {station.label}
            </span>
            <span className="font-body text-sm text-ocean">change ›</span>
          </button>
          <button
            onClick={share}
            className="relative grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-shell/70 text-ocean shadow-[var(--shadow-float)] active:scale-95"
            aria-label={`Share ${station.label} tide chart`}
            title="Share this beach"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <line x1="8.6" y1="10.5" x2="15.4" y2="6.5" />
              <line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
            </svg>
            {shareMsg && (
              <span className="absolute -bottom-7 right-0 z-10 whitespace-nowrap rounded-lg bg-ink px-2 py-1 text-[11px] font-body text-white shadow">
                {shareMsg}
              </span>
            )}
          </button>
        </div>
        <p className="mb-2 px-6 font-body text-[11px] text-ink-soft/80">{tideSource(station)}</p>

        <DataFreshnessNotice
          australian={!!australian}
          entrance={australian?.exposure === "inlet"}
          offline={!online}
          safetyStatus={safetyStatus}
          tideCachedAt={tideCachedAt}
        />

        {/* Beach safety advisories (NWS). These describe TODAY's conditions, so
            they never disappear while previewing another day — they collapse to
            a compact pill labeled "Today" instead (tap → back to today). */}
        {alerts.length > 0 &&
          (dayOffset === 0 ? (
            <div className="mx-5 mb-2 space-y-1.5">
              {alerts.map((a) => (
                <div
                  key={a.id}
                  className="rounded-2xl border border-coral/40 bg-coral-soft/25 px-3.5 py-2 font-body"
                >
                  <p className="flex items-center gap-1.5 text-sm font-bold text-coral">
                    <span aria-hidden="true">⚠️</span> {a.event}
                  </p>
                  {a.summary && (
                    <p className="mt-0.5 text-xs leading-snug text-ink-soft">{a.summary}</p>
                  )}
                  <p className="mt-0.5 text-[10px] text-ink-soft/70">Source: NWS</p>
                </div>
              ))}
            </div>
          ) : (
            <button
              onClick={() => setDayOffset(0)}
              className="mx-5 mb-2 flex items-center gap-1.5 rounded-full border border-coral/40 bg-coral-soft/25 px-3.5 py-1.5 text-left font-body text-xs font-bold text-coral active:scale-[0.98]"
              title="This advisory is for today — tap to view today"
            >
              <span aria-hidden="true">⚠️</span>
              <span className="truncate">
                Today: {alerts.map((a) => a.event).join(" · ")}
              </span>
            </button>
          ))}

        {/* No rip-current forecast for today is said, not left blank. */}
        {dayOffset === 0 && ripNote && (
          <p className="mx-5 mb-2 px-3.5 font-body text-xs text-ink-soft">
            {ripNote.href ? (
              <a href={ripNote.href} target="_blank" rel="noopener noreferrer" className="text-ocean underline">
                {ripNote.text}
              </a>
            ) : (
              ripNote.text
            )}
          </p>
        )}

        {/* Day switcher (30-day window) */}
        <DayStrip
          todayStartMs={todayStartMs}
          offset={dayOffset}
          onSelect={setDayOffset}
          maxDays={MAX_DAY_OFFSET}
        />

        {/* Hero */}
        {loading && !day && (
          <div className="grid h-72 place-items-center rounded-b-[2.5rem] bg-sky-top/60">
            <div className="animate-pulse font-body text-ink-soft">
              Reading the tide…
            </div>
          </div>
        )}
        {error && (
          <div className="mx-5 rounded-2xl bg-coral-soft/40 p-4 text-center font-body text-ink">
            <p className="font-bold">Couldn&apos;t load tides</p>
            <p className="text-sm text-ink-soft">{error}</p>
            <button
              onClick={() => setStation({ ...station })}
              className="mt-2 rounded-xl bg-coral px-4 py-2 text-sm font-bold text-white"
            >
              Try again
            </button>
          </div>
        )}
        {day && (
          <div
            className="relative select-none"
            style={{ touchAction: "pan-y" }}
            onPointerDown={onHeroPointerDown}
            onPointerUp={onHeroPointerUp}
          >
            <TideHero now={day.now} units={units} />
            {/* swipe affordances */}
            {dayOffset > 0 && (
              <button
                onClick={() => stepDay(-1)}
                aria-label="Previous day"
                className="absolute left-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-shell/60 text-ink-soft backdrop-blur-sm transition active:scale-90"
              >
                ‹
              </button>
            )}
            {dayOffset < MAX_DAY_OFFSET && (
              <button
                onClick={() => stepDay(1)}
                aria-label="Next day"
                className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-shell/60 text-ink-soft backdrop-blur-sm transition active:scale-90"
              >
                ›
              </button>
            )}
          </div>
        )}

        {/* Status */}
        {day && (
          <section className="px-5 pt-5">
            {!isToday && (
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="rounded-full bg-ocean/10 px-3 py-1 font-body text-xs font-bold text-ocean-deep">
                  Preview · {fmtDayLabel(focusMs)} at {fmtClock(focusMs)}
                </span>
                <button
                  onClick={() => setDayOffset(0)}
                  className="rounded-full bg-coral px-3 py-1 font-body text-xs font-bold text-white active:scale-95"
                >
                  ↺ Today
                </button>
              </div>
            )}
            <p className="font-display text-2xl font-semibold leading-tight text-ink">
              {statusLine(day.now, focusMs)}
            </p>
            {/* One voice per layer: the scene badge says the direction word,
                these chips say the numbers, the headline above carries ALL the
                whimsy (activity hints live in its line pool now). */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Chip>{fmtHeight(day.now.height, units)}</Chip>
              <Chip>{fmtRate(day.now.rate, units)}</Chip>
            </div>
          </section>
        )}
      </div>

      {/* Data column (right on lg+, below the scene on phones) */}
      <div className="flex flex-col">
        {/* Next high / low */}
        {day && (
          <section className="grid grid-cols-2 gap-3 px-5 pt-4">
            <TideCard
              label={isToday ? "Next high" : "High tide"}
              arrow="▲"
              when={day.now.nextHigh ? fmtClock(day.now.nextHigh.time) : "—"}
              sub={
                day.now.nextHigh
                  ? `${fmtHeight(day.now.nextHigh.height, units)}${
                      isToday
                        ? ` · ${fmtCountdown(focusMs, day.now.nextHigh.time)}`
                        : ""
                    }`
                  : ""
              }
              accent="ocean"
            />
            <TideCard
              label={isToday ? "Next low" : "Low tide"}
              arrow="▼"
              when={day.now.nextLow ? fmtClock(day.now.nextLow.time) : "—"}
              sub={
                day.now.nextLow
                  ? `${fmtHeight(day.now.nextLow.height, units)}${
                      isToday
                        ? ` · ${fmtCountdown(focusMs, day.now.nextLow.time)}`
                        : ""
                    }`
                  : ""
              }
              accent="coral"
            />
          </section>
        )}

        {/* Curve */}
        {day && (
          <section className="mx-5 mt-5 rounded-3xl bg-shell/70 p-4 shadow-[var(--shadow-card)]">
            <h2 className="mb-1 font-display text-sm font-semibold text-ink-soft">
              {isToday ? "Today's tide" : `${fmtDayLabel(focusMs)} tide`}
            </h2>
            <TideCurve
              day={day}
              sunriseMin={clockToMinutes(sun.sunrise)}
              sunsetMin={clockToMinutes(sun.sunset)}
            />
          </section>
        )}

        {/* Conditions: marine (today only) + sun & moon */}
        {day && (
          <section className="mx-5 mt-4 mb-8 rounded-3xl bg-shell/60 p-4">
            {isToday && marine && (() => {
              // Only render stats that have data — a "—" tile is clutter.
              const wind = marine.windMph != null ? windSpeed(marine.windMph, units) : null;
              const period = marine.surfPeriodS != null ? `@ ${Math.round(marine.surfPeriodS)}s` : undefined;
              const stats = [
                marine.waterTempF != null && {
                  kind: "water" as const,
                  label: "Water",
                  value: fmtTemperature(marine.waterTempF, units),
                },
                wind && {
                  kind: "wind" as const,
                  label: "Wind",
                  value: `${wind.value}${marine.windDir ? " " + marine.windDir : ""}`,
                  hint: wind.unit,
                },
                marine.surfFt != null && {
                  kind: "surf" as const,
                  label: "Surf",
                  value: fmtHeight(marine.surfFt, units),
                  // The Australian figure is the open sea's: inside a bay the surf is smaller.
                  hint: australian ? `offshore${period ? ` ${period}` : ""}` : period,
                },
              ].filter(Boolean) as {
                kind: "water" | "wind" | "surf";
                label: string;
                value: string;
                hint?: string;
              }[];
              if (stats.length === 0) return null;
              const cols =
                stats.length === 1 ? "grid-cols-1" : stats.length === 2 ? "grid-cols-2" : "grid-cols-3";
              return (
                <div className={`mb-3 grid gap-2 ${cols}`}>
                  {stats.map((st) => (
                    <Stat
                      key={st.kind}
                      icon={<StatIcon kind={st.kind} />}
                      label={st.label}
                      value={st.value}
                      hint={st.hint}
                    />
                  ))}
                </div>
              );
            })()}
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-body text-sm text-ink-soft">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Sunrise /> Sunrise · {sun.sunrise ?? "—"}
              </span>
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Sunset /> Sunset · {sun.sunset ?? "—"}
              </span>
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Moonrise /> Moonrise ·{" "}
                {moonRS.rise ?? (moonRS.alwaysUp ? "up all day" : "—")}
              </span>
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Moonset /> Moonset ·{" "}
                {moonRS.set ?? (moonRS.alwaysDown ? "down all day" : "—")}
              </span>
              <span className="col-span-2 mt-0.5 flex items-center gap-1.5 text-ink-soft/90">
                <MoonDisc fraction={moon.fraction} size={17} southern={station.lat < 0} />
                {moon.name} · {Math.round(moon.illumination * 100)}% lit
              </span>
              {uv && (
                <span className="col-span-2 flex items-center gap-1.5 text-ink-soft/90">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ background: uvColor(uv.level) }}
                  />
                  UV index · {uv.text}
                </span>
              )}
            </div>
            {sources && <p className="mt-2 text-[10px] text-ink-soft/60">{sources}</p>}
          </section>
        )}
      </div>

      <BeachPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        current={station}
        onSelect={selectStation}
      />
      <AmbientToggle />
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex flex-col items-center rounded-2xl bg-surface/70 px-2 py-2.5 text-center">
      <span className="grid h-6 place-items-center leading-none">{icon}</span>
      <span className="mt-1 font-display text-base font-bold leading-tight text-ink">
        {value}
      </span>
      <span className="text-[10px] text-ink-soft">{hint ?? label}</span>
    </div>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full bg-shell/80 px-3 py-1 font-body text-sm font-bold text-ocean-deep shadow-sm">
      {children}
    </span>
  );
}

function TideCard({
  label,
  arrow,
  when,
  sub,
  accent,
}: {
  label: string;
  arrow: string;
  when: string;
  sub: string;
  accent: "ocean" | "coral";
}) {
  return (
    <div className="rounded-3xl bg-shell/70 p-4 shadow-[var(--shadow-card)]">
      <p className="font-body text-xs font-bold uppercase tracking-wide text-ink-soft">
        <span className={accent === "ocean" ? "text-ocean" : "text-coral"}>
          {arrow}
        </span>{" "}
        {label}
      </p>
      <p className="mt-1 font-display text-2xl font-bold text-ink">{when}</p>
      <p className="font-body text-xs text-ink-soft">{sub}</p>
    </div>
  );
}
