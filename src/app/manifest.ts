import type { MetadataRoute } from "next";

// Written once at build time into the static export.
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tide & Tumble — Beach Tide Charts",
    short_name: "Tide & Tumble",
    description:
      "A whimsical, live tide chart for US beaches and Australia's South Coast — see the tide roll in or slip out.",
    start_url: "/",
    display: "standalone",
    background_color: "#e8f7f5",
    theme_color: "#bfe9f2",
    orientation: "portrait",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
