import "./globals.css";
import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { SITE_NAME, SITE_URL, SITE_DESCRIPTION } from "@/lib/site";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
  description: SITE_DESCRIPTION,
  keywords: ["Blaze", "play and earn", "earn mobile data", "reward games", "USDT tournament", "free data Nigeria", "skill games"],
  openGraph: {
    title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Blaze — Play. Earn tokens. Convert to data or USDT.",
    description: SITE_DESCRIPTION,
  },
  icons: { icon: "/favicon.svg", apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#7C3AED" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}<ServiceWorkerRegister /></body>
    </html>
  );
}
