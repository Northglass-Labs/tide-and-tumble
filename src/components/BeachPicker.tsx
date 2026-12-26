"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { regions, type ActiveStation, type NearPlace } from "@/lib/stations";
import { isAustralian } from "@/lib/australia";
import { getRecents } from "@/lib/recents";
import { searchBeaches } from "@/lib/search";
import { fmtDistance, unitsFor } from "@/lib/units";

const MapPicker = dynamic(() => import("./MapPicker"), {
  ssr: false,
  loading: () => (
    <div className="grid h-72 place-items-center rounded-2xl bg-surface/60 text-ink-soft">
      Loading map…
    </div>
  ),
});

type Mode = "list" | "map";
export type Country = "US" | "AU";

/** Within this of an Australian beach, "Near me" takes it as the one meant; farther off, it offers the closest few. */
const BESIDE_IT_MI = 1.2;
const NEARBY = 6;

/** Matches listed at once: "beach" alone names over 400. */
const MOST_SHOWN = 60;

const NOTHING_NEAR = "Couldn't find a nearby beach — pick one from the list.";

const COUNTRIES: { country: Country; name: string }[] = [
  { country: "US", name: "United States" },
  { country: "AU", name: "Australia" },
];

/** Whether the device keeps Australian time: whoever holds it is probably there, whatever beach they opened last. */
function onAustralianTime(): boolean {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone.startsWith("Australia/");
  } catch {
    return false;
  }
}

const exposureTag = (exposure?: string) =>
  exposure === "sound"
    ? "🌾 sound"
    : exposure === "bay"
      ? "🪸 bay"
      : exposure === "inlet"
        ? "🌊 inlet"
        : "🏄 ocean";

/** One beach to tap, with what tells it apart from the others on the right. */
function BeachButton({
  beach,
  detail,
  active,
  onPick,
}: {
  beach: ActiveStation;
  detail: string;
  active: boolean;
  onPick: (beach: ActiveStation) => void;
}) {
  return (
    <button
      onClick={() => onPick(beach)}
      className={`flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left font-body transition active:scale-[0.98] ${
        active ? "bg-ocean text-white" : "bg-surface/70 text-ink hover:bg-surface"
      }`}
    >
      <span className="font-bold">{beach.label}</span>
      <span className={`text-right text-xs ${active ? "text-white/80" : "text-ink-soft"}`}>{detail}</span>
    </button>
  );
}

