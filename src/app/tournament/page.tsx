"use client";
import { useEffect, useMemo, useState } from "react";
import AdSlot from "@/components/AdSlot";

type Row = { rank: number; displayName: string; country: string | null; totalScore: number; gamesPlayed: number; isYou?: boolean };
type You = { rank: number; totalScore: number; gamesPlayed: number; displayName: string; country: string | null } | null;
type PastWinner = { rank: number; displayName: string; country: string | null; totalScore: number; gamesPlayed: number; prizeUsdt: number | null };
type PastWeek = { weekStart: string; weekEnd: string; poolUsdt: number | null; winners: PastWinner[] };
type Data = { weekStart: string; weekEnd: string; poolUsdt?: number | null; leaderboard: Row[]; you: You; signedIn: boolean; pastWeek?: PastWeek };

// Prize split — % of the weekly pool, top 20 only. Sums to 100%.
const SPLIT = [22, 14, 11, 9, 7, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4, 1.2, 1.1, 0.9, 0.8];

const fmtUsdt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const GAMES = [
  { href: "/games/stroop-rush", art: "⚡", name: "Stroop Rush", tag: "REACTION · 60S", grad: "linear-gradient(140deg,#7c3aed,#db2777)" },
  { href: "/games/pattern-recall", art: "🧠", name: "Pattern Recall", tag: "MEMORY · LEVELS", grad: "linear-gradient(140deg,#0f766e,#22c55e)" },
  { href: "/games/perfect-timing", art: "🎯", name: "Perfect Timing", tag: "PRECISION · 1 TAP", grad: "linear-gradient(140deg,#ea580c,#dc2626)" },
];

function nextMondayUTC(from = new Date()) {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const day = d.getUTCDay();
  const add = ((8 - day) % 7) || 7; // days until next Monday (if today is Monday, the coming one)
  // If today is Monday, week ends next Monday; countdown targets that.
  d.setUTCDate(d.getUTCDate() + (day === 1 ? 7 : add));
  return d;
}

