"use client";
import { useEffect, useState } from "react";
import AdSlot from "@/components/AdSlot";
import DailyRewards from "@/components/DailyRewards";

type BlazeUser = { id: string; email: string; displayName: string | null; country: string | null; flagged?: boolean };
type Balances = {
  available: number; pending: number; total: number;
  availableUsdt: number; availableMb: number; pendingUsdt: number; pendingMb: number;
};
type Conversion = { points: number; usdt: number; mb: number };
type Tokens = { pending: number; converted: number };
type TokenRow = { kind: string; amount: number; status: string; availableAt: string | null; createdAt: string };
type ActivityItem = { id: string; category: "tokens" | "points" | "conversion"; label: string; amount: number; unit: "tokens" | "points"; valueText?: string; status: string; createdAt: string };

const KIND_LABEL: Record<string, { icon: string; label: string }> = {
  earn_game: { icon: "🎮", label: "Game earnings" },
  earn_ad: { icon: "📺", label: "Rewarded ad" },
  convert_usdt: { icon: "💵", label: "Converted to USDT" },
  convert_data: { icon: "📶", label: "Converted to data" },
  payout_naira: { icon: "🏦", label: "Paid out to bank" },
  tournament_prize: { icon: "🏆", label: "Tournament prize" },
  adjustment: { icon: "🛠️", label: "Adjustment" },
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
function fmtUsdt(n: number): string { return n.toFixed(4); }
function fmtMb(n: number): string { return parseFloat(n.toFixed(2)).toLocaleString(); }
function fmtRateNum(n: number): string { return parseFloat(n.toFixed(4)).toLocaleString(); }

const card: React.CSSProperties = {
  background: "linear-gradient(165deg,#155E75,#0F766E)", border: "1px solid rgba(255,255,255,.35)", borderRadius: 18, padding: "18px 16px",
};

export default function WalletPage() {
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [conversion, setConversion] = useState<Conversion>({ points: 1000, usdt: 0.5, mb: 1854 });
  const [tokens, setTokens] = useState<Tokens>({ pending: 0, converted: 0 });
  const [tokenHistory, setTokenHistory] = useState<TokenRow[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [feedLimit, setFeedLimit] = useState(30);
  const [histWindow, setHistWindow] = useState(30);
  const [loadingMore, setLoadingMore] = useState(false);
  const [typeFilter, setTypeFilter] = useState<"all" | "tokens" | "points" | "conversion" | "tournament">("all");
  const [period, setPeriod] = useState<"all" | "24h" | "7d" | "30d">("all");
  const [typeTouched, setTypeTouched] = useState(false);
  const [periodTouched, setPeriodTouched] = useState(false);
  const [state, setState] = useState<"loading" | "guest" | "ready" | "error">("loading");
  const [msg, setMsg] = useState("");

  const fetchWallet = async (limit: number) => {
    const token = localStorage.getItem("blaze_token") ?? "";
    const r = await fetch(`/api/wallet?activityLimit=${limit}`, { headers: { Authorization: `Bearer ${token}` } });
    const d = await r.json();
    if (!r.ok) {
      if (r.status === 401) {
        localStorage.removeItem("blaze_user");
        localStorage.removeItem("blaze_token");
        setUser(null); setState("guest");
        return null;
      }
      throw new Error(d.error ?? "Could not load wallet");
    }
    setBalances(d.balances as Balances);
    if (d.conversion) setConversion(d.conversion as Conversion);
    setTokens((d.tokens ?? { pending: 0, converted: 0 }) as Tokens);
    setTokenHistory((d.tokenHistory ?? []) as TokenRow[]);
    setActivity((d.activity ?? []) as ActivityItem[]);
    setActivityHasMore(Boolean(d.activityHasMore));
    return d;
  };

  useEffect(() => {
    const raw = localStorage.getItem("blaze_user");
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!raw || !token) { setState("guest"); return; }
    try { setUser(JSON.parse(raw) as BlazeUser); } catch { /* ignore */ }
    fetchWallet(30)
      .then((d) => { if (d) setState("ready"); })
      .catch(() => { setMsg("Could not load your wallet. Check your connection and refresh."); setState("error"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const available = balances?.available ?? 0;
  const pending = balances?.pending ?? 0;
  const rateLine = `${conversion.points.toLocaleString()} pts = ${fmtRateNum(conversion.usdt)} USDT = ${conversion.mb.toLocaleString()} MB`;
  const recentTokens = tokenHistory.slice(0, 15);
  const availPct = balances && balances.total > 0 ? Math.round((balances.available / balances.total) * 100) : 0;
  const gbInBlock = available % 552;
  const gbToNext = 552 - gbInBlock;
  const gbPct = Math.round((gbInBlock / 552) * 100);
  const hasGb = available >= 552;
  const periodMs = period === "24h" ? 86_400_000 : period === "7d" ? 7 * 86_400_000 : period === "30d" ? 30 * 86_400_000 : null;
  const filterActivity = (list: ActivityItem[]) => list.filter((a) => {
    if (typeFilter === "tournament" ? a.label !== "Tournament prize" : typeFilter !== "all" && a.category !== typeFilter) return false;
    if (periodMs !== null && Date.now() - new Date(a.createdAt).getTime() > periodMs) return false;
    return true;
  });
  const shownActivity = filterActivity(activity);
  const windowedActivity = shownActivity.slice(0, histWindow);
  const canShowMore = shownActivity.length > histWindow || activityHasMore;
  const showMore = async () => {
    const target = histWindow + 30;
    setHistWindow(target);
    if (shownActivity.length >= target || !activityHasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      let limit = feedLimit;
      let latest = activity;
      let more: boolean = activityHasMore;
      while (filterActivity(latest).length < target && more && limit < 600) {
        limit += 60;
        const d = await fetchWallet(limit);
        if (!d) break;
        latest = (d.activity ?? []) as ActivityItem[];
        more = Boolean(d.activityHasMore);
        setFeedLimit(limit);
      }
    } catch { /* keep the rows already on screen */ }
    setLoadingMore(false);
  };

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 110px}
        .wallet-grid{display:grid;grid-template-columns:1fr;gap:16px;margin-top:16px;grid-template-areas:"tokens" "ad1" "rewards" "history" "ad2" "how" "ad3" "rate"}
        .a-tokens{grid-area:tokens}.a-rewards{grid-area:rewards}.a-history{grid-area:history}.a-how{grid-area:how}.a-rate{grid-area:rate}.a-ad1{grid-area:ad1}.a-ad2{grid-area:ad2}.a-ad3{grid-area:ad3}
        .tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:16px}
        .skl{background:linear-gradient(100deg,rgba(255,255,255,.13) 40%,rgba(255,255,255,.27) 50%,rgba(255,255,255,.13) 60%);background-size:200% 100%;animation:sklmove 1.2s ease-in-out infinite;border:1px solid rgba(255,255,255,.25)}
        @keyframes sklmove{to{background-position:-200% 0}}
        :focus-visible{outline:3px solid #FBBF24;outline-offset:2px;border-radius:6px}
        .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
        body{background-color:#134E4A;background-image:linear-gradient(180deg,#0F766E 0%,#155E75 48%,#1E3A8A 100%);background-attachment:fixed}
        @media (min-width:900px){
          .shell{width:min(1140px,94vw);padding-top:36px}
          .wallet-grid{grid-template-columns:1fr 1fr;gap:20px;align-items:start;grid-template-areas:"tokens rewards" "ad1 ad1" "history history" "ad2 ad2" "how rate" "ad3 ad3"}
          .bottom-nav{left:50% !important;right:auto !important;transform:translateX(-50%);width:660px;border:1px solid rgba(255,255,255,.35);border-bottom:none;border-radius:20px 20px 0 0}
        }
      `}</style>

      {/* Top bar */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <div style={{ fontSize: 22, fontWeight: 800 }}>🔥 BLAZE</div>
        {state === "ready" && (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 7, background: "linear-gradient(90deg,#0D9488,#2563EB)", border: "1px solid rgba(255,255,255,.55)", borderRadius: 999, padding: "7px 13px" }}>
              <span style={{ fontWeight: 800, color: "#FDE68A" }}>{available.toLocaleString()} pts</span>
            </span>
            <div style={{ width: 38, height: 38, borderRadius: "50%", background: "linear-gradient(135deg,#f97316,#db2777)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, color: "#fff", border: "2px solid #f59e0b" }}>
              {(user?.displayName || user?.email || "B").slice(0, 1).toUpperCase()}
            </div>
          </div>
        )}
      </div>

      <h1 style={{ fontSize: 30, margin: "10px 0 4px" }}>👛 Wallet</h1>
      <p style={{ color: "#DBEAFE", marginTop: 0 }}>Your tokens and points — earned in games, ready to withdraw.</p>

      <AdSlot placement="top" />

      {state === "loading" && (
        <div aria-busy="true">
          <span className="sr-only">Loading your wallet…</span>
          <div className="skl" style={{ height: 158, borderRadius: 20 }} />
          <div className="skl" style={{ height: 118, borderRadius: 18, marginTop: 16 }} />
          <div className="wallet-grid" aria-hidden="true">
            <div className="skl a-tokens" style={{ height: 210, borderRadius: 18 }} />
            <div className="skl a-rewards" style={{ height: 190, borderRadius: 18 }} />
            <div className="skl a-history" style={{ height: 260, borderRadius: 18 }} />
            <div className="skl a-how" style={{ height: 170, borderRadius: 18 }} />
            <div className="skl a-rate" style={{ height: 120, borderRadius: 18 }} />
          </div>
        </div>
      )}

      {state === "error" && (
        <div style={{ ...card, textAlign: "center" }}>
          <p style={{ color: "#fca5a5", margin: "0 0 14px", fontWeight: 700 }}>{msg}</p>
          <button onClick={() => window.location.reload()} style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 10, border: "none", fontSize: 14, cursor: "pointer" }}>
            Try again
          </button>
        </div>
      )}

      {state === "guest" && (
        <div style={{ ...card, textAlign: "center", padding: "28px 20px" }}>
          <div style={{ fontSize: 40 }}>🔒</div>
          <h2 style={{ margin: "10px 0 6px", fontSize: 20 }}>Sign in to see your wallet</h2>
          <p style={{ color: "#E0F2FE", margin: "0 auto 16px", maxWidth: 340 }}>
            Your tokens and points live on your account. Sign in to watch tokens convert to points, check your balance, and withdraw.
          </p>
          <a href="/account" style={{ display: "inline-block", background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 10, textDecoration: "none" }}>
            Sign in / Create account
          </a>
        </div>
      )}

      {state === "ready" && balances && (
        <>
          {/* Profile header */}
          <div style={{ display: "flex", alignItems: "center", gap: 12, background: "linear-gradient(90deg,#0D9488,#2563EB)", border: "1px solid rgba(255,255,255,.35)", borderRadius: 16, padding: "12px 16px" }}>
            <div style={{ width: 46, height: 46, borderRadius: "50%", background: "linear-gradient(135deg,#f97316,#db2777)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 19, color: "#fff", border: "2px solid #f59e0b", flexShrink: 0 }}>
              {(user?.displayName || user?.email || "B").slice(0, 1).toUpperCase()}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 900, fontSize: 17, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user?.displayName || "Player"}</div>
              <div style={{ color: "#DBEAFE", fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {[user?.email, user?.country].filter(Boolean).join(" · ")}
              </div>
            </div>
            <span style={{ color: "#4ade80", fontSize: 12.5, fontWeight: 800, whiteSpace: "nowrap" }}>✓ Signed in{user?.flagged ? " · Flagged" : ""}</span>
          </div>

          {/* Balance hero */}
          <div style={{ marginTop: 16, borderRadius: 20, padding: "20px 18px", background: "linear-gradient(120deg,#EA580C 0%,#DB2777 100%)", boxShadow: "0 14px 30px rgba(120,20,60,.45)" }}>
            <div style={{ color: "#ffedd5", fontSize: 12, fontWeight: 800, letterSpacing: 1 }}>TOTAL POINTS</div>
            <div style={{ fontSize: 38, fontWeight: 900, lineHeight: 1.1 }}>{balances.total.toLocaleString()} <span style={{ fontSize: 18 }}>pts</span></div>
            <div style={{ display: "flex", gap: 12, marginTop: 14 }}>
              <div style={{ flex: 1, background: "rgba(255,255,255,.22)", borderRadius: 14, padding: "12px 14px" }}>
                <div style={{ color: "#bbf7d0", fontSize: 11.5, fontWeight: 800 }}>✓ AVAILABLE</div>
                <div style={{ fontSize: 22, fontWeight: 900 }}>{available.toLocaleString()} pts</div>
                <div style={{ color: "#e7e5e4", fontSize: 12.5 }}>≈ {fmtUsdt(balances.availableUsdt)} USDT · {fmtMb(balances.availableMb)} MB</div>
              </div>
              <div style={{ flex: 1, background: "rgba(255,255,255,.22)", borderRadius: 14, padding: "12px 14px" }}>
                <div style={{ color: "#fde68a", fontSize: 11.5, fontWeight: 800 }}>⏳ PENDING</div>
                <div style={{ fontSize: 22, fontWeight: 900 }}>{pending.toLocaleString()} pts</div>
                <div style={{ color: "#e7e5e4", fontSize: 12.5 }}>≈ {fmtUsdt(balances.pendingUsdt)} USDT · {fmtMb(balances.pendingMb)} MB</div>
              </div>
            </div>
            <div style={{ marginTop: 14 }}>
              <div style={{ display: "flex", height: 10, borderRadius: 999, overflow: "hidden", background: "rgba(255,255,255,.25)" }}>
                <div style={{ width: `${availPct}%`, background: "linear-gradient(90deg,#22C55E,#4ADE80)" }} />
                <div style={{ flex: 1, background: "linear-gradient(90deg,#F59E0B,#FBBF24)" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#ffedd5", fontSize: 12, marginTop: 6, fontWeight: 700 }}>
                <span>● {availPct}% available</span>
                <span>● {balances.total > 0 ? 100 - availPct : 0}% pending</span>
              </div>
            </div>
                        {hasGb && (
              <div style={{ fontWeight: 900, fontSize: 14.5, marginTop: 12 }}>
                🎉 You have 1 GB ready — <a href="/payouts" style={{ color: "#FDE68A" }}>tap Withdraw</a>
              </div>
            )}
            <div style={{ marginTop: 12 }}>
              <div style={{ height: 8, borderRadius: 999, overflow: "hidden", background: "rgba(255,255,255,.25)" }}>
                <div style={{ width: `${gbPct}%`, height: "100%", background: "linear-gradient(90deg,#FDE68A,#F59E0B)" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#ffedd5", fontSize: 12, marginTop: 6, fontWeight: 700 }}>
                <span>{gbToNext.toLocaleString()} pts to your next 1 GB</span>
                <span>{gbPct}%</span>
              </div>
            </div>
<p style={{ color: "#ffedd5", fontSize: 12.5, margin: "12px 0 0" }}>Points come from your tokens — they land here ready to withdraw. See Tokens below.</p>
            {balances.total === 0 && (
              <p style={{ color: "#FFEDD5", fontSize: 13, fontWeight: 700, margin: "8px 0 0" }}>
                No points yet — <a href="/games/stroop-rush" style={{ color: "#FDE68A" }}>play a game</a> to earn tokens; they land here as points, ready to withdraw.
              </p>
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <a href="/payouts" style={{ flex: 1, textAlign: "center", background: "#FAFAF9", color: "#9D174D", fontWeight: 900, padding: "12px 6px", borderRadius: 12, textDecoration: "none", fontSize: 13.5 }}>💸 Withdraw</a>
              <a href="/payouts" style={{ flex: 1, textAlign: "center", background: "rgba(255,255,255,.32)", color: "#fff", fontWeight: 900, padding: "12px 6px", borderRadius: 12, textDecoration: "none", fontSize: 13.5, border: "1px solid rgba(255,255,255,.55)" }}>🔄 Convert</a>
              <a href="/hub" style={{ flex: 1, textAlign: "center", background: "rgba(255,255,255,.16)", color: "#fff", fontWeight: 900, padding: "12px 6px", borderRadius: 12, textDecoration: "none", fontSize: 13.5, border: "1px solid rgba(255,255,255,.55)" }}>🎮 Play games</a>
            </div>
          </div>

          {/* Quick actions */}
          <div className="tiles">
            {[
              ["/payouts", "💸", "Convert"],
              ["#tokens", "🪙", "Tokens"],
              ["/tournament", "🏆", "Ranks"],
              ["/account", "🎮", "Lobby"],
            ].map(([href, icon, label]) => (
              <a key={label} href={href} style={{ background: "linear-gradient(165deg,#155E75,#1D4ED8)", border: "1px solid rgba(255,255,255,.35)", borderRadius: 14, padding: "12px 4px", textAlign: "center", color: "#fff", textDecoration: "none", fontSize: 12, fontWeight: 800 }}>
                <div style={{ fontSize: 22, marginBottom: 4 }}>{icon}</div>
                {label}
              </a>
            ))}
          </div>

          <AdSlot placement="mid" count={2} />

          <div className="wallet-grid">
            {/* Tokens */}
            <div id="tokens" className="a-tokens" style={{ ...card, border: "1px solid #FCD34D", background: "linear-gradient(160deg,#D97706,#B45309)" }}>
              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                <h2 style={{ fontSize: 17, margin: 0 }}>🪙 Tokens</h2>
                <span style={{ color: "#FEF3C7", fontSize: 12, fontWeight: 700 }}>EARNED IN GAMES & ADS</span>
              </div>
              <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                <div style={{ flex: 1, background: "rgba(255,255,255,.18)", borderRadius: 14, padding: "12px 14px" }}>
                  <div style={{ color: "#fde68a", fontSize: 11.5, fontWeight: 800 }}>⏳ PENDING</div>
                  <div style={{ fontSize: 22, fontWeight: 900 }}>{tokens.pending.toLocaleString()} <span style={{ fontSize: 13 }}>tokens</span></div>
                </div>
                <div style={{ flex: 1, background: "rgba(255,255,255,.18)", borderRadius: 14, padding: "12px 14px" }}>
                  <div style={{ color: "#4ade80", fontSize: 11.5, fontWeight: 800 }}>✓ CONVERTED</div>
                  <div style={{ fontSize: 22, fontWeight: 900 }}>{tokens.converted.toLocaleString()} <span style={{ fontSize: 13 }}>tokens</span></div>
                </div>
              </div>
              <p style={{ color: "#FFFBEB", fontSize: 13.5, margin: "12px 0 0" }}>
                Tokens convert to points automatically — and points are available to withdraw as soon as they land. No waiting period.
              </p>
              <p style={{ color: "#FFFBEB", fontSize: 12, margin: "6px 0 0" }}>
                Note: how many points your tokens convert into depends on the quality of your gameplay.
              </p>
              {recentTokens.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  {recentTokens.map((t, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderTop: "1px solid rgba(255,255,255,.3)", fontSize: 13.5 }}>
                      <span style={{ color: "#FEF3C7" }}>{(KIND_LABEL[t.kind]?.label ?? "Tokens")} · {fmtDate(t.createdAt)}</span>
                      {t.status === "pending" ? (
                        <span style={{ fontWeight: 800, color: "#fbbf24" }}>
                          +{t.amount.toLocaleString()} tokens
                        </span>
                      ) : t.status === "converted" ? (
                        <span style={{ fontWeight: 800, color: "#4ade80" }}>
                          {t.amount.toLocaleString()} tokens · ✓ converted
                        </span>
                      ) : (
                        <span style={{ fontWeight: 800, color: "#E7E5E4" }}>
                          {t.amount.toLocaleString()} tokens · {t.status}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {tokens.pending === 0 && tokens.converted === 0 && (
                <p style={{ color: "#FEF3C7", fontSize: 13, margin: "10px 0 0" }}>
                  No tokens yet. <a href="/games/stroop-rush" style={{ fontWeight: 800 }}>Play a game</a> to earn your first tokens.
                </p>
              )}
            </div>

            <div className="a-ad1">
              <AdSlot placement="mid" count={2} />
            </div>

            {/* Daily streaks & missions (Part 20) */}
            <div className="a-rewards">
              <DailyRewards />
            </div>

            {/* History — unified activity feed */}
            <div id="history" className="a-history" style={{ ...card, background: "linear-gradient(165deg,#3730A3,#312E81)", border: "1px solid rgba(255,255,255,.4)" }}>
              <h2 style={{ fontSize: 17, margin: "0 0 10px" }}>📜 History</h2>
              <div style={{ display: "flex", gap: 10, marginBottom: 6 }}>
                <label style={{ flex: 1 }}>
                  <span style={{ display: "block", fontSize: 10.5, fontWeight: 800, letterSpacing: .6, color: "#C7D2FE", marginBottom: 5, textTransform: "uppercase" }}>Type</span>
                  <select aria-label="Filter history by type" value={typeTouched ? typeFilter : ""} onChange={(e) => { setTypeFilter(e.target.value as typeof typeFilter); setTypeTouched(true); setHistWindow(30); }} style={{ width: "100%", padding: "11px 10px", borderRadius: 10, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.12)", color: "#fff", fontWeight: 700, fontSize: 13 }}>
                    <option value="" hidden></option>
                    <option value="all" style={{ color: "#1F2937" }}>All types</option>
                    <option value="tokens" style={{ color: "#1F2937" }}>Tokens</option>
                    <option value="points" style={{ color: "#1F2937" }}>Points</option>
                    <option value="conversion" style={{ color: "#1F2937" }}>Conversions</option>
                    <option value="tournament" style={{ color: "#1F2937" }}>Tournament</option>
                  </select>
                </label>
                <label style={{ flex: 1 }}>
                  <span style={{ display: "block", fontSize: 10.5, fontWeight: 800, letterSpacing: .6, color: "#C7D2FE", marginBottom: 5, textTransform: "uppercase" }}>Period</span>
                  <select aria-label="Filter history by period" value={periodTouched ? period : ""} onChange={(e) => { setPeriod(e.target.value as typeof period); setPeriodTouched(true); setHistWindow(30); }} style={{ width: "100%", padding: "11px 10px", borderRadius: 10, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.12)", color: "#fff", fontWeight: 700, fontSize: 13 }}>
                    <option value="" hidden></option>
                    <option value="all" style={{ color: "#1F2937" }}>All time</option>
                    <option value="24h" style={{ color: "#1F2937" }}>Past 24 hours</option>
                    <option value="7d" style={{ color: "#1F2937" }}>Past 7 days</option>
                    <option value="30d" style={{ color: "#1F2937" }}>Past 30 days</option>
                  </select>
                </label>
              </div>
              {activity.length === 0 && (
                <div style={{ color: "#C7D2FE", fontSize: 14, padding: "14px 0 8px" }}>
                  Nothing here yet — play a game to earn your first tokens. <a href="/games/stroop-rush" style={{ fontWeight: 800 }}>Play a game</a>
                </div>
              )}
              {activity.length > 0 && shownActivity.length === 0 && (
                <div style={{ color: "#C7D2FE", fontSize: 14, padding: "14px 0 8px" }}>
                  Nothing here yet — try a wider period.{" "}
                  <button onClick={() => { setTypeFilter("all"); setPeriod("all"); setTypeTouched(false); setPeriodTouched(false); setHistWindow(30); }} style={{ background: "none", border: "none", padding: 0, color: "#FDE68A", fontWeight: 800, fontSize: 14, cursor: "pointer", textDecoration: "underline" }}>
                    Clear filters
                  </button>
                </div>
              )}
              {windowedActivity.length > 0 && (
              <div style={{ maxHeight: 620, overflowY: "auto" }}>
              {windowedActivity.map((item, i) => {
                const cat = item.category === "tokens"
                  ? { icon: "🪙", bg: "linear-gradient(160deg,#D97706,#B45309)" }
                  : item.category === "points"
                    ? { icon: "🔥", bg: "linear-gradient(120deg,#EA580C,#DB2777)" }
                    : { icon: "💱", bg: "linear-gradient(165deg,#7C3AED,#4C1D95)" };
                const pillColor = ["available", "converted", "completed"].includes(item.status)
                  ? "#4ade80"
                  : ["pending", "processing"].includes(item.status)
                    ? "#fbbf24"
                    : ["rejected", "held"].includes(item.status)
                      ? "#fca5a5"
                      : "#C7D2FE";
                return (
                  <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 12, height: 62, boxSizing: "border-box", padding: "0 2px", borderBottom: i < windowedActivity.length - 1 ? "1px solid rgba(255,255,255,.25)" : "none" }}>
                    <span style={{ width: 40, height: 40, borderRadius: 12, background: cat.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, flexShrink: 0 }}>{cat.icon}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 700, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{item.label}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
                        <span style={{ color: "#C7D2FE", fontSize: 12.5 }}>{fmtDateTime(item.createdAt)}</span>
                        <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: 999, background: "rgba(255,255,255,.14)", fontSize: 10.5, fontWeight: 800, color: pillColor, textTransform: "uppercase", letterSpacing: .4 }}>
                          {item.status}
                        </span>
                      </span>
                    </span>
                    <span style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <span style={{ display: "block", fontWeight: 900, color: item.amount >= 0 ? "#4ade80" : "#fca5a5" }}>
                        {item.amount >= 0 ? "+" : "−"}{Math.abs(item.amount).toLocaleString()} {item.unit}
                      </span>
                      {item.valueText && (
                        <span style={{ display: "block", fontWeight: 800, color: "#FDE68A", fontSize: 12.5 }}>→ {item.valueText}</span>
                      )}
                    </span>
                  </div>
                );
              })}
              </div>
              )}
              {canShowMore && (
                <button onClick={showMore} disabled={loadingMore} style={{ width: "100%", marginTop: 12, padding: "11px 0", borderRadius: 12, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.12)", color: "#fff", fontWeight: 800, fontSize: 14, cursor: loadingMore ? "wait" : "pointer" }}>
                  {loadingMore ? "Loading…" : "Show more"}
                </button>
              )}
            </div>

            <div className="a-ad2">
              <AdSlot placement="mid" count={2} />
            </div>

            {/* How points work */}
            <div className="a-how" style={{ ...card, background: "linear-gradient(165deg,#6D28D9,#4C1D95)", border: "1px solid rgba(255,255,255,.4)" }}>
              <h2 style={{ fontSize: 17, margin: "0 0 12px" }}>How it works</h2>
              {[
                ["1️⃣", "Earn tokens", "Play games and finish rewarded ads — tokens land in your wallet straight away."],
                ["2️⃣", "Tokens convert", "Tokens convert to points automatically — and points are available to withdraw as soon as they land. No waiting period."],
                ["3️⃣", "Withdraw", "Withdraw Available points as mobile data, naira or USDT whenever you're ready."],
              ].map(([icon, title, text]) => (
                <div key={title} style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <span style={{ fontSize: 22 }}>{icon}</span>
                  <span>
                    <span style={{ display: "block", fontWeight: 800 }}>{title}</span>
                    <span style={{ color: "#EDE9FE", fontSize: 13.5 }}>{text}</span>
                  </span>
                </div>
              ))}
              <p style={{ color: "#DDD6FE", fontSize: 12.5, margin: "2px 0 0" }}>Each game has a maximum you can earn per play.</p>
            </div>

            <div className="a-ad3">
              <AdSlot placement="mid" count={2} />
            </div>

            {/* Conversion rate */}
            <div className="a-rate" style={{ ...card, background: "linear-gradient(165deg,#BE185D,#9D174D)", border: "1px solid rgba(255,255,255,.4)" }}>
              <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Conversion rate</h2>
              <div style={{ fontSize: 20, fontWeight: 900, color: "#FDE68A" }}>{rateLine}</div>
              <p style={{ color: "#E0F2FE", fontSize: 13, margin: "8px 0 0" }}>
                Values on this page use the current rate. Only Available points can be withdrawn.
              </p>
            </div>
          </div>
        </>
      )}

      {(state === "guest" || state === "error") && (
        <div style={{ ...card, marginTop: 16 }}>
          <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Conversion rate</h2>
          <div style={{ fontSize: 20, fontWeight: 900, color: "#FDE68A" }}>1,000 pts = 0.5 USDT = 1,854 MB</div>
          <p style={{ color: "#E0F2FE", fontSize: 13, margin: "8px 0 0" }}>
            Earn tokens in games — they convert to points automatically, and points are available to withdraw as soon as they land. No waiting period.
          </p>
        </div>
      )}

      <AdSlot placement="bottom" count={2} />

      {/* Bottom nav */}
      <nav className="bottom-nav" style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(23,37,84,.97)", borderTop: "1px solid rgba(255,255,255,.3)", display: "flex", justifyContent: "space-around", padding: "8px 4px 12px", zIndex: 50 }}>
        {[
          ["/", "🏠", "Home", false],
          ["/hub", "🎮", "Games", false],
          ["/wallet", "👛", "Wallet", true],
          ["/tournament", "🏆", "Ranks", false],
          ["/profile", "👤", "Profile", false],
        ].map(([href, icon, label, active]) => (
          <a key={label as string} href={href as string} style={{ textDecoration: "none", textAlign: "center", color: active ? "#FBBF24" : "#BFDBFE", fontSize: 11, fontWeight: 800, minWidth: 56, padding: "4px 0 2px" }}>
            <div style={{ fontSize: 21 }}>{icon}</div>{label}
          </a>
        ))}
      </nav>
    </main>
  );
}
