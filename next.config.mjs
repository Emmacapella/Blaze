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
