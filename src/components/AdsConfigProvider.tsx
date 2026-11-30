"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { normalizeAdsConfig, type AdsConfig } from "@/lib/ads";

// Part 8 — server-rendered ads config (Emmanuel, 30 Nov 2026: the promo→ad
// flash must be GONE, not just shortened — "it should load the ads
// directly"). The root layout (a server component) reads the ads config
// from admin_settings on the server and passes it here as `initial`, so
// AdSlot's very first render — including the server-rendered HTML — already
// uses the real config and contains the ad frames. No promo-first paint on
// any visit, first or repeat.
//
// The client still refetches GET /api/public-config on mount and the fresh
// result replaces state (and rewrites the device cache AdSlot keeps), so
// settings changes and the enabled=false kill switch propagate on the next
// page load exactly as before. If the server fetch failed, `initial` is
// null and this provider simply behaves like the old client-only flow
// (empty reserved space until the fetch lands) — a page render never
// breaks over ads.
//
// Context value is `undefined` when no provider is mounted, so AdSlot can
// tell "no provider" apart from "provider whose server fetch failed".
const AdsConfigContext = createContext<AdsConfig | null | undefined>(undefined);

export function useAdsConfig(): AdsConfig | null | undefined {
  return useContext(AdsConfigContext);
}

export default function AdsConfigProvider({
  initial,
  children,
}: {
  initial: AdsConfig | null;
  children: ReactNode;
}) {
  const [cfg, setCfg] = useState<AdsConfig | null>(initial);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/public-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled) return;
        const fresh = normalizeAdsConfig(j?.ads);
        setCfg(fresh);
        try {
          window.localStorage.setItem("blaze-ads-config", JSON.stringify({ savedAt: Date.now(), config: fresh }));
        } catch {
          // Cache is an optimisation, never required.
        }
      })
      .catch(() => {
        // Keep the server-provided (or null) config — ads never break a page.
      });
    return () => { cancelled = true; };
  }, []);

  return <AdsConfigContext.Provider value={cfg}>{children}</AdsConfigContext.Provider>;
}
