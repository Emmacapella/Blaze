"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { adsActive, normalizeAdsConfig, DEFAULT_ADS_CONFIG, type AdBannerUnit, type AdsConfig } from "@/lib/ads";
import { useAdsConfig } from "@/components/AdsConfigProvider";

// Standard Blaze ad slots — placement rules set by Emmanuel (26 Nov 2026,
// counts updated same day: he wants ~6-8+ units per page so revenue and
// user balances grow faster, provided data stays light and play is never
// disturbed):
//   - Homepage: NO ads, ever.
//   - Lobby (/account): a stack of 12 units at the BOTTOM only.
//   - Game pages, wallet, tournament, payouts: a small stack at the top
//     (2 units) and the main stack at the bottom (10 units) — 12 per page,
//     neatly arranged in a grid, never overlaying or interrupting gameplay.
//   - LIGHT above all: ads must never consume more data than users earn.
//
// Part 8 (30 Nov 2026) — Adsterra integration, config-driven:
//   Ad configuration comes from admin_settings key "ads", served publicly
//   by GET /api/public-config (see src/lib/ads.ts for the exact shape).
//   Emmanuel's hard rule: "The ads have their own spaces and they only
//   display on their own spaces." So:
//   - DISPLAY BANNERS + NATIVE BANNERS ONLY. No popunder, no Social Bar,
//     no in-page push, no Smartlink, no site-wide head scripts — ever.
//   - Each unit's invoke script runs inside that unit's own SANDBOXED
//     iframe (sandbox="allow-scripts" only: no popups, no top navigation,
//     no same-origin access), inside this slot's fixed-size, overflow-hidden
//     container. Nothing an advertiser serves can escape the space.
//   - Units load LAZILY: nothing is fetched until the slot approaches the
//     viewport (IntersectionObserver, 300px margin), so a 12-unit stack
//     rarely loads all 12.
//   - NO HOUSE PROMOS, in any state (Emmanuel, 30 Nov 2026: the old promo
//     look is "completely and absolutely removed" — if a real ad hasn't
//     loaded, the space stays blank). When ads are disabled, a unit is
//     unconfigured, or the config hasn't arrived yet, the cell renders
//     EMPTY reserved space at the unit's exact size. The kill switch
//     (flip `enabled` off in admin Settings) therefore yields blank slots.
//
// Size mapping (per slot, picked by viewport width ≤640px = mobile):
//   top slots:    728×90 desktop / 320×50 mobile   (units.topDesktop/topMobile)
//   bottom+lobby: 300×250 desktop / 320×100 mobile (units.stackDesktop/stackMobile)
//   native unit:  every 4th bottom/lobby cell (index 3, 7, 11) when a
//                 native unit is configured, in a 300×250 / 320×250 box.
// One config fetch per page load, shared by every AdSlot instance.
let adsConfigPromise: Promise<AdsConfig> | null = null;
function fetchAdsConfig(): Promise<AdsConfig> {
  if (!adsConfigPromise) {
    adsConfigPromise = fetch("/api/public-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => normalizeAdsConfig(j?.ads))
      .catch(() => normalizeAdsConfig(null))
      .then((cfg) => { writeCachedAdsConfig(cfg); return cfg; });
  }
  return adsConfigPromise;
}

// Device cache of the last-known ads config (Emmanuel, 30 Nov 2026): on a
// repeat visit the slots seed from this cache before first paint, so they
// render their ad frames immediately instead of sitting empty while
// /api/public-config is in flight. The fresh fetch still runs on every
// mount and ALWAYS wins when it lands — if it disables ads or drops a
// unit, that cell goes blank from that moment and the cache is rewritten.
// The cache is never trusted raw: it goes through the same
// normalizeAdsConfig validation as the server response, parsing is
// try/catch, and entries older than 24 hours are ignored. A first-ever
// visit (empty cache) behaves exactly as before.
const ADS_CACHE_KEY = "blaze-ads-config";
const ADS_CACHE_MAX_AGE_MS = 24 * 3600_000;

function readCachedAdsConfig(): AdsConfig | null {
  try {
    const raw = window.localStorage.getItem(ADS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; config?: unknown };
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > ADS_CACHE_MAX_AGE_MS) return null;
    return normalizeAdsConfig(parsed.config);
  } catch {
    return null;
  }
}

function writeCachedAdsConfig(cfg: AdsConfig) {
  try {
    window.localStorage.setItem(ADS_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), config: cfg }));
  } catch {
    // Storage full/blocked — the cache is an optimisation, never required.
  }
}

// Seed the cache synchronously before first paint (layout effect), without
// a server-rendering mismatch: on the server this is a plain effect.
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function bannerSrcDoc(unit: AdBannerUnit): string {
  const atOptions = `{ 'key': '${unit.key}', 'format': 'iframe', 'height': ${unit.height}, 'width': ${unit.width}, 'params': {} }`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}</style></head><body>` +
    `<script type="text/javascript">atOptions = ${atOptions};</script>` +
    `<script type="text/javascript" src="https://www.highperformanceformat.com/${unit.key}/invoke.js"></script>` +
    `</body></html>`
  );
}

function nativeSrcDoc(script: string, container: string): string {
  // `container` is the native snippet's container div id, copied verbatim
  // (Adsterra ids already include their "container-" prefix).
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}</style></head><body>` +
    `<script async="async" data-cfasync="false" src="${script}"></script>` +
    `<div id="${container}"></div>` +
    `</body></html>`
  );
}

