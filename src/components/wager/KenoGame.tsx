"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "../AdSlot";

// Keno screen (Part 30) — BC.Game layout, Blaze maths (3% edge).
// DISPLAY ONLY: every draw is made and settled on the server inside
// POST /api/wager/bet (seed pair + nonce, see src/lib/wager/keno.ts).
// The client sends only stake + picks + risk; it never sends a draw, a
// hit count, a payout or a balance, and the reveal below only displays
// what the server already settled.

type Risk = "low" | "classic" | "medium" | "high";
const RISKS: { id: Risk; label: string }[] = [
  { id: "low", label: "Low" },
  { id: "classic", label: "Classic" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
];

type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { picks?: number[]; risk?: Risk };
  result: { draw?: number[]; hits?: number; picks?: number[]; risk?: Risk; multiplierCents?: number } | null;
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

// Display copy of the paytables (multiplier cents by [risk][picks-1][hits]).
// The server holds the authoritative tables in src/lib/wager/keno.ts and
// recomputes every payout; this copy only renders the table and the
// potential payout next to the Bet button.
const PAYTABLE_CENTS: Record<Risk, number[][]> = {
  low: [
    [0, 387], [0, 115, 900], [0, 110, 166, 2036], [0, 89, 133, 200, 8800],
    [0, 87, 130, 195, 293, 14108], [0, 0, 142, 213, 320, 7200, 28800],
    [0, 0, 126, 190, 285, 428, 9300, 37200], [0, 0, 102, 154, 231, 346, 3040, 15200, 60800],
    [0, 0, 88, 133, 200, 300, 450, 3520, 17600, 70400],
    [0, 0, 107, 117, 127, 176, 342, 1273, 4898, 24494, 97979],
  ],
  classic: [
    [0, 387], [0, 70, 1200], [0, 97, 303, 1018], [0, 91, 174, 331, 2200],
    [0, 24, 137, 401, 1616, 3527], [0, 0, 136, 258, 492, 3840, 4800],
    [0, 0, 106, 202, 385, 732, 4960, 6200], [0, 0, 0, 221, 420, 799, 3800, 6080, 7600],
    [0, 0, 0, 164, 311, 592, 1125, 4400, 7040, 8800],
    [0, 0, 0, 137, 220, 440, 783, 1665, 4898, 7838, 9797],
  ],
  medium: [
    [0, 387], [0, 39, 1404], [0, 0, 523, 2036], [0, 0, 232, 535, 11000],
    [0, 0, 175, 402, 926, 17635], [0, 0, 82, 190, 438, 16800, 33600],
    [0, 0, 0, 283, 651, 1498, 21700, 43400], [0, 0, 0, 185, 427, 983, 6840, 34200, 68400],
    [0, 0, 0, 138, 317, 730, 1681, 7920, 39600, 79200],
    [0, 0, 0, 156, 195, 391, 685, 2547, 9797, 48989, 97979],
  ],
  high: [
    [0, 387], [0, 0, 1667], [0, 0, 477, 2545], [0, 0, 218, 611, 11000],
    [0, 0, 0, 842, 2359, 17635], [0, 0, 0, 213, 599, 26880, 33600],
    [0, 0, 0, 240, 672, 1882, 34720, 43400], [0, 0, 0, 0, 472, 1323, 34200, 54720, 68400],
    [0, 0, 0, 0, 431, 1208, 3384, 39600, 63360, 79200],
    [0, 0, 0, 0, 342, 783, 1273, 6172, 48989, 78383, 97979],
  ],
};

const fmtMult = (cents: number) => (cents / 100).toFixed(2).replace(/\.?0+$/, "") + "×";
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");
const randomPicks = (count: number, exclude: number[] = []): number[] => {
  const pool = Array.from({ length: 40 }, (_, i) => i + 1).filter((x) => !exclude.includes(x));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
  }
  return pool.slice(0, count).sort((a, b) => a - b);
};

