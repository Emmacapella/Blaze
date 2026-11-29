"use client";

import { useEffect, useState } from "react";
import AdSlot from "@/components/AdSlot";

// Dice — placeholder page ONLY (Part 22, Emmanuel 29 Nov 2026).
// Dice is a staking game (stake points, pick a target and roll over it
// to win) — different from the earn-only games. The engine design
// (calculations, how it plays) comes in a later brief after Emmanuel's
// design session. This page deliberately has NO betting UI, NO inputs,
// NO score submission and NO entry in src/lib/games.ts or any API — it
// only makes the game visible in the lobby until the real,
// server-controlled engine is built.
export default function DicePage() {
  const [mounted, setMounted] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    setMounted(true);
    const token = localStorage.getItem("blaze_token");
    if (token) {
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
  }, []);

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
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
        <div style={{ fontSize: 40 }} aria-hidden="true">🎲</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Dice</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Stake your points, pick a target and roll over it to win. The riskier the target, the bigger the multiplier.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 44 }} aria-hidden="true">🚧</div>
          <h2 style={{ margin: "10px 0 6px", fontSize: 24 }}>Under Maintenance</h2>
          <p style={{ color: "#facc15", fontWeight: 800, margin: "0 0 14px", fontSize: 17 }}>Dice is coming soon</p>
          <p style={{ color: "#d6d3d1", lineHeight: 1.6, margin: "0 auto", maxWidth: 460 }}>
            Stake your points, pick a target and roll over it to win. The riskier
            the target, the bigger the multiplier. We&apos;re building it now, so
            check back soon.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 22, flexWrap: "wrap" }}>
            <a href="/account" aria-label="Back to games" style={{ background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Back to games</a>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
          </div>
        </div>
      )}

      <AdSlot placement="bottom" />
    </main>
  );
}
