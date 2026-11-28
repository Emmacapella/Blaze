import type { MetadataRoute } from "next";
import { SITE_DESCRIPTION } from "@/lib/site";

// Web app manifest (Wave 3a) — makes Blaze installable. Served by Next at
// /manifest.webmanifest and linked automatically from the root layout's
// metadata. Colours match the bright violet public shell.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Blaze — Play. Earn. Convert.",
    short_name: "Blaze",
    description: SITE_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: "#2D1B69",
    theme_color: "#7C3AED",
    icons: [
      { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
