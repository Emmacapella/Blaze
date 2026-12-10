"use client";
import { useCallback, useEffect, useRef, useState } from "react";

// Part 10 — Admin Panel (native). INTERNAL ONLY.
// The page itself holds no admin data: every figure comes from /api/admin/*
// routes, which require a verified Bearer token whose user id is listed in
// admin_settings 'admins' (checked server-side by requireAdmin). Guests and
// non-admins get the access-denied screen and nothing else — there is no
// demo data in this page.

type Overview = {
  totalUsers: number;
  flaggedUsers: number;
  pointsOutstanding: { pending: number; available: number };
  tokensPending: number;
  pendingPayouts: { count: number; points: number; valueByMethod: Record<string, number> };
  revenue: { estimatedUsd: number; settledUsd: number };
  tokenSettlement: { mode: string; autoAfterHours: number; creditPercent: number };
  tournamentFund: {
    split: { playerPct: number; tournamentPct: number; marginPct: number };
    settledRevenueUsd: number; accruedUsd: number;
    prizesPaidPoints: number; prizesPaidUsd: number;
    balanceUsd: number; weekPoolUsd: number; weekPoolSource: string;
    weekStart: string; weekEnd: string;
  };
  bootstrapPool: { totalUsd: number; drawnUsd: number; outstandingUsd: number; remainingUsd: number; active: boolean; configured: boolean };
};
type Payout = {
  id: string; userId: string;
  user: { email: string; displayName: string | null; country: string | null; flagged: boolean } | null;
  method: string; amountPoints: number; amountValue: number;
  destination: Record<string, unknown>; status: string; createdAt: string;
  reference?: string | null; tournament?: boolean;
  winnerUsdt?: { network: string | null; address: string } | null;
};
type SupportMsg = { id: string; name: string; email: string; message: string; createdAt: string };
type UserRow = { id: string; email: string; displayName: string | null; country: string | null; flagged: boolean; flagReason: string | null; isTest: boolean; createdAt: string };
type UserDetail = {
  user: UserRow;
  points: { pending: number; available: number };
  tokens: { pending: number; converted: number; earned: number; rejected: number };
  revenue: { settledUsd: number; approvableTokens: number; creditablePoints: number; creditedPoints: number; remainingCreditPoints: number };
  devices: { fingerprint: string; userAgent: string | null; firstSeenAt: string; lastSeenAt: string }[];
  recentLedger: { id: string; kind: string; amount: number; status: string; sourceRef: string | null; createdAt: string }[];
  payoutHistory: { id: string; method: string; amountPoints: number; amountValue: number; status: string; createdAt: string }[];
};

const card: React.CSSProperties = { background: "#ffffff", borderRadius: 16, padding: 18, boxShadow: "0 4px 18px rgba(124,45,18,.10)", border: "1px solid #FED7AA" };
const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: "#9A3412", textTransform: "uppercase", letterSpacing: .4 };
const bigNum: React.CSSProperties = { fontSize: 26, fontWeight: 900, color: "#1C0A00", marginTop: 4 };
const input: React.CSSProperties = { padding: "10px 12px", borderRadius: 10, border: "1px solid #FDBA74", background: "#FFF7ED", color: "#1C0A00", fontSize: 14, width: "100%" };
const btn: React.CSSProperties = { padding: "10px 16px", borderRadius: 10, border: "none", cursor: "pointer", background: "linear-gradient(90deg,#F97316,#F59E0B)", color: "#1C0A00", fontSize: 14, fontWeight: 800 };
const btnGhost: React.CSSProperties = { ...btn, background: "#FFEDD5", border: "1px solid #FDBA74" };
const btnDanger: React.CSSProperties = { ...btn, background: "linear-gradient(90deg,#DC2626,#F97316)", color: "#FFF7ED" };
const tabBtn = (active: boolean): React.CSSProperties => ({
  padding: "10px 18px", borderRadius: 999, cursor: "pointer", fontWeight: 800, fontSize: 14,
  border: "1px solid #FDBA74", background: active ? "linear-gradient(90deg,#F97316,#F59E0B)" : "#ffffff", color: "#1C0A00",
});

function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }

export default function AdminPage() {
  const [checking, setChecking] = useState(true);
  const [denied, setDenied] = useState("");
  const [tab, setTab] = useState<"overview" | "payouts" | "users" | "support" | "settings">("overview");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [support, setSupport] = useState<SupportMsg[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [bundlesText, setBundlesText] = useState("");
  const [msg, setMsg] = useState("");
  const [invScope, setInvScope] = useState<"points" | "tokens" | "all">("all");
  const [invReason, setInvReason] = useState("");
  const tokenRef = useRef("");

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const r = await fetch(path, {
      ...init, cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenRef.current}`, ...(init?.headers ?? {}) },
    });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, d };
  }, []);

  const loadOverview = useCallback(async () => {
    const { ok, d } = await api("/api/admin/overview");
    if (ok) setOverview(d as Overview);
  }, [api]);
  const loadPayouts = useCallback(async () => {
    const { ok, d } = await api("/api/admin/payouts");
    if (ok) setPayouts((d as { payouts: Payout[] }).payouts);
  }, [api]);
  const loadSupport = useCallback(async () => {
    const { ok, d } = await api("/api/admin/support");
    if (ok) setSupport((d as { messages: SupportMsg[] }).messages);
  }, [api]);
  const loadUsers = useCallback(async (q: string) => {
    const { ok, d } = await api(`/api/admin/users${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    if (ok) setUsers((d as { users: UserRow[] }).users);
  }, [api]);
  const loadSettings = useCallback(async () => {
    const { ok, d } = await api("/api/admin/settings");
    if (ok) {
      const s = (d as { settings: Record<string, unknown> }).settings;
      setSettings(s);
      setBundlesText(JSON.stringify(s.data_bundles ?? [], null, 2));
    }
  }, [api]);
  const loadDetail = useCallback(async (id: string) => {
    const { ok, d } = await api(`/api/admin/users/${id}`);
    if (ok) setDetail(d as UserDetail);
  }, [api]);

  useEffect(() => {
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!token) { setDenied("You are not signed in. Sign in with an admin account first."); setChecking(false); return; }
    tokenRef.current = token;
    // Checking state (Part 2 pattern): stay on the branded loading screen
    // until the server decides — never flash the dashboard or the denied
    // screen while the admin check is unresolved.
    api("/api/admin/overview").then(({ ok, status, d }) => {
      if (ok) { setOverview(d as Overview); loadPayouts(); loadUsers(""); loadSettings(); loadSupport(); }
      else if (status === 401) setDenied("Your session has expired. Sign in again with an admin account.");
      else setDenied("This account does not have admin access.");
      setChecking(false);
    }).catch(() => { setDenied("Couldn't verify admin access — check your connection and refresh."); setChecking(false); });
  }, [api, loadPayouts, loadUsers, loadSettings, loadSupport]);

  async function decide(id: string, decision: "approve" | "reject" | "funded") {
    if (decision === "reject" && !window.confirm("Reject this payout? The points will be refunded to the user's Available balance.")) return;
    if (decision === "approve") {
      const row = payouts.find((x) => x.id === id);
      const text = row?.method === "data"
        ? "Approve this DATA payout? If the RidamSub API is connected, approving does NOT send yet — it records the exact plan cost as awaiting funding. You then transfer that amount to the RidamSub virtual account and tap Funded to send. If RidamSub is not connected, only approve after you have sent it manually."
        : "Approve this payout as completed? Only approve after you have actually sent it.";
      if (!window.confirm(text)) return;
    }
    if (decision === "funded") {
      const row = payouts.find((x) => x.id === id);
      const amount = typeof row?.destination?.funding_amount_ngn === "number" ? row.destination.funding_amount_ngn : null;
      if (!window.confirm(`Send this data now? Only tap Funded after you have transferred ${amount != null ? `₦${amount.toLocaleString()}` : "the exact amount shown"} to the RidamSub virtual account.`)) return;
    }
    const { ok, d } = await api(`/api/admin/payouts/${id}/decision`, { method: "POST", body: JSON.stringify({ decision }) });
    setMsg(ok ? (decision === "reject"
      ? `Payout rejected — ${d.refundedPoints ?? ""} points refunded.`
      : d.funding?.status === "awaiting_funding"
        ? `Approved — awaiting funding. Transfer ₦${Number(d.funding.amountNgn).toLocaleString()} to the RidamSub virtual account, then tap Funded on this payout.`
        : d.vend?.status === "vended"
          ? `Data sent via RidamSub (ref ${d.vend.ref}${d.vend.transactionId ? `, txn ${d.vend.transactionId}` : ""}). Payout completed.`
          : "Payout approved (completed).") : (d.error ?? "Action failed."));
    if (ok) { loadPayouts(); loadOverview(); }
  }

  async function flagUser(id: string, flagged: boolean) {
    const { ok, d } = await api(`/api/admin/users/${id}/flag`, { method: "POST", body: JSON.stringify({ flagged }) });
    setMsg(ok ? (flagged ? "Account flagged." : "Account unflagged.") : (d.error ?? "Action failed."));
    if (ok) { loadUsers(search); if (detail?.user.id === id) loadDetail(id); loadOverview(); }
  }

  async function testUser(id: string, isTest: boolean) {
    const { ok, d } = await api(`/api/admin/users/${id}/test`, { method: "POST", body: JSON.stringify({ isTest }) });
    setMsg(ok ? (isTest ? "Marked as test account — hidden from public surfaces." : "Test mark removed — account is public again.") : (d.error ?? "Action failed."));
    if (ok) { loadUsers(search); if (detail?.user.id === id) loadDetail(id); }
  }

  async function invalidate(id: string) {
    if (invReason.trim().length < 3) { setMsg("Enter a reason for the invalidation — it goes into the ledger audit trail."); return; }
    if (!window.confirm(`Invalidate this user's ${invScope}? This reverses balances with adjustment entries and flags the account. It cannot be undone silently — the audit trail stays in the ledger.`)) return;
    const { ok, d } = await api(`/api/admin/users/${id}/invalidate`, { method: "POST", body: JSON.stringify({ scope: invScope, reason: invReason.trim() }) });
    setMsg(ok ? `Invalidated: ${d.pointsReversed} points reversed, ${d.tokensRejectedAmount} tokens rejected (${d.tokensRejectedCount} rows). Account flagged.` : (d.error ?? "Action failed."));
    if (ok) { loadDetail(id); loadUsers(search); loadOverview(); }
  }

  function setSetting(key: string, value: unknown) { setSettings((s) => ({ ...(s ?? {}), [key]: value })); }
  function convField(field: string, value: number) {
    const c = (settings?.conversion ?? { points: 1000, usdt: 0.5, mb: 3072 }) as Record<string, number>;
    setSetting("conversion", { ...c, [field]: value });
  }
  function settlementField(field: string, value: unknown) {
    const t = (settings?.token_settlement ?? { mode: "timed_auto", auto_after_hours: 3, credit_percent: 20 }) as Record<string, unknown>;
    setSetting("token_settlement", { ...t, [field]: value });
  }
  function fundField(field: string, value: number) {
    const f = (settings?.tournament_fund ?? { player_pct: 45, tournament_pct: 10, margin_pct: 45 }) as Record<string, number>;
    setSetting("tournament_fund", { ...f, [field]: value });
  }
  function bootstrapField(field: string, value: unknown) {
    const b = (settings?.bootstrap_pool ?? { total_usd: 50, active: true }) as Record<string, unknown>;
    setSetting("bootstrap_pool", { ...b, [field]: value });
  }
  function fundingField(field: string, value: string) {
    const f = (settings?.ridamsub_funding ?? { bank: "", account_number: "", account_name: "" }) as Record<string, unknown>;
    setSetting("ridamsub_funding", { ...f, [field]: value });
  }

  async function saveSettings() {
    let bundles: unknown;
    try { bundles = JSON.parse(bundlesText); } catch { setMsg("Data bundles JSON is not valid — fix it before saving."); return; }
    const payload = { ...(settings ?? {}), data_bundles: bundles };
    const { ok, d } = await api("/api/admin/settings", { method: "POST", body: JSON.stringify({ settings: payload }) });
    setMsg(ok ? `Settings saved: ${(d.saved ?? []).join(", ")}` : (d.error ?? "Save failed."));
    if (ok) { loadSettings(); loadOverview(); }
  }

  if (checking) {
    return (
      <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18, background: "linear-gradient(180deg,#7C2D12 0%,#C2410C 55%,#F59E0B 130%)", color: "#FFF7ED" }}>
        <style>{`@keyframes blaze-spin{to{transform:rotate(360deg)}}`}</style>
        <div style={{ fontSize: 30, fontWeight: 800 }}>🔥 BLAZE ADMIN</div>
        <div style={{ width: 44, height: 44, borderRadius: "50%", border: "4px solid rgba(255,255,255,.25)", borderTopColor: "#FDE68A", animation: "blaze-spin 0.8s linear infinite" }} />
        <div style={{ fontSize: 14, fontWeight: 600 }}>Checking admin access…</div>
      </main>
    );
  }

  if (denied) {
    return (
      <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(180deg,#FFF3E0,#FFE4E6)", padding: 20 }}>
        <div style={{ ...card, maxWidth: 440, textAlign: "center" }}>
          <div style={{ fontSize: 34 }}>🔒</div>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: "#1C0A00", margin: "10px 0 6px" }}>Admin access denied</h1>
          <p style={{ color: "#7C2D12", fontSize: 14, lineHeight: 1.5 }}>{denied}</p>
          <p style={{ color: "#9A3412", fontSize: 13, lineHeight: 1.5 }}>This area is for Blaze administrators only. No admin data is shown without a verified admin sign-in.</p>
          <a href="/account" style={{ ...btn, display: "inline-block", textDecoration: "none", marginTop: 8 }}>Go to sign in</a>
        </div>
      </main>
    );
  }

  const conv = (settings?.conversion ?? { points: 1000, usdt: 0.5, mb: 3072 }) as { points: number; usdt: number; mb: number };
  const settlement = (settings?.token_settlement ?? { mode: "timed_auto", auto_after_hours: 3, credit_percent: 20 }) as { mode: string; auto_after_hours: number; credit_percent: number };
  const num = (key: string, fallback: number) => (typeof settings?.[key] === "number" ? (settings[key] as number) : fallback);
  const fundingAccount = (settings?.ridamsub_funding ?? null) as { bank?: string; account_number?: string; account_name?: string } | null;

  return (
    <main style={{ minHeight: "100vh", background: "linear-gradient(180deg,#FFF3E0,#FFE4E6)", padding: "22px 0 60px", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ width: "min(1120px,96vw)", margin: "0 auto" }}>
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, marginBottom: 16 }}>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#1C0A00" }}>🔥 BLAZE <span style={{ color: "#EA580C" }}>ADMIN</span></div>
          <div style={{ fontSize: 12, fontWeight: 700, color: "#9A3412", background: "#FFEDD5", border: "1px solid #FDBA74", padding: "4px 10px", borderRadius: 999 }}>INTERNAL — server-verified admins only</div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(["overview", "payouts", "users", "support", "settings"] as const).map((t) => (
              <button key={t} style={tabBtn(tab === t)} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}{t === "payouts" && payouts.length ? ` (${payouts.length})` : ""}{t === "support" && support.length ? ` (${support.length})` : ""}</button>
            ))}
          </div>
        </header>

        {msg && <div style={{ ...card, padding: "12px 16px", marginBottom: 14, fontSize: 14, fontWeight: 600, color: "#7C2D12" }}>{msg}</div>}

        {tab === "overview" && overview && (
          <section>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12 }}>
              <div style={card}><div style={label}>Total users</div><div style={bigNum}>{overview.totalUsers.toLocaleString()}</div><div style={{ fontSize: 13, color: "#9A3412" }}>{overview.flaggedUsers} flagged</div></div>
              <div style={card}><div style={label}>Points outstanding — Available</div><div style={bigNum}>{overview.pointsOutstanding.available.toLocaleString()}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Pending: {overview.pointsOutstanding.pending.toLocaleString()}</div></div>
              <div style={card}><div style={label}>Tokens pending</div><div style={bigNum}>{overview.tokensPending.toLocaleString()}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Settlement mode: {overview.tokenSettlement.mode} ({overview.tokenSettlement.autoAfterHours}h, {overview.tokenSettlement.creditPercent}% credit)</div></div>
              <div style={card}><div style={label}>Payouts pending</div><div style={bigNum}>{overview.pendingPayouts.count}</div><div style={{ fontSize: 13, color: "#9A3412" }}>{overview.pendingPayouts.points.toLocaleString()} points{Object.entries(overview.pendingPayouts.valueByMethod).map(([m, v]) => ` · ${m}: ${v}`).join("")}</div></div>
              <div style={card}><div style={label}>Settled ad revenue</div><div style={bigNum}>${overview.revenue.settledUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Estimated: ${overview.revenue.estimatedUsd.toFixed(2)}</div></div>
            </div>
            <div style={{ ...card, marginTop: 12, fontSize: 14, color: "#7C2D12", lineHeight: 1.6 }}>
              Conversion anchor in force: <b>{conv.points} points = {conv.usdt} USDT = {conv.mb} MB</b>. Users are credited 45% of settled revenue in value at token conversion (internal only — never shown publicly). There is no weekly earning cap; safeguards are the pending hold, settled-revenue conversion and the circuit-breaker.
            </div>
            <div style={{ ...card, marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                <div style={label}>🏆 Tournament fund</div>
                <div style={{ fontSize: 12, color: "#9A3412" }}>Settled revenue split: {overview.tournamentFund.split.playerPct}% players · {overview.tournamentFund.split.tournamentPct}% tournament · {overview.tournamentFund.split.marginPct}% margin (edit in Settings)</div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 12, marginTop: 10 }}>
                <div><div style={label}>Fund balance</div><div style={bigNum}>${overview.tournamentFund.balanceUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Accrued ${overview.tournamentFund.accruedUsd.toFixed(2)} of ${overview.tournamentFund.settledRevenueUsd.toFixed(2)} settled</div></div>
                <div><div style={label}>This week's pool</div><div style={bigNum}>${overview.tournamentFund.weekPoolUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>{overview.tournamentFund.weekPoolSource === "setting" ? "Fixed by the tournament_pool_usdt setting" : "Drawn from the accrued fund balance"} · {fmtDate(overview.tournamentFund.weekStart)} → {fmtDate(overview.tournamentFund.weekEnd)}</div></div>
                <div><div style={label}>Prizes paid out</div><div style={bigNum}>${overview.tournamentFund.prizesPaidUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>{overview.tournamentFund.prizesPaidPoints.toLocaleString()} points credited as tournament prizes</div></div>
              </div>
              <div style={{ fontSize: 13, color: "#7C2D12", marginTop: 8 }}>The fund only grows from revenue that has actually settled. Winner USDT prizes are credited as points and paid through the normal payout queue below — no separate rails.</div>
            </div>
            <div style={{ ...card, marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                <div style={label}>🚀 Bootstrap pool</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: overview.bootstrapPool.active ? "#15803D" : "#B91C1C" }}>{overview.bootstrapPool.active ? "● ACTIVE" : "● PAUSED"}{overview.bootstrapPool.configured ? "" : " (defaults — not yet saved in settings)"}</div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 12, marginTop: 10 }}>
                <div><div style={label}>Pool total</div><div style={bigNum}>${overview.bootstrapPool.totalUsd.toFixed(2)}</div></div>
                <div><div style={label}>Outstanding advances</div><div style={bigNum}>${overview.bootstrapPool.outstandingUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Drawn ${overview.bootstrapPool.drawnUsd.toFixed(2)} all-time, repaid per user as their recorded revenue lands</div></div>
                <div><div style={label}>Remaining</div><div style={bigNum}>${overview.bootstrapPool.remainingUsd.toFixed(2)}</div><div style={{ fontSize: 13, color: "#9A3412" }}>Pool total minus outstanding advances</div></div>
              </div>
              <div style={{ fontSize: 13, color: "#7C2D12", marginTop: 8 }}>A revolving float: it advances players revenue they've generated before it's recorded, and recorded revenue repays the advance first. Kept strictly separate from ad-revenue accounting — the 45/10/45 split and the tournament fund never touch it. Top up or pause it in Settings.</div>
            </div>
          </section>
        )}

        {tab === "payouts" && (
          <section style={{ display: "grid", gap: 12 }}>
            {payouts.length === 0 && <div style={card}>No pending payouts. 🎉</div>}
            {payouts.map((p) => (
              <div key={p.id} style={{ ...card, display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
                <div style={{ minWidth: 210 }}>
                  <div style={{ fontWeight: 800, color: "#1C0A00" }}>{p.user?.displayName ?? p.user?.email ?? p.userId}</div>
                  <div style={{ fontSize: 13, color: "#9A3412" }}>{p.user?.email} · {p.user?.country ?? ""}{p.user?.flagged ? " · ⚠️ FLAGGED" : ""}</div>
                  <div style={{ fontSize: 12, color: "#9A3412" }}>{fmtDate(p.createdAt)}</div>
                </div>
                <div style={{ minWidth: 150 }}>
                  <div style={label}>{p.method}</div>
                  <div style={{ fontWeight: 900, fontSize: 18 }}>{p.amountPoints.toLocaleString()} pts → {p.amountValue}</div>
                  {p.tournament && <div style={{ display: "inline-block", fontSize: 12, fontWeight: 800, color: "#7C2D12", background: "#FEF3C7", border: "1px solid #F59E0B", padding: "2px 8px", borderRadius: 999, marginTop: 4 }}>🏆 Tournament prize</div>}
                  {p.reference && <div style={{ fontSize: 12, color: "#9A3412", marginTop: 2 }}>ref: {p.reference}</div>}
                </div>
                <div style={{ flex: 1, minWidth: 220, fontSize: 13, color: "#7C2D12", wordBreak: "break-word" }}>
                  {Object.entries(p.destination).map(([k, v]) => <div key={k}><b>{k}:</b> {String(v)}</div>)}
                  {p.tournament && (p.winnerUsdt ? (
                    <div style={{ marginTop: 6, padding: "6px 8px", background: "#FFFBEB", border: "1px solid #F59E0B", borderRadius: 8 }}>
                      <b>Pay to (winner&apos;s USDT address{p.winnerUsdt.network ? ` · ${p.winnerUsdt.network}` : ""}):</b>
                      <div style={{ fontFamily: "monospace", fontSize: 13, color: "#1C0A00", marginTop: 2 }}>{p.winnerUsdt.address}</div>
                      <div style={{ fontSize: 12, color: "#9A3412" }}>From the winner&apos;s own most recent USDT payout request — check it matches before sending.</div>
                    </div>
                  ) : (
                    <div style={{ marginTop: 6, padding: "6px 8px", background: "#FEF2F2", border: "1px solid #FCA5A5", borderRadius: 8, color: "#991B1B" }}>
                      ⚠️ <b>No USDT address on file for this winner</b> — they have never submitted a USDT payout request. Get an address from them before paying this prize.
                    </div>
                  ))}
                  {p.destination?.funding_status === "awaiting_funding" && (
                    <div style={{ marginTop: 6, padding: "8px 10px", background: "#FFFBEB", border: "1px solid #F59E0B", borderRadius: 8 }}>
                      <b>⏳ Awaiting funding — transfer ₦{Number(p.destination.funding_amount_ngn ?? 0).toLocaleString()}</b>
                      {fundingAccount?.bank || fundingAccount?.account_number ? (
                        <div style={{ marginTop: 2 }}>to {fundingAccount.bank} · <span style={{ fontFamily: "monospace" }}>{fundingAccount.account_number}</span>{fundingAccount.account_name ? ` · ${fundingAccount.account_name}` : ""}, then tap Funded.</div>
                      ) : (
                        <div style={{ marginTop: 2 }}>RidamSub virtual account not set yet — add the bank and account number in Settings, transfer the exact amount, then tap Funded.</div>
                      )}
                      {typeof p.destination.funding_last_error === "string" && p.destination.funding_last_error !== "" && (
                        <div style={{ marginTop: 4, color: "#991B1B" }}>Last vend attempt failed: {p.destination.funding_last_error}</div>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {p.destination?.funding_status === "awaiting_funding"
                    ? <button style={btn} onClick={() => decide(p.id, "funded")}>Funded — send data</button>
                    : <button style={btn} onClick={() => decide(p.id, "approve")}>Approve</button>}
                  <button style={btnDanger} onClick={() => decide(p.id, "reject")}>Reject + refund</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {tab === "users" && (
          <section>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <input style={{ ...input, flex: 1 }} placeholder="Search by email or display name…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") loadUsers(search); }} />
              <button style={btn} onClick={() => loadUsers(search)}>Search</button>
            </div>
            <div style={{ display: "grid", gap: 8 }}>
              {users.map((u) => (
                <div key={u.id} style={{ ...card, padding: "12px 16px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", cursor: "pointer" }} onClick={() => loadDetail(u.id)}>
                  <div style={{ fontWeight: 800 }}>{u.displayName ?? u.email}</div>
                  <div style={{ fontSize: 13, color: "#9A3412" }}>{u.email} · {u.country ?? "—"} · joined {fmtDate(u.createdAt)}</div>
                  {u.flagged && <div style={{ fontSize: 12, fontWeight: 800, color: "#B91C1C", background: "#FEE2E2", padding: "3px 9px", borderRadius: 999 }}>⚠️ FLAGGED{u.flagReason ? `: ${u.flagReason}` : ""}</div>}
                  {u.isTest && <div style={{ fontSize: 12, fontWeight: 800, color: "#1E40AF", background: "#DBEAFE", padding: "3px 9px", borderRadius: 999 }}>🧪 TEST</div>}
                  <div style={{ marginLeft: "auto", fontSize: 13, fontWeight: 700, color: "#EA580C" }}>View →</div>
                </div>
              ))}
              {users.length === 0 && <div style={card}>No users match.</div>}
            </div>

            {detail && (
              <div style={{ ...card, marginTop: 14 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <h2 style={{ fontSize: 19, fontWeight: 900, margin: 0 }}>{detail.user.displayName ?? detail.user.email}</h2>
                  <span style={{ fontSize: 13, color: "#9A3412" }}>{detail.user.email} · {detail.user.country ?? "—"}</span>
                  {detail.user.flagged && <span style={{ fontSize: 12, fontWeight: 800, color: "#B91C1C", background: "#FEE2E2", padding: "3px 9px", borderRadius: 999 }}>⚠️ FLAGGED: {detail.user.flagReason}</span>}
                  {detail.user.isTest && <span style={{ fontSize: 12, fontWeight: 800, color: "#1E40AF", background: "#DBEAFE", padding: "3px 9px", borderRadius: 999 }}>🧪 TEST ACCOUNT — hidden from public surfaces</span>}
                  <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                    <button style={btnGhost} onClick={() => testUser(detail.user.id, !detail.user.isTest)}>{detail.user.isTest ? "Unmark test account" : "Mark as test account"}</button>
                    <button style={btnGhost} onClick={() => flagUser(detail.user.id, !detail.user.flagged)}>{detail.user.flagged ? "Unflag account" : "Flag account"}</button>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10, marginTop: 14 }}>
                  <div><div style={label}>Points available</div><div style={bigNum}>{detail.points.available.toLocaleString()}</div></div>
                  <div><div style={label}>Points pending</div><div style={bigNum}>{detail.points.pending.toLocaleString()}</div></div>
                  <div><div style={label}>Tokens earned (gross)</div><div style={bigNum}>{detail.tokens.earned.toLocaleString()}</div></div>
                  <div><div style={label}>Tokens converted</div><div style={bigNum}>{detail.tokens.converted.toLocaleString()}</div></div>
                  <div><div style={label}>Tokens pending</div><div style={bigNum}>{detail.tokens.pending.toLocaleString()}</div></div>
                  <div><div style={label}>Tokens rejected</div><div style={bigNum}>{detail.tokens.rejected.toLocaleString()}</div></div>
                  <div><div style={label}>Settled revenue</div><div style={bigNum}>${detail.revenue.settledUsd.toFixed(2)}</div></div>
                  <div><div style={label}>Approvable tokens (face)</div><div style={bigNum}>{detail.revenue.approvableTokens.toLocaleString()}</div></div>
                  <div><div style={label}>Creditable points</div><div style={bigNum}>{detail.revenue.creditablePoints.toLocaleString()}</div></div>
                  <div><div style={label}>Points credited</div><div style={bigNum}>{detail.revenue.creditedPoints.toLocaleString()}</div></div>
                  <div><div style={label}>Remaining credit</div><div style={bigNum}>{detail.revenue.remainingCreditPoints.toLocaleString()}</div></div>
                </div>

                <h3 style={{ margin: "18px 0 6px", fontSize: 15 }}>Devices (anti-farming)</h3>
                {detail.devices.length === 0 && <div style={{ fontSize: 13, color: "#9A3412" }}>No devices recorded.</div>}
                {detail.devices.map((d, i) => (
                  <div key={i} style={{ fontSize: 13, color: "#7C2D12", lineHeight: 1.5 }}><b>{d.fingerprint}</b> · {d.userAgent ?? ""} · first {fmtDate(d.firstSeenAt)} · last {fmtDate(d.lastSeenAt)}</div>
                ))}

                <h3 style={{ margin: "18px 0 6px", fontSize: 15 }}>Recent ledger rows</h3>
                {detail.recentLedger.map((r) => (
                  <div key={r.id} style={{ fontSize: 13, color: "#7C2D12", display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <span>{fmtDate(r.createdAt)}</span><b>{r.kind}</b><span>{r.amount > 0 ? "+" : ""}{r.amount}</span><span>{r.status}</span><span style={{ opacity: .75 }}>{r.sourceRef ?? ""}</span>
                  </div>
                ))}

                <h3 style={{ margin: "18px 0 6px", fontSize: 15 }}>Payout history</h3>
                {detail.payoutHistory.length === 0 && <div style={{ fontSize: 13, color: "#9A3412" }}>No payouts yet.</div>}
                {detail.payoutHistory.map((r) => (
                  <div key={r.id} style={{ fontSize: 13, color: "#7C2D12", display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <span>{fmtDate(r.createdAt)}</span><b>{r.method}</b><span>{r.amountPoints} pts → {r.amountValue}</span><span>{r.status}</span>
                  </div>
                ))}

                <div style={{ marginTop: 20, background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: 12, padding: 14 }}>
                  <div style={{ fontWeight: 900, color: "#991B1B", marginBottom: 8 }}>⚠️ Invalidate points/tokens (abuse)</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <select style={{ ...input, width: 170 }} value={invScope} onChange={(e) => setInvScope(e.target.value as typeof invScope)}>
                      <option value="all">Points + tokens</option>
                      <option value="points">Points only</option>
                      <option value="tokens">Tokens only</option>
                    </select>
                    <input style={{ ...input, flex: 1, minWidth: 220 }} placeholder="Reason (recorded in the ledger audit trail)…" value={invReason} onChange={(e) => setInvReason(e.target.value)} />
                    <button style={btnDanger} onClick={() => invalidate(detail.user.id)}>Invalidate</button>
                  </div>
                  <div style={{ fontSize: 12, color: "#991B1B", marginTop: 8 }}>Reverses current balances with adjustment entries and flags the account. Never deletes ledger rows.</div>
                </div>
              </div>
            )}
          </section>
        )}

        {tab === "support" && (
          <section style={{ ...card }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={label}>Support inbox — messages from the /contact form</div>
              <button style={{ ...btn, marginLeft: "auto" }} onClick={loadSupport}>Refresh</button>
            </div>
            <div style={{ fontSize: 12, color: "#78716C", marginTop: 4 }}>Read-only for now — reply to people from your own email using the address shown.</div>
            {support.length === 0 ? (
              <div style={{ textAlign: "center", padding: "28px 0", color: "#78716C" }}>
                <div style={{ fontSize: 30 }}>📭</div>
                <div style={{ fontWeight: 700, marginTop: 6 }}>No messages yet</div>
                <div style={{ fontSize: 13 }}>When someone writes in through the contact form, their message will appear here.</div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                {support.map((m) => (
                  <div key={m.id} style={{ border: "1px solid #FED7AA", borderRadius: 12, padding: "12px 14px", background: "#FFFBEB" }}>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
                      <span style={{ fontWeight: 800 }}>{m.name}</span>
                      <a href={`mailto:${m.email}`} style={{ color: "#C2410C", fontWeight: 600, fontSize: 13 }}>{m.email}</a>
                      <span style={{ marginLeft: "auto", fontSize: 12, color: "#78716C" }}>{fmtDate(m.createdAt)}</span>
                    </div>
                    <div style={{ marginTop: 8, fontSize: 14, lineHeight: 1.55, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.message}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === "settings" && settings && (
          <section style={{ ...card, display: "grid", gap: 16 }}>
            <div>
              <div style={label}>Conversion — points / USDT / MB per anchor</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <input style={{ ...input, width: 130 }} type="number" value={conv.points} onChange={(e) => convField("points", Number(e.target.value))} />
                <input style={{ ...input, width: 130 }} type="number" step="0.01" value={conv.usdt} onChange={(e) => convField("usdt", Number(e.target.value))} />
                <input style={{ ...input, width: 130 }} type="number" value={conv.mb} onChange={(e) => convField("mb", Number(e.target.value))} />
              </div>
              <div style={{ fontSize: 12, color: "#9A3412", marginTop: 4 }}>Anchor: {conv.points} points = {conv.usdt} USDT = {conv.mb} MB. The MB side follows the data provider's per-GB price — adjust it here when the provider price changes.</div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12 }}>
              {([["min_convert_points", "Min convert (points)"], ["min_payout_usdt_points", "Min USDT payout (points)"], ["min_payout_naira_points", "Min naira payout (points)"], ["min_payout_data_points", "Min data payout (points)"], ["points_hold_days", "Points hold (days)"], ["naira_per_usdt", "Naira per USDT (₦)"], ["tournament_pool_usdt", "Tournament pool (USDT)"]] as const).map(([key, text]) => (
                <div key={key}><div style={label}>{text}</div><input style={{ ...input, marginTop: 6 }} type="number" value={num(key, 0)} onChange={(e) => setSetting(key, Number(e.target.value))} /></div>
              ))}
              <div><div style={label}>Circuit-breaker</div>
                <select style={{ ...input, marginTop: 6 }} value={typeof settings.circuit_breaker === "string" ? settings.circuit_breaker : "high"} onChange={(e) => setSetting("circuit_breaker", e.target.value)}>
                  <option value="low">low</option><option value="medium">medium</option><option value="high">high</option>
                </select>
              </div>
            </div>
            <div>
              <div style={label}>Token settlement</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <select style={{ ...input, width: 170 }} value={settlement.mode} onChange={(e) => settlementField("mode", e.target.value)}>
                  <option value="timed_auto">timed_auto (interim)</option>
                  <option value="revenue">revenue (settled-gated)</option>
                </select>
                <input style={{ ...input, width: 150 }} type="number" value={settlement.auto_after_hours} onChange={(e) => settlementField("auto_after_hours", Number(e.target.value))} placeholder="hours" />
                <input style={{ ...input, width: 150 }} type="number" value={settlement.credit_percent} onChange={(e) => settlementField("credit_percent", Number(e.target.value))} placeholder="credit %" />
              </div>
              <div style={{ fontSize: 12, color: "#9A3412", marginTop: 4 }}>Interim: timed_auto settles after the set hours at the set credit %. Flip to revenue when real settled ad revenue flows (Part 8).</div>
            </div>
            <div>
              <div style={label}>Tournament fund — settled-revenue split (%)</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                {([["player_pct", "Players"], ["tournament_pct", "Tournament fund"], ["margin_pct", "Margin"]] as const).map(([field, text]) => {
                  const f = (settings.tournament_fund ?? { player_pct: 45, tournament_pct: 10, margin_pct: 45 }) as Record<string, number>;
                  return (
                    <label key={field} style={{ fontSize: 13, color: "#7C2D12", fontWeight: 600 }}>{text}
                      <input style={{ ...input, width: 110, marginLeft: 6 }} type="number" min={0} max={100} value={f[field] ?? 0} onChange={(e) => fundField(field, Number(e.target.value))} />
                    </label>
                  );
                })}
              </div>
              {(() => { const f = (settings.tournament_fund ?? { player_pct: 45, tournament_pct: 10, margin_pct: 45 }) as Record<string, number>; const sum = (f.player_pct ?? 0) + (f.tournament_pct ?? 0) + (f.margin_pct ?? 0); return <div style={{ fontSize: 12, color: sum === 100 ? "#9A3412" : "#B91C1C", fontWeight: sum === 100 ? 400 : 700, marginTop: 4 }}>Total: {sum}% — the three must sum to exactly 100 or the server rejects the save. The tournament slice accrues only from settled revenue and funds the weekly pool shown on the Overview tab.</div>; })()}
            </div>
            <div>
              <div style={label}>Bootstrap pool — launch seed (kept separate from ad revenue)</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
                <label style={{ fontSize: 13, color: "#7C2D12", fontWeight: 600 }}>Total (USD)
                  <input style={{ ...input, width: 130, marginLeft: 6 }} type="number" min={0} step="0.01" value={((settings.bootstrap_pool ?? { total_usd: 50 }) as Record<string, number>).total_usd ?? 50} onChange={(e) => bootstrapField("total_usd", Number(e.target.value))} />
                </label>
                <label style={{ fontSize: 13, color: "#7C2D12", fontWeight: 600 }}>State
                  <select style={{ ...input, width: 130, marginLeft: 6 }} value={(((settings.bootstrap_pool ?? { active: true }) as Record<string, unknown>).active === false) ? "off" : "on"} onChange={(e) => bootstrapField("active", e.target.value === "on")}>
                    <option value="on">Active</option>
                    <option value="off">Paused</option>
                  </select>
                </label>
              </div>
              <div style={{ fontSize: 12, color: "#9A3412", marginTop: 4 }}>Raising the total is a top-up — deliberate only, the pool never refills itself. Pausing stops new advances; advances already made stay outstanding until repaid by recorded revenue.</div>
            </div>
            <div>
              <div style={label}>RidamSub funding — virtual account (just-in-time data payouts)</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <input style={{ ...input, width: 200 }} value={fundingAccount?.bank ?? ""} onChange={(e) => fundingField("bank", e.target.value)} placeholder="Bank name" />
                <input style={{ ...input, width: 200 }} value={fundingAccount?.account_number ?? ""} onChange={(e) => fundingField("account_number", e.target.value)} placeholder="Account number" />
                <input style={{ ...input, width: 220 }} value={fundingAccount?.account_name ?? ""} onChange={(e) => fundingField("account_name", e.target.value)} placeholder="Account name" />
              </div>
              <div style={{ fontSize: 12, color: "#9A3412", marginTop: 4 }}>From your RidamSub dashboard. Approving a data payout records its exact plan cost as awaiting funding; you transfer that amount to this account, then tap Funded on the payout to send the data. The wallet rests at ~₦0 between payouts.</div>
            </div>
            <div>
              <div style={label}>Data bundles (JSON — network, gb, points, validity)</div>
              <textarea style={{ ...input, marginTop: 6, minHeight: 130, fontFamily: "monospace", fontSize: 12 }} value={bundlesText} onChange={(e) => setBundlesText(e.target.value)} />
            </div>
            <div><button style={btn} onClick={saveSettings}>Save settings</button></div>
          </section>
        )}
      </div>
    </main>
  );
}
