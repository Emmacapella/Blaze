"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "@/lib/sfx";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "@/components/AdSlot";
import { SITE_URL } from "@/lib/site";

// Mines screen — 5x5 step staking game (BC.Game Mines model, repriced to
// Blaze's 3% edge). DISPLAY ONLY: the board is derived on the server from
// the bet's stored seed + nonce at placement and stored only server-side.
// While a bet is placed the API exposes picks + multiplier ONLY — never an
// unrevealed mine position (see betView/minesLive in src/lib/wager/server.ts
// and src/lib/wager/mines.ts). The client sends a stake, a mine count and
// tile picks; it never computes an outcome. Auto mode replays a player-
// built tile pattern client-side over the same endpoints, like Crash auto.

type MinesLive = { mines: number; gems: number; picks: number[]; multiplierCents: number; nextMultiplierCents: number | null; cashoutPoints: number };
type BetResult = { mines?: number; minePositions?: number[]; picks?: number[]; bustTile?: number; multiplierCents?: number; cashedOut?: boolean; reason?: string; maxWin?: boolean } | null;
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { mines?: number };
  result: BetResult;
  minesLive: MinesLive | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };
type Seeds = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};
type AutoCfg = {
  stake: string; count: string;
  onWinMode: "reset" | "inc"; onWinPct: string;
  onLossMode: "reset" | "inc"; onLossPct: string;
  stopWin: string; stopLoss: string;
};

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");
const mult = (cents: number) => `${(cents / 100).toFixed(2)}×`;
// Display-side copy of the published formula, for previews ONLY (the
// server recomputes every multiplier; a wrong preview changes nothing).
function comb(n: number, k: number): number { if (k < 0 || k > n) return 0; const kk = Math.min(k, n - k); let r = 1; for (let i = 0; i < kk; i++) r = (r * (n - i)) / (i + 1); return r; }
const previewMultCents = (mines: number, k: number) => (k <= 0 ? 100 : Math.floor((97 * comb(25, k)) / comb(25 - mines, k)));

// ----- in-browser verification (decides nothing; recomputes REVEALED seeds) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmacHex(serverSeed: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return hexOf(sig);
}
async function boardFromSeed(serverSeed: string, clientSeed: string, nonce: number): Promise<number[]> {
  const uniforms: number[] = [];
  const d0 = await hmacHex(serverSeed, `${clientSeed}:${nonce}`);
  uniforms.push(parseInt(d0.slice(0, 13), 16) / 2 ** 52);
  for (let i = 13; i + 8 <= 61; i += 8) uniforms.push(parseInt(d0.slice(i, i + 8), 16) / 2 ** 32);
  for (let round = 1; uniforms.length < 24; round++) {
    const d = await hmacHex(serverSeed, `${clientSeed}:${nonce}:${round}`);
    for (let i = 0; i + 8 <= 64 && uniforms.length < 24; i += 8) uniforms.push(parseInt(d.slice(i, i + 8), 16) / 2 ** 32);
  }
  const a = Array.from({ length: 25 }, (_, i) => i);
  let u = 0;
  for (let i = 24; i >= 1; i--) { const j = Math.floor(uniforms[u++] * (i + 1)); const tmp = a[i]; a[i] = a[j]; a[j] = tmp; }
  return a;
}

function FairnessContent({ limits }: { limits: Limits }) {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Every board is decided <b style={{ color: "#fafaf9" }}>before you place your bet</b>, from a server seed
        whose SHA-256 hash is shown in the Seeds panel before you bet. The mine positions stay on the server —
        no response ever shows an unrevealed position while your round is open — and the seed is revealed when
        you rotate it, so anyone can rebuild the board and check it.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Take the uniform stream from HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce): the first uniform is the digest&apos;s first 13 hex digits ÷ 2<sup>52</sup>, then six more from 8-hex-digit chunks ÷ 2<sup>32</sup>, then further digests (message + &quot;:&quot; + 1, 2, …) chunk by chunk, in that order.</li>
          <li>Shuffle [0…24] Fisher-Yates style: for i from 24 down to 1, take the next uniform r, set j = floor(r × (i + 1)), swap tiles i and j. <b style={{ color: "#fafaf9" }}>The first N entries of the shuffled array are the mines</b>, where N is your mine count.</li>
          <li>After k safe picks your multiplier is 0.97 × C(25,k) ÷ C(25−mines,k), rounded down to whole cents. The chance of surviving k picks is exactly the reciprocal ratio, so every cash-out point returns 97% in expectation — the 0.97 is the house edge. Cashing out pays floor(stake × multiplier), never more than the {limits.maxPayout.toLocaleString()} pts maximum, and a pick that reaches the maximum — or clears the last gem — cashes out automatically.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a real board, recomputed from the published rules</b>
        <div>Server seed: <code>blaze-doc-example-server-seed</code> · SHA-256: <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code></div>
        <div>Shuffled board: <code>22, 24, 19, 9, 1, 4, 15, 13, 10, 11, 6, 7, 2, 8, 5, 12, 16, 23, 18, 21, 17, 0, 14, 20, 3</code></div>
        <div>With 4 mines, the mine positions are the first 4 entries: <b style={{ color: "#fafaf9" }}>22, 24, 19, 9</b> (tiles 9, 19, 22, 24). With 3 mines they are 22, 24, 19.</div>
        <div>Multiplier check (3 mines): after 1 safe pick 0.97 × 25 ÷ 22 = 1.10×; after 5 safe picks 0.97 × C(25,5) ÷ C(22,5) = 1.95×.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform move a mine mid-round?</b> No. The board follows from
        the seeds by the public shuffle above; changing the server seed after its hash is published would break
        the SHA-256 check, and the positions are fixed at placement for the whole round.
      </p>
    </div>
  );
}

