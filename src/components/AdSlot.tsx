"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { adsActive, normalizeAdsConfig, DEFAULT_ADS_CONFIG, type AdBannerUnit, type AdsConfig } from "@/lib/ads";
import { useAdsConfig } from "@/components/AdsConfigProvider";

// Standard Blaze ad slots — placement rules set by Emmanuel (26 Nov 2026;
// REDISTRIBUTED 2 Dec 2026 after he played the live site: the total stays
// 12 units per ad page, but no more than 6 may sit at the bottom — the
// rest move into the natural seams between sections, where players can
// scroll past them):
//   - Homepage: NO ads, ever.
//   - Wallet, tournament, payouts: 2 units at the top, 4 in mid-page
//     seams between the cards, and 6 at the bottom — 12 total.
//   - GAME PAGES carry 14 units at ALL times (Emmanuel, 3 Dec 2026 —
//     supersedes the 2 Dec two-state counts; no phase-conditional
//     counts any more): top 2 + bottom 6 fixed, mid seams 6. Earn
//     games: a constant 3 below the game panel + 3 below the
//     leaderboard. Wager games: the mid 6 split as 3 inside the game
//     component above its My bets section (mounted by the game parts)
//     + 3 in the page shell below the component. NEVER inside the
//     gameplay surface itself.
//   - Lobby (/account): 6 units in a mid-page seam + 6 at the bottom.
//   - LIGHT above all: ads must never consume more data than users earn.
//
// Part 8 (30 Nov 2026) — Adsterra integration, config-driven:
//   Ad configuration comes from admin_settings key "ads", served publicly
//   by GET /api/public-config (see src/lib/ads.ts for the exact shape).
//   Emmanuel's hard rule: "The ads have their own spaces and they only
//   display on their own spaces." So:
//   - DISPLAY BANNERS ONLY (the native unit was diagnosed 30 Nov 2026:
//     its loader fetches creatives but never renders them, including with
//     Adsterra's own snippet standalone — and Emmanuel removed it from
//     the config; every cell below is a banner cell). No popunder, no
//     Social Bar, no in-page push, no Smartlink, no site-wide head
//     scripts — ever.
//   - Each unit's invoke script runs inside that unit's own SANDBOXED
//     iframe, inside this slot's fixed-size, overflow-hidden container.
//     Nothing an advertiser serves can escape the space. CLICKS: the
//     cross-origin sandbox (below) also allows popups, so a genuine
//     player click opens the advertiser in a NEW TAB — the standard
//     banner behaviour (Emmanuel, 2 Dec 2026: clicks that go nowhere are
//     a defect — his dashboard counted 15 clicks on 286 impressions
//     while no click ever landed, which drags CPM down and zeroes
//     pay-per-action campaigns; he chose the fix for the higher
//     revenue). Top navigation is deliberately NOT granted: an ad can
//     never hijack or replace the Blaze page itself. Ad code still
//     cannot touch the parent page's DOM — it is cross-origin.
//   - Units load LAZILY, per cell: each cell's frame src is assigned
//     only when THAT cell approaches the viewport (IntersectionObserver,
//     300px margin), so a 14-unit page rarely loads all 14 — the lower
//     rows of a tall stack stay unfetched until the player scrolls
//     near them.
//   - NO HOUSE PROMOS, in any state (Emmanuel, 30 Nov 2026: the old promo
//     look is "completely and absolutely removed" — if a real ad hasn't
//     loaded, the space stays blank). When ads are disabled, a unit is
//     unconfigured, or the config hasn't arrived yet, the cell renders
//     EMPTY reserved space at the unit's exact size. The kill switch
//     (flip `enabled` off in admin Settings) therefore yields blank slots.
//
// Size mapping (per slot, picked by viewport width ≤640px = mobile):
//   top slots:    728×90 desktop / 320×50 mobile   (units.topDesktop/topMobile)
//   mid + bottom + lobby: 300×250 desktop / 320×50 mobile (Adsterra
//   supplied no 320×100 for this account — the mobile stack unit is
//   the same 320×50 as topMobile; DEFAULT_ADS_CONFIG mirrors these
//   sizes so even the no-config fallback reserves the served size)
//                 (units.stackDesktop/stackMobile)
// RESERVATION IS PURE CSS (clean-up pass, 3 Dec 2026): every cell carries
// BOTH sizes as custom properties (--ad-dw/-dh desktop, --ad-mw/-mh
// mobile) and the .ad-cell rule in globals.css picks by media query, so
// the server-rendered HTML already reserves the exact size for the
// visitor's viewport — no JS size swap after hydration, no layout shift
// when a creative loads, fails, or never fills. The JS isMobile state
// now chooses only WHICH unit's creative (key) a frame requests, never
// the box it lands in.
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

