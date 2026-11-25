/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      { source: "/", destination: "/parts/blaze-home.html" },
      { source: "/ads-demo", destination: "/parts/ads.html" },
      { source: "/payouts", destination: "/parts/payouts/index.html" },
      { source: "/admin", destination: "/parts/admin.html" },
    ];
  },
};
export default nextConfig;
