"use client";

import { useEffect, useState } from "react";
import PublicShell from "@/components/PublicShell";
import {
  verifyGame,
  verifyCrashChain,
  type CrashSeriesCommitment,
  TOWER_DIFFICULTIES,
  type PlinkoMode,
  type TowerDifficulty,
  type VerifyGameId,
  type VerifyResult,
  type WheelRisk,
} from "@/lib/wager/verifyClient";

// /verify — Part 34: ONE public link to verify any Blaze staking bet.
// All recomputation happens in the player's own browser (WebCrypto, see
// src/lib/wager/verifyClient.ts). The only network calls on this page are
// the optional Crash / Double round lookups, which read the existing PUBLIC
// GET /api/wager/crash-rounds and GET /api/wager/double-rounds (revealed
// seeds for finished rounds), plus GET /api/wager/crash-series (the
// published seed-chain commitments) for chained Crash rounds.
// No ads on this page — it is a trust page, like the legal pages.

const GAMES: { id: VerifyGameId; emoji: string; name: string }[] = [
  { id: "crash", emoji: "🚀", name: "Crash" },
  { id: "dice", emoji: "🎲", name: "Dice" },
  { id: "limbo", emoji: "🌙", name: "Limbo" },
  { id: "coin_flip", emoji: "🪙", name: "Coin Flip" },
  { id: "hi_lo", emoji: "🃏", name: "Hi-Lo" },
  { id: "wheel", emoji: "🎡", name: "Wheel" },
  { id: "plinko", emoji: "🔴", name: "Plinko" },
  { id: "mines", emoji: "💣", name: "Mines" },
  { id: "keno", emoji: "🎱", name: "Keno" },
  { id: "tower", emoji: "🗼", name: "Tower Legend" },
  { id: "hash_dice", emoji: "#️⃣", name: "Hash Dice" },
  { id: "double", emoji: "💎", name: "Double" },
];

const DOC = { server: "blaze-doc-example-server-seed", client: "blaze-doc-example-client" };

// The pinned worked example for each game (from the engines' own test
// scripts and fairness explainers) — one tap fills the exact inputs.
const EXAMPLES: Record<VerifyGameId, {
  server: string; client?: string; nonce?: number; round?: number;
  mines?: number; plinkoRows?: number; plinkoMode?: PlinkoMode;
  wheelSegments?: number; wheelRisk?: WheelRisk; towerDifficulty?: TowerDifficulty;
  expected: string;
}> = {
  crash: { server: "8f27cab263f2da970c3d1af529929b091c937a6efa7c299688ef405c6dcbc4d6", round: 70, expected: "Crashed at 1.89× — and SHA-256 of this seed is dfdab1dd…dca6, the hash published before Round #70." },
  dice: { server: DOC.server, client: DOC.client, nonce: 7, expected: "Roll 15.46" },
  limbo: { server: "743b80e4a35e1e9a0b635ee2806dde4654e7ab9fa6f1a7f89484d2898ca5dcd9", client: "limbo-player-42", nonce: 3, expected: "Rolled 14.80×" },
  coin_flip: { server: DOC.server, client: DOC.client, nonce: 7, expected: "Flip 1 Heads, Flip 2 Tails, Flip 3 Tails" },
  hi_lo: { server: DOC.server, client: DOC.client, nonce: 7, expected: "Card 1 = 3♥, Card 2 = K♣" },
  wheel: { server: "blaze-wheel-example-server-seed", client: "blaze-wheel-example-client", nonce: 1, wheelSegments: 20, wheelRisk: "medium", expected: "Segment 17 pays 2.93×" },
  plinko: { server: "blaze-plinko-example-server-seed", client: "blaze-plinko-example-client", nonce: 1, plinkoRows: 12, plinkoMode: "high", expected: "Path LLLLRLRLLLLL → Slot 2 pays 6.67×" },
  mines: { server: DOC.server, client: DOC.client, nonce: 7, mines: 4, expected: "Mines at tiles 9, 19, 22, 24" },
  keno: { server: DOC.server, client: DOC.client, nonce: 7, expected: "Draw: 4, 38, 40, 23, 14, 30, 19, 3, 11, 8" },
  tower: { server: DOC.server, client: DOC.client, nonce: 7, towerDifficulty: "nightmare", expected: "Floor 1 traps: tiles 1, 3, 0 (Nightmare)" },
  hash_dice: { server: DOC.server, client: DOC.client, nonce: 27, expected: "Roll 22484" },
  double: { server: DOC.server, round: 70, expected: "Index 7 → 💎 Diamond" },
};

