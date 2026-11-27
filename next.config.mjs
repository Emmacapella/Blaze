/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      // The day-one Integration Hub is retired — /hub is the real lobby now.
      { source: "/hub", destination: "/account", permanent: false },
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
        ],
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/", destination: "/parts/blaze-home.html" },
      { source: "/admin", destination: "/parts/admin.html" },
    ];
  },
};
export default nextConfig;
