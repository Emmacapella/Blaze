"use client";
import { useCallback, useEffect, useState } from "react";

// Bet history — the FULL staking history for the signed-in user, across
// every wager game, newest first. In-game "My bets" lists only show the
// last 20; this page walks the complete history via GET /api/wager/history
// limit/offset paging (Bearer identity only, as everywhere on Blaze).
type Bet = {
  id: string;
  game: string;
  stake: number;
  payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  createdAt: string;
};

const GAME_LABEL: Record<string, { icon: string; name: string }> = {
  crash: { icon: "🚀", name: "Crash" },
  coin_flip: { icon: "🪙", name: "Coin Flip" },
  limbo: { icon: "📈", name: "Limbo" },
  mines: { icon: "💎", name: "Mines" },
  keno: { icon: "🎱", name: "Keno" },
  hash_dice: { icon: "#️⃣", name: "Hash Dice" },
  tower: { icon: "🗼", name: "Tower Legend" },
  tower_legend: { icon: "🗼", name: "Tower Legend" },
  dice: { icon: "🎲", name: "Dice" },
  plinko: { icon: "🎯", name: "Plinko" },
  wheel: { icon: "🎡", name: "Wheel" },
  hi_lo: { icon: "🃏", name: "Hi-Lo" },
  double: { icon: "🎰", name: "Double" },
};

const PAGE_SIZE = 50;

function label(game: string) {
  return GAME_LABEL[game] ?? { icon: "🎲", name: game.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) };
}

function fmtTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " · " +
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export default function BetHistoryPage() {
  const [bets, setBets] = useState<Bet[] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (offset: number) => {
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSignedOut(true); setBets([]); return; }
    const res = await fetch(`/api/wager/history?limit=${PAGE_SIZE}&offset=${offset}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    });
    if (res.status === 401) { setSignedOut(true); setBets([]); return; }
    if (!res.ok) throw new Error("load failed");
    const data = await res.json();
    setBets((prev) => (offset === 0 ? (data.bets ?? []) : [...(prev ?? []), ...(data.bets ?? [])]));
    setNextOffset(data.page?.nextOffset ?? null);
  }, []);

  useEffect(() => {
    load(0).catch(() => { setError("Couldn't load your bet history. Pull to retry, or try again in a moment."); setBets([]); });
  }, [load]);

  const card: React.CSSProperties = { borderRadius: 16, padding: "16px", marginBottom: 14, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.10)" };

  return (
    <main style={{ minHeight: "100vh", background: "linear-gradient(160deg,#2E1065,#4C1D95 45%,#7C2D12)", color: "#fafaf9", fontFamily: "system-ui, sans-serif" }}>
      <style>{`
        .hist-shell{max-width:560px;margin:0 auto;padding:18px 16px 40px}
        button:focus-visible, a:focus-visible{outline:3px solid #FBBF24;outline-offset:2px}
        @media (min-width:900px){ .hist-shell{max-width:760px;padding:26px 28px 56px} }
      `}</style>
      <div className="hist-shell">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <a href="/profile" style={{ color: "#FCD34D", fontWeight: 800, fontSize: 14, textDecoration: "none" }}>← Profile</a>
          <div style={{ fontWeight: 900, fontSize: 17 }}>🔥 BLAZE</div>
          <div style={{ width: 60 }} />
        </div>

        <h1 style={{ fontSize: 26, margin: "18px 0 4px" }}>🎲 Bet history</h1>
        <p style={{ color: "#DDD6FE", fontSize: 13.5, margin: "0 0 16px" }}>Every staking bet you&apos;ve placed, newest first — across all wager games.</p>

        {bets === null && (
          <div style={card} role="status">Loading your bets…</div>
        )}

        {signedOut && (
          <div style={card}>
            <div style={{ fontWeight: 900, fontSize: 16, marginBottom: 4 }}>You&apos;re signed out</div>
            <p style={{ color: "#DDD6FE", fontSize: 13.5, margin: "0 0 12px" }}>Sign in to see your full bet history.</p>
            <a href="/profile" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, fontSize: 14, padding: "10px 18px", borderRadius: 999, textDecoration: "none" }}>Sign in</a>
          </div>
        )}

        {error && !signedOut && (
          <div style={{ ...card, background: "rgba(127,29,29,.45)" }}>{error}</div>
        )}

        {bets !== null && !signedOut && bets.length === 0 && !error && (
          <div style={card}>
            <div style={{ fontWeight: 900, fontSize: 16, marginBottom: 4 }}>No bets yet</div>
            <p style={{ color: "#DDD6FE", fontSize: 13.5, margin: "0 0 12px" }}>Stake points in Crash, Limbo, Coin Flip, Mines and more — every bet lands here.</p>
            <a href="/games" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, fontSize: 14, padding: "10px 18px", borderRadius: 999, textDecoration: "none" }}>Browse games</a>
          </div>
        )}

        {bets !== null && bets.length > 0 && (
          <div style={{ borderRadius: 16, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.10)", overflow: "hidden", marginBottom: 14 }}>
            {bets.map((b, i) => {
              const g = label(b.game);
              const inPlay = b.state === "placed";
              const won = !inPlay && b.payout > 0;
              const net = b.payout - b.stake;
              const mult = won && b.stake > 0 ? `×${(b.payout / b.stake).toFixed(2)}` : null;
              return (
                <div key={b.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 16px", borderTop: i === 0 ? "none" : "1px solid rgba(255,255,255,.18)" }}>
                  <span style={{ fontSize: 22, width: 30, textAlign: "center", flexShrink: 0 }} aria-hidden="true">{g.icon}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontWeight: 800, fontSize: 14.5 }}>{g.name}</span>
                    <span style={{ display: "block", color: "#DDD6FE", fontSize: 12 }}>{fmtTime(b.createdAt)} · Stake {b.stake} pts{mult ? ` · ${mult}` : ""}</span>
                  </span>
                  {inPlay ? (
                    <span style={{ fontWeight: 900, fontSize: 13.5, color: "#FBBF24", whiteSpace: "nowrap" }}>In play</span>
                  ) : won ? (
                    <span style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <span style={{ display: "block", fontWeight: 900, fontSize: 14.5, color: "#4ADE80" }}>+{net} pts</span>
                      <span style={{ display: "block", color: "#DDD6FE", fontSize: 11.5 }}>Won {b.payout} pts</span>
                    </span>
                  ) : (
                    <span style={{ fontWeight: 900, fontSize: 14.5, color: "#F87171", whiteSpace: "nowrap" }}>−{b.stake} pts</span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {nextOffset !== null && bets !== null && bets.length > 0 && (
          <button
            onClick={() => { setLoadingMore(true); load(nextOffset).catch(() => setError("Couldn't load more bets. Try again.")).finally(() => setLoadingMore(false)); }}
            disabled={loadingMore}
            style={{ width: "100%", padding: "13px", borderRadius: 999, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.16)", color: "#fff", fontWeight: 900, fontSize: 14.5, cursor: "pointer", fontFamily: "inherit", opacity: loadingMore ? 0.55 : 1 }}
          >
            {loadingMore ? "Loading…" : "Show more"}
          </button>
        )}
      </div>
    </main>
  );
}
