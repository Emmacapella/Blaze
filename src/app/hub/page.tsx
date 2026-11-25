const links: Array<[string, string, string]> = [
  ["/", "Homepage (Part 1)", "Landing page, converter, tournament teaser"],
  ["/account", "Account (Part 2)", "Register, OTP demo, device check"],
  ["/wallet", "Wallet (Part 3)", "Points, Pending/Available, convert"],
  ["/games/stroop-rush", "Stroop Rush (Part 4)", "Pick the colour, not the word"],
  ["/games/pattern-recall", "Pattern Recall (Part 5)", "Repeat the growing sequence"],
  ["/games/perfect-timing", "Perfect Timing (Part 6)", "Stop it in the perfect zone"],
  ["/tournament", "Tournament (Part 7)", "Weekly leaderboard, top 20 USDT"],
  ["/ads-demo", "Ads & Revenue demo (Part 8)", "Rewarded ad demo + internal tracker"],
  ["/payouts", "Payouts (Part 9)", "USDT, naira and data withdrawals"],
  ["/admin", "Admin Panel (Part 10)", "Internal: settings, users, payout queue"],
];
export default function Hub() {
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: "32px 20px", fontFamily: "system-ui" }}>
      <h1>🔥 Blaze — Integration Hub</h1>
      <p>Every part of Blaze, live on this site. Demo data until Supabase is wired.</p>
      <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 12 }}>
        {links.map(([href, title, desc]) => (
          <li key={href} style={{ border: "1px solid #333", borderRadius: 12, padding: "14px 16px" }}>
            <a href={href} style={{ fontWeight: 700, fontSize: 18 }}>{title}</a>
            <div style={{ opacity: 0.75, marginTop: 4 }}>{desc}</div>
          </li>
        ))}
      </ul>
    </main>
  );
}
