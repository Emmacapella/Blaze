"use client";
import { useEffect, useState } from "react";

// Shared per-game weekly leaderboard (Part 7). Mount on any game page:
//   import GameLeaderboard from "@/components/GameLeaderboard";
//   <GameLeaderboard game="stroop_rush" />
// Data comes from GET /api/games/leaderboard?game=<key> — computed
// server-side from validated scores; the player's own best/rank are only
// returned when their Bearer token (blaze_token) verifies. Guests see the
// scores only, with no personal row.
type Row = { rank: number; displayName: string; country: string | null; bestScore: number; gamesPlayed: number; isYou?: boolean };
type Data = {
  game: string; gameLabel: string; weekStart: string; weekEnd: string;
  leaderboard: Row[]; signedIn: boolean;
  yourBest: number | null; yourRank: number | null; yourGamesPlayed: number | null;
};

export default function GameLeaderboard({ game }: { game: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setData(null); setError("");
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") ?? "" : "";
    fetch(`/api/games/leaderboard?game=${encodeURIComponent(game)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    })
      .then(async r => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Could not load leaderboard");
        setData(d as Data);
      })
      .catch(e => setError(e.message ?? "Could not load leaderboard"));
  }, [game]);

  const label = data?.gameLabel ?? "This game";

  return (
    <section aria-label={`${label} weekly leaderboard`} style={{ marginTop: 16, background: "#1c1917", border: "1px solid #44403c", borderRadius: 16, overflow: "hidden" }}>
      <style>{`
        a:focus-visible,button:focus-visible{outline:3px solid #fbbf24;outline-offset:2px;border-radius:8px}
        .gl-skel{background:#292524;border-radius:10px;animation:glpulse 1.2s ease-in-out infinite alternate}
        @keyframes glpulse{from{opacity:.45}to{opacity:.9}}
        @media (prefers-reduced-motion: reduce){.gl-skel{animation:none}}
      `}</style>

      {/* Bright header strip */}
      <div style={{ background: "linear-gradient(90deg,#f59e0b,#ef4444,#ec4899)", padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ fontWeight: 900, color: "#fff", fontSize: 15 }}>🏆 {label} — Weekly Top 10</div>
        <a href="/tournament" aria-label="Open the full weekly tournament leaderboard" style={{ background: "rgba(0,0,0,.35)", color: "#fff", fontWeight: 800, fontSize: 12, padding: "5px 10px", borderRadius: 999, textDecoration: "none", whiteSpace: "nowrap" }}>Tournament →</a>
      </div>

      {/* Pinned "you" row — signed-in players only */}
      {data?.signedIn && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", background: "rgba(249,115,22,.14)", borderBottom: "1px solid #44403c" }}>
          <div style={{ fontSize: 22, fontWeight: 900, color: "#fb923c", minWidth: 44 }}>{data.yourRank ? `#${data.yourRank}` : "—"}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 900, fontSize: 14.5 }}>You</div>
            <div style={{ color: "#d6d3d1", fontSize: 12 }}>
              {data.yourBest !== null
                ? <>Best this week: <b style={{ color: "#fb923c" }}>{data.yourBest.toLocaleString()}</b> · {data.yourGamesPlayed} game{data.yourGamesPlayed === 1 ? "" : "s"} played</>
                : "No score yet this week — play a round to get on this board."}
            </div>
          </div>
        </div>
      )}

      {error && <div role="alert" style={{ padding: "12px 14px", color: "#fca5a5", fontSize: 13.5 }}>{error}</div>}

      {!data && !error && (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={`Loading ${label} leaderboard`} style={{ padding: "12px 14px" }}>
          <div className="gl-skel" style={{ height: 34, marginBottom: 8 }} aria-hidden="true" />
          <div className="gl-skel" style={{ height: 34, marginBottom: 8 }} aria-hidden="true" />
          <div className="gl-skel" style={{ height: 34 }} aria-hidden="true" />
          <span style={{ color: "#a8a29e", fontSize: 12.5 }}>Loading leaderboard…</span>
        </div>
      )}

      {data && data.leaderboard.length === 0 && (
        <div style={{ padding: "16px 14px", textAlign: "center" }}>
          <div style={{ fontSize: 26 }} aria-hidden="true">🔥</div>
          <div style={{ fontWeight: 800, marginTop: 4 }}>No scores yet this week</div>
          <div style={{ color: "#d6d3d1", fontSize: 13 }}>Be the first on this board — finish a round and your score lands here.</div>
        </div>
      )}

      {data && data.leaderboard.length > 0 && (
        <div role="table" aria-label={`${label} top 10 this week`}>
          <div role="row" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0,0,0,0)", whiteSpace: "nowrap" }}>
            <span role="columnheader">Rank</span><span role="columnheader">Player</span><span role="columnheader">Best score</span>
          </div>
          {data.leaderboard.map(r => (
            <div key={r.rank} role="row" style={{
              display: "flex", alignItems: "center", gap: 12, padding: "9px 14px",
              borderTop: "1px solid #292524",
              background: r.isYou ? "rgba(249,115,22,.14)" : "transparent",
            }}>
              <div role="cell" style={{ width: 34, fontWeight: 900, color: r.isYou ? "#fb923c" : "#d6d3d1", fontSize: 14 }}>
                {r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : r.rank}
              </div>
              <div role="cell" style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.isYou ? `You (${r.displayName})` : r.displayName}</div>
                <div style={{ color: "#a8a29e", fontSize: 11.5 }}>{r.country ?? ""} · {r.gamesPlayed} game{r.gamesPlayed === 1 ? "" : "s"}</div>
              </div>
              <div role="cell" style={{ fontWeight: 900, color: "#fb923c", fontSize: 15 }}>{r.bestScore.toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}

      <div style={{ padding: "9px 14px", color: "#a8a29e", fontSize: 11.5, borderTop: "1px solid #292524" }}>
        Ranked by best validated score this week (Mon 00:00 UTC). Scores count toward the <a href="/tournament" style={{ color: "#fb923c", fontWeight: 700 }}>weekly tournament</a> too.
      </div>
    </section>
  );
}
