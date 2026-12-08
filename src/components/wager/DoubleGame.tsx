"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import AdSlot from "../AdSlot";

// Double screen (Part 33) — BC.Game layout, Blaze shared-rounds engine.
// DISPLAY ONLY: rounds, results, feed and payouts all come from the
// server (/api/wager/double-state, /api/wager/bet). The strip animation
// below only displays the result the server reveals once betting has
// closed (from started_at); it never decides an outcome.

const SEGMENTS = [1, 14, 2, 13, 3, 12, 4, 0, 11, 5, 10, 6, 9, 7, 8];
type Color = "red" | "black" | "diamond";
const colorOf = (v: number): Color => (v === 0 ? "diamond" : v <= 7 ? "red" : "black");
const TILE = 64;
const tileBg = (v: number) => (v === 0 ? "linear-gradient(180deg,#34d399,#059669)" : colorOf(v) === "red" ? "linear-gradient(180deg,#f87171,#dc2626)" : "linear-gradient(180deg,#57534e,#1c1917)");
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

type Round = { number: number; phase: string; bettingOpensAt: string; startedAt: string; rolledAt: string; serverSeedHash: string; resultIndex: number | null; resultValue: number | null };
type FeedItem = { name: string; stake: number; payout: number; state: string; color: string | null };
type Prev = { number: number; resultIndex: number; resultValue: number; color: Color; serverSeedHash: string };
type Bet = { id: string; stake: number; payout: number; state: string; params: { color?: string }; result: { resultValue?: number; multiplier?: number } | null; doubleRoundNumber: number | null; createdAt: string };
type StateResp = { round: Round; feed: FeedItem[]; totals: { red: number; black: number; diamond: number; count: number }; previous: Prev[]; myBet: Bet | null; balance: number; limits: Limits; serverNow: number };
type Limits = { minStake: number; maxStake: number; maxPayout: number };
type RoundRow = { number: number; resultIndex: number; resultValue: number; color: Color; serverSeedHash: string; revealedServerSeed: string; rolledAt: string };

/** Max win (Emmanuel, 7 Dec 2026): a settled payout is capped when it
 *  equals the wager-settings cap (limits.maxPayout, from admin_settings
 *  max_payout_points — never hardcoded here) AND the uncapped amount
 *  (stake × the colour's multiplier: red/black ×2, diamond ×14) would
 *  have been higher. A payout landing exactly on the cap without
 *  exceeding it is not capped. Display-only — the settle path already
 *  caps the payout; this keeps the shown result in agreement with it. */
function isMaxWin(stake: number, payout: number, multiplier: number | null | undefined, cap: number): boolean {
  return payout > 0 && payout >= cap && typeof multiplier === "number" && stake * multiplier > cap;
}
const colorMultiplier = (color: string | null | undefined): number => (color === "diamond" ? 14 : 2);

const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256HexStr(s: string): Promise<string> { return hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }
async function resultFromSeed(seed: string, roundNumber: number): Promise<{ index: number; value: number; u: number }> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(seed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`double:${roundNumber}`));
  const digest = hexOf(sig);
  const u = parseInt(digest.slice(0, 13), 16) / 2 ** 52;
  const index = Math.min(14, Math.floor(u * 15));
  return { index, value: SEGMENTS[index], u };
}