// ----- in-browser verification (decides nothing; recomputes a REVEALED seed) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function drawFromSeed(serverSeed: string, clientSeed: string, nonce: number): Promise<number[]> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = async (round: number) => {
    const msg = round === 0 ? `${clientSeed}:${nonce}` : `${clientSeed}:${nonce}:${round}`;
    return hexOf(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  };
  const uniforms: number[] = [];
  const d0 = await digest(0);
  uniforms.push(parseInt(d0.slice(0, 13), 16) / 2 ** 52);
  for (let i = 13; i + 8 <= 61; i += 8) uniforms.push(parseInt(d0.slice(i, i + 8), 16) / 2 ** 32);
  for (let round = 1; uniforms.length < 39; round++) {
    const d = await digest(round);
    for (let i = 0; i + 8 <= 64 && uniforms.length < 39; i += 8) uniforms.push(parseInt(d.slice(i, i + 8), 16) / 2 ** 32);
  }
  const a = Array.from({ length: 40 }, (_, i) => i + 1);
  let k = 0;
  for (let i = 39; i >= 1; i--) {
    const j = Math.floor(uniforms[k++] * (i + 1));
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a.slice(0, 10);
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Yes. Your draw is decided <b style={{ color: "#fafaf9" }}>before you bet</b> by your own seed pair and cannot be
        changed afterwards. Blaze cannot pick numbers to make you lose — the draw already exists, locked to a hash
        you can see in advance in Settings → Seed.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Your account holds a secret server seed (only its SHA-256 hash is shown while it is active), a client seed you can change, and a nonce that counts up with every bet.</li>
          <li>Each bet&apos;s draw comes from that pair by a public method: take HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce) — and further HMAC rounds with &quot;:1&quot;, &quot;:2&quot;, … appended when more numbers are needed — as a stream of values between 0 and 1, and run a Fisher–Yates shuffle of the numbers 1–40 with them (for i = 39 down to 1, swap a[i] with a[floor(u × (i+1))]). The first 10 shuffled numbers are drawn.</li>
          <li>You are paid stake × the paytable multiplier for your pick count, your risk level and how many of your picks were drawn. Every paytable is built so the game returns between 95.5% and 97% over time — the house edge is 3% or more, never less.</li>
          <li>When you rotate your seeds (Settings → Seed), the old server seed is revealed. Check that SHA-256(revealed seed) equals the hash shown before, then recompute any bet made under it with the Verify button in My bets, or any HMAC tool.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a draw of 4, 38, 40, 23, 14…</b>
        <div>Server seed: <code>blaze-doc-example-server-seed</code> — its SHA-256 is <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code></div>
        <div>HMAC-SHA256(server seed, &quot;blaze-doc-example-client:7&quot;) = <code>27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b</code></div>
        <div>Shuffling 1–40 with the stream from that digest (and its &quot;:1&quot;, &quot;:2&quot;… rounds) gives the draw: <b style={{ color: "#fafaf9" }}>4, 38, 40, 23, 14, 30, 19, 3, 11, 8</b></div>
        <div>Picks <b style={{ color: "#fafaf9" }}>1, 4, 23, 38, 40</b> on Classic hit 4 numbers (4, 23, 38, 40) → 16.16× — a 100-pt bet pays <b style={{ color: "#fafaf9" }}>1,616 pts</b>.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a draw?</b> No. Changing the server seed after its
        hash is published would break the SHA-256 check, and the draw follows from the seeds by the public method —
        there is nothing left to adjust. That is what &quot;provably fair&quot; means here: don&apos;t trust us, verify.
      </p>
    </div>
  );
}

