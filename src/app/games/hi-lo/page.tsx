"use client";

import { useEffect, useState } from "react";
import AdSlot from "@/components/AdSlot";
import HiloGame from "@/components/wager/HiloGame";

// Hi-Lo — real wagering game (Part 27). The page shell (header, AdSlots,
// back-to-lobby) follows the Crash page; the centre panel is <HiloGame />,
// a display for a fully server-controlled step engine (/api/wager/*).
// The balance shown is the player's AVAILABLE points as reported by the
// server.
export default function HiLoPage() {
  const [mounted, setMounted] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => { setMounted(true); }, []);

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(1040px,94vw)} }
        button:focus-visible, a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }} aria-hidden="true">🃏</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Hi-Lo</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Higher or lower than the card showing? Every right call raises your multiplier — cash out whenever you dare, or push your luck.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && <HiloGame onBalance={setBalance} />}
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
