"use client";
import { useEffect, useState } from "react";
import PublicShell from "@/components/PublicShell";

type Cfg = { conv: { points: number; usdt: number; mb: number }; mins: { payoutUsdtPoints: number; payoutNairaPoints: number; payoutDataPoints: number } };
const FALLBACK: Cfg = {
  conv: { points: 1000, usdt: 0.5, mb: 1854 },
  mins: { payoutUsdtPoints: 10000, payoutNairaPoints: 7463, payoutDataPoints: 552 },
};

export default function FaqPage() {
  const [cfg, setCfg] = useState<Cfg>(FALLBACK);
  useEffect(() => {
    fetch("/api/public-config").then(r => r.json()).then(d => {
      const c = d?.conversion, m = d?.minimums;
      setCfg({
        conv: c && c.points > 0 && c.usdt > 0 && c.mb > 0 ? c : FALLBACK.conv,
        mins: {
          payoutUsdtPoints: m?.payoutUsdtPoints > 0 ? m.payoutUsdtPoints : FALLBACK.mins.payoutUsdtPoints,
          payoutNairaPoints: m?.payoutNairaPoints > 0 ? m.payoutNairaPoints : FALLBACK.mins.payoutNairaPoints,
          payoutDataPoints: m?.payoutDataPoints > 0 ? m.payoutDataPoints : FALLBACK.mins.payoutDataPoints,
        },
      });
    }).catch(() => {});
  }, []);

  const qa: [string, string][] = [
    ["Is Blaze free to play?", "Yes. There is no deposit and no entry fee — including for the weekly tournament. Blaze is funded by advertising, so your rewards come from playing, not from paying."],
    ["How do I earn?", "Play any Blaze game and finish with a good score. Validated scores earn Blaze Tokens, credited to your account automatically."],
    ["What's the difference between tokens and points?", "Tokens are what games pay you. Tokens convert to points automatically once approved — and approval currently settles immediately, so converted points land straight away. Points are the balance you can actually convert to data, naira or USDT. Tokens themselves can't be cashed out. Note: how many points your tokens convert into depends on the quality of your gameplay."],
    ["When do my points arrive?", "As soon as your tokens convert, your points are credited and ready to use — there is no waiting period. To keep things fair, each game has a maximum you can earn per play, so rewards are paced by skill, not by grinding."],
    ["What can I convert points to?", `USDT to your crypto wallet, naira to your bank account, or mobile data to your phone. Mobile data payouts are for Nigerian numbers only. The current rate is ${cfg.conv.points.toLocaleString()} pts = ${cfg.conv.usdt} USDT = ${cfg.conv.mb.toLocaleString()} MB.`],
    ["What are the minimum payouts?", `USDT: ${cfg.mins.payoutUsdtPoints.toLocaleString()} points (5 USDT). Naira: ${cfg.mins.payoutNairaPoints.toLocaleString()} points (₦5,000). Mobile data: ${cfg.mins.payoutDataPoints.toLocaleString()} points (1 GB). Only Available points count toward a payout.`],
    ["Does refreshing the page earn anything?", "No — refreshing, reopening or idling on pages earns nothing at all. Only validated game plays earn tokens. Trying to farm the system (bots, multi-accounts, refresh tricks) gets the points invalidated and can close the account."],
    ["Can I have more than one account?", "No. One account per person and per device. It's how we keep the rewards fair for real players."],
    ["How does the weekly tournament work?", "Every score from every game climbs one weekly leaderboard. When the week ends, the top 20 players win USDT prizes from the pool Blaze sets for that week. No entry fee — just play."],
    ["How are payouts processed?", "Payouts are reviewed and processed manually by the Blaze team after checks, so they aren't instant. You'll see the status of every request in your payout history."],
    ["My tokens haven't converted yet — is something wrong?", "Probably not. Tokens convert once approved, and approval currently settles immediately — so if a token hasn't converted yet, it means it hasn't been approved yet. Check back shortly, and if it still hasn't moved, contact us via the Contact page and we'll check your account."],
    ["I still need help. How do I reach you?", "Use the Contact page — send your name, the email on your account and what happened, and the team will get back to you."],
  ];

  return (
    <PublicShell kicker="FAQ" title="Before you ask">
      <p style={{ color: "#EDE9FE", fontSize: 16, lineHeight: 1.6, marginTop: 10 }}>
        The short answers to everything players ask about earning, tokens, points, payouts and the tournament.
      </p>
      {qa.map(([q, a]) => (
        <details key={q} className="pub-faq">
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 22 }}>
        <a href="/contact" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Still stuck? Contact us</a>
        <a href="/account" style={{ background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.5)", color: "#fff", fontWeight: 800, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Go to the games</a>
      </div>
    </PublicShell>
  );
}