const card: React.CSSProperties = { background: "#fff", border: "1px solid #C7D2FE", borderRadius: 18, padding: 20, marginTop: 16, boxShadow: "0 8px 22px rgba(20,0,60,.25)", color: "#1E1B4B" };
const label: React.CSSProperties = { display: "block", fontSize: 12.5, fontWeight: 800, color: "#57507A", margin: "14px 0 6px", textTransform: "uppercase", letterSpacing: 0.6 };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#F5F3FF", border: "1px solid #C7D2FE", borderRadius: 10, color: "#1E1B4B", padding: "11px 12px", fontWeight: 700, fontSize: 14.5 };
const mono: React.CSSProperties = { fontFamily: "ui-monospace, monospace", fontSize: 12.5, wordBreak: "break-all" };

export default function VerifyPage() {
  const [game, setGame] = useState<VerifyGameId>("crash");
  const [serverSeed, setServerSeed] = useState("");
  const [clientSeed, setClientSeed] = useState("");
  const [nonce, setNonce] = useState("0");
  const [roundNumber, setRoundNumber] = useState("1");
  const [mines, setMines] = useState(4);
  const [plinkoRows, setPlinkoRows] = useState(12);
  const [plinkoMode, setPlinkoMode] = useState<PlinkoMode>("high");
  const [wheelSegments, setWheelSegments] = useState(20);
  const [wheelRisk, setWheelRisk] = useState<WheelRisk>("low");
  const [towerDifficulty, setTowerDifficulty] = useState<TowerDifficulty>("easy");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [expected, setExpected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lookupMsg, setLookupMsg] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);

  const isRoundGame = game === "crash" || game === "double";

  // Deep links from game pages: /verify?game=dice&serverSeed=…&clientSeed=…&nonce=…
  // plus the game-specific options a bet was placed with — mines, Plinko
  // rows + mode, Wheel segments + risk, Tower difficulty — so a player
  // arriving from a game page verifies with THEIR bet's settings, never
  // with this page's defaults. The wager key "tower_legend" is accepted as
  // an alias for this page's "tower".
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const gRaw = q.get("game");
    const g = gRaw === "tower_legend" ? "tower" : gRaw;
    if (g && GAMES.some((x) => x.id === g)) setGame(g as VerifyGameId);
    if (q.get("serverSeed")) setServerSeed(q.get("serverSeed") as string);
    if (q.get("clientSeed")) setClientSeed(q.get("clientSeed") as string);
    if (q.get("nonce")) setNonce(q.get("nonce") as string);
    if (q.get("round")) setRoundNumber(q.get("round") as string);
    if (q.get("mines")) setMines(Math.min(24, Math.max(1, parseInt(q.get("mines") as string, 10) || 4)));
    if (q.get("rows")) setPlinkoRows(Math.min(16, Math.max(8, parseInt(q.get("rows") as string, 10) || 12)));
    const mode = q.get("mode") ?? q.get("plinkoMode");
    if (mode === "regular" || mode === "high" || mode === "nightmare") setPlinkoMode(mode);
    const seg = q.get("segments") ?? q.get("wheelSegments");
    if (seg) setWheelSegments(Math.min(50, Math.max(10, parseInt(seg, 10) || 20)));
    const risk = q.get("risk") ?? q.get("wheelRisk");
    if (risk === "low" || risk === "medium" || risk === "high") setWheelRisk(risk);
    const diff = q.get("difficulty") ?? q.get("towerDifficulty");
    if (diff && diff in TOWER_DIFFICULTIES) setTowerDifficulty(diff as TowerDifficulty);
  }, []);

  const pickGame = (g: VerifyGameId) => { setGame(g); setResult(null); setExpected(""); setError(""); setLookupMsg(""); };

  const loadExample = () => {
    const ex = EXAMPLES[game];
    setServerSeed(ex.server);
    if (ex.client !== undefined) setClientSeed(ex.client);
    if (ex.nonce !== undefined) setNonce(String(ex.nonce));
    if (ex.round !== undefined) setRoundNumber(String(ex.round));
    if (ex.mines !== undefined) setMines(ex.mines);
    if (ex.plinkoRows !== undefined) setPlinkoRows(ex.plinkoRows);
    if (ex.plinkoMode !== undefined) setPlinkoMode(ex.plinkoMode);
    if (ex.wheelSegments !== undefined) setWheelSegments(ex.wheelSegments);
    if (ex.wheelRisk !== undefined) setWheelRisk(ex.wheelRisk);
    if (ex.towerDifficulty !== undefined) setTowerDifficulty(ex.towerDifficulty);
    setExpected(ex.expected);
    setResult(null); setError("");
  };

  const runVerify = async () => {
    setError(""); setResult(null);
    if (!serverSeed.trim()) { setError("Paste the revealed server seed first — it is shown after the round ends (Crash/Double) or when you rotate your seeds (Settings → Seed in the game)."); return; }
    if (!isRoundGame && !clientSeed.trim()) { setError("Paste your client seed — it is shown in the game's Seed settings and on each bet in My bets."); return; }
    setBusy(true);
    try {
      const round = Math.max(0, parseInt(roundNumber, 10) || 0);
      const res = await verifyGame(game, {
        serverSeed, clientSeed,
        nonce: Math.max(0, parseInt(nonce, 10) || 0),
        roundNumber: round,
        mines, plinkoRows, plinkoMode, wheelSegments, wheelRisk, towerDifficulty,
      });
      if (game === "crash") {
        // Seed-chain membership: fetch the published series commitments
        // and (for the previous-seed link) the previous round's revealed
        // seed. Legacy rounds match no series and verify as before. A
        // failed fetch is reported as unavailable, never as legacy.
        try {
          const sr = await fetch("/api/wager/crash-series");
          if (!sr.ok) throw new Error("series unavailable");
          const sd = await sr.json();
          const seriesList = (Array.isArray(sd) ? sd : sd?.series ?? sd?.commitments ?? []) as CrashSeriesCommitment[];
          let previousSeed: string | null = null;
          if (round > 1) {
            for (let offset = 0; offset <= 400 && !previousSeed; offset += 100) {
              const rr = await fetch(`/api/wager/crash-rounds?limit=100&offset=${offset}`);
              const rd = await rr.json();
              const rounds = (rd?.rounds ?? []) as { number: number; revealedServerSeed: string | null }[];
              if (rounds.length === 0) break;
              previousSeed = rounds.find((x) => x.number === round - 1)?.revealedServerSeed ?? null;
              if (rounds[rounds.length - 1].number < round - 1) break;
            }
          }
          const chain = await verifyCrashChain(serverSeed, round, seriesList, previousSeed);
          res.rows = [...res.rows, ...chain.rows];
        } catch {
          res.rows = [...res.rows, { label: "Seed chain", value: "Chain commitments could not be loaded — crash point above still verified from the revealed seed" }];
        }
      }
      setResult(res);
    } catch {
      setError("Verification failed in your browser — check the seeds are pasted completely, with no extra spaces.");
    } finally { setBusy(false); }
  };

  // Crash / Double: pull the round's revealed seed from the public round
  // history (GET /api/wager/crash-rounds and /api/wager/double-rounds both
  // publish revealed seeds for finished rounds).
  const lookupRound = async () => {
    const want = parseInt(roundNumber, 10);
    if (!Number.isInteger(want) || want < 1) { setLookupMsg("Enter a round number first."); return; }
    setLookupBusy(true); setLookupMsg("Looking up the round…");
    const endpoint = game === "crash" ? "crash-rounds" : "double-rounds";
    try {
      for (let offset = 0; offset <= 400; offset += 100) {
        const r = await fetch(`/api/wager/${endpoint}?limit=100&offset=${offset}`);
        const d = await r.json();
        const rounds = (d?.rounds ?? []) as {
          number: number; revealedServerSeed: string | null; serverSeedHash: string;
          crashPoint?: number; resultIndex?: number; resultValue?: number; color?: string;
        }[];
        if (rounds.length === 0) break;
        const found = rounds.find((x) => x.number === want);
        if (found) {
          if (found.revealedServerSeed) {
            setServerSeed(found.revealedServerSeed);
            const outcome = game === "crash"
              ? `It crashed at ${(found.crashPoint ?? 0).toFixed(2)}×`
              : `It landed on segment ${found.resultIndex} → ${found.resultValue === 0 ? "💎 Diamond" : `${found.resultValue} (${found.color})`}`;
            setLookupMsg(`Round #${want} found — seed filled in. ${outcome}; press Verify and your browser should recompute exactly that. Published hash: ${found.serverSeedHash}`);
          } else {
            setLookupMsg(`Round #${want} has not revealed its seed yet.`);
          }
          return;
        }
        if (rounds[rounds.length - 1].number > want) continue;
        if (rounds[rounds.length - 1].number < want && offset > 0) break;
      }
      setLookupMsg(`Round #${want} was not found in the recent public round history — paste its revealed seed from the game's Round History instead.`);
    } catch {
      setLookupMsg("The round lookup could not reach Blaze — paste the revealed seed from the game's Round History instead.");
    } finally { setLookupBusy(false); }
  };

  const spec = TOWER_DIFFICULTIES[towerDifficulty];

  return (
    <PublicShell kicker="Provably fair" title="Verify your bet 🔍">
      <p style={{ color: "#EDE9FE", fontSize: 16, lineHeight: 1.6, marginTop: 10 }}>
        Don&apos;t trust us — check it yourself. Every Blaze staking result is fixed before you bet and can be
        recomputed by anyone. This page does the maths <b>in your own browser</b>: your seeds are never sent to our server.
      </p>

      <div style={card}>
        <h2 style={{ margin: "0 0 10px", fontSize: 19 }}>How it works — 3 steps</h2>
        <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 8, color: "#3730A3", fontSize: 15, lineHeight: 1.6 }}>
          <li><b>Before your bet</b>, the game showed a hash of the seed (SHA-256). That hash locks the result in — the seed behind it cannot be changed afterwards.</li>
          <li><b>After the round ends</b> (Crash / Double) <b>or when you rotate your seed</b> in a game&apos;s Seed settings, the seed itself is revealed.</li>
          <li><b>Enter the seed, your client seed and the nonce below.</b> This page recomputes the outcome in your browser and shows the seed&apos;s hash, so you can match it against the one shown before the bet.</li>
        </ol>
      </div>

      <div style={card}>
        <h2 style={{ margin: "0 0 10px", fontSize: 19 }}>1 · Pick the game</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))", gap: 8 }}>
          {GAMES.map((g) => (
            <button key={g.id} type="button" onClick={() => pickGame(g.id)} aria-pressed={game === g.id}
              style={{ padding: "11px 8px", borderRadius: 12, cursor: "pointer", fontWeight: 800, fontSize: 14,
                border: game === g.id ? "2px solid #7C3AED" : "1px solid #C7D2FE",
                background: game === g.id ? "linear-gradient(90deg,#F97316,#F59E0B)" : "#F5F3FF",
                color: game === g.id ? "#1C0A00" : "#3730A3" }}>
              {g.emoji} {g.name}
            </button>
          ))}
        </div>

        <h2 style={{ margin: "22px 0 0", fontSize: 19 }}>2 · Enter the seeds</h2>

        <label style={label} htmlFor="v-server">Server seed (revealed)</label>
        <input id="v-server" style={input} value={serverSeed} onChange={(e) => setServerSeed(e.target.value)} placeholder="Paste the revealed server seed" autoComplete="off" spellCheck={false} />

        {isRoundGame && (
          <div style={{ marginTop: 10 }}>
            <button type="button" onClick={lookupRound} disabled={lookupBusy}
              style={{ background: "#EDE9FE", border: "1px solid #C7D2FE", color: "#5B21B6", fontWeight: 800, padding: "9px 14px", borderRadius: 10, cursor: "pointer", fontSize: 13.5 }}>
              {lookupBusy ? "Looking up…" : "🔎 Look up this round's seed for me"}
            </button>
            {lookupMsg && <p style={{ color: "#57507A", fontSize: 13.5, lineHeight: 1.55, margin: "8px 0 0", wordBreak: "break-all" }}>{lookupMsg}</p>}
          </div>
        )}

        {!isRoundGame && (
          <>
            <label style={label} htmlFor="v-client">Client seed</label>
            <input id="v-client" style={input} value={clientSeed} onChange={(e) => setClientSeed(e.target.value)} placeholder="Your client seed" autoComplete="off" spellCheck={false} />
            <label style={label} htmlFor="v-nonce">Nonce (bet number under that seed pair)</label>
            <input id="v-nonce" style={input} type="number" min={0} value={nonce} onChange={(e) => setNonce(e.target.value)} />
          </>
        )}

        {isRoundGame && (
          <>
            <label style={label} htmlFor="v-round">Round number</label>
            <input id="v-round" style={input} type="number" min={0} value={roundNumber} onChange={(e) => setRoundNumber(e.target.value)} />
          </>
        )}

        {game === "mines" && (
          <>
            <label style={label} htmlFor="v-mines">Number of mines (1–24)</label>
            <input id="v-mines" style={input} type="number" min={1} max={24} value={mines} onChange={(e) => setMines(Math.min(24, Math.max(1, parseInt(e.target.value, 10) || 4)))} />
          </>
        )}

        {game === "plinko" && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <label style={label} htmlFor="v-rows">Rows (8–16)</label>
              <input id="v-rows" style={input} type="number" min={8} max={16} value={plinkoRows} onChange={(e) => setPlinkoRows(Math.min(16, Math.max(8, parseInt(e.target.value, 10) || 12)))} />
            </div>
            <div>
              <label style={label} htmlFor="v-pmode">Mode / risk</label>
              <select id="v-pmode" style={input} value={plinkoMode} onChange={(e) => setPlinkoMode(e.target.value as PlinkoMode)}>
                <option value="regular">Regular</option>
                <option value="high">High</option>
                <option value="nightmare">Nightmare</option>
              </select>
            </div>
          </div>
        )}

        {game === "wheel" && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <label style={label} htmlFor="v-seg">Segments (10–50)</label>
              <input id="v-seg" style={input} type="number" min={10} max={50} value={wheelSegments} onChange={(e) => setWheelSegments(Math.min(50, Math.max(10, parseInt(e.target.value, 10) || 20)))} />
            </div>
            <div>
              <label style={label} htmlFor="v-wrisk">Risk</label>
              <select id="v-wrisk" style={input} value={wheelRisk} onChange={(e) => setWheelRisk(e.target.value as WheelRisk)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
          </div>
        )}

        {game === "tower" && (
          <>
            <label style={label} htmlFor="v-tdiff">Difficulty</label>
            <select id="v-tdiff" style={input} value={towerDifficulty} onChange={(e) => setTowerDifficulty(e.target.value as TowerDifficulty)}>
              {(Object.keys(TOWER_DIFFICULTIES) as TowerDifficulty[]).map((d) => (
                <option key={d} value={d}>{TOWER_DIFFICULTIES[d].label} — {TOWER_DIFFICULTIES[d].tiles} tiles, {TOWER_DIFFICULTIES[d].traps} trap{TOWER_DIFFICULTIES[d].traps > 1 ? "s" : ""} per floor</option>
              ))}
            </select>
          </>
        )}

        {(game === "coin_flip" || game === "hi_lo") && (
          <p style={{ color: "#57507A", fontSize: 13.5, lineHeight: 1.55, margin: "12px 0 0" }}>
            {game === "coin_flip" ? "Coin Flip is a series game — this shows the first 10 flips of the series for this nonce. Your bet's flips are the first ones, in order." : "Hi-Lo draws one card per step — this shows the first 10 cards for this nonce, in the order they were drawn (skips included)."}
          </p>
        )}

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 20 }}>
          <button type="button" onClick={runVerify} disabled={busy}
            style={{ background: "linear-gradient(90deg,#F97316,#F59E0B)", color: "#1C0A00", fontWeight: 900, padding: "13px 26px", borderRadius: 12, border: 0, cursor: "pointer", fontSize: 15.5 }}>
            {busy ? "Recomputing…" : "✅ Verify in my browser"}
          </button>
          <button type="button" onClick={loadExample}
            style={{ background: "#EDE9FE", color: "#5B21B6", fontWeight: 800, padding: "13px 20px", borderRadius: 12, border: "1px solid #C7D2FE", cursor: "pointer", fontSize: 14.5 }}>
            Try the worked example
          </button>
        </div>
        {expected && <p style={{ color: "#57507A", fontSize: 13.5, margin: "10px 0 0" }}>Worked example loaded — expected result: <b style={{ color: "#1E1B4B" }}>{expected}</b>. Press Verify to recompute it.</p>}
        {error && <p role="alert" style={{ color: "#B91C1C", fontWeight: 700, fontSize: 14, margin: "12px 0 0", lineHeight: 1.55 }}>{error}</p>}
      </div>

      {result && (
        <div style={card} aria-live="polite">
          <h2 style={{ margin: "0 0 6px", fontSize: 19 }}>3 · Result — recomputed in your browser</h2>
          <div style={{ fontSize: 30, fontWeight: 900, margin: "8px 0", color: "#7C3AED" }}>{result.headline}</div>

          <div style={{ background: "#F5F3FF", border: "1px solid #C7D2FE", borderRadius: 12, padding: "12px 14px", display: "grid", gap: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: "#57507A" }}>SHA-256 of the server seed you entered — this must match the hash shown before the bet:</div>
            <code style={mono}>{result.seedHash}</code>
            {result.digest && (
              <>
                <div style={{ fontSize: 13, fontWeight: 800, color: "#57507A", marginTop: 4 }}>HMAC digest the outcome came from:</div>
                <code style={mono}>{result.digest}</code>
              </>
            )}
          </div>

          {result.rows.length > 0 && (
            <div style={{ display: "grid", gap: 6, marginTop: 14 }}>
              {result.rows.map((r) => (
                <div key={r.label} style={{ display: "grid", gridTemplateColumns: "minmax(130px,220px) 1fr", gap: 10, fontSize: 14, borderBottom: "1px solid #EDE9FE", paddingBottom: 6 }}>
                  <span style={{ color: "#57507A", fontWeight: 700 }}>{r.label}</span>
                  <span style={{ fontWeight: 700, wordBreak: "break-all" }}>{r.value}</span>
                </div>
              ))}
            </div>
          )}

          {result.sequence && (
            <div style={{ display: "grid", gap: 6, marginTop: 14 }}>
              {result.sequence.map((s) => (
                <div key={s.label} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14, borderBottom: "1px solid #EDE9FE", paddingBottom: 6 }}>
                  <span style={{ color: "#57507A", fontWeight: 700 }}>{s.label}</span>
                  <span style={{ fontWeight: 800 }}>{s.value}</span>
                </div>
              ))}
            </div>
          )}

          {result.minePositions && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#57507A", marginBottom: 8 }}>THE BOARD — 💣 = mine (tiles numbered 0–24)</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(5,1fr)", gap: 6, maxWidth: 340 }}>
                {Array.from({ length: 25 }, (_, t) => {
                  const isMine = result.minePositions!.includes(t);
                  return (
                    <div key={t} style={{ textAlign: "center", borderRadius: 9, padding: "9px 0", fontWeight: 900, fontSize: 14,
                      background: isMine ? "#FECACA" : "#BBF7D0", color: isMine ? "#7F1D1D" : "#14532D", border: isMine ? "1px solid #F87171" : "1px solid #4ADE80" }}>
                      {isMine ? "💣" : t}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {result.kenoDraw && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
              {result.kenoDraw.map((n, i) => (
                <span key={i} style={{ width: 44, height: 44, borderRadius: "50%", background: "linear-gradient(135deg,#7C3AED,#F59E0B)", color: "#fff", fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>{n}</span>
              ))}
            </div>
          )}

          {result.towerBoard && (
            <div style={{ marginTop: 16, display: "grid", gap: 5 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#57507A" }}>THE TOWER — 💥 = trap tile ({spec.label}: {spec.tiles} tiles per floor)</div>
              {[...result.towerBoard].map((_, i) => 8 - i).map((f) => (
                <div key={f} style={{ display: "flex", gap: 5, alignItems: "center" }}>
                  <span style={{ width: 62, fontSize: 12, fontWeight: 800, color: "#57507A" }}>Floor {f + 1}</span>
                  {Array.from({ length: spec.tiles }, (_, t) => {
                    const isTrap = result.towerBoard![f].includes(t);
                    return (
                      <span key={t} style={{ flex: 1, textAlign: "center", borderRadius: 7, padding: "6px 0", fontSize: 13, fontWeight: 900,
                        background: isTrap ? "#FECACA" : "#BBF7D0", color: isTrap ? "#7F1D1D" : "#14532D" }}>
                        {isTrap ? "💥" : t}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          <p style={{ color: "#57507A", fontSize: 13.5, lineHeight: 1.6, margin: "16px 0 0" }}>
            If the hash above matches the one shown before your bet and the outcome matches your game, the result was
            fixed in advance and could not have been changed. That is what provably fair means: don&apos;t trust us, verify.
          </p>
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 22 }}>
        <a href="/account" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Back to the games</a>
        <a href="/faq" style={{ background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.5)", color: "#fff", fontWeight: 800, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Read the FAQ</a>
      </div>
    </PublicShell>
  );
}
