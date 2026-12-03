import type { Metadata } from "next";
import { SITE_NAME, SITE_URL } from "@/lib/site";

// The Contact page is a client component (the support form), so its
// page-level metadata lives in this layout.
const DESCRIPTION =
  "Contact the Blaze team: send a support message about your account, a payout or anything else, and we'll get back to you.";

export const metadata: Metadata = {
  title: "Contact — Blaze",
  description: DESCRIPTION,
  openGraph: {
    title: "Contact — Blaze",
    description: DESCRIPTION,
    url: `${SITE_URL}/contact`,
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: { card: "summary", title: "Contact — Blaze", description: DESCRIPTION },
};

export default function ContactLayout({ children }: { children: React.ReactNode }) {
  return children;
}
