/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      { source: "/", destination: "/parts/blaze-home.html" },
      { source: "/account", destination: "/parts/accounts/index.html" },
      { source: "/wallet", destination: "/parts/wallet.html" },
      { source: "/games/stroop-rush", destination: "/parts/stroop-rush.html" },
      { source: "/games/pattern-recall", destination: "/parts/pattern-recall.html" },
      { source: "/games/perfect-timing", destination: "/parts/perfect-timing.html" },
      { source: "/tournament", destination: "/parts/tournament.html" },
      { source: "/ads-demo", destination: "/parts/ads.html" },
      { source: "/payouts", destination: "/parts/payouts/index.html" },
      { source: "/admin", destination: "/parts/admin.html" },
    ];
  },
};
export default nextConfig;
