"use client";
import { useEffect, useState } from "react";
import PublicShell from "@/components/PublicShell";

type Conv = { points: number; usdt: number; mb: number };
const FALLBACK: Conv = { points: 1000, usdt: 0.5, mb: 1854 };

export default function AboutPage() {
  const [conv, setConv] = useState<Conv>(FALLBACK);
  useEffect(() => {
    fetch("/api/public-config").then(r => r.json()).then(d => {
      const c = d?.conversion;
      if (c && c.points > 0 && c.usdt > 0 && c.mb > 0) setConv({ points: c.points, usdt: c.usdt, mb: c.mb });
    }).catch(() => {});
  }, []);

  return (
    <PublicShell kicker="About Blaze" title="Small games. Real rewards.">
      <p style={{ color: "#EDE9FE", fontSize: 16.5, lineHeight: 1.65, marginTop: 10 }}>
        Blaze is a reward-gaming site built for players everywhere — especially players who feel every megabyte.
        You play quick, skill-based games, earn tokens for your scores, and turn those tokens into points you can
        cash out as <b>mobile data</b>, <b>naira</b> or <b>USDT</b>. No deposits, no entry fees — Blaze is funded by ads, not by your wallet.
      </p>

      <div className="pub-card">
        <h2>🎮 How it works</h2>
        <ul>
          <li><b>Play games.</b> Twelve light games — Stroop Rush, Pattern Recall, Perfect Timing, Bubble Shooter, Minesweeper, Fruit Slash, Maze Chase, Math Sprint, Odd One Out, Snake, Trivia Quiz and Bubble Blast. Short rounds, real skill, light on data.</li>
          <li><b>Earn tokens.</b> Every validated score earns Blaze Tokens, banked straight to your account.</li>
          <li><b>Tokens become points.</b> Tokens convert to points automatically once approved. Note: how many points your tokens convert into depends on the quality of your gameplay.</li>
          <li><b>Convert points.</b> Points are the balance you cash out: mobile data (Nigeria), naira to your bank, or USDT to your wallet.</li>
        </ul>
      </div>

      <div className="pub-card" style={{ background: "linear-gradient(140deg,#DB2777,#7C3AED 75%)" }}>
        <h2>💱 The conversion rate</h2>
        <p style={{ fontSize: 22, fontWeight: 900, color: "#FDE68A", margin: "4px 0" }}>
          {conv.points.toLocaleString()} pts = {conv.usdt} USDT = {conv.mb.toLocaleString()} MB
        </p>
        <p>That rate is read live from Blaze's settings, so what you see here is the rate in your wallet too. Points are credited as soon as your tokens convert — <b>no waiting period</b> — and are ready to convert straight away.</p>
      </div>

      <div className="pub-card">
        <h2>🏆 Weekly tournament</h2>
        <p>
          Every game score climbs one weekly leaderboard. When the timer ends, the <b>top 20 players win USDT prizes</b> —
          no entry fee, open to every player. Check the current standings any time on the tournament page.
        </p>
      </div>

      <div className="pub-card">
        <h2>🤝 Fair by design</h2>
        <ul>
          <li>One account per person and per device — rewards stay fair for real players.</li>
          <li>Scores are validated on our servers, never taken on the client's word.</li>
          <li>Refreshing pages earns nothing; farming or abuse gets points invalidated.</li>
          <li>Built light: Blaze runs fast on entry-level phones and sips data.</li>
        </ul>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 22 }}>
        <a href="/account" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Start playing — free</a>
        <a href="/faq" style={{ background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.5)", color: "#fff", fontWeight: 800, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Read the FAQ</a>
      </div>
    </PublicShell>
  );
}
