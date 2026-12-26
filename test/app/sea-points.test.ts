import { describe, expect, test } from "vitest";
import { AU_BEACHES } from "@/lib/australia";
import { seaPointFor } from "@/lib/marine-australia";
import { distanceMiles } from "@/lib/stations";

describe("the points at sea an Australian beach's conditions are read at", () => {
  test("are offshore of the beach, never far along the coast", () => {
    for (const beach of AU_BEACHES) {
      const point = seaPointFor(beach);
      expect(Math.abs(point.lat - beach.lat), beach.label).toBeLessThan(0.45);
      expect(point.lng, beach.label).toBeGreaterThan(beach.lng - 0.15);
      expect(distanceMiles(beach.lat, beach.lng, point.lat, point.lng), beach.label).toBeLessThan(45);
      expect(distanceMiles(beach.lat, beach.lng, point.water.lat, point.water.lng), beach.label).toBeLessThan(30);
    }
  });
});