function useCountdown(target: Date) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = Math.max(0, target.getTime() - now);
  const s = Math.floor(ms / 1000);
  return {
    days: Math.floor(s / 86400),
    hours: Math.floor((s % 86400) / 3600),
    mins: Math.floor((s % 3600) / 60),
    secs: s % 60,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

export default function TournamentPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const target = useMemo(() => nextMondayUTC(), []);
  const cd = useCountdown(target);

  useEffect(() => {
    const token = localStorage.getItem("blaze_token") ?? "";
    setHasToken(!!token);
    fetch("/api/tournament/leaderboard", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async r => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Could not load leaderboard");
        setData(d as Data);
      })
      .catch(() => setError("We couldn't load the leaderboard. Check your connection and try again."));
  }, [reloadKey]);

  const retry = () => { setError(""); setData(null); setReloadKey(k => k + 1); };

  const board = data?.leaderboard ?? [];
  const podium = board.slice(0, 3);
  const rest = board.slice(3, 20);
  const weekLabel = data
    ? `${new Date(data.weekStart).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })} – ${new Date(new Date(data.weekEnd).getTime() - 86400000).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })} (UTC)`
    : "";

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 96px}
        .podium{display:grid;grid-template-columns:1fr 1.15fr 1fr;gap:10px;align-items:end}
        .prize-grid{display:grid;grid-template-columns:1fr 1fr;gap:0}
        .games-grid{display:grid;grid-template-columns:1fr;gap:12px}
        a:focus-visible,button:focus-visible{outline:3px solid #fbbf24;outline-offset:2px;border-radius:8px}
        .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
        .skel{background:#292524;border-radius:12px;animation:skpulse 1.2s ease-in-out infinite alternate}
        @keyframes skpulse{from{opacity:.45}to{opacity:.9}}
        @media (prefers-reduced-motion: reduce){.skel{animation:none}}
        @media (min-width:900px){
          .shell{width:min(1140px,94vw);padding-top:36px}
          .prize-grid{grid-template-columns:1fr 1fr;column-gap:28px}
          .games-grid{grid-template-columns:repeat(3,1fr);gap:16px}
          .bottom-nav{left:50% !important;right:auto !important;transform:translateX(-50%);width:660px;border:1px solid #292524;border-bottom:none;border-radius:20px 20px 0 0}
        }
      `}</style>

      {/* Top bar */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <a href="/account" aria-label="Blaze — go to the games lobby" style={{ fontSize: 22, fontWeight: 800, color: "#fafaf9", textDecoration: "none", padding: "8px 4px", display: "inline-block" }}>🔥 BLAZE</a>
        <a href="/wallet" aria-label="Open your wallet" style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "10px 14px", minHeight: 40, display: "inline-flex", alignItems: "center", color: "#fb923c", textDecoration: "none", fontWeight: 800, fontSize: 13 }}>Wallet →</a>
      </div>

      <AdSlot placement="top" />

      {/* Hero */}
      <div style={{ position: "relative", overflow: "hidden", borderRadius: 20, padding: "20px 18px", background: "linear-gradient(120deg,#7c2d12 0%,#b91c1c 45%,#6d28d9 100%)" }}>
        <div style={{ position: "absolute", right: 20, top: 8, fontSize: 72, transform: "rotate(8deg)", opacity: .9 }}>🏆</div>
        <span style={{ background: "#dc2626", color: "#fff", fontSize: 11, fontWeight: 900, padding: "3px 9px", borderRadius: 6, letterSpacing: 1 }}>● LIVE WEEKLY</span>
        <h1 style={{ fontSize: 30, lineHeight: 1.12, margin: "12px 0 6px", maxWidth: 420 }}>Weekly Tournament</h1>
        <p style={{ color: "#ffe4e6", margin: 0, fontSize: 14, maxWidth: 430 }}>
          Open to all players. Every validated score from any Blaze game counts toward your weekly total. Top 20 share the weekly pool in USDT.
        </p>
        {weekLabel && <p style={{ color: "#fecdd3", fontSize: 12.5, fontWeight: 700, margin: "10px 0 0" }}>This week: {weekLabel}</p>}
        {data?.poolUsdt ? (
          <p style={{ margin: "10px 0 0", display: "inline-block", background: "rgba(0,0,0,.38)", border: "1px solid rgba(255,255,255,.22)", borderRadius: 10, padding: "7px 12px", fontWeight: 900, fontSize: 15 }}>
            💰 Prize pool: <span style={{ color: "#fbbf24" }}>{fmtUsdt(data.poolUsdt)} USDT</span>
          </p>
        ) : null}
        <div role="timer" aria-label={`Time left in this week's tournament: ${cd.days} days, ${cd.hours} hours, ${cd.mins} minutes, ${cd.secs} seconds`} style={{ display: "flex", gap: 8, marginTop: 14 }}>
          {[[cd.days, "DAYS"], [cd.hours, "HRS"], [cd.mins, "MIN"], [cd.secs, "SEC"]].map(([v, l]) => (
            <div key={l as string} style={{ background: "rgba(0,0,0,.38)", border: "1px solid rgba(255,255,255,.22)", borderRadius: 12, padding: "8px 0", minWidth: 62, textAlign: "center" }}>
              <div style={{ fontSize: 22, fontWeight: 900, fontVariantNumeric: "tabular-nums" }}>{pad(v as number)}</div>
              <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: 1, color: "#fecdd3" }}>{l}</div>
            </div>
          ))}
          <div style={{ alignSelf: "center", color: "#ffe4e6", fontSize: 12, fontWeight: 700 }}>until week<br />ends (Mon 00:00 UTC)</div>
        </div>
      </div>

      {/* Your rank */}
      <div style={{ marginTop: 16, background: "#1c1917", border: "1px solid #f97316", borderRadius: 16, padding: "14px 16px" }}>
        {!data && !error ? (
          <div>
            <div style={{ fontWeight: 900, fontSize: 16 }}>Your rank</div>
            <div style={{ color: "#d6d3d1", fontSize: 13 }}>Loading your standing…</div>
          </div>
        ) : !hasToken && !data?.signedIn ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 900, fontSize: 16 }}>Your rank</div>
              <div style={{ color: "#d6d3d1", fontSize: 13 }}>Sign in and play — your validated scores will place you here.</div>
            </div>
            <a href="/account" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "11px 16px", minHeight: 40, display: "inline-flex", alignItems: "center", borderRadius: 10, textDecoration: "none", fontSize: 14 }}>Sign in →</a>
          </div>
        ) : data?.you ? (
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <div style={{ fontSize: 34, fontWeight: 900, color: "#fb923c" }}>#{data.you.rank}</div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontWeight: 900, fontSize: 16 }}>You — {data.you.displayName}</div>
              <div style={{ color: "#d6d3d1", fontSize: 13 }}>
                {data.you.totalScore.toLocaleString()} total score · {data.you.gamesPlayed} game{data.you.gamesPlayed === 1 ? "" : "s"} played
                {data.you.rank <= 20 ? ` · currently in the prizes (${SPLIT[data.you.rank - 1]}% of the pool)` : " · keep playing to reach the top 20"}
              </div>
            </div>
            <a href="/hub" style={{ background: "#292524", border: "1px solid #44403c", color: "#fafaf9", borderRadius: 10, padding: "10px 14px", minHeight: 40, display: "inline-flex", alignItems: "center", fontWeight: 800, textDecoration: "none", fontSize: 13 }}>Play more →</a>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 900, fontSize: 16 }}>Your rank — not placed yet</div>
              <div style={{ color: "#d6d3d1", fontSize: 13 }}>You have no validated scores this week yet. Finish any game and you will appear on this board.</div>
            </div>
            <a href="/hub" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "11px 16px", minHeight: 40, display: "inline-flex", alignItems: "center", borderRadius: 10, textDecoration: "none", fontSize: 14 }}>Play a game →</a>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" style={{ background: "#292524", border: "1px solid #44403c", borderRadius: 10, padding: "12px 14px", margin: "14px 0", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 200, fontSize: 14 }}>{error}</span>
          <button type="button" onClick={retry} style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "11px 16px", minHeight: 40, border: "none", borderRadius: 10, fontSize: 14, cursor: "pointer" }}>Retry</button>
        </div>
      )}
      {!data && !error && (
        <div role="status" aria-live="polite" aria-busy="true" aria-label="Loading leaderboard" style={{ marginTop: 22 }}>
          <p style={{ color: "#a8a29e", margin: "0 0 12px", fontSize: 14 }}>Loading leaderboard…</p>
          <div aria-hidden="true">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.15fr 1fr", gap: 10 }}>
              <div className="skel" style={{ height: 96 }} />
              <div className="skel" style={{ height: 116 }} />
              <div className="skel" style={{ height: 96 }} />
            </div>
            <div className="skel" style={{ height: 52, marginTop: 12 }} />
            <div className="skel" style={{ height: 52, marginTop: 8 }} />
            <div className="skel" style={{ height: 52, marginTop: 8 }} />
            <div className="skel" style={{ height: 52, marginTop: 8 }} />
          </div>
        </div>
      )}

      {/* Leaderboard */}
      {data && board.length === 0 && (
        <div style={{ marginTop: 22, background: "#1c1917", border: "1px dashed #44403c", borderRadius: 18, padding: "22px 18px", textAlign: "center" }}>
          <div style={{ fontSize: 40 }} aria-hidden="true">🔥</div>
          <h2 style={{ margin: "8px 0 6px", fontSize: 20 }}>No scores yet this week — be the first on the board</h2>
          <p style={{ color: "#d6d3d1", margin: "0 auto 16px", maxWidth: 420, fontSize: 14 }}>Nobody has a validated score this week. The first game you finish puts you at #1.</p>
          <div className="games-grid" style={{ textAlign: "left" }}>
            {GAMES.map(g => (
              <a key={g.href} href={g.href} aria-label={`Play ${g.name}`} style={{ textDecoration: "none", color: "#fafaf9", borderRadius: 16, overflow: "hidden", background: "#0c0a09", border: "1px solid #292524", display: "block" }}>
                <div style={{ background: g.grad, height: 84, display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>
                  <span style={{ fontSize: 40 }} aria-hidden="true">{g.art}</span>
                  <span style={{ position: "absolute", bottom: 8, right: 8, background: "#fafaf9", color: "#111", fontSize: 11, fontWeight: 900, padding: "4px 10px", borderRadius: 999 }}>▶ PLAY</span>
                </div>
                <div style={{ padding: "10px 12px 12px" }}>
                  <div style={{ fontWeight: 800 }}>{g.name}</div>
                  <div style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 700, letterSpacing: .4 }}>{g.tag}</div>
                </div>
              </a>
            ))}
          </div>
        </div>
      )}

      {data && board.length > 0 && (
        <>
          <h2 id="leaderboard-heading" style={{ fontSize: 18, margin: "22px 0 10px" }}>Top players this week</h2>
          <div className="podium" role="list" aria-labelledby="leaderboard-heading">
            {[podium[1], podium[0], podium[2]].filter(Boolean).map(r => (
              <div key={r.rank} role="listitem" aria-label={`Rank ${r.rank}: ${r.isYou ? "You" : r.displayName}, ${r.totalScore.toLocaleString()} total score, ${r.gamesPlayed} games played, wins ${SPLIT[r.rank - 1]} percent of the prize pool`} style={{
                gridColumn: podium.length === 1 ? "2" : undefined,
                background: r.rank === 1 ? "linear-gradient(160deg,#713f12,#1c1917)" : "#1c1917",
                border: `1px solid ${r.isYou ? "#f97316" : r.rank === 1 ? "#eab308" : "#292524"}`,
                borderRadius: 16, padding: r.rank === 1 ? "18px 12px" : "12px",
                textAlign: "center",
              }}>
                <div style={{ fontSize: r.rank === 1 ? 38 : 28 }}>{r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : "🥉"}</div>
                <div style={{ fontWeight: 900, fontSize: 14.5, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.isYou ? "You" : r.displayName}</div>
                <div style={{ color: "#a8a29e", fontSize: 11.5 }}>{r.country ?? ""}</div>
                <div style={{ color: "#fb923c", fontWeight: 900, fontSize: r.rank === 1 ? 20 : 16, marginTop: 4 }}>{r.totalScore.toLocaleString()}</div>
                <div style={{ color: "#d6d3d1", fontSize: 11 }}>{r.gamesPlayed} games · {SPLIT[r.rank - 1]}% of pool</div>
              </div>
            ))}
          </div>

          <div role="table" aria-label="Leaderboard, ranks 4 to 20" style={{ marginTop: 12, background: "#1c1917", border: "1px solid #292524", borderRadius: 16, overflow: "hidden" }}>
            <div role="row" className="sr-only">
              <span role="columnheader">Rank</span>
              <span role="columnheader">Player</span>
              <span role="columnheader">Total score</span>
              <span role="columnheader">Prize share</span>
            </div>
            {rest.map(r => (
              <div key={r.rank} role="row" style={{
                display: "flex", alignItems: "center", gap: 12, padding: "11px 14px",
                borderTop: "1px solid #292524",
                background: r.isYou ? "rgba(249,115,22,.14)" : "transparent",
              }}>
                <div role="cell" style={{ width: 30, fontWeight: 900, color: r.isYou ? "#fb923c" : "#d6d3d1" }}>{r.rank}</div>
                <div role="cell" style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 14.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.isYou ? `You (${r.displayName})` : r.displayName}</div>
                  <div style={{ color: "#a8a29e", fontSize: 11.5 }}>{r.country ?? ""} · {r.gamesPlayed} games</div>
                </div>
                <div role="cell" style={{ textAlign: "right" }}>
                  <div style={{ fontWeight: 900, color: "#fb923c" }}>{r.totalScore.toLocaleString()}</div>
                  <div style={{ color: "#d6d3d1", fontSize: 11 }}>{SPLIT[r.rank - 1]}% of pool</div>
                </div>
              </div>
            ))}
            {rest.length === 0 && podium.length > 0 && (
              <div style={{ padding: "12px 14px", color: "#a8a29e", fontSize: 13 }}>Only {podium.length} player{podium.length === 1 ? "" : "s"} on the board so far — plenty of prize places still open.</div>
            )}
          </div>
          {/* If "you" are outside the visible top 20, show your row pinned below */}
          {data.you && data.you.rank > 20 && (
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", marginTop: 10, background: "rgba(249,115,22,.14)", border: "1px solid #f97316", borderRadius: 16 }}>
              <div style={{ width: 30, fontWeight: 900, color: "#fb923c" }}>{data.you.rank}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14.5 }}>You ({data.you.displayName})</div>
                <div style={{ color: "#a8a29e", fontSize: 11.5 }}>{data.you.gamesPlayed} games</div>
              </div>
              <div style={{ fontWeight: 900, color: "#fb923c" }}>{data.you.totalScore.toLocaleString()}</div>
            </div>
          )}
        </>
      )}

      <AdSlot placement="mid" count={2} />
      {/* Past winners — previous completed week */}
      {data?.pastWeek && (
        <section aria-labelledby="past-winners-heading" style={{ marginTop: 22, background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: "16px" }}>
          <h2 id="past-winners-heading" style={{ fontSize: 17, margin: "0 0 4px" }}>🏆 Past winners</h2>
          <p style={{ color: "#a8a29e", fontSize: 13, margin: "0 0 10px" }}>
            Week of {new Date(data.pastWeek.weekStart).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })} – {new Date(new Date(data.pastWeek.weekEnd).getTime() - 86400000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })} (UTC)
            {data.pastWeek.poolUsdt ? <> · Prize pool: <b style={{ color: "#fb923c" }}>{fmtUsdt(data.pastWeek.poolUsdt)} USDT</b></> : null}
          </p>
          {data.pastWeek.winners.length === 0 ? (
            <p style={{ color: "#d6d3d1", fontSize: 14, margin: 0 }}>First tournament week — winners appear here next Monday.</p>
          ) : (
            <div role="table" aria-label="Last week's tournament winners, ranks 1 to 20">
              <div role="row" className="sr-only">
                <span role="columnheader">Rank</span>
                <span role="columnheader">Player</span>
                <span role="columnheader">Total score</span>
                {data.pastWeek.poolUsdt ? <span role="columnheader">Prize</span> : null}
              </div>
              {data.pastWeek.winners.map(w => (
                <div key={w.rank} role="row" style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 4px", borderTop: "1px solid #292524" }}>
                  <div role="cell" style={{ width: 34, fontWeight: 900, color: "#d6d3d1", fontSize: 14 }}>
                    {w.rank === 1 ? "🥇" : w.rank === 2 ? "🥈" : w.rank === 3 ? "🥉" : w.rank}
                  </div>
                  <div role="cell" style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{w.displayName}</div>
                    <div style={{ color: "#a8a29e", fontSize: 11.5 }}>{w.country ?? ""} · {w.gamesPlayed} game{w.gamesPlayed === 1 ? "" : "s"}</div>
                  </div>
                  <div role="cell" style={{ textAlign: "right" }}>
                    <div style={{ fontWeight: 900, color: "#fb923c", fontSize: 14 }}>{w.totalScore.toLocaleString()}</div>
                    {w.prizeUsdt !== null && <div style={{ color: "#4ade80", fontSize: 12, fontWeight: 800 }}>{fmtUsdt(w.prizeUsdt)} USDT</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* How scoring works */}
      <div style={{ marginTop: 22, background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: "16px" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>How tournament scoring works</h2>
        <ul style={{ color: "#d6d3d1", fontSize: 14, margin: 0, paddingLeft: 18, lineHeight: 1.55 }}>
          <li>Play any game — every finished round is checked for fair play before it counts.</li>
          <li>Your validated scores from all games are added together into one weekly total.</li>
          <li>The week runs Monday 00:00 UTC to Monday 00:00 UTC. The board resets each week.</li>
          <li>Only the top 20 at week end win, paid in USDT. Winners can convert USDT to naira and withdraw from the <a href="/payouts" style={{ color: "#fb923c", fontWeight: 700 }}>payouts page</a>.</li>
        </ul>
      </div>

      {/* Prize split */}
      <div style={{ marginTop: 16, background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: "16px" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 4px" }}>Prize split — top 20</h2>
        <p style={{ color: "#a8a29e", fontSize: 13, margin: "0 0 10px" }}>Each rank takes this share of the weekly prize pool. The pool is paid from the tournament fund and is fixed at the start of the week — percentages never change.{data?.poolUsdt ? <> This week's pool: <b style={{ color: "#fb923c" }}>{fmtUsdt(data.poolUsdt)} USDT</b>.</> : null}</p>
        <div className="prize-grid" role="table" aria-label="Prize split by rank, percent of the weekly pool">
          <div role="row" className="sr-only">
            <span role="columnheader">Rank</span>
            <span role="columnheader">Share of the weekly prize pool</span>
          </div>
          {SPLIT.map((pct, i) => (
            <div key={i} role="row" style={{ display: "flex", justifyContent: "space-between", padding: "7px 4px", borderTop: "1px solid #292524", fontSize: 14 }}>
              <span role="cell" style={{ fontWeight: 800 }}>#{i + 1}{i === 0 ? " 🥇" : i === 1 ? " 🥈" : i === 2 ? " 🥉" : ""}</span>
              <span role="cell" style={{ color: "#fb923c", fontWeight: 900 }}>{pct}%{data?.poolUsdt ? <span style={{ color: "#4ade80", fontWeight: 800 }}> · {fmtUsdt((data.poolUsdt * pct) / 100)} USDT</span> : null}</span>
            </div>
          ))}
        </div>
        <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10 }}>Shares sum to 100% of the pool. Ranks 21 and below do not win a prize.</div>
      </div>

      <div style={{ color: "#57534e", fontSize: 11.5, textAlign: "center", marginTop: 16 }}>Every score is checked for fair play · 1 account per device</div>

      <AdSlot placement="mid" count={2} />
      <AdSlot placement="bottom" />

      {/* Bottom nav */}
      <nav className="bottom-nav" aria-label="Main navigation" style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(12,10,9,.96)", borderTop: "1px solid #292524", display: "flex", justifyContent: "space-around", padding: "8px 4px 12px", zIndex: 50 }}>
        {[
          ["/", "🏠", "Home", false],
          ["/hub", "🎮", "Games", false],
          ["/wallet", "👛", "Wallet", false],
          ["/tournament", "🏆", "Ranks", true],
          ["/profile", "👤", "Profile", false],
        ].map(([href, icon, label, active]) => (
          <a key={label as string} href={href as string} aria-label={label as string} aria-current={active ? "page" : undefined} style={{ textDecoration: "none", textAlign: "center", color: active ? "#f97316" : "#a8a29e", fontSize: 11, fontWeight: 800, minWidth: 56, minHeight: 44, padding: "4px 2px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
            <div style={{ fontSize: 21 }} aria-hidden="true">{icon}</div>{label}
          </a>
        ))}
      </nav>
    </main>
  );
}