// Ad frames are served from /ad-frame.html (a static page containing
// nothing but the ad snippet, which re-validates these params). Where the
// frame lives decides the sandbox (Part 8 traces, 30 Nov 2026):
// - Same-origin (no frameBase in the ads config): sandbox="allow-scripts"
//   only. Strict — but Adsterra's banner loader reads document.cookie,
//   which throws in an opaque-origin sandbox, so banners do not fill.
// - Cross-origin (frameBase set to a SEPARATE origin that serves the
//   same ad-frame.html): sandbox="allow-scripts allow-same-origin
//   allow-popups allow-popups-to-escape-sandbox". The frame gets a real
//   origin so the loader works and ads fill; the browser's cross-origin
//   policy still bars the ad code from reading or touching the parent
//   page. The popup flags exist ONLY so a player's click on an ad can
//   actually land somewhere (Emmanuel's 2 Dec decision, above): popups
//   cover target=_blank / window.open click-throughs — the standard
//   banner behaviour is a new tab — and the escape flag lets that
//   opened tab run as a normal page instead of inheriting this
//   sandbox. There is deliberately NO allow-top-navigation token: the
//   ad can never navigate the Blaze page itself, clicked or not. The
//   loader sends the parent page as its refer parameter, so Adsterra's
//   domain check still sees the approved site.
// allow-same-origin is used ONLY in the cross-origin case — on a
// same-origin frame it would hand the ad code the keys to the page.
function bannerFrameUrl(base: string, unit: AdBannerUnit): string {
  return `${base}/ad-frame.html?type=banner&key=${unit.key}&w=${unit.width}&h=${unit.height}`;
}

// Per-cell sizes for the .ad-cell CSS rule (globals.css): both the
// desktop and mobile unit dimensions travel with the cell, and CSS —
// never JS — decides which one the box is. That is what makes the
// reservation identical in the server HTML and after hydration.
function cellVars(desk: AdBannerUnit, mob: AdBannerUnit): CSSProperties {
  return {
    "--ad-dw": `${desk.width}px`, "--ad-dh": `${desk.height}px`,
    "--ad-mw": `${mob.width}px`, "--ad-mh": `${mob.height}px`,
  } as CSSProperties;
}

// Empty reserved space at a unit's exact size — what a cell shows when no
// ad is (yet) available for it. Bare on purpose: no copy, no branding.
// It deliberately wears the SAME chrome as a live frame cell (background
// + shadow) so filled, unfilled and not-yet-loaded states all read as
// one intentional design.
function EmptyCell({ desk, mob }: { desk: AdBannerUnit; mob: AdBannerUnit }) {
  return (
    <div
      aria-hidden="true"
      className="ad-cell"
      style={{
        flex: "0 1 auto", maxWidth: "100%",
        borderRadius: 12, overflow: "hidden",
        boxShadow: "0 4px 12px rgba(0,0,0,.22)", background: "rgba(255,255,255,.04)",
        ...cellVars(desk, mob),
      }}
    />
  );
}

function AdFrame({ frameUrl, sandbox, desk, mob, label }: { frameUrl: string; sandbox: string; desk: AdBannerUnit; mob: AdBannerUnit; label: string }) {
  const cellRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);

  // Per-cell lazy gate: this cell's frame src is assigned only when the
  // cell itself approaches the viewport. Until then the iframe exists
  // with no src — the reserved box is already final size, and nothing
  // is fetched for cells still far down the page.
  useEffect(() => {
    const el = cellRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNearViewport(true); return; }
    const obs = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setNearViewport(true); obs.disconnect(); } },
      { rootMargin: "300px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return (
    <div
      ref={cellRef}
      className="ad-cell"
      style={{
        flex: "0 1 auto", maxWidth: "100%",
        borderRadius: 12, overflow: "hidden", position: "relative",
        boxShadow: "0 4px 12px rgba(0,0,0,.22)", background: "rgba(255,255,255,.04)",
        ...cellVars(desk, mob),
      }}
    >
      <span style={{ position: "absolute", top: 3, left: 6, fontSize: 8, letterSpacing: 1, opacity: 0.75, fontWeight: 700, color: "#fff", zIndex: 1, pointerEvents: "none" }}>
        AD
      </span>
      <iframe
        title={label}
        src={nearViewport ? frameUrl : undefined}
        width={desk.width}
        height={desk.height}
        sandbox={sandbox}
        loading="lazy"
        style={{ border: 0, display: "block" }}
      />
    </div>
  );
}

