import { readdirSync } from "node:fs";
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
    expect(html).toContain('href="https://doi.org/10.3390/rs12233856"');
    for (const name of ["NOAA Coral Reef Watch", "CoralTemp, version 3.1", "WaveWatch III", "Global Forecast System", "PacIOOS", "National Data Buoy Center", "National Weather Service"]) {
      expect(text, name).toContain(name);
    }
  });

  test("credits MET Norway for the UV index, with its licence and what is changed, and implies no endorsement", () => {
    expect(text).toMatch(/Based on data from MET Norway, the Norwegian Meteorological Institute, licensed under CC BY 4\.0/);
    expect(html).toContain('href="https://api.met.no/"');
    expect(text).toMatch(/for a clear sky; cloud usually lowers the real one\. We round it, work out the value between two hours, and pick out the highest of each day/);
    expect(text).not.toMatch(/\bYr\b/);
  });

  test("credits every picture that asks for it", () => {
    // Four Lottie files, as Google publishes them: CC BY 4.0, unlike the still Noto emoji (Apache 2.0).
    expect(readdirSync("public/emoji").sort()).toEqual(["1f388.json", "1f419.json", "1f42c.json", "1f980.json"]);
    expect(text).toMatch(/octopus, dolphin, crab and balloon that move are Animated Noto Emoji by Google Fonts, licensed under CC BY 4\.0/);
    expect(html).toContain('href="https://googlefonts.github.io/noto-emoji-animation/"');
  });

  test("links the licence, says what was changed, and says what the predictions are not", () => {
    expect(html.match(/href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/"/g)!.length).toBeGreaterThanOrEqual(1);
    expect(text).toMatch(/We changed/);
    expect(text).toMatch(/not for navigation/i);
    expect(text).toMatch(/not an official tide table/i);
  });
});
