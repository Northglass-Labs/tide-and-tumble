export type SafetyStatus = "loading" | "fresh" | "stale" | "unavailable";

interface DataFreshnessNoticeProps {
  offline: boolean;
  /** What the National Weather Service answered; it does not cover Australia. */
  safetyStatus: SafetyStatus;
  tideCachedAt: number | null;
  /** An Australian beach: its tides need no connection, and this app has no warnings for it. */
  australian?: boolean;
  /** An Australian beach in a river or lake entrance. */
  entrance?: boolean;
}

const LINK = "font-bold text-ocean-deep underline";

/** Always shown at an Australian beach, so that no warning here is never read as no danger. */
function AustralianSafety({ entrance }: { entrance: boolean }) {
  return (
    <div
      role="note"
      className="mx-5 mb-2 rounded-2xl border border-coral/40 bg-coral-soft/25 px-3.5 py-2 font-body text-xs text-ink"
    >
      <p className="font-bold">This app has no beach warnings for Australia.</p>
      <p className="mt-0.5 text-ink-soft">
        Most beaches on this coast have no lifeguards, and rips are common. Swim where it is patrolled, between the red and
        yellow flags, and keep out of river and lake entrances, above all as the tide goes out.
        {entrance && " This beach is in one of those entrances, where the outgoing tide runs fast."}
      </p>
      <p className="mt-0.5 text-ink-soft">
        Check{" "}
        <a href="https://beachsafe.org.au/" target="_blank" rel="noopener noreferrer" className={LINK}>
          BeachSafe
        </a>{" "}
        for patrol times and the{" "}
        <a
          href="https://www.bom.gov.au/weather-and-climate/warnings-and-alerts"
          target="_blank"
          rel="noopener noreferrer"
          className={LINK}
        >
          Bureau of Meteorology
        </a>{" "}
        for surf warnings.
      </p>
    </div>
  );
}

export default function DataFreshnessNotice({
  offline,
  safetyStatus,
  tideCachedAt,
  australian = false,
  entrance = false,
}: DataFreshnessNoticeProps) {
  if (australian) {
    return (
      <>
        <AustralianSafety entrance={entrance} />
        {offline && (
          <div
            role="status"
            aria-live="polite"
            className="mx-5 mb-2 rounded-2xl border border-ocean/30 bg-ocean/10 px-3.5 py-2 font-body text-xs text-ink"
          >
            <p className="font-bold">Offline</p>
            <p className="mt-0.5 text-ink-soft">
              Tide times are worked out on your device, so they still hold. Surf, wind, water temperature and the UV index
              need a connection.
            </p>
          </div>
        )}
      </>
    );
  }

  const savedTime =
    tideCachedAt == null
      ? null
      : new Date(tideCachedAt).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        });

  return (
    <>
      {/* The static page is this loading state; without JavaScript it never changes. */}
      <noscript>
        <style>{"[data-needs-script]{display:none}"}</style>
        <p className="mx-5 mb-2 rounded-2xl border border-coral/40 bg-coral-soft/25 px-3.5 py-2 font-body text-xs text-ink">
          Beach warnings need JavaScript. Check the National Weather Service at weather.gov and the local lifeguards
          before entering the water.
        </p>
      </noscript>

      {safetyStatus === "loading" && !offline && (
        <p
          role="status"
          aria-live="polite"
          data-needs-script=""
          className="mx-5 mb-2 px-3.5 font-body text-xs text-ink-soft"
        >
          Checking NWS beach warnings…
        </p>
      )}

      {(offline || tideCachedAt != null) && (
        <div
          role="status"
          aria-live="polite"
          className="mx-5 mb-2 rounded-2xl border border-ocean/30 bg-ocean/10 px-3.5 py-2 font-body text-xs text-ink"
        >
          <p className="font-bold">Offline</p>
          <p className="mt-0.5 text-ink-soft">
            {savedTime
              ? `Showing saved tide predictions from ${savedTime}. Live marine and
                beach-safety data requires a connection.`
              : "Reconnect for live tide, marine, and beach-safety data."}
          </p>
        </div>
      )}

      {(safetyStatus === "stale" || safetyStatus === "unavailable") && (
        <div
          role="alert"
          className="mx-5 mb-2 rounded-2xl border border-coral/40 bg-coral-soft/25 px-3.5 py-2 font-body text-xs text-ink"
        >
          <p className="font-bold text-coral">
            {safetyStatus === "stale"
              ? "Beach safety data could not be refreshed."
              : "Beach safety data is unavailable."}
          </p>
          <p className="mt-0.5 text-ink-soft">
            Treat displayed advisories as outdated and check the NWS or a local
            lifeguard before entering the water.
          </p>
        </div>
      )}
    </>
  );
}