export default function AdSlot({
  placement,
  count,
}: {
  placement: "top" | "mid" | "bottom" | "lobby";
  count?: number;
}) {
  const n = count ?? (placement === "top" ? 2 : placement === "mid" ? 4 : 6);
  // Server-rendered config (AdsConfigProvider in the root layout) is the
  // initial state, so the FIRST paint — server HTML included — already
  // renders the ad frames when ads are active. No promo→ad swap anywhere.
  const providerCfg = useAdsConfig();
  const hasProvider = providerCfg !== undefined;
  const [cfg, setCfg] = useState<AdsConfig | null>(providerCfg ?? null);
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
    // Chooses only which unit's creative a frame requests (its key and
    // the w/h the frame page validates) — the reserved BOX is CSS-sized
    // (.ad-cell) and never depends on this state.
    setIsMobile(window.matchMedia("(max-width: 640px)").matches);
    return () => { cancelled = true; };
  }, []);

  // Frames render whenever the config is active — including in the
  // server-rendered HTML. Only each frame's src waits for that cell's
  // own approach to the viewport (the gate lives in AdFrame): until
  // then the cell is an empty fixed-size box and nothing is fetched.
  const active = cfg !== null && adsActive(cfg);

  // Frame base + sandbox (see the note above the URL builders). frameBase
  // only counts when it is genuinely a DIFFERENT origin than this page —
  // if it ever pointed back at Blaze's own origin, the relaxed sandbox
  // would hand ad code same-origin reach, so that misconfiguration falls
  // back to same-origin strict mode. The frame src is only ever assigned
  // client-side after mount, so this window check always runs before any
  // frame document loads.
  const rawBase = cfg?.frameBase ?? "";
  const frameBase =
    rawBase && (typeof window === "undefined" || new URL(rawBase).origin !== window.location.origin) ? rawBase : "";
  const sandbox = frameBase
    ? "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
    : "allow-scripts";

  // What fills cell i. Banner cells only (see the header note). When a
  // unit is configured and ads are active, the cell is an ad frame whose
  // URL is fully built here (AdFrame only decides WHEN to assign it as
  // the src, per cell). In EVERY other state — loading, unconfigured,
  // disabled, error — frameUrl is undefined and the cell is EMPTY
  // reserved space at the unit's exact size. Blank is correct; there is
  // no promo fallback anywhere in this component. Both device sizes go
  // to every cell: CSS reserves the right one for the actual viewport.
  const specFor = (i: number): { frameUrl: string | undefined; desk: AdBannerUnit; mob: AdBannerUnit } => {
    const u = cfg?.units ?? DEFAULT_ADS_CONFIG.units;
    const desk = placement === "top" ? u.topDesktop : u.stackDesktop;
    const mob = placement === "top" ? u.topMobile : u.stackMobile;
    const chosen = isMobile ? mob : desk;
    return { desk, mob, frameUrl: active && chosen.key ? bannerFrameUrl(frameBase, chosen) : undefined };
  };

  return (
    <div
      data-ad-slot={placement}
      aria-label="Advertisements"
      style={{ margin: placement === "top" ? "10px 0 14px" : placement === "mid" ? "14px 0" : "14px 0 10px" }}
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
          if (spec.frameUrl === undefined) return <EmptyCell key={i} desk={spec.desk} mob={spec.mob} />;
          return <AdFrame key={i} frameUrl={spec.frameUrl} sandbox={sandbox} desk={spec.desk} mob={spec.mob} label="Advertisement" />;
        })}
      </div>
    </div>
  );
}
