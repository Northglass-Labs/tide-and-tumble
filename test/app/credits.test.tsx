import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import CreditsPage from "@/app/credits/page";
import sitemap from "@/app/sitemap";
import Footer from "@/components/Footer";

const html = renderToStaticMarkup(<CreditsPage />);
const text = html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("the credits page", () => {
  test("is one tap from every page, and in the sitemap", () => {
    expect(renderToStaticMarkup(<Footer />)).toContain('href="/credits"');
    expect(sitemap().map((entry) => entry.url)).toContain("https://tideandtumble.app/credits");
  });

  test("credits the tidal constants as their licence asks, and those whose measurements they rest on", () => {
    expect(text).toContain("Hart-Davis, M., Dettmering, D., and Seitz, F. (2025). TICON-4: TIdal CONstants based on GESLA-4 sea-level records. SEANOE.");
    expect(html).toContain('href="https://doi.org/10.17882/109129"');
    expect(text).toMatch(/GESLA-4/);
    expect(html).toContain('href="https://doi.org/10.5194/essd-2026-809"');
    expect(text).toContain("Bureau of Meteorology");
    expect(text).toMatch(/None of them has checked or endorsed/);
  });

  test("gives the New South Wales Government's credit in its own words, and Geoscience Australia's", () => {
    expect(text).toContain(
      "© State of New South Wales (Spatial Services, a business unit of the Department of Customer Service NSW). For current information go to spatial.nsw.gov.au.",
    );
    expect(text).toContain("Composite Gazetteer of Australia © Commonwealth of Australia (Geoscience Australia)");
  });

  test("credits the sea conditions", () => {
    for (const name of ["NOAA Coral Reef Watch", "WaveWatch III", "Global Forecast System", "PacIOOS", "National Data Buoy Center", "National Weather Service"]) {
      expect(text, name).toContain(name);
    }
  });

  test("links the licence, says what was changed, and says what the predictions are not", () => {
    expect(html.match(/href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/"/g)!.length).toBeGreaterThanOrEqual(1);
    expect(text).toMatch(/We changed/);
    expect(text).toMatch(/not for navigation/i);
    expect(text).toMatch(/not an official tide table/i);
  });
});
