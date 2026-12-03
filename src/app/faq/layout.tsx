import type { Metadata } from "next";
import { SITE_NAME, SITE_URL } from "@/lib/site";

// The FAQ page is a client component (live conversion rate), so its
// page-level metadata lives in this layout.
const DESCRIPTION =
  "Blaze questions answered: how earning works, tokens vs points, converting to mobile data, naira or USDT, the weekly tournament and the one-account-per-device rule.";

export const metadata: Metadata = {
  title: "FAQ — Blaze",
  description: DESCRIPTION,
  openGraph: {
    title: "FAQ — Blaze",
    description: DESCRIPTION,
    url: `${SITE_URL}/faq`,
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: { card: "summary", title: "FAQ — Blaze", description: DESCRIPTION },
};

export default function FaqLayout({ children }: { children: React.ReactNode }) {
  return children;
}
