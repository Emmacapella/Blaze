/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      { source: "/", destination: "/parts/blaze-home.html" },
    ];
  },
};
export default nextConfig;
