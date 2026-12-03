/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Don't advertise the framework in every response.
  poweredByHeader: false,
  async redirects() {
    return [
      // The day-one Integration Hub is retired — /hub is the real lobby now.
      { source: "/hub", destination: "/account", permanent: false },
      // The homepage is served at "/" (rewrite below). Keep its underlying
      // file path from being indexed as a duplicate page.
      { source: "/parts/blaze-home.html", destination: "/", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // HTTPS-only for a year. (No includeSubDomains/preload on purpose:
          // that is irreversible-ish and should wait for the custom domain.)
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          // Content-Security-Policy (Security Review M8): our own origin
          // only, plus the ad-frame origin for AdSlot iframes and Google
          // Fonts (the homepage stylesheet). 'unsafe-inline' is required
          // for Next's inline runtime scripts/styles and the static
          // homepage's inline script — no nonce infrastructure exists.
          {
            key: "Content-Security-Policy",
            value:
              "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co; frame-src 'self' https://blaze-ads.vercel.app; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
          },
        ],
      },
      {
        // The ad frame document is a sandboxed, ads-only page: when it is
        // served from this origin (no frameBase configured) it must be
        // able to load the ad network's scripts and creatives, which chain
        // across their own domains. It gets its own permissive policy
        // (later entry wins for the same header key); every app page keeps
        // the strict policy above. In production the frame is served from
        // blaze-ads.vercel.app, whose own headers govern it there.
        source: "/ad-frame.html",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
  async rewrites() {
    // Only the homepage is a static file. (/admin is a real React page in
    // src/app/admin — the old rewrite to the prototype never fired because
    // real pages win over rewrites, and it pointed at a file that was
    // publicly downloadable.)
    return [{ source: "/", destination: "/parts/blaze-home.html" }];
  },
};
export default nextConfig;
