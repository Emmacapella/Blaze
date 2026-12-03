"use client";
import { useState } from "react";
import AdSlot from "@/components/AdSlot";
import { GAME_CARDS, CHIP_EMOJI } from "@/lib/game-cards";

// All Games — every Blaze game in one full grid: earn games, the
// Tournament card and all staking cards (live + COMING SOON), with the
// same card design and category chips as the lobby. Card data is shared
// with the lobby via src/lib/game-cards.ts so the two never drift apart.
export default function AllGamesPage() {
  const [chip, setChip] = useState("All games");
  const shown = GAME_CARDS.filter((g) => chip === "All games" || g.cat === chip);

  return (
    <main style={{ minHeight: "100vh", background: "linear-gradient(160deg,#2E1065,#4C1D95 45%,#7C2D12)", color: "#fafaf9", fontFamily: "system-ui, sans-serif" }}>
      <style>{`
        .all-shell{max-width:560px;margin:0 auto;padding:18px 16px 40px}
        .all-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
        .all-art{height:104px}
        button:focus-visible, a:focus-visible{outline:3px solid #FBBF24;outline-offset:2px}
        @media (min-width:900px){
          .all-shell{max-width:1140px;padding:26px 28px 56px}
          .all-grid{grid-template-columns:repeat(4,1fr);gap:16px}
          .all-art{height:150px}
        }
      `}</style>
      <div className="all-shell">
        {/* Top bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <a href="/account" style={{ color: "#FCD34D", fontWeight: 800, fontSize: 14, textDecoration: "none" }}>← Lobby</a>
          <div style={{ fontWeight: 900, fontSize: 17 }}>🔥 BLAZE</div>
          <div style={{ width: 52 }} />
        </div>

        <h1 style={{ fontSize: 26, margin: "18px 0 4px" }}>🎮 All Games</h1>
        <p style={{ color: "#DDD6FE", fontSize: 13.5, margin: "0 0 6px" }}>{GAME_CARDS.length} games — earn tokens in the earn games, or stake points in the staking games.</p>

        <AdSlot placement="top" />

        {/* Category chips — same filter as the lobby */}
        <div style={{ display: "flex", gap: 8, marginTop: 20, overflowX: "auto", paddingBottom: 4 }} role="group" aria-label="Filter games by category">
          {["All games", ...Array.from(new Set(GAME_CARDS.map((g) => g.cat)))].map((c) => (
            <button key={c} onClick={() => setChip(c)} aria-pressed={chip === c} style={{ whiteSpace: "nowrap", padding: "8px 14px", borderRadius: 999, fontSize: 13.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", background: chip === c ? "#f97316" : "rgba(255,255,255,.16)", color: chip === c ? "#1c0a00" : "#ffffff", border: "1px solid rgba(255,255,255,.35)" }}>{CHIP_EMOJI[c] ?? "🎮"} {c}</button>
          ))}
        </div>

        <AdSlot placement="mid" count={2} />
        {/* Full grid */}
        <div className="all-grid" style={{ marginTop: 16 }}>
          {shown.map((g) => (
            <a key={g.href} href={g.href} style={{ textDecoration: "none", color: "#fafaf9", borderRadius: 18, overflow: "hidden", background: "linear-gradient(170deg,#4338CA,#6D28D9)", border: "1px solid rgba(255,255,255,.35)", display: "block" }}>
              <div className="all-art" style={{ background: g.grad, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
                {"artSvg" in g && g.artSvg ? (
                  <span aria-hidden="true" style={{ position: "absolute", inset: 0, display: "block" }} dangerouslySetInnerHTML={{ __html: g.artSvg }} />
                ) : (
                  <span style={{ fontSize: 52, filter: "drop-shadow(0 6px 10px rgba(0,0,0,.45))" }}>{g.art}</span>
                )}
                <span style={{ position: "absolute", top: 8, left: 8, background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 10, fontWeight: 900, padding: "3px 8px", borderRadius: 999 }}>{g.badge}</span>
                <span style={{ position: "absolute", bottom: 8, right: 8, background: "#fafaf9", color: "#111", fontSize: 11, fontWeight: 900, padding: "4px 10px", borderRadius: 999 }}>{"soon" in g && g.soon ? "🔜 SOON" : "▶ PLAY"}</span>
              </div>
              <div style={{ padding: "10px 12px 12px" }}>
                <div style={{ fontWeight: 800, fontSize: 15.5 }}>{g.name}</div>
                <div style={{ color: "#C7D2FE", fontSize: 11.5, fontWeight: 700, letterSpacing: 0.4 }}>{g.tag}</div>
                <div style={{ color: "#E0E7FF", fontSize: 12, marginTop: 3 }}>{"sub" in g && g.sub ? g.sub : "Earn tokens every game"}</div>
              </div>
            </a>
          ))}
        </div>

        <AdSlot placement="mid" count={2} />
        <AdSlot placement="bottom" />
      </div>
    </main>
  );
}
