import { describe, expect, test } from "vitest";
import { fmtDistance, fmtHeight, fmtRate, fmtTemperature, unitsFor, windSpeed } from "@/lib/units";

describe("how numbers are written for a beach", () => {
  test("US units for a NOAA station, metric for an Australian beach", () => {
    expect(unitsFor({ id: "8651370" })).toBe("us");
    expect(unitsFor({ id: "au-hyams-beach-nsw" })).toBe("metric");
  });

  test("heights and rates, with a clean zero", () => {
    expect(fmtHeight(6.25, "us")).toBe("6.3 ft");
    expect(fmtHeight(6.4, "metric")).toBe("2.0 m");
    expect(fmtHeight(-0.01, "us")).toBe("0.0 ft");
    expect(fmtHeight(-0.1, "metric")).toBe("0.0 m");
    expect(fmtRate(0.92, "us")).toBe("+0.9 ft/hr");
    expect(fmtRate(-0.92, "us")).toBe("−0.9 ft/hr");
    expect(fmtRate(0.04, "us")).toBe("±0.0 ft/hr");
    expect(fmtRate(0.92, "metric")).toBe("+28 cm/hr");
    expect(fmtRate(-0.92, "metric")).toBe("−28 cm/hr");
    expect(fmtRate(0.01, "metric")).toBe("±0 cm/hr");
  });

  test("temperature, wind and distance", () => {
    expect(fmtTemperature(71.06, "us")).toBe("71°F");
    expect(fmtTemperature(71.06, "metric")).toBe("22°C");
    expect(windSpeed(16.1, "us")).toEqual({ value: "16", unit: "mph" });
    expect(windSpeed(16.1, "metric")).toEqual({ value: "26", unit: "km/h" });
    expect(fmtDistance(3.6, "us")).toBe("4 mi");
    expect(fmtDistance(3.6, "metric")).toBe("6 km");
  });
});