// Empty reserved space at a unit's exact size — what a cell shows when no
// ad is (yet) available for it. Bare on purpose: no copy, no branding.
function EmptyCell({ width, height }: { width: number; height: number }) {
  return (
    <div
      aria-hidden="true"
      style={{
        flex: "0 1 auto", width, height, maxWidth: "100%",
        borderRadius: 12, overflow: "hidden", background: "rgba(255,255,255,.03)",
      }}
    />
  );
}

function AdFrame({ srcDoc, width, height, label }: { srcDoc: string | null; width: number; height: number; label: string }) {
  return (
    <div
      style={{
        flex: "0 1 auto", width, height, maxWidth: "100%",
        borderRadius: 12, overflow: "hidden", position: "relative",
        boxShadow: "0 4px 12px rgba(0,0,0,.22)", background: "rgba(255,255,255,.04)",
      }}
    >
      <span style={{ position: "absolute", top: 3, left: 6, fontSize: 8, letterSpacing: 1, opacity: 0.75, fontWeight: 700, color: "#fff", zIndex: 1, pointerEvents: "none" }}>
        AD
      </span>
      <iframe
        title={label}
        srcDoc={srcDoc ?? undefined}
        width={width}
        height={height}
        sandbox="allow-scripts"
        loading="lazy"
        style={{ border: 0, display: "block", maxWidth: "100%" }}
      />
    </div>
  );
}

export default function AdSlot({
  placement,
  count,
}: {
  placement: "top" | "bottom" | "lobby";
  count?: number;
}) {
  const n = count ?? (placement === "lobby" ? 12 : placement === "bottom" ? 10 : 2);
  const rootRef = useRef<HTMLDivElement>(null);
  // Server-rendered config (AdsConfigProvider in the root layout) is the
  // initial state, so the FIRST paint — server HTML included — already
  // renders the ad frames when ads are active. No promo→ad swap anywhere.
  const providerCfg = useAdsConfig();
  const hasProvider = providerCfg !== undefined;
  const [cfg, setCfg] = useState<AdsConfig | null>(providerCfg ?? null);
  const [nearViewport, setNearViewport] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  // The provider refetches on mount and its fresh value always wins
  // (kill switch / settings changes propagate immediately).
  useEffect(() => {
    if (hasProvider) setCfg(providerCfg ?? null);
  }, [providerCfg, hasProvider]);

  useIsoLayoutEffect(() => {
    let cancelled = false;
    if (!hasProvider) {
      // No provider mounted (shouldn't happen — the root layout always
      // provides one): fall back to the old flow — seed from the device
      // cache, then let the fresh config replace it.
      const cached = readCachedAdsConfig();
      if (cached) setCfg(cached);
      fetchAdsConfig().then((c) => { if (!cancelled) setCfg(c); });
    }
    setIsMobile(window.matchMedia("(max-width: 640px)").matches);
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNearViewport(true); return () => { cancelled = true; }; }
    const obs = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setNearViewport(true); obs.disconnect(); } },
      { rootMargin: "300px" },
    );
    obs.observe(el);
    return () => { cancelled = true; obs.disconnect(); };
  }, []);

  // Frames render whenever the config is active — including in the
  // server-rendered HTML. Only the invoke SCRIPT waits for the viewport:
  // until the slot approaches, the frame is an empty fixed-size box and
  // its srcDoc stays unset, so nothing is fetched early (lazy as ever).
  const active = cfg !== null && adsActive(cfg);

  // What fills cell i. When a unit is configured and ads are active, the
  // cell is an ad frame (srcDoc string once the slot nears the viewport,
  // null while the frame is still reserved). In EVERY other state —
  // loading, unconfigured, disabled, error — srcDoc is undefined and the
  // cell is EMPTY reserved space at the unit's exact size. Blank is
  // correct; there is no promo fallback anywhere in this component.
  const specFor = (i: number): { srcDoc: string | null | undefined; width: number; height: number } => {
    const u = cfg?.units ?? DEFAULT_ADS_CONFIG.units;
    if (placement === "top") {
      const b = isMobile ? u.topMobile : u.topDesktop;
      return { width: b.width, height: b.height, srcDoc: active && b.key ? (nearViewport ? bannerSrcDoc(b) : null) : undefined };
    }
    if (u.native.script && i % 4 === 3) {
      const w = isMobile ? 320 : 300;
      return { width: w, height: 250, srcDoc: active ? (nearViewport ? nativeSrcDoc(u.native.script, u.native.container) : null) : undefined };
    }
    const b = isMobile ? u.stackMobile : u.stackDesktop;
    return { width: b.width, height: b.height, srcDoc: active && b.key ? (nearViewport ? bannerSrcDoc(b) : null) : undefined };
  };

  return (
    <div
      ref={rootRef}
      data-ad-slot={placement}
      aria-label="Advertisements"
      style={{ margin: placement === "top" ? "10px 0 14px" : "14px 0 10px" }}
    >
      <div
        style={{
          fontSize: 9, letterSpacing: 1.5, fontWeight: 700,
          opacity: 0.55, marginBottom: 6, textTransform: "uppercase",
        }}
      >
        Advertisements
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
        {Array.from({ length: n }, (_, i) => {
          const spec = specFor(i);
          if (spec.srcDoc === undefined) return <EmptyCell key={i} width={spec.width} height={spec.height} />;
          return <AdFrame key={i} srcDoc={spec.srcDoc} width={spec.width} height={spec.height} label="Advertisement" />;
        })}
      </div>
    </div>
  );
}
