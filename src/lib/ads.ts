// Part 8 — Ad configuration (admin_settings key "ads").
//
// Emmanuel's hard rule (30 Nov 2026): "The ads have their own spaces and
// they only display on their own spaces." Only Adsterra DISPLAY BANNERS and
// NATIVE BANNERS exist in this config — there is deliberately no field for
// popunder, Social Bar, in-page push or Smartlink formats, and no site-wide
// script is ever loaded: AdSlot injects a unit's invoke script inside that
// unit's own sandboxed iframe, inside the slot container, nowhere else.
//
// Shape stored in admin_settings (key "ads"):
// {
//   "provider": "adsterra",
//   "enabled": false,
//   "frameBase": "",   // optional separate origin serving /ad-frame.html
//   "units": {
//     "topDesktop":   { "key": "<adsterra unit key>", "width": 728, "height": 90 },
//     "topMobile":    { "key": "<adsterra unit key>", "width": 320, "height": 50 },
//     "stackDesktop": { "key": "<adsterra unit key>", "width": 300, "height": 250 },
//     "stackMobile":  { "key": "<adsterra unit key>", "width": 320, "height": 100 },
//     "native":       { "script": "<full script URL from the native code snippet>",
//                       "container": "<container div id from the same snippet, verbatim>" }
//   }
// }
// `enabled` defaults to false and every key starts empty: with no keys
// configured the site renders house promos exactly as before, and flipping
// `enabled` off is the instant kill switch. Unit keys are public by nature
// (they appear in page source), so they are served via /api/public-config.

export type AdBannerUnit = { key: string; width: number; height: number };
export type AdNativeUnit = { script: string; container: string };

export type AdsConfig = {
  provider: string;
  enabled: boolean;
  // Optional SEPARATE origin that serves /ad-frame.html (e.g.
  // "https://blaze-ads.vercel.app"). Adsterra's banner loader reads
  // document.cookie, which throws inside a sandbox without
  // allow-same-origin — so on Blaze's own origin the loader dies. When
  // frameBase names a DIFFERENT origin, AdSlot loads the frame from
  // there with sandbox="allow-scripts allow-same-origin": the frame gets
  // a real origin (cookies work, ads fill — proven by Part 8's traces,
  // 30 Nov 2026) while cross-origin isolation still bars the ad code
  // from the parent page. The loader sends the PARENT page as its refer
  // parameter, so Adsterra's domain check still sees the approved site.
  // Empty string = same-origin frames with the strict sandbox (the
  // pre-frameBase behaviour; banners will not fill in that mode).
  frameBase: string;
  units: {
    topDesktop: AdBannerUnit;
    topMobile: AdBannerUnit;
    stackDesktop: AdBannerUnit;
    stackMobile: AdBannerUnit;
    native: AdNativeUnit;
  };
};

export const DEFAULT_ADS_CONFIG: AdsConfig = {
  provider: "adsterra",
  enabled: false,
  frameBase: "",
  units: {
    topDesktop: { key: "", width: 728, height: 90 },
    topMobile: { key: "", width: 320, height: 50 },
    stackDesktop: { key: "", width: 300, height: 250 },
    stackMobile: { key: "", width: 320, height: 100 },
    native: { script: "", container: "" },
  },
};

// Adsterra unit keys are alphanumeric tokens (32-char hex in practice).
// Anything else is rejected so a stored key can never break out of the
// invoke-script URL / atOptions object it is interpolated into.
const KEY_RE = /^[a-zA-Z0-9]{8,64}$/;
const CONTAINER_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function bannerUnit(raw: unknown, preset: AdBannerUnit): AdBannerUnit {
  const v = (raw ?? {}) as { key?: unknown; width?: unknown; height?: unknown };
  const key = typeof v.key === "string" && KEY_RE.test(v.key.trim()) ? v.key.trim() : "";
  const dim = (n: unknown, fallback: number, max: number) =>
    typeof n === "number" && Number.isFinite(n) && n >= 10 && n <= max ? Math.round(n) : fallback;
  return { key, width: dim(v.width, preset.width, 1000), height: dim(v.height, preset.height, 400) };
}

function nativeUnit(raw: unknown): AdNativeUnit {
  const v = (raw ?? {}) as { script?: unknown; container?: unknown };
  const scriptRaw = typeof v.script === "string" ? v.script.trim() : "";
  // The native script URL is accepted in either form Adsterra issues: the
  // older ".../invoke.js" address or the newer path-style address (e.g.
  // "https://bauval.org/21/<hash>"). It must be https (or protocol-relative)
  // and contain no quotes, angle brackets or whitespace, so it can never
  // break out of the src attribute / sandboxed ad frame it is placed in. The
  // value only ever comes from Emmanuel's own admin_settings.
  const script =
    (scriptRaw.startsWith("https://") || scriptRaw.startsWith("//")) && !/["'<>\s]/.test(scriptRaw)
      ? scriptRaw
      : "";
  const container = typeof v.container === "string" && CONTAINER_RE.test(v.container.trim()) ? v.container.trim() : "";
  // Both halves come from the same Adsterra snippet; one without the other
  // can never render, so treat a half-configured native unit as absent.
  return script && container ? { script, container } : { script: "", container: "" };
}

// A frame base must be a bare https origin — scheme + host (+ optional
// port), no path, query or credentials — so it can only ever prefix the
// fixed "/ad-frame.html?..." path AdSlot builds.
const FRAME_BASE_RE = /^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/;

function frameBase(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const v = raw.trim().replace(/\/+$/, "");
  return FRAME_BASE_RE.test(v) ? v : "";
}

/** Validate/normalise whatever is stored in admin_settings into a safe config. */
export function normalizeAdsConfig(raw: unknown): AdsConfig {
  const v = (raw ?? {}) as { provider?: unknown; enabled?: unknown; frameBase?: unknown; units?: unknown };
  const units = (v.units ?? {}) as Record<string, unknown>;
  return {
    provider: typeof v.provider === "string" && v.provider ? v.provider : "adsterra",
    enabled: v.enabled === true,
    frameBase: frameBase(v.frameBase),
    units: {
      topDesktop: bannerUnit(units.topDesktop, DEFAULT_ADS_CONFIG.units.topDesktop),
      topMobile: bannerUnit(units.topMobile, DEFAULT_ADS_CONFIG.units.topMobile),
      stackDesktop: bannerUnit(units.stackDesktop, DEFAULT_ADS_CONFIG.units.stackDesktop),
      stackMobile: bannerUnit(units.stackMobile, DEFAULT_ADS_CONFIG.units.stackMobile),
      native: nativeUnit(units.native),
    },
  };
}

/** True when the config can actually serve at least one real ad unit. */
export function adsActive(cfg: AdsConfig): boolean {
  if (!cfg.enabled || cfg.provider !== "adsterra") return false;
  const u = cfg.units;
  return Boolean(u.topDesktop.key || u.topMobile.key || u.stackDesktop.key || u.stackMobile.key || u.native.script);
}
