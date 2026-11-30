import "./globals.css";
import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { SITE_NAME, SITE_URL, SITE_DESCRIPTION } from "@/lib/site";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import AdsConfigProvider from "@/components/AdsConfigProvider";
import { createServiceSupabase } from "@/lib/supabase";
import { normalizeAdsConfig, type AdsConfig } from "@/lib/ads";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
  description: SITE_DESCRIPTION,
  keywords: ["Blaze", "play and earn", "earn mobile data", "reward games", "USDT tournament", "free data Nigeria", "skill games"],
  openGraph: {
    title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
    description: SITE_DESCRIPTION,
  },
  icons: { icon: "/favicon.svg", apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#7C3AED" };

// Part 8: read the ads config on the SERVER so the first paint already
// contains the ad frames (no promo→ad flash). createServiceSupabase fetches
// with cache:"no-store" (the split-brain rule), so this is always the live
// settings value. Any failure returns null and the client falls back to the
// old behaviour (empty slots + client fetch) — ads must never break a render.
// The homepage stays ad-free by rule: it simply contains no AdSlot.
async function serverAdsConfig(): Promise<AdsConfig | null> {
  try {
    const svc = createServiceSupabase();
    if (!svc) return null;
    const { data, error } = await svc.from("admin_settings").select("value").eq("key", "ads").maybeSingle();
    if (error || !data) return null;
    return normalizeAdsConfig(data.value);
  } catch {
    return null;
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const adsConfig = await serverAdsConfig();
  return (
    <html lang="en">
      <body>
        <AdsConfigProvider initial={adsConfig}>{children}</AdsConfigProvider>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