export default function KenoGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalanceLocal] = useState<number | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [clientSeedDraft, setClientSeedDraft] = useState("");
  const [seedMsg, setSeedMsg] = useState("");

  const [stake, setStake] = useState("50");
  const [picks, setPicks] = useState<number[]>([]);
  const [risk, setRisk] = useState<Risk>("classic");
  const [lastDraw, setLastDraw] = useState<{ draw: number[]; hits: number; payout: number; stake: number; picks: number[]; risk: Risk } | null>(null);
  const [revealed, setRevealed] = useState<number>(10); // balls shown so far (display animation only)
  const revealTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const autoRun = useRef(false);

  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [seedSheetOpen, setSeedSheetOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  // Instant Bet (Emmanuel, 3 Dec 2026 — gap-list rollout; shared key with
  // Limbo): ON skips ONLY the client draw reveal — the drawn numbers show
  // the moment the server answers, with just a subtle in-flight pulse.
  // Outcomes are computed server-side; instant never touches them.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);
  const instantRef = useRef(instantOn);
  instantRef.current = instantOn;

  const [busy, setBusy] = useState(false);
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
    const { res, data } = await api("/api/wager/history?game=keno");
    if (res.ok) {
      setHistory(data.bets as Bet[]);
      applyBalance(data.balance);
      if (data.limits) setLimits(data.limits as Limits);
    }
  }, [api, applyBalance]);

  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds");
    if (res.ok) { setSeeds(data as Seeds); setClientSeedDraft((data as Seeds).clientSeed); }
  }, [api]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); void loadSeeds(); } }, [token, loadHistory, loadSeeds]);

  // ----- picks -----
  const togglePick = useCallback((num: number) => {
    if (autoOn) return;
    setLastDraw(null);
    setPicks((prev) => {
      if (prev.includes(num)) return prev.filter((x) => x !== num);
      if (prev.length >= 10) return prev;
      return [...prev, num].sort((a, b) => a - b);
    });
  }, [autoOn]);

  const autoPick = useCallback(() => {
    if (autoOn) return;
    setLastDraw(null);
    setPicks((prev) => randomPicks(prev.length > 0 ? prev.length : 10));
  }, [autoOn]);

  const clearTable = useCallback(() => {
    if (autoOn) return;
    setLastDraw(null);
    setPicks([]);
  }, [autoOn]);

  function onSlider(count: number) {
    if (autoOn) return;
    setLastDraw(null);
    setPicks((prev) => {
      if (count === prev.length) return prev;
      if (count < prev.length) return prev.slice(0, count);
      return [...prev, ...randomPicks(count - prev.length, prev)].sort((a, b) => a - b);
    });
  }

  // ----- betting -----
  const showDraw = useCallback((d: { draw: number[]; hits: number; payout: number; stake: number; picks: number[]; risk: Risk }) => {
    setLastDraw(d);
    if (revealTimer.current) clearInterval(revealTimer.current);
    if (instantRef.current) { setRevealed(10); return; } // Instant ON: no reveal animation at all
    setRevealed(0);
    revealTimer.current = setInterval(() => {
      setRevealed((r) => {
        if (r >= 10) { if (revealTimer.current) clearInterval(revealTimer.current); return 10; }
        return r + 1;
      });
    }, 110);
  }, []);
  useEffect(() => () => { if (revealTimer.current) clearInterval(revealTimer.current); }, []);

  const placeOnce = useCallback(async (stakeN: number, betPicks: number[], betRisk: Risk): Promise<{ ok: boolean; bet?: Bet; error?: string; balance?: number }> => {
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "keno", stake: stakeN, idempotencyKey: newKey(), params: { picks: betPicks, risk: betRisk } }),
    });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Could not place bet", balance: typeof data.balance === "number" ? data.balance : undefined };
    return { ok: true, bet: data.bet as Bet, balance: typeof data.balance === "number" ? data.balance : undefined };
  }, [api, applyBalance]);

  async function placeManual() {
    if (busy || autoOn) return;
    const stakeN = Number(stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    if (picks.length < 1) { setError("Pick at least 1 number first."); return; }
    setError(""); setBusy(true);
    try {
      const out = await placeOnce(stakeN, picks, risk);
      if (!out.ok || !out.bet) setError(out.error || "Could not place bet");
      else {
        const draw = out.bet.result?.draw ?? [];
        const hits = out.bet.result?.hits ?? 0;
        showDraw({ draw, hits, payout: out.bet.payout, stake: out.bet.stake, picks: out.bet.result?.picks ?? picks, risk: out.bet.result?.risk ?? risk });
        if (out.bet.state === "cashed_out") sfx.cashout(); else sfx.crash();
        void loadHistory(); void loadSeeds();
      }
    } catch { setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  // ----- auto bet (client-orchestrated over the same bet endpoint) -----
  function stopAuto(msg: string) {
    autoRun.current = false;
    setAutoOn(false);
    setAutoMsg(msg);
  }

  async function startAuto() {
    setAutoMsg("");
    if (picks.length < 1) { setAutoMsg("Pick at least 1 number first — auto bets use the picks and risk on the board."); return; }
    const stakeN = Number(autoCfg.stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setAutoMsg(`Amount must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    const betPicks = [...picks];
    const betRisk = risk;
    const countN = Number(autoCfg.count);
    const hasCount = autoCfg.count.trim() !== "" && Number.isFinite(countN) && countN > 0;
    autoRun.current = true;
    setAutoOn(true);
    let placed = 0; let profit = 0; let nextStake = stakeN; let localBalance = balance;
    setAutoStats({ placed, profit, nextStake });
    while (autoRun.current) {
      if (hasCount && placed >= countN) { stopAuto(`Done — placed ${placed} auto bets.`); break; }
      if (localBalance !== null && nextStake > localBalance) { stopAuto(`Stopped — the next stake (${nextStake} pts) is more than your balance.`); break; }
      const out = await placeOnce(nextStake, betPicks, betRisk);
      if (typeof out.balance === "number") localBalance = out.balance;
      if (!out.ok || !out.bet) { stopAuto(`Stopped — ${out.error || "bet rejected"}.`); break; }
      placed += 1;
      const won = out.bet.state === "cashed_out";
      profit += out.bet.payout - nextStake;
      showDraw({ draw: out.bet.result?.draw ?? [], hits: out.bet.result?.hits ?? 0, payout: out.bet.payout, stake: nextStake, picks: betPicks, risk: betRisk });
      if (won) sfx.cashout(); else sfx.crash();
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
      await new Promise((r) => setTimeout(r, 650));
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
    if (!b.revealedServerSeed || b.clientSeed === null || b.nonce === null) return;
    setVerifyOut((v) => ({ ...v, [b.id]: "Checking…" }));
    try {
      const draw = await drawFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce);
      const actual = b.result?.draw ?? [];
      const ok = draw.length === actual.length && draw.every((x, i) => x === actual[i]);
      setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — recomputed draw ${draw.join(", ")} from the revealed seed.` : `✗ Mismatch — recomputed ${draw.join(", ")}, bet shows ${actual.join(", ")}.` }));
    } catch { setVerifyOut((v) => ({ ...v, [b.id]: "Verification needs a modern browser (WebCrypto)." })); }
  }

  // ----- hotkeys (BC.Game Keno): A half, S double, SPACE bet,
  // Q Auto Pick, W Clear Table. Off by default; never while typing. -----
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "a") { e.preventDefault(); setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (k === "s") { e.preventDefault(); setStake((s) => String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(s) || 0) * 2)))); }
      else if (k === "q") { e.preventDefault(); autoPick(); }
      else if (k === "w") { e.preventDefault(); clearTable(); }
      else if (k === " ") { e.preventDefault(); if (mode === "manual") void placeManual(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // ----- live stats (this session, from history since page open / reset) -----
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
  const stepBtn: React.CSSProperties = { background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer", fontSize: 16 };

  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const table = picks.length >= 1 ? PAYTABLE_CENTS[risk][picks.length - 1] : null;
  const maxMultCents = table ? Math.max(...table) : 0;
  const potentialPayout = table && Number.isInteger(stakeNum) ? Math.min(limits.maxPayout, Math.floor((stakeNum * maxMultCents) / 100)) : 0;
  const shownDraw = lastDraw ? lastDraw.draw.slice(0, revealed) : [];
  const boardPicks = lastDraw ? lastDraw.picks : picks;

  const fairnessCard = (
    <div style={card}>
      <button type="button" onClick={() => setShowFair(!showFair)} aria-expanded={showFair} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, fontSize: 17 }}>
        <span>🛡️ Fairness — is this game fair?</span><span aria-hidden="true">{showFair ? "▾" : "▸"}</span>
      </button>
      {showFair && <FairnessContent />}
    </div>
  );

  if (!token) {
    return (
      <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
        <div style={{ ...card, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
          <p style={{ color: "#d6d3d1" }}>Keno uses your Available points. Pick up to 10 numbers, choose your risk, and match the draw.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const boardCell = (num: number) => {
    const isPicked = boardPicks.includes(num);
    const isDrawn = shownDraw.includes(num);
    const isHit = isPicked && isDrawn;
    const style: React.CSSProperties = {
      aspectRatio: "1", borderRadius: 10, fontWeight: 900, fontSize: 15, cursor: autoOn ? "not-allowed" : "pointer",
      border: isHit ? "2px solid #22c55e" : isDrawn ? "2px solid #38bdf8" : isPicked ? "2px solid #f97316" : "2px solid #44403c",
      background: isHit ? "#14532d" : isDrawn ? "#0c2a3a" : isPicked ? "#f97316" : "#0c0a09",
      color: isHit ? "#86efac" : isDrawn ? "#7dd3fc" : isPicked ? "#1c0a00" : "#fafaf9",
    };
    return (
      <button key={num} type="button" style={style} disabled={autoOn} onClick={() => togglePick(num)}
        aria-pressed={isPicked} aria-label={`Number ${num}${isPicked ? " (picked)" : ""}${isHit ? " (hit)" : isDrawn ? " (drawn)" : ""}`}>
        {num}
      </button>
    );
  };

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`
        .keno-grid{display:grid;gap:16px}
        @media(min-width:900px){.keno-grid{grid-template-columns:320px 1fr}}
        .keno-board{display:grid;grid-template-columns:repeat(10,1fr);gap:6px}
        @keyframes kenopop{0%{transform:scale(.4)}70%{transform:scale(1.15)}100%{transform:scale(1)}}
        .keno-ball{animation:kenopop .18s ease-out}
        @keyframes kenopulse{0%,100%{opacity:1}50%{opacity:.45}}
        .keno-inst-pulse{animation:kenopulse .45s ease-in-out infinite}
      `}</style>

      <div className="keno-grid">
        {/* ----- bet panel ----- */}
        <div style={card}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{balance === null ? "—" : `${balance} pts`}</div>

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Bet mode">
            <button type="button" role="tab" aria-selected={mode === "manual"} style={tabBtn(mode === "manual")} onClick={() => setMode("manual")}>Manual</button>
            <button type="button" role="tab" aria-selected={mode === "auto"} style={tabBtn(mode === "auto")} onClick={() => setMode("auto")}>Auto</button>
          </div>

          {mode === "manual" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <input style={input} inputMode="numeric" value={stake} disabled={busy} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Amount in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={busy} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={chipBtn}>½</button>
                <button type="button" disabled={busy} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={chipBtn}>2×</button>
                {[limits.minStake, 50, 100, 500, limits.maxStake].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <button key={v} type="button" disabled={busy} onClick={() => setStake(String(v))} style={chipBtn}>{v}</button>
                ))}
              </div>

              <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>Risk</div>
              <div style={{ display: "flex", gap: 6, marginBottom: 14 }} role="tablist" aria-label="Risk level">
                {RISKS.map((r) => (
                  <button key={r.id} type="button" role="tab" aria-selected={risk === r.id} disabled={busy}
                    onClick={() => { setRisk(r.id); setLastDraw(null); }}
                    style={{ flex: 1, background: risk === r.id ? "#f97316" : "#292524", color: risk === r.id ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer", fontSize: 13 }}>
                    {r.label}
                  </button>
                ))}
              </div>

              <button type="button" onClick={() => void placeManual()} disabled={busy || autoOn || !stakeOk || picks.length < 1}
                style={{ width: "100%", background: stakeOk && picks.length >= 1 ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk && picks.length >= 1 ? "pointer" : "not-allowed" }}>
                {busy ? "Drawing…" : "Bet"}
              </button>
              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>
                {picks.length < 1 ? "Pick at least 1 number to bet. " : `Best win at this stake: ${potentialPayout} pts. `}
                Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts.
              </div>
              <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
                <span>⚡ Instant Bet</span>
                <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
              </button>
            </>
          )}

          {mode === "auto" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.stake} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stake: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Auto bet amount in points" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.max(limits.minStake, Math.floor((Number(autoCfg.stake) || 0) / 2))) })} style={stepBtn}>½</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.min(limits.maxStake, (Number(autoCfg.stake) || 0) * 2)) })} style={stepBtn}>2×</button>
              </div>

              <label style={{ fontSize: 13, fontWeight: 800 }}>Number of Bets</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" placeholder="∞" value={autoCfg.count} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Number of auto bets" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={{ ...stepBtn, background: autoCfg.count === "" ? "#f97316" : "#292524", color: autoCfg.count === "" ? "#1c0a00" : "#fafaf9" }}>∞</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "10" })} style={{ ...stepBtn, background: autoCfg.count === "10" ? "#f97316" : "#292524", color: autoCfg.count === "10" ? "#1c0a00" : "#fafaf9" }}>10</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "100" })} style={{ ...stepBtn, background: autoCfg.count === "100" ? "#f97316" : "#292524", color: autoCfg.count === "100" ? "#1c0a00" : "#fafaf9" }}>100</button>
              </div>

              <button type="button" onClick={() => setShowAdv(!showAdv)} aria-expanded={showAdv} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, margin: "2px 0 4px", color: "#fafaf9" }}>
                <span>Advanced Options</span><span aria-hidden="true">{showAdv ? "▾" : "▸"}</span>
              </button>
              {showAdv && (
                <div style={{ display: "grid", gap: 12, marginBottom: 12 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>On win</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onWinMode: "reset" })} style={{ flex: 1, background: autoCfg.onWinMode === "reset" ? "#f97316" : "#292524", color: autoCfg.onWinMode === "reset" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Reset</button>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onWinMode: "inc" })} style={{ flex: 1, background: autoCfg.onWinMode === "inc" ? "#f97316" : "#292524", color: autoCfg.onWinMode === "inc" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Increase by</button>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                        <input style={input} inputMode="numeric" value={autoCfg.onWinPct} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, onWinPct: e.target.value.replace(/[^0-9]/g, "") })} aria-label="On win increase percent" />
                        <span style={{ fontWeight: 800 }}>%</span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>On loss</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onLossMode: "reset" })} style={{ flex: 1, background: autoCfg.onLossMode === "reset" ? "#f97316" : "#292524", color: autoCfg.onLossMode === "reset" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Reset</button>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onLossMode: "inc" })} style={{ flex: 1, background: autoCfg.onLossMode === "inc" ? "#f97316" : "#292524", color: autoCfg.onLossMode === "inc" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Increase by</button>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                        <input style={input} inputMode="numeric" value={autoCfg.onLossPct} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, onLossPct: e.target.value.replace(/[^0-9]/g, "") })} aria-label="On loss increase percent" />
                        <span style={{ fontWeight: 800 }}>%</span>
                      </div>
                    </div>
                  </div>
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

              <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 12 }}>
                Auto bets use the <b style={{ color: "#fafaf9" }}>{picks.length} pick{picks.length === 1 ? "" : "s"}</b> on the board at <b style={{ color: "#fafaf9" }}>{RISKS.find((r) => r.id === risk)?.label}</b> risk — change picks or risk in Manual.
              </div>

              {!autoOn ? (
                <button type="button" onClick={() => void startAuto()} disabled={picks.length < 1} style={{ width: "100%", background: picks.length >= 1 ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: picks.length >= 1 ? "pointer" : "not-allowed" }}>Start Auto Bet</button>
              ) : (
                <button type="button" onClick={() => stopAuto("Auto bet stopped.")} style={{ width: "100%", background: "#ef4444", color: "#450a0a", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Stop Auto Bet</button>
              )}

              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 12 }} aria-live="polite">
                {autoOn
                  ? <>Running — bets placed: <b style={{ color: "#fafaf9" }}>{autoStats.placed}</b> · next stake: <b style={{ color: "#fafaf9" }}>{autoStats.nextStake} pts</b> · session P/L: <b style={{ color: autoStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{autoStats.profit >= 0 ? "+" : ""}{autoStats.profit} pts</b></>
                  : <>Auto Bet stopped {autoStats.placed} Bets. Auto bet runs while this page is open — closing the page stops it. Auto Bet is optional and should be used responsibly, in line with your limits.</>}
              </div>
              {autoMsg && <div style={{ color: "#facc15", fontWeight: 700, fontSize: 13, marginTop: 8 }}>{autoMsg}</div>}
            </>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        {/* ----- stage: board + draw + paytable ----- */}
        <div style={{ ...card, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
            <button type="button" onClick={clearTable} disabled={autoOn} style={chipBtn}>Clear Table</button>
            <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 170, fontWeight: 800, fontSize: 13 }}>
              <span style={{ whiteSpace: "nowrap" }}>{picks.length} / 10</span>
              <input type="range" min={0} max={10} step={1} value={picks.length} disabled={autoOn}
                onChange={(e) => onSlider(Number(e.target.value))} aria-label="Number of picks" style={{ flex: 1, accentColor: "#f97316" }} />
            </label>
            <button type="button" onClick={autoPick} disabled={autoOn} style={{ ...chipBtn, background: "#f97316", color: "#1c0a00" }}>Auto Pick</button>
          </div>

          <div className="keno-board" role="group" aria-label="Keno board, numbers 1 to 40">
            {Array.from({ length: 40 }, (_, i) => boardCell(i + 1))}
          </div>

          <div className={instantOn && busy ? "keno-inst-pulse" : undefined} style={{ marginTop: 14, minHeight: 44 }} aria-live="polite">
            {lastDraw ? (
              <>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} aria-label="Drawn numbers">
                  {shownDraw.map((num) => (
                    <span key={num} className="keno-ball" style={{ width: 38, height: 38, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 14, background: lastDraw.picks.includes(num) ? "#22c55e" : "#38bdf8", color: "#082f1a" }}>
                      {num}
                    </span>
                  ))}
                </div>
                {revealed >= 10 && (
                  <div style={{ fontWeight: 800, fontSize: 14.5, marginTop: 8 }}>
                    {lastDraw.payout > 0
                      ? <span style={{ color: "#4ade80" }}>🎉 {lastDraw.hits} hit{lastDraw.hits === 1 ? "" : "s"} — won {lastDraw.payout} pts on {RISKS.find((r) => r.id === lastDraw.risk)?.label}</span>
                      : <span style={{ color: "#fca5a5" }}>{lastDraw.hits} hit{lastDraw.hits === 1 ? "" : "s"} — no payout for {lastDraw.picks.length} pick{lastDraw.picks.length === 1 ? "" : "s"} on {RISKS.find((r) => r.id === lastDraw.risk)?.label} this time</span>}
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: "#a8a29e", fontSize: 13.5 }}>Pick 1–10 numbers, then Bet — 10 numbers are drawn. Green balls are your hits.</div>
            )}
          </div>

          {table && (
            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#a8a29e", marginBottom: 6 }}>
                Payouts — {picks.length} pick{picks.length === 1 ? "" : "s"} · {RISKS.find((r) => r.id === risk)?.label} risk
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {table.map((cents, h) => (
                  <span key={h} style={{
                    borderRadius: 9, padding: "6px 10px", fontWeight: 800, fontSize: 12.5,
                    background: lastDraw && revealed >= 10 && lastDraw.hits === h && lastDraw.picks.length === picks.length && lastDraw.risk === risk ? "#f97316" : "#0c0a09",
                    color: lastDraw && revealed >= 10 && lastDraw.hits === h && lastDraw.picks.length === picks.length && lastDraw.risk === risk ? "#1c0a00" : cents > 0 ? "#fafaf9" : "#78716c",
                    border: "1px solid #292524",
                  }}>
                    {h} hit{h === 1 ? "" : "s"} · {cents > 0 ? fmtMult(cents) : "0"}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ----- mid ads: 3 units above My bets (Emmanuel, 3 Dec 2026 — every
           game page carries 14 ads at all times: 2 top + 3 here inside the
           component + 3 in the page shell seam + 6 bottom; never inside
           the gameplay surface itself) ----- */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets: recent-20 window in an internal scroll box
           (Emmanuel, 30 Nov 2026 — the full history lives in Profile;
           this list never shows more than the last 20 bets and the
           page never grows with it: exactly 15 rows visible at the
           fixed row height, rows 16-20 scroll inside the box) ----- */}
      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
          <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>My bets</h3>
          <a href="/verify" style={{ color: "#4ade80", fontSize: 13, fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" }}>🔍 Verify your bet</a>
        </div>
        <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Your last 20 bets — your full bet history is in your Profile.</div>
        {history.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        {history.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 8, padding: "0 14px", marginBottom: 6, fontSize: 11.5, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: "#a8a29e" }} aria-hidden>
            <span>Game</span>
            <span style={{ textAlign: "center" }}>Multiplier</span>
            <span style={{ textAlign: "right" }}>Profit</span>
          </div>
        )}
        {/* BC.Game history design (Emmanuel, 30 Nov 2026): spacious rounded
            rows — icon + game name left, multiplier centred, profit right
            (wins green with +, losses plain with −). Box height = exactly
            15 rows: rows are fixed-height (32px line + 10px top/bottom
            padding = 52px) with no-wrap/ellipsis text, so 15 × 52 + 14 × 6
            gap = 864px shows precisely 15 bets at any width; rows 16-20
            scroll inside. The dense detail lives in the tap-to-expand
            Verify panel below each row, not on the row's face. */}
        <div style={{ display: "grid", gap: 6, maxHeight: 864, overflowY: "auto", overscrollBehavior: "contain", paddingRight: 2 }} aria-label="Your last 20 bets">
          {history.slice(0, 20).map((b) => (
            <div key={b.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "10px 14px" }}>
              <button type="button" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id} style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", width: "100%", height: 32, lineHeight: "32px", overflow: "hidden", fontWeight: 800, gap: 8 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 9, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, justifySelf: "start" }}>
                  <span style={{ fontSize: 20, lineHeight: "32px" }}>🎱</span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>Keno</span>
                </span>
                <span style={{ whiteSpace: "nowrap", textAlign: "center", color: b.state === "placed" ? "#a8a29e" : "#e7e5e4" }}>{b.state === "placed" ? "—" : `${((b.result?.multiplierCents ?? 0) / 100).toFixed(2)}×`}</span>
                <span style={{ whiteSpace: "nowrap", justifySelf: "end", textAlign: "right", color: b.state === "cashed_out" ? "#22c55e" : b.state === "placed" ? "#a8a29e" : "#e7e5e4" }}>{b.state === "placed" ? "—" : b.state === "cashed_out" ? `+${b.payout - b.stake} pts` : `−${b.stake} pts`}</span>
              </button>
              {openBet === b.id && (
                <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 3, wordBreak: "break-all" }}>
                  <div>Payout: {b.payout} pts · Multiplier: {((b.result?.multiplierCents ?? 0) / 100).toFixed(2)}× · Hits: {b.result?.hits ?? 0}</div>
                  <div>Draw: {(b.result?.draw ?? []).join(", ") || "—"}</div>
                  <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                  <div>Server seed hash (published before the bet): <code>{b.serverSeedHash}</code></div>
                  <div>Server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "still secret — rotate your seeds in Settings to reveal it, then verify this bet"}</div>
                  {b.revealedServerSeed && (
                    <button type="button" onClick={() => void verifyBet(b)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this bet</button>
                  )}
                  {verifyOut[b.id] && <div style={{ fontWeight: 700 }}>{verifyOut[b.id]}</div>}
                </div>
              )}
            </div>
          ))}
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
                { id: "max", label: "Max Profits" },
              ].map((tp) => (
                <div key={tp.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                  <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                    <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "›"}</span>
                  </button>
                  {topic === tp.id && tp.id === "what" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Keno is a numbers game. Pick 1 to 10 numbers on the 40-number board, choose a risk level and stake
                      your points — 10 numbers are drawn, and you are paid by how many of your picks come up, using the
                      paytable for your pick count and risk. Low risk pays small amounts often; High risk pays nothing
                      until mid hits, then jumps. Classic sits in between and is the default.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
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
            <button type="button" onClick={() => setSeedSheetOpen(true)} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", marginBottom: 8 }}>
              <span>🌱 Seed Setting</span><span aria-hidden="true">›</span>
            </button>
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
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: the drawn numbers appear the moment the server answers — no reveal animation. Off: numbers reveal one by one. Same shared setting as Limbo.</p>
              </div>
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half amount · S = double amount · Space = bet · Q = Auto Pick · W = Clear Table. Works when you are not typing in a field.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Keno%20on%20Blaze%20%E2%80%94%20pick%20your%20numbers%2C%20match%20the%20draw%2C%20win%20points.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fkeno" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>💬 Share on WhatsApp</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}

      {/* ----- seed setting sheet (shared component, Part 34) ----- */}
      <SeedSettingSheet token={token ?? ""} game="keno" gameLabel="Keno" open={seedSheetOpen} onClose={() => setSeedSheetOpen(false)} onRotated={() => { void loadSeeds(); }} />

      {/* ----- live stats popup ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", background: "#1c1917", borderRadius: 20, padding: 18, width: "min(400px,92vw)", boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <b style={{ fontSize: 17 }}>📊 Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>KENO PROFIT</div>
                <div style={{ fontSize: 20, fontWeight: 900, color: liveStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{liveStats.profit >= 0 ? "+" : ""}{liveStats.profit} pts</div>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>WAGERED</div>
                <div style={{ fontSize: 20, fontWeight: 900 }}>{liveStats.wagered} pts</div>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>WIN</div>
                <div style={{ fontSize: 20, fontWeight: 900, color: "#22c55e" }}>{liveStats.wins}</div>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>LOSE</div>
                <div style={{ fontSize: 20, fontWeight: 900, color: "#ef4444" }}>{liveStats.losses}</div>
              </div>
            </div>
            <button type="button" onClick={() => setStatsSince(Date.now())} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 12, fontSize: 14, fontWeight: 900, cursor: "pointer", marginTop: 12 }}>Reset stats</button>
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>This session only — counted from your bets since this page opened or the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