export function FairnessContent({ limits }: { limits?: Limits }) {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>Every round&apos;s result is decided <b style={{ color: "#fafaf9" }}>before betting opens</b> by that round&apos;s own server seed. The seed&apos;s SHA-256 hash is public from the moment the round is created; the seed itself is revealed after the roll, so anyone can check the result was never changed.</p>
      <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>
        <li>digest = HMAC-SHA256(server seed, &quot;double:&quot; + round number)</li>
        <li>u = first 13 hex digits of digest ÷ 2<sup>52</sup> (a number from 0 to 1)</li>
        <li>result index = floor(u × 15), mapped into the segment order 1, 14, 2, 13, 3, 12, 4, 💎, 11, 5, 10, 6, 9, 7, 8</li>
        <li>Red (1–7) and black (8–14) pay ×2; the diamond (💎) pays ×14. Each colour&apos;s expected return is 93.33% — a house edge of about 7%, stated openly.</li>
      </ol>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — Round 70 rolled the diamond 💎</b>
        <div>Server seed (revealed after the roll): <code>blaze-doc-example-server-seed</code></div>
        <div>Its SHA-256 — the hash that was public before the round: <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>HMAC-SHA256(seed, &quot;double:70&quot;) = <code>7b223856fa0db1a1bc16e055c7ad6a5e3d69a3ce14f8cf8e7a799f700b8f1510</code></div>
        <div>First 13 hex: <code>7b223856fa0db</code> → u ≈ 0.480991 → floor(0.480991 × 15) = index 7 → segment 7 is 💎 → a 100-pt diamond bet wins 1,400 pts.</div>
      </div>
      <p style={{ margin: 0 }}><b style={{ color: "#fafaf9" }}>Can Blaze manipulate a roll?</b> No. Changing the seed after its hash is published breaks the SHA-256 check, and the result follows from the seed by the public formula above. Don&apos;t trust us — verify.{limits ? <> Max profit on any bet is {limits.maxPayout.toLocaleString()} pts.</> : null}</p>
      <div style={{ textAlign: "center" }}>
        <a href="/verify" style={{ color: "#facc15", fontWeight: 800, textDecoration: "none" }}>Verify your bet →</a>
      </div>
    </div>
  );
}

