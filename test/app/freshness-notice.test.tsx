/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import DataFreshnessNotice from "@/components/DataFreshnessNotice";

afterEach(cleanup);

describe("data freshness notice", () => {
  test("makes offline safety loss and saved tide data visible", () => {
    render(
      <DataFreshnessNotice
        offline
        safetyStatus="unavailable"
        tideCachedAt={1_750_000_000_000}
      />,
    );

    expect(screen.getByRole("status").textContent).toMatch(/offline/i);
    expect(screen.getByRole("status").textContent).toMatch(/saved tide predictions/i);
    expect(screen.getByRole("alert").textContent).toMatch(
      /beach safety data is unavailable/i,
    );
  });

  test("warns when server-seeded advisories could not be refreshed", () => {
    render(
      <DataFreshnessNotice
        offline={false}
        safetyStatus="stale"
        tideCachedAt={null}
      />,
    );

    expect(screen.getByRole("alert").textContent).toMatch(/could not be refreshed/i);
    expect(screen.getByRole("alert").textContent).toMatch(/nws|lifeguard/i);
  });

  test("stays quiet when live data is fresh", () => {
    const { container } = render(
      <DataFreshnessNotice
        offline={false}
        safetyStatus="fresh"
        tideCachedAt={null}
      />,
    );

    expect(container.textContent).toBe("");
  });

  test("says the warnings are being checked while they load, which is what the static page holds", () => {
    render(<DataFreshnessNotice offline={false} safetyStatus="loading" tideCachedAt={null} />);
    expect(screen.getByRole("status").textContent).toContain("Checking NWS beach warnings…");
  });

  test("tells a reader without JavaScript where the beach warnings are", () => {
    // The static HTML is the loading state; without JavaScript it never changes.
    const html = renderToStaticMarkup(<DataFreshnessNotice offline={false} safetyStatus="loading" tideCachedAt={null} />);
    const noscript = html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? "";
    expect(noscript).toContain("weather.gov");
    expect(noscript).toContain("lifeguard");
  });

  test("for an Australian beach, says there are no warnings here and where they are, whatever the state", () => {
    for (const safetyStatus of ["loading", "fresh", "stale", "unavailable"] as const) {
      const html = renderToStaticMarkup(
        <DataFreshnessNotice australian offline={false} safetyStatus={safetyStatus} tideCachedAt={null} />,
      );
      // The static page and the running one say the same: nothing is being checked, so nothing can seem all clear.
      expect(html).toContain("This app has no beach warnings for Australia.");
      expect(html).toContain('href="https://beachsafe.org.au/"');
      expect(html).toContain('href="https://www.bom.gov.au/weather-and-climate/warnings-and-alerts"');
      // Most of these beaches have no patrol, so the flags are something to look for, not something to count on; and
      // many an ocean beach has a river or lake mouth beside it.
      const text = html.replace(/<[^>]+>/g, "");
      expect(text).toContain("Most beaches on this coast have no lifeguards, and rips are common.");
      expect(text).toContain("Swim where it is patrolled, between the red and yellow flags, and keep out of river and lake entrances, above all as the tide goes out.");
      expect(text).toContain("Check BeachSafe for patrol times and the Bureau of Meteorology for surf warnings.");
      expect(text).not.toMatch(/This beach is in one/);
      expect(html).not.toMatch(/NWS|National Weather Service|weather\.gov|Checking|noscript/);
    }
  });

  test("for one in a river or lake entrance, warns of the outgoing tide", () => {
    const html = renderToStaticMarkup(
      <DataFreshnessNotice australian entrance offline={false} safetyStatus="loading" tideCachedAt={null} />,
    );
    expect(html).toMatch(/This beach is in one of those entrances, where the outgoing tide runs fast\./);
  });

  test("offline, says an Australian beach's tides are still right, since they are worked out on the device", () => {
    render(<DataFreshnessNotice australian offline safetyStatus="loading" tideCachedAt={null} />);
    expect(screen.getByRole("status").textContent).toMatch(/tide times are worked out on your device, so they still hold/i);
    expect(screen.getByRole("status").textContent).toMatch(/Surf, wind, water temperature and the UV index need a connection\./);
    expect(screen.getByRole("status").textContent).not.toMatch(/reconnect for live tide/i);
  });

  test("hides the checking line when JavaScript is off, since nothing will ever replace it", () => {
    const html = renderToStaticMarkup(<DataFreshnessNotice offline={false} safetyStatus="loading" tideCachedAt={null} />);
    expect(html).toMatch(/<p[^>]*data-needs-script=""[^>]*>Checking NWS beach warnings…<\/p>/);
    expect(html).toMatch(/<noscript><style>\[data-needs-script\]\{display:none\}<\/style>/);
  });
});

