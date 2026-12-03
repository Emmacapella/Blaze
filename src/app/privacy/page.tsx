import PublicShell from "@/components/PublicShell";

export const metadata = {
  title: "Privacy Policy — Blaze",
  description: "How Blaze handles your data: what we collect, why, who processes it, and your choices.",
};

const SECTIONS: [string, string[]][] = [
  ["What we collect", [
    "Account details: your email address, display name and country, which you give us when you sign up.",
    "A device fingerprint: a code generated from basic device signals (such as browser, screen and timezone) used to enforce the one-account-per-device rule.",
    "Gameplay and ledger records: your scores, token and point movements, conversions and payout requests — the records your wallet and history are built from.",
    "Support messages you send through the Contact page.",
  ]],
  ["Why we use it", [
    "To run your account and show your real balances and history.",
    "To prevent fraud and multi-accounting, so rewards stay fair.",
    "To review and process the payouts you request (including the phone number, bank or wallet details you give us for a specific payout).",
    "To answer your support messages and improve Blaze.",
  ]],
  ["Cookies", [
    "Today Blaze uses only the storage needed to keep you signed in and remember your session on your device. We do not use advertising or tracking cookies of our own.",
    "If advertising partners are added in future, this policy will be updated before their cookies are used.",
  ]],
  ["Who processes your data", [
    "Supabase — our database and account provider, which stores your account and ledger records.",
    "Vercel — our hosting provider, which serves the website.",
    "In future, advertising partners may process limited data to serve and measure the ads that fund Blaze's rewards. They will be named here when added.",
    "We do not sell your personal data.",
  ]],
  ["How long we keep it", [
    "Account and ledger records are kept while your account is active, and afterwards only as long as needed for fraud prevention, payout records and legal obligations.",
    "Support messages are kept long enough to resolve your issue and spot repeat problems.",
  ]],
  ["Your rights", [
    "You can ask us for a copy of the personal data we hold about you, or ask us to delete your account and its data, through the Contact page. Some ledger records may need to be retained where the law or fraud prevention requires it — we will tell you if that applies.",
  ]],
  ["Changes and contact", [
    "If this policy changes significantly, we will note it on the site. Questions about privacy? Reach the team through the Contact page.",
  ]],
];

export default function PrivacyPage() {
  return (
    <PublicShell kicker="Legal" title="Privacy Policy">
      <p style={{ color: "#DDD6FE", fontSize: 13.5, marginTop: 8 }}>Last updated: 27 November 2026 · What Blaze collects, why, and the choices you have.</p>
      {SECTIONS.map(([h, ps]) => (
        <div key={h} className="pub-card">
          <h2>{h}</h2>
          {ps.map((p) => <p key={p.slice(0, 24)} style={{ margin: "6px 0" }}>{p}</p>)}
        </div>
      ))}
    </PublicShell>
  );
}