export default function DoubleGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [st, setSt] = useState<StateResp | null>(null);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [stake, setStake] = useState("50");
  const [color, setColor] = useState<Color>("red");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"my" | "history" | "high">("my");
  const [myBets, setMyBets] = useState<Bet[]>([]);
  const [rounds, setRounds] = useState<RoundRow[]>([]);
  const [roundsShown, setRoundsShown] = useState(30);
  const [high, setHigh] = useState<Array<{ name: string; stake: number; payout: number; profit: number; roundNumber: number | null; color: string | null }>>([]);
  const [detail, setDetail] = useState<RoundRow | Prev | null>(null);
  const [detailBets, setDetailBets] = useState<Array<{ name: string; stake: number; payout: number; state: string; color: string | null }>>([]);
  const [verifySeed, setVerifySeed] = useState("");
  const [verifyRound, setVerifyRound] = useState("");
  const [verifyOut, setVerifyOut] = useState("");
  const [sheet, setSheet] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  const stripRef = useRef<HTMLDivElement>(null);
  const [stripX, setStripX] = useState(0);
  const [stripAnim, setStripAnim] = useState(false);
  const animRound = useRef<number>(-1);

  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* ignore */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* ignore */ } }, [hotkeysOn]);
  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 100); return () => clearInterval(id); }, []);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const loadState = useCallback(async () => {
    const { res, data } = await api("/api/wager/double-state");
    if (res.ok) {
      setSt(data as StateResp);
      setOffset((data as StateResp).serverNow - Date.now());
      onBalance((data as StateResp).balance);
    }
  }, [api, onBalance]);

  const loadTables = useCallback(async () => {
    const h = await api("/api/wager/history?game=double");
    if (h.res.ok) setMyBets((h.data.bets as Bet[]) ?? []);
    const r = await api(`/api/wager/double-rounds?limit=${roundsShown}`);
    if (r.res.ok) setRounds((r.data.rounds as RoundRow[]) ?? []);
    const b = await api("/api/wager/double-bets");
    if (b.res.ok) setHigh((b.data.highRollers as typeof high) ?? []);
  }, [api, roundsShown]);

  useEffect(() => { if (token) { void loadState(); void loadTables(); } }, [token, loadState, loadTables]);
  useEffect(() => { if (!token) return; const id = setInterval(() => { void loadState(); }, 1000); return () => clearInterval(id); }, [token, loadState]);
  useEffect(() => { if (!token) return; const id = setInterval(() => { void loadTables(); }, 8000); return () => clearInterval(id); }, [token, loadTables]);

  const serverNow = now + offset;
  const round = st?.round ?? null;
  const phase: "betting" | "spinning" | "rolled" | null = !round ? null
    : serverNow < Date.parse(round.startedAt) ? "betting"
    : serverNow < Date.parse(round.rolledAt) ? "spinning" : "rolled";
  const countdown = round ? Math.max(0, (Date.parse(round.startedAt) - serverNow) / 1000) : 0;

  // Strip animation: on a new spinning round with a revealed result,
  // scroll 5 full cycles and land the result tile under the pointer.
  useEffect(() => {
    if (!round || !stripRef.current) return;
    const w = stripRef.current.clientWidth;
    const centre = (pos: number) => w / 2 - TILE / 2 - pos * TILE;
    if (phase === "betting" || phase === null) {
      animRound.current = -1;
      setStripAnim(false);
      setStripX(centre(30));
    } else if ((phase === "spinning" || phase === "rolled") && round.resultIndex !== null && animRound.current !== round.number) {
      animRound.current = round.number;
      const target = 75 + round.resultIndex;
      const remaining = Math.max(300, Date.parse(round.rolledAt) - serverNow);
      setStripAnim(false);
      setStripX(centre(30));
      requestAnimationFrame(() => requestAnimationFrame(() => {
        setStripAnim(true);
        // duration is applied via the element's style below using remaining time
        setStripX(centre(target));
        stripRef.current?.style.setProperty("--spin-ms", `${remaining}ms`);
      }));
      if (phase === "rolled" || remaining < 600) { /* landed */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round?.number, phase, round?.resultIndex]);

  useEffect(() => { if (phase === "rolled" && st?.myBet?.state === "cashed_out") sfx.cashout(); }, [phase, st?.myBet?.state]);

  async function placeBet() {
    if (busy || phase !== "betting" || !st) return;
    const stakeN = Number(stake);
    if (!Number.isInteger(stakeN) || stakeN < st.limits.minStake || stakeN > st.limits.maxStake) { setError(`Stake must be a whole number between ${st.limits.minStake} and ${st.limits.maxStake} pts.`); return; }
    setError(""); setBusy(true);
    try {
      const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "double", stake: stakeN, idempotencyKey: newKey(), params: { color } }) });
      if (data.balance !== undefined) onBalance(data.balance as number);
      if (!res.ok) setError((data.error as string) || "Could not place bet");
      else { sfx.click(); void loadState(); }
    } catch { setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  // HotKeys (BC.Game): A half, S double, Space bet. Off by default.
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if (e.code === "KeyA") setStake((s) => String(Math.max(1, Math.floor(Number(s || "0") / 2))));
      else if (e.code === "KeyS") setStake((s) => String(Math.min(100, Math.floor(Number(s || "0") * 2))));
      else if (e.code === "Space") { e.preventDefault(); void placeBet(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeysOn, phase, stake, color, busy, st]);

  async function openDetail(r: RoundRow | Prev) {
    setDetail(r);
    setDetailBets([]);
    const { res, data } = await api(`/api/wager/double-bets?round=${r.number}`);
    if (res.ok) setDetailBets(data.bets as typeof detailBets);
  }

  async function runVerify(seed: string, rn: number) {
    if (!seed || !Number.isInteger(rn) || rn <= 0) { setVerifyOut("Enter a revealed server seed and a round number."); return; }
    const hash = await sha256HexStr(seed);
    const out = await resultFromSeed(seed, rn);
    const row = rounds.find((x) => x.number === rn);
    setVerifyOut(`SHA-256(seed) = ${hash}${row ? (hash === row.serverSeedHash ? " ✓ matches the hash published before the round" : " ✗ does NOT match that round's published hash") : ""} · u = ${out.u.toFixed(6)} · index ${out.index} · rolled ${out.value === 0 ? "💎 diamond" : out.value}${row ? (out.index === row.resultIndex ? " ✓ matches the recorded result" : " ✗ differs from the recorded result") : ""}`);
  }

  if (!token) {
    return (
      <div style={{ display: "grid", gap: 16, marginTop: 20 }}>
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          <p style={{ margin: "0 0 12px" }}>Sign in to play Double — rounds roll every ~11 seconds, whether anyone bets or not.</p>
          <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Go to sign in →</a>
        </div>
        <section style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20 }}>
          <h2 style={{ margin: "0 0 6px", fontSize: 19 }}>Is Double fair?</h2>
          <FairnessContent />
        </section>
      </div>
    );
  }

  const limits = st?.limits ?? { minStake: 10, maxStake: 100, maxPayout: 10000 };
  const mySession = myBets.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const stats = {
    wagered: mySession.reduce((a, b) => a + b.stake, 0),
    profit: mySession.reduce((a, b) => a + (b.state === "placed" ? 0 : b.payout - b.stake), 0),
    win: mySession.filter((b) => b.state === "cashed_out").length,
    lose: mySession.filter((b) => b.state === "busted").length,
  };
  const stripTiles: number[] = [];
  for (let c = 0; c < 7; c++) for (const v of SEGMENTS) stripTiles.push(v);
  const resultValue = round?.resultValue ?? null;
  const winPanel = (c: Color, title: string, bg: string) => (
    <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: 12, minHeight: 110 }}>
      <div style={{ fontWeight: 900, color: bg, fontSize: 14 }}>{title}</div>
      <div style={{ color: "#a8a29e", fontSize: 12.5, margin: "2px 0 8px" }}>Total Bets: {(st?.totals[c] ?? 0).toLocaleString()} pts</div>
      <div style={{ display: "grid", gap: 4 }}>
        {(st?.feed ?? []).filter((f) => f.color === c).map((f, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>{f.name}</span><b>{f.stake.toLocaleString()}</b></div>
        ))}
        {(st?.feed ?? []).filter((f) => f.color === c).length === 0 && <div style={{ color: "#78716c", fontSize: 13 }}>No bets yet</div>}
      </div>
    </div>
  );

  const btn = (active: boolean): React.CSSProperties => ({ padding: "8px 14px", borderRadius: 999, border: "1px solid #44403c", background: active ? "#fb923c" : "#292524", color: active ? "#1c1917" : "#fafaf9", fontWeight: 800, cursor: "pointer" });

  return (
    <div style={{ display: "grid", gap: 16, marginTop: 20 }}>
      <style>{`.dbl-strip{transition:transform var(--spin-ms,3900ms) cubic-bezier(.08,.82,.08,1)} .dbl-strip.noanim{transition:none}`}</style>

      {/* Stage */}
      <section style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, overflow: "hidden" }}>
        <div style={{ textAlign: "center", fontWeight: 900, fontSize: 20, minHeight: 28 }} aria-live="polite">
          {phase === "betting" && <>Rolling In {countdown.toFixed(1)}s</>}
          {phase === "spinning" && <>Rolling…</>}
          {phase === "rolled" && resultValue !== null && <>Rolled {resultValue === 0 ? "💎" : resultValue}!{st?.myBet && st.myBet.state === "cashed_out" && isMaxWin(st.myBet.stake, st.myBet.payout, st.myBet.result?.multiplier, limits.maxPayout) && <span style={{ color: "#facc15" }}> · Max win</span>}</>}
          {!phase && <>Loading rounds…</>}
        </div>
        <div style={{ color: "#a8a29e", textAlign: "center", fontSize: 12.5 }}>Round #{round?.number ?? "—"} · Hash <span style={{ wordBreak: "break-all" }}>{round?.serverSeedHash.slice(0, 16)}…</span> · <a href="/verify" style={{ color: "#facc15", fontWeight: 800, textDecoration: "none", whiteSpace: "nowrap" }}>Verify your bet →</a></div>

        <div ref={stripRef} style={{ position: "relative", overflow: "hidden", marginTop: 14, borderRadius: 12, background: "#0c0a09", height: 84 }}>
          <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 3, marginLeft: -1.5, background: "#facc15", zIndex: 2 }} aria-hidden="true" />
          <div className={stripAnim ? "dbl-strip" : "dbl-strip noanim"} style={{ display: "flex", transform: `translateX(${stripX}px)`, paddingTop: 10 }}>
            {stripTiles.map((v, i) => (
              <div key={i} style={{ width: TILE, flex: `0 0 ${TILE}px`, textAlign: "center" }}>
                <div style={{ width: 52, height: 52, margin: "0 auto", borderRadius: 12, background: tileBg(v), display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 19, color: "#fff", border: "1px solid rgba(255,255,255,.25)" }}>{v === 0 ? "💎" : v}</div>
                <div style={{ fontSize: 10.5, color: "#a8a29e", marginTop: 3 }}>{v === 0 ? "×14" : "×2"}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Previous rolls */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 14, alignItems: "center" }}>
          <span style={{ fontSize: 12.5, color: "#a8a29e", fontWeight: 700 }}>Previous Rolls</span>
          {(st?.previous ?? []).slice(0, 14).map((p) => (
            <button key={p.number} onClick={() => { const row = rounds.find((x) => x.number === p.number); void openDetail(row ?? p); }} aria-label={`Round ${p.number} rolled ${p.resultValue}`}
              style={{ width: 34, height: 34, borderRadius: 9, border: "1px solid rgba(255,255,255,.2)", background: tileBg(p.resultValue), color: "#fff", fontWeight: 900, cursor: "pointer" }}>{p.resultValue === 0 ? "💎" : p.resultValue}</button>
          ))}
        </div>

        {/* Bet panel — Manual ONLY (BC.Game has no Auto for Double) */}
        <div style={{ display: "grid", gap: 12, marginTop: 16 }}>
          <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 700, color: "#d6d3d1" }}>Amount (pts)
            <div style={{ display: "flex", gap: 8 }}>
              <input value={stake} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" aria-label="Stake in points"
                style={{ flex: 1, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, padding: "10px 12px", color: "#fafaf9", fontWeight: 800 }} />
              <button style={btn(false)} onClick={() => setStake((s) => String(Math.max(1, Math.floor(Number(s || "0") / 2))))}>½</button>
              <button style={btn(false)} onClick={() => setStake((s) => String(Math.min(100, Math.floor(Number(s || "0") * 2))))}>2×</button>
            </div>
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {[10, 50, 100].map((p) => <button key={p} style={btn(Number(stake) === p)} onClick={() => setStake(String(p))}>{p}</button>)}
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: "#d6d3d1" }}>Select Color</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button style={{ ...btn(color === "red"), flex: 1, background: color === "red" ? "#dc2626" : "#292524", color: "#fff" }} onClick={() => setColor("red")}>Red ×2</button>
              <button style={{ ...btn(color === "diamond"), flex: 1, background: color === "diamond" ? "#059669" : "#292524", color: "#fff" }} onClick={() => setColor("diamond")}>💎 Diamond ×14</button>
              <button style={{ ...btn(color === "black"), flex: 1, background: color === "black" ? "#fafaf9" : "#292524", color: color === "black" ? "#1c1917" : "#fff" }} onClick={() => setColor("black")}>Black ×2</button>
            </div>
          </div>
          {error && <div role="alert" style={{ color: "#fca5a5", fontSize: 13.5, fontWeight: 700 }}>{error}</div>}
          {st?.myBet && st.myBet.state === "placed" && <div style={{ color: "#facc15", fontSize: 13.5, fontWeight: 700 }}>Your bet: {st.myBet.stake} pts on {(st.myBet.params.color ?? "").toUpperCase()} — good luck!</div>}
          <button disabled={busy || phase !== "betting" || st?.myBet?.state === "placed"} onClick={() => void placeBet()}
            style={{ padding: "13px", borderRadius: 12, border: "none", background: phase === "betting" && st?.myBet?.state !== "placed" ? "#fb923c" : "#44403c", color: "#1c1917", fontWeight: 900, fontSize: 16, cursor: "pointer" }}>
            {phase === "betting" ? (st?.myBet?.state === "placed" ? "Bet placed — rolling soon" : "Bet") : phase === "spinning" ? "Rolling…" : "Rolled — next round soon"}
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button style={btn(false)} onClick={() => { setSheet(true); setTopic(null); }}>⚙️ Settings</button>
            <button style={btn(false)} onClick={() => setStatsOpen(true)}>📊 Live Stats</button>
          </div>
        </div>
      </section>

      {/* Win panels */}
      <section style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))" }}>
        {winPanel("red", "Win 2X — Red", "#f87171")}
        {winPanel("diamond", "Win 14X — Diamond 💎", "#34d399")}
        {winPanel("black", "Win 2X — Black", "#e7e5e4")}
      </section>

      {/* Mid ads: 3 units above the bets section (Emmanuel, 3 Dec 2026 —
          every game page carries 14 ads at all times: 2 top + 3 here +
          3 in the page shell's mid seam + 6 bottom; never inside the
          gameplay surface itself). */}
      <AdSlot placement="mid" count={3} />

      {/* Tabs */}
      <section style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18 }}>
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <button style={btn(tab === "my")} onClick={() => setTab("my")}>My bets</button>
          <button style={btn(tab === "history")} onClick={() => setTab("history")}>History</button>
          <button style={btn(tab === "high")} onClick={() => setTab("high")}>High Roller</button>
        </div>
        {tab === "my" && (
          <div>
            {/* My bets (Emmanuel, 1 Dec 2026): at most the last 20 Double
                bets, in a scroll box showing exactly 15 rows — fixed
                56px rows + 8px gaps = 952px, identical at phone and
                desktop. Full history lives in Profile (/profile/history). */}
            <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 10 }}>Your last 20 Double bets</div>
            <div style={{ display: "flex", alignItems: "center", padding: "0 14px", marginBottom: 6, color: "#a8a29e", fontSize: 12, fontWeight: 800 }} aria-hidden="true">
              <span style={{ flex: 1.2 }}>Game</span>
              <span style={{ flex: 1, textAlign: "center" }}>Multiplier</span>
              <span style={{ flex: 1, textAlign: "right" }}>Profit</span>
            </div>
            {myBets.length === 0 && <p style={{ color: "#a8a29e", margin: 0 }}>No Double bets yet.</p>}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 15 * 56 + 14 * 8, overflowY: "auto" }} role="list" aria-label="My last 20 Double bets">
              {myBets.slice(0, 20).map((b) => {
                const profit = b.payout - b.stake;
                const mult = b.state === "cashed_out" ? (b.result?.multiplier ?? (b.stake ? b.payout / b.stake : 0)) : 0;
                return (
                  <div key={b.id} role="listitem" style={{ flex: "0 0 56px", height: 56, boxSizing: "border-box", display: "flex", alignItems: "center", padding: "0 14px", background: "#0c0a09", border: "1px solid transparent", borderRadius: 14, color: "#fafaf9", width: "100%" }}>
                    <span style={{ flex: 1.2, display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                      <span aria-hidden="true" style={{ flexShrink: 0, width: 32, height: 32, borderRadius: 9, background: tileBg(b.params.color === "diamond" ? 0 : b.params.color === "black" ? 14 : 1), display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 15 }}>{b.params.color === "diamond" ? "💎" : "🎡"}</span>
                      <span style={{ fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Double #{b.doubleRoundNumber ?? "—"}</span>
                    </span>
                    <span style={{ flex: 1, textAlign: "center", fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                      {b.state === "placed" ? "…" : `${mult.toFixed(2)}×`}
                    </span>
                    <span style={{ flex: 1, textAlign: "right", fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: b.state === "cashed_out" ? "#22c55e" : "#d6d3d1" }}>
                      {b.state === "placed" ? "open" : b.state === "cashed_out" ? `+${profit.toLocaleString()} pts` : `−${b.stake.toLocaleString()} pts`}
                      {b.state === "cashed_out" && isMaxWin(b.stake, b.payout, b.result?.multiplier, limits.maxPayout) && <span style={{ color: "#facc15", fontWeight: 900 }}> · Max win</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {tab === "history" && (
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 2fr", fontSize: 12, color: "#a8a29e", fontWeight: 800 }}><span>Game ID</span><span>Result</span><span>Hash</span></div>
            {rounds.slice(0, roundsShown).map((r) => (
              <button key={r.number} onClick={() => void openDetail(r)} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 2fr", textAlign: "left", background: "none", border: "none", borderBottom: "1px solid #292524", padding: "6px 0", color: "#fafaf9", cursor: "pointer", fontSize: 13 }}>
                <span>#{r.number}</span><span>{r.resultValue === 0 ? "💎" : r.resultValue} ({r.color})</span><span style={{ wordBreak: "break-all", color: "#a8a29e" }}>{r.serverSeedHash.slice(0, 20)}…</span>
              </button>
            ))}
            {rounds.length >= roundsShown && <button style={btn(false)} onClick={() => setRoundsShown((n) => n + 30)}>Show More</button>}
            <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
              <b style={{ fontSize: 14 }}>Verify a round yourself</b>
              <input placeholder="Revealed server seed" value={verifySeed} onChange={(e) => setVerifySeed(e.target.value)} style={{ background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, padding: "9px 11px", color: "#fafaf9" }} />
              <input placeholder="Round number" value={verifyRound} onChange={(e) => setVerifyRound(e.target.value.replace(/[^0-9]/g, ""))} style={{ background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, padding: "9px 11px", color: "#fafaf9" }} />
              <button style={btn(false)} onClick={() => void runVerify(verifySeed.trim(), Number(verifyRound))}>Verify</button>
              {verifyOut && <div style={{ fontSize: 12.5, color: "#d6d3d1", wordBreak: "break-all" }}>{verifyOut}</div>}
            </div>
          </div>
        )}
        {tab === "high" && (
          <div style={{ display: "grid", gap: 6 }}>
            {high.length === 0 && <p style={{ color: "#a8a29e", margin: 0 }}>No big wins yet — be the first.</p>}
            {high.map((h, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5 }}><span>{h.name} · #{h.roundNumber} · {(h.color ?? "").toUpperCase()}</span><b style={{ color: "#4ade80" }}>+{h.payout.toLocaleString()} pts</b></div>
            ))}
          </div>
        )}
      </section>

      {/* Round detail modal */}
      {detail && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 }} onClick={() => setDetail(null)}>
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 16, padding: 20, maxWidth: 480, width: "100%", maxHeight: "85vh", overflow: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><b>Round #{detail.number}</b><button style={btn(false)} onClick={() => setDetail(null)}>✕</button></div>
            <p style={{ color: "#d6d3d1", fontSize: 13.5 }}>Rolled <b>{detail.resultValue === 0 ? "💎 diamond" : detail.resultValue}</b> ({detail.color}) · index {detail.resultIndex}</p>
            <p style={{ fontSize: 12.5, color: "#a8a29e", wordBreak: "break-all" }}>Hash: {detail.serverSeedHash}{"revealedServerSeed" in detail && detail.revealedServerSeed ? <><br />Seed: {detail.revealedServerSeed}</> : null}</p>
            {"revealedServerSeed" in detail && detail.revealedServerSeed && <button style={btn(false)} onClick={() => void runVerify(detail.revealedServerSeed, detail.number)}>Verify this round</button>}
            {verifyOut && <div style={{ fontSize: 12.5, marginTop: 8, wordBreak: "break-all" }}>{verifyOut}</div>}
            <div style={{ display: "grid", gap: 5, marginTop: 12 }}>
              <b style={{ fontSize: 14 }}>Bets on this round</b>
              {detailBets.length === 0 && <span style={{ color: "#a8a29e", fontSize: 13 }}>No settled bets (or the round has not rolled yet).</span>}
              {detailBets.map((b, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>{b.name} · {(b.color ?? "").toUpperCase()} · {b.stake}</span><b>{b.state === "cashed_out" ? `+${b.payout}` : "0"}{b.state === "cashed_out" && isMaxWin(b.stake, b.payout, colorMultiplier(b.color), limits.maxPayout) && <span style={{ color: "#facc15", fontWeight: 900 }}> · Max win</span>}</b></div>)}
            </div>
          </div>
        </div>
      )}

      {/* Live Stats */}
      {statsOpen && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 }} onClick={() => setStatsOpen(false)}>
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 16, padding: 20, maxWidth: 380, width: "100%" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><b>📊 Live Stats (this session)</b><button style={btn(false)} onClick={() => setStatsOpen(false)}>✕</button></div>
            <div style={{ display: "grid", gap: 6, marginTop: 12, fontSize: 14 }}>
              <div>Profit: <b style={{ color: stats.profit >= 0 ? "#4ade80" : "#f87171" }}>{stats.profit.toLocaleString()} pts</b></div>
              <div>Wagered: <b>{stats.wagered.toLocaleString()} pts</b></div>
              <div>WIN: <b>{stats.win}</b> · LOSE: <b>{stats.lose}</b></div>
            </div>
            <button style={{ ...btn(false), marginTop: 12 }} onClick={() => setStatsSince(Date.now())}>Reset stats</button>
          </div>
        </div>
      )}

      {/* Settings sheet */}
      {sheet && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "flex-end", justifyContent: "center", zIndex: 50 }} onClick={() => setSheet(false)}>
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: "16px 16px 0 0", padding: 20, maxWidth: 560, width: "100%", maxHeight: "85vh", overflow: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><b>⚙️ Settings</b><button style={btn(false)} onClick={() => setSheet(false)}>✕</button></div>
            <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
              <label style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>Sound effects <input type="checkbox" checked={sfxOn} onChange={(e) => setSfxOn(e.target.checked)} /></label>
              <label style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>HotKeys (A half · S double · Space bet) <input type="checkbox" checked={hotkeysOn} onChange={(e) => setHotkeysOn(e.target.checked)} /></label>
              <a href={`https://wa.me/?text=${encodeURIComponent("I'm playing Double on Blaze — red/black ×2, diamond ×14! https://blaze-tau.vercel.app/games/double")}`} target="_blank" rel="noreferrer" style={{ color: "#4ade80", fontWeight: 800 }}>Share on WhatsApp</a>
              {[
                ["What Game Is This?", "Double is a shared-rounds game: a strip of 15 tiles (1–14 plus the 💎) rolls every ~11 seconds. Bet during the 6-second window on red (1–7, ×2), black (8–14, ×2) or the diamond (💎, ×14). Rounds roll forever, whether anyone bets or not. Manual betting only — there is no Auto mode."],
                ["Max Profits", `The most any single bet can pay out is ${limits.maxPayout.toLocaleString()} pts. Stakes run from ${limits.minStake} to ${limits.maxStake.toLocaleString()} pts.`],
              ].map(([t, body]) => (
                <div key={t} style={{ borderTop: "1px solid #292524", paddingTop: 10 }}>
                  <button style={{ background: "none", border: "none", color: "#fafaf9", fontWeight: 800, cursor: "pointer", padding: 0 }} onClick={() => setTopic(topic === t ? null : t)}>{t} {topic === t ? "▲" : "▼"}</button>
                  {topic === t && <p style={{ color: "#d6d3d1", fontSize: 13.5, lineHeight: 1.6 }}>{body}</p>}
                </div>
              ))}
              <div style={{ borderTop: "1px solid #292524", paddingTop: 10 }}>
                <button style={{ background: "none", border: "none", color: "#fafaf9", fontWeight: 800, cursor: "pointer", padding: 0 }} onClick={() => setTopic(topic === "Fairness" ? null : "Fairness")}>Fairness {topic === "Fairness" ? "▲" : "▼"}</button>
                {topic === "Fairness" && <div style={{ marginTop: 8 }}><FairnessContent limits={limits} /></div>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
