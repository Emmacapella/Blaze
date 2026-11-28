import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Public marketing pages are crawlable; the signed-in app, admin and the API
// are not (nothing there is useful in search results, and admin/API paths
// shouldn't be advertised).
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api/",
        "/admin",
        "/account",
        "/profile",
        "/wallet",
        "/payouts",
        "/games/",
        "/forgot-password",
        "/reset-password",
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