export default function BeachPicker({
  open,
  onClose,
  current,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  current: ActiveStation;
  onSelect: (station: ActiveStation) => void;
}) {
  const [mode, setMode] = useState<Mode>("list");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Country | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nearby, setNearby] = useState<NearPlace[] | null>(null);
  // Which opening of the sheet this is. A lookup can take ten seconds, and by then its beach may no longer be wanted:
  // an answer from an earlier opening must not change the one the visitor went on to choose.
  const opening = useRef(0);
  // Re-read each time the sheet opens. (A lazy useState initializer ran once
  // at mount — while the sheet was still CLOSED — so recents were permanently
  // empty and the Recent section never rendered.)
  const recents = useMemo<ActiveStation[]>(() => (open ? getRecents() : []), [open]);
  const matches = useMemo(() => searchBeaches(query), [query]);

  if (!open) return null;

  const country = chosen ?? (isAustralian(current) || onAustralianTime() ? "AU" : "US");
  const typed = query.trim();
  // A ZIP code being typed names no beach here: it is looked up on Go.
  const numeric = /^\d+$/.test(typed);

  /** Tells, later, whether the sheet is still open as it is now. */
  const stillOpen = () => {
    const now = opening.current;
    return () => opening.current === now;
  };

  // What was typed, looked up and found belongs to one opening of the sheet.
  const close = () => {
    opening.current += 1;
    setBusy(false);
    setQuery("");
    setStatus(null);
    setNearby(null);
    onClose();
  };

  const pick = (s: ActiveStation) => {
    onSelect(s);
    close();
  };

  // Resolve the nearest place with tides to a coordinate, on the device: the
  // station list loads on demand and the coordinates stay here.
  const resolveNearest = async (
    lat: number,
    lng: number,
    srcLabel?: string,
    wanted = stillOpen(),
  ) => {
    try {
      const { nearestPlace } = await import("@/lib/nearest");
      if (!wanted()) return;
      const nearest = nearestPlace(lat, lng);
      if (!nearest) throw new Error("no station");
      const { station, distanceMi } = nearest;
      setBusy(false);
      setStatus(
        `Closest beach${srcLabel ? ` to ${srcLabel}` : ""}: ${station.label} · ${fmtDistance(distanceMi, unitsFor(station))}`,
      );
      pick(station);
    } catch {
      if (!wanted()) return;
      setBusy(false);
      setStatus(NOTHING_NEAR);
    }
  };

  // Australia's beaches lie close together, so from a town behind them the nearest as the crow flies is often not the
  // one to go to: offer the closest few. Computed on the device, like the rest.
  const locate = async (lat: number, lng: number, wanted: () => boolean) => {
    try {
      const { nearestAustralianBeaches, nearestPlace } = await import("@/lib/nearest");
      if (!wanted()) return;
      const nearest = nearestPlace(lat, lng);
      if (!nearest || !isAustralian(nearest.station) || nearest.distanceMi <= BESIDE_IT_MI) {
        return await resolveNearest(lat, lng, undefined, wanted);
      }
      setStatus(null);
      setQuery("");
      setNearby(nearestAustralianBeaches(lat, lng, NEARBY));
    } catch {
      // The list of places loads on demand, so it can fail to: offline, say.
      if (!wanted()) return;
      setStatus(NOTHING_NEAR);
    }
    setBusy(false);
  };

  const useMyLocation = () => {
    if (!("geolocation" in navigator)) {
      setStatus("Location isn't available on this device.");
      return;
    }
    setBusy(true);
    setStatus("Finding the beach closest to you…");
    const wanted = stillOpen();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (wanted()) void locate(pos.coords.latitude, pos.coords.longitude, wanted);
      },
      () => {
        if (!wanted()) return;
        setBusy(false);
        setStatus("Couldn't get your location — pick a beach below instead.");
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const lookupZip = async (zip: string) => {
    setBusy(true);
    setStatus("Looking up that ZIP…");
    const wanted = stillOpen();
    try {
      const res = await fetch(`https://api.zippopotam.us/us/${zip}`);
      if (!res.ok) throw new Error("not found");
      const data = await res.json();
      const place = data.places?.[0];
      await resolveNearest(
        parseFloat(place.latitude),
        parseFloat(place.longitude),
        `${place["place name"]}, ${place["state abbreviation"]}`,
        wanted,
      );
    } catch {
      if (!wanted()) return;
      setBusy(false);
      setStatus("Couldn't find that ZIP. Try a beach from the list.");
    }
  };

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    if (/^\d{5}$/.test(typed)) void lookupZip(typed);
    else if (matches.length === 1) pick(matches[0]);
    else if (matches.length > 1) setStatus("Tap your beach below.");
    else if (numeric) setStatus("US ZIP codes have 5 digits, and no beach here has that Australian postcode.");
    else setStatus("Type a beach, its town, a US ZIP or an Australian postcode.");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-0 sm:items-center sm:p-4"
      onClick={close}
    >
      <div
        className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-shell p-5 shadow-[var(--shadow-float)] sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold text-ink">
            Choose your beach
          </h2>
          <button
            onClick={close}
            className="grid h-8 w-8 place-items-center rounded-full bg-surface text-ink-soft"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Quick actions */}
        <div className="mb-3 grid grid-cols-2 gap-2">
          <button
            onClick={useMyLocation}
            disabled={busy}
            className="flex items-center justify-center gap-2 rounded-2xl bg-ocean px-3 py-3 font-body font-bold text-white transition active:scale-95 disabled:opacity-60"
          >
            📍 Near me
          </button>
          <button
            onClick={() => {
              setNearby(null);
              setMode(mode === "map" ? "list" : "map");
            }}
            className="flex items-center justify-center gap-2 rounded-2xl bg-seafoam px-3 py-3 font-body font-bold text-ocean-abyss transition active:scale-95"
          >
            🗺️ {mode === "map" ? "Beach list" : "Pick on map"}
          </button>
        </div>

        {/* Beach, town, ZIP or postcode */}
        <form onSubmit={search} className="mb-3 flex gap-2">
          <input
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setStatus(null);
              setNearby(null);
            }}
            aria-label="Beach, town, ZIP or postcode"
            placeholder="Beach, town, ZIP or postcode"
            className="w-full min-w-0 rounded-2xl border border-sand-deep bg-white/70 px-4 py-3 font-body text-ink outline-none placeholder:text-ink-soft/60 focus:border-ocean"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-2xl bg-coral px-4 py-3 font-body font-bold text-white transition active:scale-95 disabled:opacity-60"
          >
            Go
          </button>
        </form>

        {status && (
          <p className="mb-3 rounded-xl bg-surface px-3 py-2 text-sm font-body text-ink-soft">
            {status}
          </p>
        )}

        {typed !== "" ? (
          matches.length > 0 ? (
            <>
              <ul aria-label="Matching beaches" className="space-y-1.5">
                {matches.slice(0, MOST_SHOWN).map((s) => (
                  <li key={s.id}>
                    <BeachButton beach={s} detail={s.town ?? s.region} active={s.id === current.id} onPick={pick} />
                  </li>
                ))}
              </ul>
              {matches.length > MOST_SHOWN && (
                <p className="mt-2 px-1 font-body text-xs text-ink-soft">
                  The first {MOST_SHOWN} of {matches.length}. Type more of the name.
                </p>
              )}
            </>
          ) : (
            !numeric && (
              <p className="px-1 font-body text-sm text-ink-soft">
                No beach by that name. Try its town, tap <b>Near me</b>, or drop a pin on the map.
              </p>
            )
          )
        ) : nearby ? (
          <>
            <ul aria-label="Beaches near you" className="space-y-1.5">
              {nearby.map(({ station: s, distanceMi }) => (
                <li key={s.id}>
                  <BeachButton beach={s} detail={fmtDistance(distanceMi, unitsFor(s))} active={s.id === current.id} onPick={pick} />
                </li>
              ))}
            </ul>
            <button
              onClick={() => setNearby(null)}
              className="mt-2 w-full rounded-2xl px-4 py-2 font-body text-sm font-bold text-ocean"
            >
              All beaches ›
            </button>
          </>
        ) : (
          <>
            {/* Recently viewed — quick pick */}
            {mode === "list" && recents.filter((r) => r.id !== current.id).length > 0 && (
              <div className="mb-3">
                <h3 className="mb-1.5 px-1 font-display text-xs font-bold uppercase tracking-wide text-ocean-deep">
                  Recent
                </h3>
                <div className="flex flex-wrap gap-2">
                  {recents
                    .filter((r) => r.id !== current.id)
                    .map((r) => (
                      <button
                        key={r.id}
                        onClick={() => pick(r)}
                        className="rounded-full bg-seafoam/50 px-3 py-1.5 font-body text-sm font-semibold text-ocean-abyss transition active:scale-95"
                      >
                        {r.label}
                      </button>
                    ))}
                </div>
              </div>
            )}

            <div className="mb-3 grid grid-cols-2 gap-1 rounded-2xl bg-surface/70 p-1">
              {COUNTRIES.map(({ country: each, name }) => (
                <button
                  key={each}
                  onClick={() => setChosen(each)}
                  aria-pressed={country === each}
                  className={`rounded-xl px-3 py-2 font-body text-sm font-bold transition ${
                    country === each ? "bg-shell text-ocean-deep shadow-sm" : "text-ink-soft"
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>

            {mode === "map" ? (
              <MapPicker key={country} country={country} current={current} onSelect={pick} onResolveNearest={resolveNearest} />
            ) : country === "US" ? (
              <div className="space-y-4">
                {regions()
                  .filter(({ beaches }) => !isAustralian(beaches[0]))
                  .map(({ region, beaches }) => (
                    <div key={region}>
                      <h3 className="mb-1.5 px-1 font-display text-xs font-bold uppercase tracking-wide text-ocean-deep">
                        {region}
                      </h3>
                      <ul className="space-y-1.5">
                        {beaches.map((s) => (
                          <li key={s.id}>
                            <BeachButton beach={s} detail={exposureTag(s.exposure)} active={s.id === current.id} onPick={pick} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                <p className="px-1 text-[11px] font-body text-ink-soft/70">
                  Don&apos;t see your beach? Tap <b>Near me</b>, enter a ZIP, or drop a
                  pin on the map — it finds the closest tide station anywhere in the US.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {/* Over a hundred beaches each, so a part of the coast opens when it is tapped. */}
                {regions()
                  .filter(({ beaches }) => isAustralian(beaches[0]))
                  .map(({ region, beaches }) => (
                    <details key={region} open={region === current.region} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-2xl bg-surface/70 px-4 py-3 font-display text-sm font-bold text-ocean-deep [&::-webkit-details-marker]:hidden">
                        <span>{region}</span>
                        <span className="shrink-0 font-body text-xs font-normal text-ink-soft">
                          {beaches.length} beaches <span aria-hidden="true" className="inline-block transition group-open:rotate-90">›</span>
                        </span>
                      </summary>
                      <ul className="mt-1.5 space-y-1.5">
                        {beaches.map((s) => (
                          <li key={s.id}>
                            <BeachButton beach={s} detail={s.town ?? ""} active={s.id === current.id} onPick={pick} />
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                <p className="px-1 text-[11px] font-body text-ink-soft/70">
                  The NSW South Coast, from the Royal National Park to Cape Howe, north to south. Type a beach, a town or
                  a postcode above, or tap <b>Near me</b>.
                </p>
              </div>
            )}
          </>
        )}
        <p className="mt-4 text-center text-[11px] font-body text-ink-soft/70">
          {country === "AU"
            ? "Tides predicted from TICON-4 tidal constants. Beach names © State of New South Wales (Spatial Services)."
            : "Tide predictions from NOAA CO-OPS."}{" "}
          <Link href="/credits" className="underline">
            Credits
          </Link>
        </p>
      </div>
    </div>
  );
}
