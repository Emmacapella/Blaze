import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Blaze — Play. Earn points. Convert to data or USDT.",
  description: "Play light games, earn points, convert to mobile data or USDT. Weekly tournament, top 20 win USDT prizes.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
