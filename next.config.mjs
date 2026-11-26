/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      // The day-one Integration Hub is retired — /hub is the real lobby now.
      { source: "/hub", destination: "/account", permanent: false },
    ];
  },
  async rewrites() {
    return [
      { source: "/", destination: "/parts/blaze-home.html" },
      { source: "/ads-demo", destination: "/parts/ads.html" },
      { source: "/admin", destination: "/parts/admin.html" },
    ];
  },
};
export default nextConfig;