export default function MinesGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalanceLocal] = useState<number | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [clientSeedDraft, setClientSeedDraft] = useState("");
  const [seedMsg, setSeedMsg] = useState("");

  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [stake, setStake] = useState("50");
  const [minesCount, setMinesCount] = useState(4);
  const [current, setCurrent] = useState<Bet | null>(null); // placed bet being played
  const [lastSettled, setLastSettled] = useState<Bet | null>(null); // board reveal after settle
  const [pattern, setPattern] = useState<number[]>([]); // auto pattern (ordered tiles)
  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoMines, setAutoMines] = useState(4);
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const autoRun = useRef(false);
  const stripRef = useRef<HTMLDivElement | null>(null);

  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);

  const [busy, setBusy] = useState(false);
  // Instant Bet (Emmanuel, 30 Nov 2026): shared blaze-instant preference
  // (same key as Limbo — one preference follows the player across games).
  // ON skips ONLY client animation/waits: the strip jumps instead of
  // smooth-scrolling and the auto loop's pacing waits drop to zero. Every
  // outcome is computed server-side at placement, so instant changes
  // nothing about the game itself — each step settles the moment the
  // server answers, with only a subtle in-flight pulse on the board.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);
  const [error, setError] = useState("");
  const [openBet, setOpenBet] = useState<string | null>(null);
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBalance = useCallback((n: unknown) => {
    if (typeof n === "number") { setBalanceLocal(n); onBalance(n); }
  }, [onBalance]);

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=mines");
    if (res.ok) {
      const bets = data.bets as Bet[];
      setHistory(bets);
      applyBalance(data.balance);
      if (data.limits) setLimits(data.limits as Limits);
      // Resume an open round left behind by a refresh / disconnect.
      setCurrent((cur) => cur ?? bets.find((b) => b.state === "placed" && b.minesLive) ?? null);
    }
  }, [api, applyBalance]);

  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds");
    if (res.ok) { setSeeds(data as Seeds); setClientSeedDraft((data as Seeds).clientSeed); }
  }, [api]);

  // Keep the multiplier strip's upcoming-tile card in view as picks land.
  useEffect(() => {
    const el = stripRef.current?.querySelector('[data-upcoming="true"]');
    if (el && "scrollIntoView" in el) (el as HTMLElement).scrollIntoView({ inline: "center", block: "nearest", behavior: instantOn ? "auto" : "smooth" });
  });

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); void loadSeeds(); } }, [token, loadHistory, loadSeeds]);

  // ----- round actions -----
  const placeRound = useCallback(async (stakeN: number, mines: number): Promise<{ ok: boolean; bet?: Bet; error?: string; balance?: number }> => {
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "mines", stake: stakeN, idempotencyKey: newKey(), params: { mines } }),
    });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Could not place bet", balance: typeof data.balance === "number" ? data.balance : undefined };
    return { ok: true, bet: data.bet as Bet, balance: typeof data.balance === "number" ? data.balance : undefined };
  }, [api, applyBalance]);

  const stepTile = useCallback(async (betId: string, tile: number): Promise<{ ok: boolean; bet?: Bet; error?: string }> => {
    const { res, data } = await api("/api/wager/step", { method: "POST", body: JSON.stringify({ betId, params: { tile } }) });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Pick failed" };
    return { ok: true, bet: data.bet as Bet };
  }, [api, applyBalance]);

  const cashOut = useCallback(async (betId: string): Promise<{ ok: boolean; bet?: Bet; error?: string }> => {
    const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId }) });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Cash out failed" };
    return { ok: true, bet: data.bet as Bet };
  }, [api, applyBalance]);

  function settleInto(bet: Bet) {
    setCurrent(null);
    setLastSettled(bet);
    if (bet.state === "cashed_out") sfx.cashout(); else sfx.crash();
    void loadHistory(); void loadSeeds();
  }

  async function startManual() {
    if (busy || current || autoOn) return;
    const stakeN = Number(stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    setError(""); setBusy(true); setLastSettled(null);
    try {
      const out = await placeRound(stakeN, minesCount);
      if (!out.ok || !out.bet) setError(out.error || "Could not place bet");
      else if (out.bet.state === "placed") setCurrent(out.bet);
      else settleInto(out.bet);
    } catch { setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  async function pick(tile: number) {
    if (busy || !current || autoOn) return;
    if (current.minesLive?.picks.includes(tile)) return;
    setError(""); setBusy(true);
    try {
      const out = await stepTile(current.id, tile);
      if (!out.ok || !out.bet) setError(out.error || "Pick failed");
      else if (out.bet.state === "placed") { setCurrent(out.bet); sfx.flip(); }
      else settleInto(out.bet);
    } catch { setError("Network problem — your round is safe, tap the tile again"); }
    setBusy(false);
  }

  async function doCashOut() {
    if (busy || !current) return;
    if (!current.minesLive || current.minesLive.picks.length < 1) return;
    setError(""); setBusy(true);
    try {
      const out = await cashOut(current.id);
      if (!out.ok || !out.bet) setError(out.error || "Cash out failed");
      else if (out.bet.state === "placed") setCurrent(out.bet);
      else settleInto(out.bet);
    } catch { setError("Network problem — your round is still open, try again"); }
    setBusy(false);
  }

  // ----- auto bet (client-orchestrated pattern replay) -----
  function stopAuto(msg: string) { autoRun.current = false; setAutoOn(false); setAutoMsg(msg); }

  async function startAuto() {
    setAutoMsg("");
    if (pattern.length === 0) { setAutoMsg("Build a pattern first — tap tiles on the board in the order auto should pick them."); return; }
    const stakeN = Number(autoCfg.stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setAutoMsg(`Amount must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    const countN = Number(autoCfg.count);
    const hasCount = autoCfg.count.trim() !== "" && Number.isFinite(countN) && countN > 0;
    autoRun.current = true;
    setAutoOn(true);
    let placed = 0; let profit = 0; let nextStake = stakeN; let localBalance = balance;
    setAutoStats({ placed, profit, nextStake });
    while (autoRun.current) {
      if (hasCount && placed >= countN) { stopAuto(`Done — placed ${placed} auto rounds.`); break; }
      if (localBalance !== null && nextStake > localBalance) { stopAuto(`Stopped — the next stake (${nextStake} pts) is more than your balance.`); break; }
      const placedOut = await placeRound(nextStake, autoMines);
      if (typeof placedOut.balance === "number") localBalance = placedOut.balance;
      if (!placedOut.ok || !placedOut.bet) { stopAuto(`Stopped — ${placedOut.error || "bet rejected"}.`); break; }
      let bet: Bet = placedOut.bet;
      // Replay the pattern in order; stop at a mine or at pattern end.
      for (const tile of pattern) {
        if (!autoRun.current || bet.state !== "placed") break;
        await new Promise((r) => setTimeout(r, instantOn ? 0 : 320));
        const out = await stepTile(bet.id, tile);
        if (!out.ok || !out.bet) { bet = bet; break; }
        bet = out.bet;
        if (bet.state === "placed") setCurrent(bet); else { setCurrent(null); setLastSettled(bet); }
      }
      if (bet.state === "placed" && (bet.minesLive?.picks.length ?? 0) >= 1) {
        const out = await cashOut(bet.id);
        if (out.ok && out.bet) bet = out.bet;
      }
      if (bet.state === "placed") { stopAuto("Stopped — a round could not be settled."); setCurrent(bet); break; }
      setCurrent(null); setLastSettled(bet);
      if (bet.state === "cashed_out") sfx.cashout(); else sfx.crash();
      placed += 1;
      profit += bet.payout - nextStake;
      const won = bet.payout >= nextStake;
      const modeW = won ? autoCfg.onWinMode : autoCfg.onLossMode;
      const pct = Number(won ? autoCfg.onWinPct : autoCfg.onLossPct);
      nextStake = modeW === "inc" && Number.isFinite(pct) && pct > 0
        ? Math.min(limits.maxStake, Math.max(limits.minStake, Math.round(nextStake * (1 + pct / 100))))
        : stakeN;
      setAutoStats({ placed, profit, nextStake });
      const sw = Number(autoCfg.stopWin);
      if (autoCfg.stopWin.trim() && Number.isFinite(sw) && sw > 0 && profit >= sw) { stopAuto(`Stopped — session profit reached ${profit} pts (stop-on-win ${sw}).`); break; }
      const sl = Number(autoCfg.stopLoss);
      if (autoCfg.stopLoss.trim() && Number.isFinite(sl) && sl > 0 && -profit >= sl) { stopAuto(`Stopped — session loss reached ${-profit} pts (stop-on-loss ${sl}).`); break; }
      void loadHistory();
      await new Promise((r) => setTimeout(r, instantOn ? 0 : 450));
    }
    void loadHistory(); void loadSeeds();
  }

  // ----- seeds -----
  async function rotateSeeds() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: JSON.stringify({}) });
    if (!res.ok) { setSeedMsg(data.error || "Could not rotate seeds"); return; }
    setSeedMsg("Seeds rotated — the old server seed is now revealed below.");
    void loadSeeds();
  }
  async function saveClientSeed() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ clientSeed: clientSeedDraft }) });
    if (!res.ok) { setSeedMsg(data.error || "Could not save client seed"); return; }
    setSeedMsg(data.rotated ? "Client seed saved — the server seed rotated too, and the old one is revealed below." : "Client seed saved.");
    void loadSeeds();
  }

  // ----- verification -----
  async function verifyBet(b: Bet) {
    if (!b.revealedServerSeed || b.clientSeed === null || b.nonce === null || !b.result?.minePositions) return;
    setVerifyOut((v) => ({ ...v, [b.id]: "Checking…" }));
    try {
      const board = await boardFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce);
      const mines = b.result.minePositions.length;
      const rebuilt = board.slice(0, mines);
      const ok = JSON.stringify([...rebuilt].sort((x, y) => x - y)) === JSON.stringify([...(b.result.minePositions ?? [])].sort((x, y) => x - y));
      setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — rebuilt board puts the mines at tiles ${[...rebuilt].sort((x, y) => x - y).join(", ")}.` : `✗ Mismatch — rebuilt mines ${[...rebuilt].sort((x, y) => x - y).join(", ")}, bet shows ${[...(b.result?.minePositions ?? [])].sort((x, y) => x - y).join(", ")}.` }));
    } catch { setVerifyOut((v) => ({ ...v, [b.id]: "Verification needs a modern browser (WebCrypto)." })); }
  }

  // ----- hotkeys: A half, S double, SPACE bet / cash out -----
  const hotkeyRef = useRef({ current, busy, autoOn, mode });
  hotkeyRef.current = { current, busy, autoOn, mode };
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      const st = hotkeyRef.current;
      if (k === "a") { e.preventDefault(); setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (k === "s") { e.preventDefault(); setStake((s) => String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(s) || 0) * 2)))); }
      else if (k === " ") { e.preventDefault(); if (st.mode === "manual" && !st.busy && !st.autoOn) { if (st.current) void doCashOut(); else void startManual(); } }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // ----- live stats -----
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    profit: sessionBets.filter((b) => b.state === "cashed_out" || b.state === "busted").reduce((a, b) => a + b.payout - b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };

  const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18 };
  const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", color: "#fafaf9", border: "2px solid #44403c", borderRadius: 10, padding: "11px 12px", fontSize: 16, fontWeight: 700 };
  const chipBtn: React.CSSProperties = { background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" };
  const tabBtn = (active: boolean): React.CSSProperties => ({ flex: 1, background: active ? "#f97316" : "#292524", color: active ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" });

  const live = current?.minesLive ?? null;
  const inRound = !!current && !!live;
  const shownMines = inRound ? live.mines : mode === "auto" ? autoMines : minesCount;
  const gems = 25 - shownMines;
  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const settledBoard = !inRound && lastSettled?.result?.minePositions ? lastSettled : null;

  // Board tiles: state per tile for rendering.
  function tileState(i: number): "hidden" | "gem" | "mine" | "bust" | "pattern" {
    if (inRound) return live.picks.includes(i) ? "gem" : "hidden";
    if (settledBoard?.result) {
      const pos = settledBoard.result.minePositions ?? [];
      if (settledBoard.result.bustTile === i) return "bust";
      if ((settledBoard.result.picks ?? []).includes(i)) return "gem";
      if (pos.includes(i)) return "mine";
      return "gem"; // unpicked safe tile, revealed dimmed by style below via data attr
    }
    if (mode === "auto" && pattern.includes(i)) return "pattern";
    return "hidden";
  }

  const board = (
    <div className={instantOn && busy ? "mines-board mines-inst-pulse" : "mines-board"} role="grid" aria-label="Mines board">
      {Array.from({ length: 25 }, (_, i) => {
        const st = tileState(i);
        const isRevealedSafeDim = !!settledBoard && st === "gem" && !(settledBoard.result?.picks ?? []).includes(i);
        const patternIdx = pattern.indexOf(i);
        const clickable = !busy && !autoOn && ((inRound && st === "hidden") || (!inRound && !settledBoard && mode === "auto"));
        return (
          <button key={i} type="button" disabled={!clickable} aria-label={`Tile ${i + 1}${st === "gem" ? " — gem" : st === "mine" || st === "bust" ? " — mine" : ""}`}
            onClick={() => {
              if (inRound) void pick(i);
              else if (mode === "auto") setPattern((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]));
            }}
            style={{
              aspectRatio: "1", width: "100%", minWidth: 0, padding: 0, borderRadius: 12, border: 0, fontSize: 22, fontWeight: 900, position: "relative",
              cursor: clickable ? "pointer" : "default",
              background: st === "gem" ? "#14532d" : st === "bust" ? "#7f1d1d" : st === "mine" ? "#450a0a" : st === "pattern" ? "#7c2d12" : "#292524",
              color: "#fafaf9", opacity: isRevealedSafeDim ? 0.45 : 1,
              boxShadow: st === "hidden" || st === "pattern" ? "inset 0 -4px 0 rgba(0,0,0,0.35)" : undefined,
            }}>
            {st === "gem" ? "💎" : st === "mine" ? "💣" : st === "bust" ? "💥" : st === "pattern" ? "💎" : "◆"}
            {st === "pattern" && <span style={{ position: "absolute", top: 4, right: 6, fontSize: 11, background: "#f97316", color: "#1c0a00", borderRadius: 999, padding: "1px 6px" }}>{patternIdx + 1}</span>}
          </button>
        );
      })}
    </div>
  );

  const fairnessCard = (
    <div style={card}>
      <button type="button" onClick={() => setShowFair(!showFair)} aria-expanded={showFair} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, fontSize: 17 }}>
        <span>🛡️ Fairness — is this game fair?</span><span aria-hidden="true">{showFair ? "▾" : "▸"}</span>
      </button>
      {showFair && <FairnessContent limits={limits} />}
    </div>
  );

  if (!token) {
    return (
      <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
        <div style={{ ...card, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
          <p style={{ color: "#d6d3d1" }}>Mines uses your Available points. Pick your mines, reveal gems, and cash out before you hit one.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const minesSlider = (value: number, set: (n: number) => void, disabled: boolean, id: string) => (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 800 }}>
        <label htmlFor={id}>Number of Mines</label>
        <span><b style={{ color: "#fca5a5" }}>{value} 💣</b></span>
      </div>
      <input id={id} type="range" min={1} max={24} step={1} value={value} disabled={disabled}
        onChange={(e) => set(Number(e.target.value))} style={{ width: "100%", accentColor: "#f97316", marginTop: 6 }} aria-label="Number of mines" />
      <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 11.5, fontWeight: 700 }}><span>{value}</span><span>24</span></div>
    </div>
  );

  // Number of Gems — read-only count (25 - mines), its own row per BC.Game.
  const gemsRow = (mines: number) => (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0c0a09", border: "2px solid #44403c", borderRadius: 10, padding: "11px 12px", marginTop: 12 }}>
      <span style={{ fontSize: 13, fontWeight: 800 }}>Number of Gems</span>
      <span style={{ fontWeight: 900 }}>💎 {25 - mines}</span>
    </div>
  );

  // Per-tile multiplier strip (BC.Game, both tabs, under the grid): one
  // horizontally scrolling card per pick count — "Tile N 💎 X.XXx · V pts"
  // where V is the cash-out value for the CURRENT stake, from OUR 0.97
  // ladder. The upcoming tile's card is solid-outlined, the one after it
  // dashed (as in Emmanuel's screenshots). Updates live with stake/mines.
  const stripStake = inRound ? (current?.stake ?? 0) : mode === "auto" ? (Number(autoCfg.stake) || 0) : (Number(stake) || 0);
  const upcomingTile = inRound ? live.picks.length + 1 : mode === "auto" ? pattern.length + 1 : 1;
  const strip = (
    <div ref={stripRef} style={{ display: "flex", gap: 8, overflowX: "auto", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", padding: "4px 2px 6px", marginTop: 12 }} aria-label="Multiplier per tile">
      {Array.from({ length: gems }, (_, idx) => {
        const k = idx + 1;
        const mc = previewMultCents(shownMines, k);
        const value = Math.min(limits.maxPayout, Math.floor((stripStake * mc) / 100));
        const isNext = k === upcomingTile;
        const isAfter = k === upcomingTile + 1;
        const done = inRound && k <= live.picks.length;
        return (
          <div key={k} data-upcoming={isNext ? "true" : undefined} style={{
            minWidth: 92, flexShrink: 0, background: done ? "#14532d" : "#0c0a09", borderRadius: 12, padding: "8px 10px", textAlign: "center",
            border: isNext ? "2px solid #facc15" : isAfter ? "2px dashed #78716c" : "2px solid #292524",
          }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: "#a8a29e" }}>Tile {k}</div>
            <div style={{ fontWeight: 900, fontSize: 14.5 }}>💎 {mult(mc)}</div>
            <div style={{ fontSize: 12, color: "#d6d3d1", fontWeight: 700 }}>{value} pts</div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`
        .mines-grid{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
        .mines-grid>*{min-width:0;max-width:100%}
        .mines-stage{order:-1}
        .mines-board{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;width:100%}
        @media(min-width:900px){.mines-grid{grid-template-columns:320px minmax(0,1fr)}.mines-stage{order:0}.mines-board{gap:8px}}
        .mines-my-bets{max-height:937px}
        @keyframes minesInstPulse{from{opacity:1}to{opacity:.55}}
        .mines-inst-pulse{animation:minesInstPulse .45s ease-in-out infinite alternate}
      `}</style>

      <div className="mines-grid">
        {/* ----- bet panel ----- */}
        <div style={{ ...card, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{balance === null ? "—" : `${balance} pts`}</div>

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Bet mode">
            <button type="button" role="tab" aria-selected={mode === "manual"} style={tabBtn(mode === "manual")} disabled={inRound || autoOn} onClick={() => setMode("manual")}>Manual</button>
            <button type="button" role="tab" aria-selected={mode === "auto"} style={tabBtn(mode === "auto")} disabled={inRound || autoOn} onClick={() => setMode("auto")}>Auto</button>
          </div>

          {mode === "manual" && (
            <>
              {/* BC.Game order (after grid + strip, which sit in the stage):
                  Bet button → Amount → Number of Mines → Number of Gems. */}
              {!inRound ? (
                <button type="button" onClick={() => void startManual()} disabled={busy || !stakeOk} style={{ width: "100%", background: stakeOk ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk ? "pointer" : "not-allowed", marginBottom: 14 }}>
                  Bet
                </button>
              ) : (
                <button type="button" onClick={() => void doCashOut()} disabled={busy || live.picks.length < 1} style={{ width: "100%", background: live.picks.length >= 1 ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: live.picks.length >= 1 ? "pointer" : "not-allowed", marginBottom: 14 }}>
                  Cash Out {live.picks.length >= 1 ? `${live.cashoutPoints} pts` : ""}
                </button>
              )}

              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <input style={input} inputMode="numeric" value={stake} disabled={busy || inRound} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Amount in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={busy || inRound} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={chipBtn}>½</button>
                <button type="button" disabled={busy || inRound} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={chipBtn}>2×</button>
                {[10, 50, 100].map((v) => (
                  <button key={v} type="button" disabled={busy || inRound} onClick={() => setStake(String(v))} style={chipBtn}>{v}</button>
                ))}
              </div>

              {minesSlider(minesCount, setMinesCount, busy || inRound, "mines-count")}
              {gemsRow(minesCount)}
              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts.</div>
            </>
          )}

          {mode === "auto" && (
            <>
              {/* BC.Game order (after grid + strip, which sit in the stage):
                  big green button → Amount → Number of Mines → Number of
                  Gems → Number of Bets → status bar → Advanced Options →
                  responsibility note. */}
              {!autoOn ? (
                <button type="button" onClick={() => { if (pattern.length === 0) { setAutoMsg("Select tiles on the board first — tap them in the order auto should pick them."); } else void startAuto(); }} style={{ width: "100%", background: "#22c55e", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer", marginBottom: 14 }}>
                  {pattern.length === 0 ? "Select tiles to begin" : `Start Auto Bet (${pattern.length} tiles)`}
                </button>
              ) : (
                <button type="button" onClick={() => stopAuto("Auto bet stopped.")} style={{ width: "100%", background: "#ef4444", color: "#450a0a", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer", marginBottom: 14 }}>Stop Auto Bet</button>
              )}

              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.stake} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stake: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Auto bet amount in points" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.max(limits.minStake, Math.floor((Number(autoCfg.stake) || 0) / 2))) })} style={chipBtn}>½</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(autoCfg.stake) || 0) * 2))) })} style={chipBtn}>2×</button>
              </div>

              {minesSlider(autoMines, setAutoMines, autoOn, "mines-auto-count")}
              {gemsRow(autoMines)}

              <div style={{ fontSize: 13, fontWeight: 800, margin: "12px 0 6px" }}>Pattern — {pattern.length} tile{pattern.length === 1 ? "" : "s"}</div>
              <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 8 }}>Tap tiles on the board in pick order. Each auto round replays the pattern, stops at a mine, and cashes out if it found at least one gem.</div>
              <button type="button" disabled={autoOn || pattern.length === 0} onClick={() => setPattern([])} style={{ ...chipBtn, marginBottom: 12 }}>Clear pattern</button>

              <label style={{ fontSize: 13, fontWeight: 800 }}>Number of Bets</label>
              <div style={{ display: "flex", gap: 6, margin: "6px 0 12px" }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" placeholder="∞" value={autoCfg.count} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Number of auto bets" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={{ ...chipBtn, background: autoCfg.count === "" ? "#f97316" : "#292524", color: autoCfg.count === "" ? "#1c0a00" : "#fafaf9" }}>∞</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "10" })} style={{ ...chipBtn, background: autoCfg.count === "10" ? "#f97316" : "#292524", color: autoCfg.count === "10" ? "#1c0a00" : "#fafaf9" }}>10</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "100" })} style={{ ...chipBtn, background: autoCfg.count === "100" ? "#f97316" : "#292524", color: autoCfg.count === "100" ? "#1c0a00" : "#fafaf9" }}>100</button>
              </div>

              {/* status bar: "Auto Bet stopped" + "N Bets" counter chip */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0c0a09", borderRadius: 10, padding: "10px 12px", marginBottom: 12 }} aria-live="polite">
                <span style={{ fontWeight: 800, fontSize: 13.5 }}>{autoOn ? "Auto Bet running" : "Auto Bet stopped"}</span>
                <span style={{ background: "#292524", borderRadius: 999, padding: "3px 12px", fontWeight: 900, fontSize: 12.5 }}>{autoStats.placed} Bets</span>
              </div>
              {(autoOn || autoStats.placed > 0) && (
                <div style={{ color: "#a8a29e", fontSize: 12, marginTop: -6, marginBottom: 12 }}>
                  Next stake: <b style={{ color: "#fafaf9" }}>{autoStats.nextStake} pts</b> · session P/L: <b style={{ color: autoStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{autoStats.profit >= 0 ? "+" : ""}{autoStats.profit} pts</b>
                </div>
              )}

              <button type="button" onClick={() => setShowAdv(!showAdv)} aria-expanded={showAdv} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, margin: "2px 0 4px", color: "#fafaf9" }}>
                <span>Advanced Options</span><span aria-hidden="true">{showAdv ? "▾" : "▸"}</span>
              </button>
              {showAdv && (
                <div style={{ display: "grid", gap: 12, marginBottom: 12 }}>
                  {([
                    { label: "On win", modeKey: "onWinMode" as const, pctKey: "onWinPct" as const },
                    { label: "On loss", modeKey: "onLossMode" as const, pctKey: "onLossPct" as const },
                  ]).map((row) => (
                    <div key={row.label}>
                      <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>{row.label}</div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, [row.modeKey]: "reset" })} style={{ flex: 1, background: autoCfg[row.modeKey] === "reset" ? "#f97316" : "#292524", color: autoCfg[row.modeKey] === "reset" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Reset</button>
                        <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, [row.modeKey]: "inc" })} style={{ flex: 1, background: autoCfg[row.modeKey] === "inc" ? "#f97316" : "#292524", color: autoCfg[row.modeKey] === "inc" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Increase by</button>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                          <input style={input} inputMode="numeric" value={autoCfg[row.pctKey]} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, [row.pctKey]: e.target.value.replace(/[^0-9]/g, "") })} aria-label={`${row.label} increase percent`} />
                          <span style={{ fontWeight: 800 }}>%</span>
                        </div>
                      </div>
                    </div>
                  ))}
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 800 }}>Stop on win — session profit (pts, blank = off)</label>
                    <input style={{ ...input, marginTop: 6 }} inputMode="numeric" value={autoCfg.stopWin} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stopWin: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Stop on win amount" />
                  </div>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 800 }}>Stop on loss — session loss (pts, blank = off)</label>
                    <input style={{ ...input, marginTop: 6 }} inputMode="numeric" value={autoCfg.stopLoss} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stopLoss: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Stop on loss amount" />
                  </div>
                </div>
              )}

              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 4 }}>
                Auto Bet is optional and should be used responsibly, in line with your limits. Auto bet runs only while this page is open — closing the page stops it.
              </div>
              {autoMsg && <div style={{ color: "#facc15", fontWeight: 700, fontSize: 13, marginTop: 8 }}>{autoMsg}</div>}
            </>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
          <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
            <span>⚡ Instant Bet</span>
            <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
          </button>
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        {/* ----- stage ----- */}
        <div style={{ ...card, minWidth: 0 }} className="mines-stage">
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12, fontWeight: 800, fontSize: 14 }}>
            <span>💣 Mines <b style={{ color: "#fca5a5" }}>{shownMines}</b></span>
            <span>💎 Gems <b style={{ color: "#86efac" }}>{gems}</b></span>
            {inRound ? (
              <>
                <span>Multiplier <b style={{ color: "#facc15" }}>{mult(live.multiplierCents)}</b></span>
                <span>Next <b style={{ color: "#d6d3d1" }}>{live.nextMultiplierCents !== null ? mult(live.nextMultiplierCents) : "—"}</b></span>
                <span>Cash out <b style={{ color: "#22c55e" }}>{live.picks.length >= 1 ? `${live.cashoutPoints} pts` : "—"}</b></span>
              </>
            ) : settledBoard ? (
              <span style={{ color: settledBoard.state === "cashed_out" ? "#4ade80" : "#fca5a5" }}>
                {settledBoard.state === "cashed_out" ? (settledBoard.result?.maxWin ? `🎉 Max win! Cashed out ${settledBoard.payout} pts` : `🎉 Cashed out ${settledBoard.payout} pts at ${mult(settledBoard.result?.multiplierCents ?? 100)}`) : "💥 Mine! Board revealed"}
              </span>
            ) : (
              <span style={{ color: "#a8a29e" }}>{mode === "auto" ? "Tap tiles to build your pattern" : "Set your stake and mines, then Bet"}</span>
            )}
          </div>
          {board}
          {strip}
          <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>
            {inRound ? "Tap a tile to reveal it. Cash out any time after your first gem." : "Multiplier = 0.97 × C(25, picks) ÷ C(25 − mines, picks), rounded down."}
          </div>
        </div>
      </div>

      {/* Mid-page ads: 3 units above My bets (Emmanuel, 3 Dec) — below the
          game panel, never inside the gameplay surface. Page total with the
          shell's slots: 2 top + 3 here + 3 shell mid + 6 bottom = 14. */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>My bets</h3>
        {history.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        {history.length > 0 && (
          <div aria-hidden="true" style={{ display: "flex", justifyContent: "space-between", padding: "0 16px", marginBottom: 8, fontSize: 11.5, fontWeight: 800, letterSpacing: 0.6, color: "#a8a29e", textTransform: "uppercase" }}>
            <span style={{ flex: 1 }}>Game</span>
            <span style={{ flex: 1, textAlign: "center" }}>Multiplier</span>
            <span style={{ flex: 1, textAlign: "right" }}>Profit</span>
          </div>
        )}
        {/* Recent-20 window only (full history lives in Profile): the box
            is sized from the row height (see .mines-my-bets CSS) so exactly
            15 rows show on phone and desktop; rows 16-20 scroll inside. */}
        <div className="mines-my-bets" style={{ display: "grid", gap: 8, overflowY: "auto", paddingRight: 2 }}>
          {history.slice(0, 20).map((b) => {
            const cents = b.state === "placed" ? (b.minesLive?.multiplierCents ?? 100) : (b.result?.multiplierCents ?? 100);
            const profit = b.payout - b.stake;
            return (
            <div key={b.id} style={{ background: "#0c0a09", borderRadius: 14, padding: "14px 16px" }}>
              <button type="button" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 8 }}>
                <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 10, fontWeight: 800, minWidth: 0 }}>
                  <span aria-hidden="true" style={{ fontSize: 20 }}>💣</span> Mines
                </span>
                <span style={{ flex: 1, textAlign: "center", fontWeight: 800, color: b.result?.maxWin ? "#4ade80" : "#d6d3d1" }}>{b.result?.maxWin ? "Max win" : mult(cents)}</span>
                <span style={{ flex: 1, textAlign: "right", fontWeight: 900, color: b.state === "placed" ? "#a8a29e" : profit > 0 ? "#22c55e" : "#fafaf9" }}>
                  {b.state === "placed" ? "Open" : profit > 0 ? `+${profit} pts` : profit < 0 ? `−${-profit} pts` : "0 pts"}
                </span>
              </button>
              {openBet === b.id && (
                <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 3, wordBreak: "break-all" }}>
                  <div>Stake: {b.stake} pts · {b.params?.mines ?? b.result?.mines ?? "?"} mines · {b.state === "placed" ? (b.minesLive?.picks.length ?? 0) : (b.result?.picks?.length ?? 0)} gems picked</div>
                  <div>Payout: {b.payout} pts{b.result?.minePositions ? <> · Mines at tiles: {(b.result.minePositions ?? []).map((x) => x + 1).join(", ")}</> : " · Mine positions stay hidden while this round is open"}</div>
                  <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                  <div>Server seed hash (published before the bet): <code>{b.serverSeedHash}</code></div>
                  <div>Server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "still secret — rotate your seeds in Settings to reveal it, then verify this bet"}</div>
                  {b.revealedServerSeed && b.result?.minePositions && (
                    <button type="button" onClick={() => void verifyBet(b)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this bet</button>
                  )}
                  {verifyOut[b.id] && <div style={{ fontWeight: 700 }}>{verifyOut[b.id]}</div>}
                </div>
              )}
            </div>
            );
          })}
        </div>
        <div style={{ textAlign: "center", marginTop: 12 }}>
          <a href="/verify" style={{ color: "#4ade80", fontWeight: 800, fontSize: 14, textDecoration: "none" }}>🔍 Verify your bet →</a>
        </div>
      </div>

      {fairnessCard}

      {/* ----- settings sheet ----- */}
      {sheet && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Settings">
          <div onClick={() => setSheet(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, background: "#1c1917", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, maxHeight: "84vh", overflowY: "auto", maxWidth: 640, margin: "0 auto", boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <b style={{ fontSize: 17 }}>Settings</b>
              <button type="button" onClick={() => setSheet(false)} aria-label="Close settings" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "6px 0 8px" }}>HELP</div>
            <div style={{ display: "grid", gap: 8 }}>
              {[
                { id: "what", label: "What Game Is This?" },
                { id: "fairness", label: "Fairness" },
                { id: "auto", label: "Auto cash out" },
                { id: "max", label: "Max Profits" },
              ].map((tp) => (
                <div key={tp.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                  <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                    <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "›"}</span>
                  </button>
                  {topic === tp.id && tp.id === "what" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Mines is a 5×5 board of 25 tiles hiding gems and mines. Choose how many mines (1–24), stake your
                      points, and tap tiles: every gem raises your multiplier, and you can cash out after any gem.
                      Tap a mine and the round busts — the stake is lost and the whole board is revealed. More mines
                      means bigger multipliers and a shorter road.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent limits={limits} />}
                  {topic === tp.id && tp.id === "auto" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      There is no separate auto cash-out target in Mines — your cash-out is the Cash Out button (or the
                      Auto tab, which cashes out at the end of your pattern). Two automatic cash-outs protect the
                      cap: a pick that makes your payout reach the {limits.maxPayout.toLocaleString()} pts maximum
                      cashes out at the maximum, and clearing the very last gem cashes out at that multiplier.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts.
                      If your stake × multiplier would pay more than the cap, you are paid the cap instead.
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>SEED</div>
            <button type="button" onClick={() => { setSheet(false); setSeedOpen(true); }} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer", marginBottom: 8 }}>🌱 Seed Setting</button>
            <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", display: "grid", gap: 8, fontSize: 12.5, wordBreak: "break-all" }}>
              <div>Active server seed hash: <code style={{ color: "#d6d3d1" }}>{seeds?.serverSeedHash ?? "…"}</code></div>
              <div>Next nonce: <b>{seeds?.nextNonce ?? "—"}</b> (setting new seeds resets the bet count to zero)</div>
              <label style={{ fontSize: 13, fontWeight: 800, color: "#fafaf9" }}>Client seed</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={{ ...input, flex: 1 }} value={clientSeedDraft} onChange={(e) => setClientSeedDraft(e.target.value)} aria-label="Client seed" maxLength={64} />
                <button type="button" onClick={() => void saveClientSeed()} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>Save</button>
              </div>
              <button type="button" onClick={() => void rotateSeeds()} style={{ background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" }}>Use New Seeds (rotate)</button>
              {seeds?.lastRevealed?.serverSeed && (
                <div>Last revealed server seed: <code style={{ color: "#d6d3d1" }}>{seeds.lastRevealed.serverSeed}</code> ({seeds.lastRevealed.bets} bets under it) — verify those bets in My bets.</div>
              )}
              {seedMsg && <div style={{ fontWeight: 700, color: "#facc15" }}>{seedMsg}</div>}
            </div>

            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>GAME</div>
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setSfxOn(!sfxOn)} aria-pressed={sfxOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>🔊 Sound Effects</span>
                  <span style={{ background: sfxOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{sfxOn ? "On" : "Off"}</span>
                </button>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setHotkeysOn(!hotkeysOn)} aria-pressed={hotkeysOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⌨️ HotKeys</span>
                  <span style={{ background: hotkeysOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{hotkeysOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half amount · S = double amount · Space = bet / cash out. Works when you are not typing in a field.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href={`https://wa.me/?text=${encodeURIComponent(`I'm playing Mines on Blaze — reveal gems, dodge the mines, cash out. Join: ${SITE_URL}/games/mines`)}`} target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>💬 Share on WhatsApp</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}

      {/* ----- seed setting sheet (shared, Part 34) ----- */}
      <SeedSettingSheet token={token} game="mines" gameLabel="Mines" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadSeeds(); }} />

      {/* ----- live stats popup ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", background: "#1c1917", borderRadius: 20, padding: 18, width: "min(480px, 92vw)", boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <b style={{ fontSize: 17 }}>📊 Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Mines · this session</div>
            <div style={{ background: "#0c0a09", borderRadius: 14, padding: 16, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700 }}>Profit</div>
                <div style={{ fontWeight: 900, fontSize: 17, color: liveStats.profit > 0 ? "#22c55e" : liveStats.profit < 0 ? "#ef4444" : "#fafaf9" }}>{liveStats.profit > 0 ? "+" : ""}{liveStats.profit.toLocaleString()} pts</div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700, marginTop: 14 }}>Wagered</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.wagered.toLocaleString()} pts</div>
              </div>
              <div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700 }}>WIN</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.wins}</div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700, marginTop: 14 }}>LOSE</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.losses}</div>
              </div>
            </div>
            <button type="button" onClick={() => setStatsSince(Date.now())} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 14 }}>↻ Reset stats</button>
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Mines bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
