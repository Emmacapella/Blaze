"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Crash screen. DISPLAY ONLY: every number that matters (stake accepted,
// outcome, payout, balance, timing) comes from the server. The curve below is
// cosmetic — it animates from the server's start time, and the moment the
// server reports the round over, it snaps to the server's result. The client
// never knows the crash point of a live round.

type Bet = {
  id: string; game: string; stake: number; payout: number; state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number; clientSeed: string; serverSeedHash: string; revealedServerSeed: string | null;
  params: { autoCashoutCents?: number }; result: { crashPoint?: number; cashedOutAt?: number | null; reason?: string } | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };
type Seeds = { serverSeedHash: string; clientSeed: string; nextNonce: number; lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null };

const GROWTH = 0.12;
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

export default function CrashGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [balance, setBalance] = useState<number | null>(null);
  const [stake, setStake] = useState("50");
  const [auto, setAuto] = useState("");
  const [bet, setBet] = useState<Bet | null>(null);
  const [last, setLast] = useState<Bet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [clientSeedInput, setClientSeedInput] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const offset = useRef(0); // serverNow - clientNow
  const idemKey = useRef<string | null>(null);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBalance = useCallback((n: unknown) => {
    if (typeof n === "number") { setBalance(n); onBalance(n); }
  }, [onBalance]);

  const syncClock = (serverNow: unknown) => { if (typeof serverNow === "number") offset.current = serverNow - Date.now(); };

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history");
    if (res.ok) setHistory((data.bets as Bet[]).filter((b) => b.game === "crash"));
  }, [api]);
  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds");
    if (res.ok) { setSeeds(data); setClientSeedInput((v) => v || data.clientSeed); }
  }, [api]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);

  useEffect(() => {
    if (!token) return;
    (async () => {
      const { res, data } = await api("/api/wager/state?game=crash");
      if (res.status === 503) { setError(data.error || "Wagering is temporarily unavailable"); return; }
      if (!res.ok) { setError(data.error || "Could not load the game"); return; }
      syncClock(data.serverNow); applyBalance(data.balance); setLimits(data.limits); setBet(data.bet);
      loadSeeds(); loadHistory();
    })();
  }, [token, api, applyBalance, loadSeeds, loadHistory]);

  const running = bet?.state === "placed";

  // Poll the server while a round is open; tick the cosmetic clock.
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(Date.now()), 50);
    const poll = setInterval(async () => {
      const { res, data } = await api("/api/wager/state?game=crash");
      if (!res.ok) return;
      syncClock(data.serverNow); applyBalance(data.balance);
      if (!data.bet) { setLast((l) => l); setBet(null); loadHistory(); return; }
      setBet(data.bet);
      if (data.bet.state !== "placed") { setLast(data.bet); loadHistory(); }
    }, 500);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [running, api, applyBalance, loadHistory]);

  async function place() {
    setError(""); setBusy(true);
    if (!idemKey.current) idemKey.current = newKey(); // reused if this submission is retried
    try {
      const params: Record<string, unknown> = {};
      if (auto.trim()) params.autoCashout = Number(auto);
      const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "crash", stake: Number(stake), idempotencyKey: idemKey.current, params }) });
      if (res.ok || res.status === 409 || res.status === 400 || res.status === 403) idemKey.current = null;
      if (data.balance !== undefined) applyBalance(data.balance);
      syncClock(data.serverNow);
      if (data.bet) { setBet(data.bet); if (data.bet.state !== "placed") { setLast(data.bet); loadHistory(); } else setLast(null); }
      if (!res.ok) setError(data.error || "Could not place bet");
      loadSeeds();
    } catch { setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  async function cashOut() {
    if (!bet) return;
    setBusy(true); setError("");
    try {
      const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId: bet.id }) });
      if (data.balance !== undefined) applyBalance(data.balance);
      syncClock(data.serverNow);
      if (data.bet) { setBet(data.bet); if (data.bet.state !== "placed") { setLast(data.bet); loadHistory(); } }
      if (!res.ok) setError(data.error || "Cash-out failed");
    } catch { setError("Network problem — try again"); }
    setBusy(false);
  }

  async function saveClientSeed() {
    setError("");
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ clientSeed: clientSeedInput }) });
    if (!res.ok) { setError(data.error || "Could not change client seed"); return; }
    loadSeeds(); loadHistory();
  }
  async function rotate() {
    setError("");
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: "{}" });
    if (!res.ok) { setError(data.error || "Could not rotate seeds"); return; }
    loadSeeds(); loadHistory();
  }

  // ----- cosmetic display -----
  const startMs = bet ? Date.parse(bet.createdAt) : 0;
  const elapsed = running ? Math.max(0, (now + offset.current - startMs) / 1000) : 0;
  const settled = bet && bet.state !== "placed" ? bet : last;
  const shownMult = running ? Math.exp(GROWTH * elapsed)
    : settled ? (settled.state === "busted" ? settled.result?.crashPoint ?? 1 : settled.result?.cashedOutAt ?? 1) : 1;
  const crashed = !running && settled?.state === "busted";
  const won = !running && settled?.state === "cashed_out";
  const color = crashed ? "#ef4444" : won ? "#22c55e" : "#f97316";

  const curve = (() => {
    const tEnd = running ? elapsed : settled ? Math.log(Math.max(1, shownMult)) / GROWTH : 0;
    const W = 600, H = 240, tMax = Math.max(8, tEnd * 1.1), mMax = Math.max(2, Math.exp(GROWTH * tEnd) * 1.15);
    const pts: string[] = [];
    const steps = 60;
    for (let i = 0; i <= steps; i++) {
      const t = (tEnd * i) / steps;
      const x = (t / tMax) * W, y = H - (Math.log(Math.exp(GROWTH * t)) / Math.log(mMax)) * H;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return { W, H, d: pts.join(" ") };
  })();

  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18 };
  const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", color: "#fafaf9", border: "2px solid #44403c", borderRadius: 10, padding: "11px 12px", fontSize: 16, fontWeight: 700 };

  if (!token) {
    return (
      <div style={{ ...card, marginTop: 20, textAlign: "center" }}>
        <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
        <p style={{ color: "#d6d3d1" }}>Crash uses your Available points.</p>
        <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`.crash-grid{display:grid;gap:16px}@media(min-width:900px){.crash-grid{grid-template-columns:320px 1fr}}
        .crash-row{display:grid;grid-template-columns:1fr;gap:6px}`}</style>
      <div className="crash-grid">
        <div style={card}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{balance === null ? "—" : `${balance} pts`}</div>

          <label style={{ fontSize: 13, fontWeight: 800 }}>Stake (points)</label>
          <input style={input} inputMode="numeric" value={stake} disabled={running || busy} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Stake in points" />
          <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
            {[limits.minStake, 50, 100, 500, limits.maxStake].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
              <button key={v} type="button" disabled={running || busy} onClick={() => setStake(String(v))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>{v}</button>
            ))}
          </div>
          <label style={{ fontSize: 13, fontWeight: 800 }}>Auto cash-out at (optional, ×)</label>
          <input style={input} inputMode="decimal" placeholder="e.g. 2.00" value={auto} disabled={running || busy} onChange={(e) => setAuto(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Auto cash-out multiplier" />
          <div style={{ color: "#a8a29e", fontSize: 12, margin: "6px 0 14px" }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per round {limits.maxPayout} pts.</div>

          {!running ? (
            <button type="button" onClick={place} disabled={busy || !stakeOk} style={{ width: "100%", background: stakeOk ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 18, fontWeight: 900, cursor: stakeOk ? "pointer" : "not-allowed" }}>
              {busy ? "Placing…" : "Place bet"}
            </button>
          ) : (
            <button type="button" onClick={cashOut} disabled={busy} style={{ width: "100%", background: "#facc15", color: "#1c1400", border: 0, borderRadius: 12, padding: 15, fontSize: 18, fontWeight: 900, cursor: "pointer" }}>
              {busy ? "…" : `Cash out ≈ ${Math.floor(bet!.stake * Math.floor(shownMult * 100) / 100)} pts`}
            </button>
          )}
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        <div style={{ ...card, textAlign: "center" }}>
          <svg viewBox={`0 0 ${curve.W} ${curve.H}`} width="100%" role="img" aria-label="Multiplier curve" style={{ background: "#0c0a09", borderRadius: 12 }}>
            {curve.d && <polyline points={curve.d} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />}
          </svg>
          <div style={{ fontSize: 44, fontWeight: 900, color, marginTop: 8 }} aria-live="polite">{shownMult.toFixed(2)}×</div>
          <div style={{ minHeight: 24, fontWeight: 800 }}>
            {running && "Round in progress…"}
            {crashed && `Crashed at ${shownMult.toFixed(2)}× — stake lost`}
            {won && settled && `Cashed out at ${shownMult.toFixed(2)}× — won ${settled.payout} pts`}
            {!running && !settled && "Place a bet to start a round"}
          </div>
        </div>
      </div>

      <div style={card}>
        <h3 style={{ margin: "0 0 10px" }}>Fairness</h3>
        {seeds ? (
          <div style={{ display: "grid", gap: 8, fontSize: 13, wordBreak: "break-all" }}>
            <div><b>Server seed hash (SHA-256):</b> <code>{seeds.serverSeedHash}</code></div>
            <div><b>Next nonce:</b> {seeds.nextNonce}</div>
            <div>
              <b>Client seed:</b>
              <div style={{ display: "flex", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
                <input style={{ ...input, flex: "1 1 200px", width: "auto" }} value={clientSeedInput} maxLength={64} disabled={running} onChange={(e) => setClientSeedInput(e.target.value)} aria-label="Client seed" />
                <button type="button" disabled={running || !clientSeedInput.trim()} onClick={saveClientSeed} style={{ background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 10, padding: "0 16px", fontWeight: 900, cursor: "pointer" }}>Set</button>
                <button type="button" disabled={running} onClick={rotate} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "10px 16px", fontWeight: 800, cursor: "pointer" }}>Rotate server seed</button>
              </div>
            </div>
            {seeds.lastRevealed?.serverSeed && (
              <div><b>Last revealed server seed:</b> <code>{seeds.lastRevealed.serverSeed}</code> (client seed <code>{seeds.lastRevealed.clientSeed}</code>, {seeds.lastRevealed.bets} bets)</div>
            )}
            <div style={{ color: "#a8a29e" }}>Result check: HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce); r = first 13 hex digits ÷ 2^52; crash point = max(1, floor(0.97 ÷ (1 − r) × 100) ÷ 100). The server seed is revealed when you rotate it.</div>
          </div>
        ) : <div style={{ color: "#a8a29e" }}>Loading…</div>}
      </div>

      <div style={card}>
        <h3 style={{ margin: "0 0 10px" }}>Your recent Crash bets</h3>
        {history.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        <div style={{ display: "grid", gap: 6 }}>
          {history.map((b) => (
            <div key={b.id} style={{ background: "#0c0a09", borderRadius: 10, padding: "8px 12px" }}>
              <button type="button" onClick={() => setOpen(open === b.id ? null : b.id)} aria-expanded={open === b.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800 }}>
                <span>{b.state === "busted" ? "💥" : b.state === "placed" ? "⏳" : "✅"} {b.stake} pts</span>
                <span style={{ color: b.payout > 0 ? "#22c55e" : "#ef4444" }}>{b.state === "placed" ? "open" : b.payout > 0 ? `+${b.payout - b.stake}` : `-${b.stake}`}</span>
              </button>
              {open === b.id && (
                <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 3, wordBreak: "break-all" }}>
                  <div>Payout: {b.payout} pts · Nonce: {b.nonce}</div>
                  <div>Client seed: <code>{b.clientSeed}</code></div>
                  <div>Server seed hash: <code>{b.serverSeedHash}</code></div>
                  <div>Server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "revealed after you rotate your seed"}</div>
                  {b.result && <div>Crash point: {b.result.crashPoint?.toFixed(2)}× · Cashed out at: {b.result.cashedOutAt ? `${b.result.cashedOutAt.toFixed(2)}×` : "—"}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
