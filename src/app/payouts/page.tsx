"use client";
import { useCallback, useEffect, useState } from "react";
import AdSlot from "@/components/AdSlot";

type BlazeUser = { id: string; email: string; displayName: string | null; country: string | null; flagged?: boolean };
type Conversion = { points: number; usdt: number; mb: number };
type Minimums = { payoutUsdtPoints: number; payoutNairaPoints: number; payoutDataPoints: number };
type Method = "usdt" | "naira" | "data";
type Payout = {
  id: string; method: Method; amountPoints: number; amountValue: number;
  destination: Record<string, string | number> | null; status: string;
  reference: string | null; createdAt: string; processedAt: string | null;
};
type DataBundle = { network: string; gb: number; points: number; validity: string };
// Fallback only — the live bundle table comes from /api/public-config
// (admin_settings "data_bundles").
const FALLBACK_DATA_BUNDLES: DataBundle[] = [
  { network: "MTN", gb: 1, points: 552, validity: "30 days" },
  { network: "MTN", gb: 5, points: 2239, validity: "30 days" },
  { network: "Airtel", gb: 1, points: 552, validity: "3 days" },
  { network: "Airtel", gb: 3, points: 1194, validity: "7 days" },
  { network: "Glo", gb: 1, points: 552, validity: "30 days" },
  // TEMPORARY (3 Dec 2026): Glo 200 MB test bundle — remove after the live test.
  { network: "Glo", gb: 0.2, points: 110, validity: "14 days" },
  { network: "9mobile", gb: 1, points: 552, validity: "30 days" },
];

const FALLBACK_CONVERSION: Conversion = { points: 1000, usdt: 0.5, mb: 1854 };
const FALLBACK_MINIMUMS: Minimums = { payoutUsdtPoints: 10000, payoutNairaPoints: 7463, payoutDataPoints: 552 };
// Value minimums in real terms, as set by Emmanuel (26 Nov 2026).
const VALUE_MINIMUMS: Record<Method, string> = { usdt: "min 5 USDT", naira: "min ₦5,000", data: "min 1 GB" };
const BANKS = ["Access Bank", "First Bank", "GTBank", "Kuda", "Moniepoint", "OPay", "Palmpay", "Stanbic IBTC", "UBA", "Union Bank", "Wema Bank", "Zenith Bank", "Other"];

