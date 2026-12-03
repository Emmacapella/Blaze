import type { Metadata } from "next";
import { SITE_NAME, SITE_URL } from "@/lib/site";

// The About page is a client component (live conversion rate), so its
// page-level metadata lives in this layout.
const DESCRIPTION =
  "What Blaze is and how it works: play quick skill games, earn tokens, convert them to points and cash out as mobile data, naira or USDT. Funded by ads, not by your wallet.";

export const metadata: Metadata = {
  title: "About — Blaze",
  description: DESCRIPTION,
  openGraph: {
    title: "About — Blaze",
    description: DESCRIPTION,
    url: `${SITE_URL}/about`,
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: { card: "summary", title: "About — Blaze", description: DESCRIPTION },
};

export default function AboutLayout({ children }: { children: React.ReactNode }) {
  return children;
}
