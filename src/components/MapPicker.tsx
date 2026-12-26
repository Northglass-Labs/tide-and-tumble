"use client";

import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { STATIONS, type ActiveStation } from "@/lib/stations";
import { isAustralian } from "@/lib/australia";
import type { Country } from "./BeachPicker";

// Lightweight emoji pins so we don't depend on image assets.
const pin = (emoji: string) =>
  L.divIcon({
    html: `<div style="font-size:22px;line-height:22px">${emoji}</div>`,
    className: "obx-pin",
    iconSize: [22, 22],
    iconAnchor: [11, 22],
  });

function ClickCatcher({
  onPick,
}: {
  onPick: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      onPick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

/** Where the map opens: the US view at the Outer Banks, Australia's at the current beach or over the whole coast. */
function startingView(country: Country, current: ActiveStation): { center: [number, number]; zoom: number } {
  if (country === "US") return { center: [35.7, -75.6], zoom: 6 };
  return isAustralian(current)
    ? { center: [current.lat, current.lng], zoom: 11 }
    : { center: [-35.7, 150.4], zoom: 7 };
}

export default function MapPicker({
  country,
  current,
  onSelect,
  onResolveNearest,
}: {
  country: Country;
  current: ActiveStation;
  onSelect: (s: ActiveStation) => void;
  onResolveNearest: (lat: number, lng: number, label?: string) => void;
}) {
  // Curated beach markers for quick picking.
  const seen = new Set<string>();
  const markers = STATIONS.filter((s) => {
    if (isAustralian(s) !== (country === "AU")) return false;
    const key = `${s.lat},${s.lng}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return (
    <div>
      <div className="h-72 w-full overflow-hidden rounded-2xl">
        <MapContainer
          {...startingView(country, current)}
          scrollWheelZoom={false}
          style={{ height: "100%", width: "100%" }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {/* Tap anywhere → find the nearest tide station to that point. */}
          <ClickCatcher onPick={(lat, lng) => onResolveNearest(lat, lng)} />
          {markers.map((s) => (
            <Marker
              key={s.id}
              position={[s.lat, s.lng]}
              icon={pin("🏖️")}
              eventHandlers={{ click: () => onSelect(s) }}
            />
          ))}
        </MapContainer>
      </div>
      <p className="mt-1 px-1 text-[11px] font-body text-ink-soft/70">
        Tap a 🏖️ for {country === "AU" ? "that" : "a curated"} beach, or tap anywhere to find the closest{" "}
        {country === "AU" ? "one" : "tide station"}.
      </p>
    </div>
  );
}