const card: React.CSSProperties = {
  background: "linear-gradient(165deg,#155E75,#0F766E)", border: "1px solid rgba(255,255,255,.35)", borderRadius: 18, padding: "18px 16px",
};
const inputStyle: React.CSSProperties = {
  width: "100%", padding: "11px 12px", borderRadius: 10, border: "1px solid rgba(255,255,255,.4)",
  background: "rgba(255,255,255,.14)", color: "#fff", fontWeight: 700, fontSize: 14.5, boxSizing: "border-box",
};
const labelStyle: React.CSSProperties = {
  display: "block", fontSize: 10.5, fontWeight: 800, letterSpacing: .6, color: "#CFFAFE",
  marginBottom: 5, textTransform: "uppercase",
};

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
function fmtRateNum(n: number): string { return parseFloat(n.toFixed(4)).toLocaleString(); }
// Bundle sizes: whole GBs read as "5 GB"; sub-GB bundles (the temporary
// Glo 200 MB test bundle) read in MB, matching the provider's plan names.
function fmtBundleSize(gb: number): string {
  return gb >= 1 ? `${gb} GB` : `${Math.round(gb * 1000)} MB`;
}
function valueText(p: Payout): string {
  if (p.method === "usdt") return `${p.amountValue.toFixed(2)} USDT`;
  if (p.method === "naira") return `₦${p.amountValue.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  const d = p.destination ?? {};
  if (typeof d.gb === "number") return `${fmtBundleSize(d.gb)} · ${d.network ?? ""}`;
  return `${p.amountValue.toLocaleString("en-NG")} MB`;
}
function destText(p: Payout): string {
  const d = p.destination ?? {};
  const addr = typeof d.address === "string" ? d.address : "";
  if (p.method === "usdt") return `${d.network ?? ""} · ${addr ? `${addr.slice(0, 8)}…${addr.slice(-6)}` : ""}`;
  if (p.method === "naira") return `${d.bankName ?? ""} · ${d.accountNumber ?? ""}`;
  return `${d.network ?? ""} · ${d.phone ?? ""}`;
}

export default function PayoutsPage() {
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [state, setState] = useState<"loading" | "guest" | "ready" | "error">("loading");
  const [available, setAvailable] = useState(0);
  const [pendingPts, setPendingPts] = useState(0);
  const [tokensPending, setTokensPending] = useState(0);
  const [conversion, setConversion] = useState<Conversion>(FALLBACK_CONVERSION);
  const [minimums, setMinimums] = useState<Minimums>(FALLBACK_MINIMUMS);
  const [history, setHistory] = useState<Payout[]>([]);
  const [nairaRate, setNairaRate] = useState<number | null>(null);
  const [method, setMethod] = useState<Method>("usdt");
  const [pointsInput, setPointsInput] = useState("");
  // USDT destination
  const [usdtNetwork, setUsdtNetwork] = useState("TRC20");
  const [usdtAddress, setUsdtAddress] = useState("");
  // Naira destination
  const [bankName, setBankName] = useState(BANKS[0]);
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  // Data destination — bundle-based (pick a bundle, no free amount)
  const [dataNetwork, setDataNetwork] = useState("MTN");
  const [dataBundles, setDataBundles] = useState<DataBundle[]>(FALLBACK_DATA_BUNDLES);
  const [selectedGb, setSelectedGb] = useState<number | null>(null);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [msgOk, setMsgOk] = useState(false);

  const loadAll = useCallback(async (token: string) => {
    const [walletRes, histRes] = await Promise.all([
      fetch("/api/wallet", { headers: { Authorization: `Bearer ${token}` } }),
      fetch("/api/payouts/history", { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    if (walletRes.status === 401 || histRes.status === 401) {
      localStorage.removeItem("blaze_user");
      localStorage.removeItem("blaze_token");
      setUser(null); setState("guest");
      return;
    }
    const w = await walletRes.json();
    if (!walletRes.ok) throw new Error(w.error ?? "Could not load your balance");
    setAvailable(w.balances?.available ?? 0);
    setPendingPts(w.balances?.pending ?? 0);
    setTokensPending(w.tokens?.pending ?? 0);
    if (w.conversion) setConversion(w.conversion as Conversion);
    const h = await histRes.json();
    if (histRes.ok) {
      setHistory((h.payouts ?? []) as Payout[]);
      if (typeof h.nairaPerUsdt === "number" && h.nairaPerUsdt > 0) setNairaRate(h.nairaPerUsdt);
    }
    setState("ready");
  }, []);

  useEffect(() => {
    // Display rates/minimums come from the public config (admin_settings).
    fetch("/api/public-config")
      .then((r) => r.json())
      .then((d) => {
        if (d.conversion) setConversion(d.conversion as Conversion);
        if (Array.isArray(d.dataBundles) && d.dataBundles.length > 0) {
          setDataBundles(d.dataBundles as DataBundle[]);
        }
        if (d.minimums) {
          setMinimums({
            payoutUsdtPoints: d.minimums.payoutUsdtPoints ?? FALLBACK_MINIMUMS.payoutUsdtPoints,
            payoutNairaPoints: d.minimums.payoutNairaPoints ?? FALLBACK_MINIMUMS.payoutNairaPoints,
            payoutDataPoints: d.minimums.payoutDataPoints ?? FALLBACK_MINIMUMS.payoutDataPoints,
          });
        }
      })
      .catch(() => { /* fallback anchor stays */ });

    const raw = localStorage.getItem("blaze_user");
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!raw || !token) { setState("guest"); return; }
    try { setUser(JSON.parse(raw) as BlazeUser); } catch { /* ignore */ }
    loadAll(token).catch(() => { setMsg("Could not load payouts. Check your connection and refresh."); setState("error"); });
  }, [loadAll]);

  const usdtPerPoint = conversion.usdt / conversion.points;
  const mbPerPoint = conversion.mb / conversion.points;
  const rateLine = `${conversion.points.toLocaleString()} pts = ${fmtRateNum(conversion.usdt)} USDT = ${conversion.mb.toLocaleString()} MB`;
  const minFor: Record<Method, number> = {
    usdt: minimums.payoutUsdtPoints, naira: minimums.payoutNairaPoints, data: minimums.payoutDataPoints,
  };
  const points = Math.floor(Number(pointsInput)) || 0;
  const networkBundles = dataBundles.filter((b) => b.network === dataNetwork);
  const selectedBundle = networkBundles.find((b) => b.gb === selectedGb) ?? networkBundles[0] ?? null;
  const bestValueGb = networkBundles.length > 1
    ? networkBundles.reduce((best, b) => (b.points / b.gb < best.points / best.gb ? b : best), networkBundles[0]).gb
    : null;
  const canSubmit = method === "data" ? !!selectedBundle : points > 0;
  const preview = method === "usdt"
    ? `${(points * usdtPerPoint).toFixed(4)} USDT`
    : method === "data"
      ? `${(points * mbPerPoint).toLocaleString("en-NG", { maximumFractionDigits: 2 })} MB`
      : nairaRate
        ? `₦${(points * usdtPerPoint * nairaRate).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`
        : null;

  const METHODS: { id: Method; icon: string; title: string; rate: string; bg: string }[] = [
    { id: "usdt", icon: "💵", title: "USDT", rate: `${fmtRateNum(conversion.usdt)} USDT per ${conversion.points.toLocaleString()} pts`, bg: "linear-gradient(150deg,#059669,#065F46)" },
    { id: "naira", icon: "🏦", title: "Naira bank", rate: nairaRate ? `₦${nairaRate.toLocaleString()} per USDT · paid to a Nigerian bank account` : "Paid to a Nigerian bank account", bg: "linear-gradient(150deg,#2563EB,#1E3A8A)" },
    { id: "data", icon: "📶", title: "Mobile data", rate: `${conversion.mb.toLocaleString()} MB per ${conversion.points.toLocaleString()} pts · Nigerian numbers only`, bg: "linear-gradient(150deg,#7C3AED,#4C1D95)" },
  ];

  async function submit() {
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!token) { setState("guest"); return; }
    const destination = method === "usdt"
      ? { network: usdtNetwork, address: usdtAddress.trim() }
      : method === "naira"
        ? { bankName, accountNumber: accountNumber.trim(), accountName: accountName.trim() }
        : { network: dataNetwork, phone: phone.trim(), gb: selectedBundle?.gb };
    setBusy(true); setMsg("");
    try {
      const r = await fetch("/api/payouts/request", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        // For data the server derives the points from the chosen bundle —
        // no points amount is sent or trusted for it.
        body: JSON.stringify(method === "data" ? { method, destination } : { method, points, destination }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not request this payout");
      setMsgOk(true);
      setMsg(`Request received — ${Number(d.payout.amountPoints).toLocaleString()} pts → ${method === "usdt" ? `${d.payout.amountValue} USDT` : method === "data" ? `${d.payout.destination?.gb != null ? fmtBundleSize(Number(d.payout.destination.gb)) : ""} · ${d.payout.destination?.network ?? ""}` : `₦${Number(d.payout.amountValue).toLocaleString()}`}. It's now pending in your history below.`);
      setPointsInput("");
      await loadAll(token);
    } catch (e) {
      setMsgOk(false);
      setMsg(e instanceof Error ? e.message : "Could not request this payout");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 110px}
        .pay-grid{display:grid;grid-template-columns:1fr;gap:16px;margin-top:16px}
        button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #FDE68A;outline-offset:2px;border-radius:8px}
        body{background-color:#134E4A;background-image:linear-gradient(180deg,#0F766E 0%,#155E75 48%,#1E3A8A 100%);background-attachment:fixed}
        @media (min-width:900px){
          .shell{width:min(1140px,94vw);padding-top:36px}
          .pay-grid{grid-template-columns:1fr 1fr;align-items:start}
          .bottom-nav{left:50% !important;right:auto !important;transform:translateX(-50%);width:660px;border:1px solid rgba(255,255,255,.35);border-bottom:none;border-radius:20px 20px 0 0}
        }
      `}</style>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <div style={{ fontSize: 22, fontWeight: 800 }}>🔥 BLAZE</div>
        {state === "ready" && (
          <span style={{ background: "linear-gradient(90deg,#0D9488,#2563EB)", border: "1px solid rgba(255,255,255,.55)", borderRadius: 999, padding: "7px 13px", fontWeight: 800, color: "#FDE68A" }}>
            {available.toLocaleString()} pts available
          </span>
        )}
      </div>

      <h1 style={{ fontSize: 30, margin: "10px 0 4px" }}>💸 Payouts</h1>
      <p style={{ color: "#DBEAFE", marginTop: 0 }}>Convert your Available points to USDT, naira or mobile data.</p>

      <AdSlot placement="top" />

      {state === "loading" && (
        <div aria-busy="true" aria-label="Loading payouts">
          <div style={{ borderRadius: 20, padding: "20px 18px", background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.3)" }}>
            <div style={{ width: "55%", height: 12, borderRadius: 6, background: "rgba(255,255,255,.25)" }} />
            <div style={{ width: "35%", height: 34, borderRadius: 8, background: "rgba(255,255,255,.3)", marginTop: 12 }} />
            <div style={{ width: "70%", height: 12, borderRadius: 6, background: "rgba(255,255,255,.2)", marginTop: 12 }} />
          </div>
          <div style={{ ...card, marginTop: 16, background: "rgba(255,255,255,.1)" }}>
            <div style={{ width: "45%", height: 14, borderRadius: 7, background: "rgba(255,255,255,.25)" }} />
            <div style={{ width: "90%", height: 12, borderRadius: 6, background: "rgba(255,255,255,.18)", marginTop: 14 }} />
            <div style={{ width: "80%", height: 12, borderRadius: 6, background: "rgba(255,255,255,.18)", marginTop: 10 }} />
          </div>
          <p style={{ color: "#CFFAFE", fontSize: 13.5, marginTop: 12 }}>Loading payouts…</p>
        </div>
      )}
      {state === "error" && (
        <div role="alert" style={{ ...card, color: "#fca5a5", textAlign: "center" }}>
          <div>{msg}</div>
          <button onClick={() => window.location.reload()} style={{ marginTop: 14, background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "11px 24px", borderRadius: 10, border: "none", fontSize: 14, cursor: "pointer" }}>
            Try again
          </button>
        </div>
      )}

      {state === "guest" && (
        <div style={{ ...card, textAlign: "center", padding: "28px 20px" }}>
          <div style={{ fontSize: 40 }}>🔒</div>
          <h2 style={{ margin: "10px 0 6px", fontSize: 20 }}>Sign in to request a payout</h2>
          <p style={{ color: "#E0F2FE", margin: "0 auto 16px", maxWidth: 340 }}>
            Only signed-in players can convert points. Sign in to see your Available balance and payout history.
          </p>
          <a href="/account" style={{ display: "inline-block", background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 10, textDecoration: "none" }}>
            Sign in / Create account
          </a>
          <div style={{ marginTop: 18, fontSize: 15, fontWeight: 800, color: "#FDE68A" }}>{rateLine}</div>
        </div>
      )}

      {state === "ready" && (
        <>
          {/* Balance hero */}
          <div style={{ borderRadius: 20, padding: "20px 18px", background: "linear-gradient(120deg,#EA580C 0%,#DB2777 100%)", boxShadow: "0 14px 30px rgba(120,20,60,.45)" }}>
            <div style={{ color: "#ffedd5", fontSize: 12, fontWeight: 800, letterSpacing: 1 }}>AVAILABLE POINTS — READY TO CONVERT</div>
            <div style={{ fontSize: 38, fontWeight: 900, lineHeight: 1.1 }}>{available.toLocaleString()} <span style={{ fontSize: 18 }}>pts</span></div>
            <div style={{ color: "#ffedd5", fontSize: 13.5 }}>
              ≈ {(available * usdtPerPoint).toFixed(4)} USDT · {(available * mbPerPoint).toLocaleString("en-NG", { maximumFractionDigits: 2 })} MB
              {pendingPts > 0 && <> · {pendingPts.toLocaleString()} pts still pending</>}
            </div>
            {tokensPending > 0 && (
              <>
                <p style={{ color: "#FEF3C7", fontSize: 13, margin: "10px 0 0", fontWeight: 700 }}>
                  🪙 {tokensPending.toLocaleString()} tokens awaiting conversion. Tokens convert to points automatically once approved — only points can be converted here.
                </p>
                <p style={{ color: "#FED7AA", fontSize: 11.5, margin: "4px 0 0", opacity: .85 }}>
                  Note: how many points your tokens convert into depends on the quality of your gameplay.
                </p>
              </>
            )}
            <div style={{ color: "#FDE68A", fontSize: 13, fontWeight: 800, marginTop: 10 }}>{rateLine}</div>
          </div>

          <div className="pay-grid">
            {/* Convert card */}
            <div style={{ ...card, background: "linear-gradient(165deg,#1E40AF,#1D4ED8)" }}>
              <h2 style={{ fontSize: 17, margin: "0 0 12px" }}>Convert points</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 10, marginBottom: 14 }}>
                {METHODS.map((m) => (
                  <button key={m.id} aria-label={`Withdraw as ${m.title} — ${VALUE_MINIMUMS[m.id]}`} aria-pressed={method === m.id} onClick={() => { setMethod(m.id); setMsg(""); }} style={{
                    background: method === m.id ? m.bg : "rgba(255,255,255,.12)",
                    border: method === m.id ? "2px solid #FDE68A" : "1px solid rgba(255,255,255,.35)",
                    borderRadius: 14, padding: "12px 6px", color: "#fff", cursor: "pointer", textAlign: "center",
                  }}>
                    <div style={{ fontSize: 24 }}>{m.icon}</div>
                    <div style={{ fontWeight: 900, fontSize: 13.5, marginTop: 4 }}>{m.title}</div>
                    <div style={{ fontSize: 11, color: "#DBEAFE", marginTop: 3 }}>{VALUE_MINIMUMS[m.id]} · {minFor[m.id].toLocaleString()} pts</div>
                  </button>
                ))}
              </div>
              <p style={{ color: "#DBEAFE", fontSize: 13, margin: "0 0 12px" }}>
                {METHODS.find((m) => m.id === method)?.rate} · Minimum {minFor[method].toLocaleString()} points ({VALUE_MINIMUMS[method].replace("min ", "")})
              </p>

              {method !== "data" && (
                <>
                  <label htmlFor="payout-points" style={{ marginBottom: 12, display: "block" }}>
                    <span style={labelStyle}>Points to convert (Available: {available.toLocaleString()})</span>
                    <input id="payout-points" type="number" min={0} step={1} value={pointsInput} onChange={(e) => setPointsInput(e.target.value)} placeholder={`At least ${minFor[method].toLocaleString()}`} style={inputStyle} />
                  </label>
                  {points > 0 && preview && (
                    <div style={{ background: "rgba(255,255,255,.16)", borderRadius: 12, padding: "10px 14px", fontWeight: 900, color: "#FDE68A", marginBottom: 12 }}>
                      You get: {preview}
                    </div>
                  )}
                </>
              )}
              {method === "usdt" && (
                <div style={{ display: "grid", gap: 12 }}>
                  <label htmlFor="usdt-network">
                    <span style={labelStyle}>Network</span>
                    <select id="usdt-network" value={usdtNetwork} onChange={(e) => setUsdtNetwork(e.target.value)} style={inputStyle}>
                      <option value="TRC20" style={{ color: "#111" }}>TRC20 (Tron)</option>
                      <option value="BEP20" style={{ color: "#111" }}>BEP20 (BNB Smart Chain)</option>
                    </select>
                  </label>
                  <label htmlFor="usdt-address">
                    <span style={labelStyle}>Wallet address</span>
                    <input id="usdt-address" value={usdtAddress} onChange={(e) => setUsdtAddress(e.target.value)} placeholder={usdtNetwork === "TRC20" ? "T…" : "0x…"} style={inputStyle} />
                  </label>
                </div>
              )}
              {method === "naira" && (
                <div style={{ display: "grid", gap: 12 }}>
                  <label htmlFor="naira-bank">
                    <span style={labelStyle}>Bank</span>
                    <select id="naira-bank" value={bankName} onChange={(e) => setBankName(e.target.value)} style={inputStyle}>
                      {BANKS.map((b) => <option key={b} value={b} style={{ color: "#111" }}>{b}</option>)}
                    </select>
                  </label>
                  <label htmlFor="naira-account-number">
                    <span style={labelStyle}>Account number (10 digits)</span>
                    <input id="naira-account-number" inputMode="numeric" maxLength={10} value={accountNumber} onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ""))} placeholder="0123456789" style={inputStyle} />
                  </label>
                  <label htmlFor="naira-account-name">
                    <span style={labelStyle}>Account name</span>
                    <input id="naira-account-name" value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Name on the account" style={inputStyle} />
                  </label>
                </div>
              )}
              {method === "data" && (
                <div style={{ display: "grid", gap: 12 }}>
                  <label htmlFor="data-network">
                    <span style={labelStyle}>Network</span>
                    <select id="data-network" value={dataNetwork} onChange={(e) => { setDataNetwork(e.target.value); setSelectedGb(null); }} style={inputStyle}>
                      {["MTN", "Airtel", "Glo", "9mobile"].map((n) => <option key={n} value={n} style={{ color: "#111" }}>{n}</option>)}
                    </select>
                  </label>
                  <div>
                    <span style={labelStyle}>Choose a bundle</span>
                    <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(networkBundles.length, 1)},1fr)`, gap: 10 }}>
                      {networkBundles.map((b) => {
                        const active = selectedBundle?.gb === b.gb;
                        return (
                          <button key={`${b.network}-${b.gb}`} aria-label={`Select ${fmtBundleSize(b.gb)} ${dataNetwork} bundle — ${b.points.toLocaleString()} points, valid ${b.validity}`} aria-pressed={active} onClick={() => setSelectedGb(b.gb)} style={{
                            position: "relative",
                            background: active ? "linear-gradient(150deg,#7C3AED,#4C1D95)" : "rgba(255,255,255,.12)",
                            border: active ? "2px solid #FDE68A" : "1px solid rgba(255,255,255,.35)",
                            borderRadius: 14, padding: "12px 8px", color: "#fff", cursor: "pointer", textAlign: "center",
                          }}>
                            {bestValueGb === b.gb && b.gb > 1 && (
                              <span style={{ position: "absolute", top: -8, right: 8, background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 9.5, fontWeight: 900, padding: "2px 7px", borderRadius: 999, letterSpacing: .4 }}>BEST VALUE</span>
                            )}
                            <div style={{ fontSize: 22, fontWeight: 900 }}>{fmtBundleSize(b.gb)}</div>
                            <div style={{ fontWeight: 800, color: "#FDE68A", fontSize: 13.5, marginTop: 2 }}>{b.points.toLocaleString()} pts</div>
                            <div style={{ fontSize: 11, color: "#DBEAFE", marginTop: 2 }}>{b.validity}</div>
                          </button>
                        );
                      })}
                    </div>
                    {networkBundles.length === 0 && (
                      <div style={{ color: "#CFFAFE", fontSize: 13, background: "rgba(255,255,255,.1)", borderRadius: 10, padding: "10px 12px" }}>
                        No {dataNetwork} bundles right now — pick another network above.
                      </div>
                    )}
                    {selectedBundle && (
                      <div style={{ color: "#CFFAFE", fontSize: 12.5, marginTop: 8 }}>
                        {fmtBundleSize(selectedBundle.gb)} {dataNetwork} · valid {selectedBundle.validity} · costs {selectedBundle.points.toLocaleString()} pts
                        {nairaRate ? <> (≈ ₦{(selectedBundle.points * usdtPerPoint * nairaRate).toLocaleString("en-NG", { maximumFractionDigits: 0 })})</> : null}
                        {" "}(Available: {available.toLocaleString()})
                      </div>
                    )}
                  </div>
                  <label htmlFor="data-phone">
                    <span style={labelStyle}>Phone number (Nigeria only)</span>
                    <input id="data-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0803 000 0000" style={inputStyle} />
                  </label>
                </div>
              )}

              {msg && state === "ready" && (
                <div role={msgOk ? "status" : "alert"} style={{ marginTop: 14, borderRadius: 12, padding: "10px 14px", fontSize: 13.5, fontWeight: 700, background: msgOk ? "rgba(34,197,94,.25)" : "rgba(239,68,68,.25)", color: msgOk ? "#bbf7d0" : "#fecaca" }}>
                  {msg}
                </div>
              )}
              <button onClick={submit} disabled={busy || !canSubmit} style={{
                width: "100%", marginTop: 14, background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00",
                fontWeight: 900, padding: "13px", borderRadius: 12, border: "none", fontSize: 15,
                cursor: busy || !canSubmit ? "not-allowed" : "pointer", opacity: busy || !canSubmit ? .6 : 1,
              }}>
                {busy ? "Requesting…" : "Request payout"}
              </button>
              <p style={{ color: "#BFDBFE", fontSize: 12.5, margin: "10px 0 0" }}>
                Requests are reviewed and processed in order. Only Available points can be converted — pending points and tokens can't.
              </p>
            </div>

            {/* History card */}
            <div style={{ ...card, background: "linear-gradient(165deg,#3730A3,#312E81)" }}>
              <h2 style={{ fontSize: 17, margin: "0 0 6px" }}>📜 Payout history</h2>
              {history.length === 0 && (
                <div style={{ textAlign: "center", padding: "18px 10px 10px" }}>
                  <div style={{ fontSize: 34 }}>💸</div>
                  <div style={{ fontWeight: 800, fontSize: 15.5, marginTop: 6 }}>No withdrawals yet</div>
                  <p style={{ color: "#C7D2FE", fontSize: 13.5, margin: "6px auto 12px", maxWidth: 300 }}>
                    When you convert points to USDT, naira or data, your requests will show up here.
                  </p>
                  <a href="/account" style={{ display: "inline-block", background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.4)", color: "#FDE68A", fontWeight: 800, fontSize: 13.5, padding: "11px 18px", borderRadius: 10, textDecoration: "none" }}>
                    🎮 Play a game to earn tokens
                  </a>
                </div>
              )}
              {history.map((p, i) => {
                const pill = ["completed"].includes(p.status) ? "#4ade80"
                  : ["pending", "processing"].includes(p.status) ? "#fbbf24"
                  : p.status === "rejected" ? "#fca5a5" : "#C7D2FE";
                const icon = p.method === "usdt" ? "💵" : p.method === "naira" ? "🏦" : "📶";
                const title = p.method === "usdt" ? "Conversion to USDT" : p.method === "naira" ? "Conversion to naira" : "Conversion to data";
                return (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: i < history.length - 1 ? "1px solid rgba(255,255,255,.25)" : "none" }}>
                    <span style={{ width: 40, height: 40, borderRadius: 12, background: "rgba(255,255,255,.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, flexShrink: 0 }}>{icon}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 700, fontSize: 14.5 }}>{title}</span>
                      <span style={{ display: "block", color: "#C7D2FE", fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{destText(p)}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
                        <span style={{ color: "#C7D2FE", fontSize: 12.5 }}>{fmtDateTime(p.createdAt)}</span>
                        <span style={{ padding: "2px 8px", borderRadius: 999, background: "rgba(255,255,255,.14)", fontSize: 10.5, fontWeight: 800, color: pill, textTransform: "uppercase", letterSpacing: .4 }}>{p.status}</span>
                      </span>
                    </span>
                    <span style={{ textAlign: "right" }}>
                      <span style={{ display: "block", fontWeight: 900, color: "#fca5a5" }}>−{p.amountPoints.toLocaleString()} pts</span>
                      <span style={{ display: "block", fontWeight: 800, color: "#FDE68A", fontSize: 12.5 }}>→ {valueText(p)}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      <AdSlot placement="bottom" />

      <nav className="bottom-nav" style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(23,37,84,.97)", borderTop: "1px solid rgba(255,255,255,.3)", display: "flex", justifyContent: "space-around", padding: "8px 4px 12px", zIndex: 50 }}>
        {[
          ["/", "🏠", "Home", false],
          ["/account", "🎮", "Games", false],
          ["/wallet", "👛", "Wallet", false],
          ["/tournament", "🏆", "Ranks", false],
          ["/profile", "👤", "Profile", false],
        ].map(([href, icon, label, active]) => (
          <a key={label as string} href={href as string} style={{ textDecoration: "none", textAlign: "center", color: active ? "#FBBF24" : "#BFDBFE", fontSize: 11, fontWeight: 800, minWidth: 56, padding: "5px 2px 3px", borderRadius: 10 }}>
            <div style={{ fontSize: 21 }}>{icon}</div>{label}
          </a>
        ))}
      </nav>
    </main>
  );
}
