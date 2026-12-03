import PublicShell from "@/components/PublicShell";

export const metadata = {
  title: "Terms of Use — Blaze",
  description: "The rules of playing on Blaze: who can play, one account per device, how tokens and points work, payouts, and fair play.",
};

const SECTIONS: [string, string[]][] = [
  ["1. Who can play", [
    "You must be at least 18 years old, or the legal age for services like Blaze in your country, whichever is higher.",
    "By creating an account you confirm that you meet this requirement and that the details you give us are accurate.",
  ]],
  ["2. One account per device", [
    "Each person may hold one Blaze account, and one account is allowed per device. Creating or using multiple accounts — by any method — is not allowed.",
    "We use device fingerprinting and other checks to enforce this rule.",
  ]],
  ["3. Tokens and points", [
    "Games earn tokens for validated scores. Tokens convert to points automatically once approved. Note: how many points your tokens convert into depends on the quality of your gameplay.",
    "Tokens and points are not money and have no monetary value until they are converted through Blaze into mobile data, naira or USDT. They cannot be sold, transferred or exchanged outside Blaze.",
    "Points are credited as soon as your tokens convert — there is no waiting period. Each game has a maximum you can earn per play. Only credited points can be converted or paid out.",
  ]],
  ["4. Conversion and payouts", [
    "Conversion rates and the data bundles on offer are shown in the app and on the payouts page before you confirm. Rates can change; the rate shown at the moment you confirm a conversion is the rate that applies.",
    "Minimum payouts apply (currently 5 USDT for crypto, ₦5,000 for naira, and 1 GB for mobile data). Mobile data payouts are available for Nigerian numbers only.",
    "Payouts are reviewed and processed manually. Processing can take time, and a payout can be held or refused while we complete fraud checks.",
    "Conversion availability can vary — for example during maintenance or while checks are running — and a temporarily unavailable option is not a promise it will be available later at the same rate.",
  ]],
  ["5. Fair play and anti-fraud", [
    "Refreshing pages earns nothing. Only validated game plays earn tokens.",
    "Cheating, bots, scripts, score manipulation, refresh farming, multi-accounting or any attempt to earn rewards dishonestly is abuse.",
    "If we detect abuse, we may invalidate the points and tokens involved, withhold payouts, and close the account. Ledger records of invalidations are kept for audit.",
  ]],
  ["6. Weekly tournament", [
    "The tournament runs weekly and is open to all players at no entry fee. Scores from all games count toward one leaderboard.",
    "The top 20 players at the end of the week win USDT prizes. The prize pool for each week is set by Blaze and shown on the tournament page.",
    "Scores found to be invalid are removed, and rankings are recalculated. Blaze's decision on final standings is final.",
  ]],
  ["7. Changes to Blaze and these terms", [
    "We may add, change or remove games, features, rates and these terms at any time. Where a change is significant, we will note it on the site. Continuing to use Blaze after a change means you accept the updated terms.",
  ]],
  ["8. Liability", [
    "Blaze is provided \"as is\". To the maximum extent allowed by law, we are not liable for losses arising from downtime, delayed payouts caused by checks, incorrect details you provide (such as a wrong wallet address or phone number), or events outside our control.",
    "Nothing in these terms removes liability that cannot legally be removed.",
  ]],
  ["9. Contact", [
    "Questions about these terms? Reach the team through the Contact page.",
  ]],
];

export default function TermsPage() {
  return (
    <PublicShell kicker="Legal" title="Terms of Use">
      <p style={{ color: "#DDD6FE", fontSize: 13.5, marginTop: 8 }}>Last updated: 27 November 2026 · Plain language, no fine-print tricks. By using Blaze you agree to these terms.</p>
      {SECTIONS.map(([h, ps]) => (
        <div key={h} className="pub-card">
          <h2>{h}</h2>
          {ps.map((p) => <p key={p.slice(0, 24)} style={{ margin: "6px 0" }}>{p}</p>)}
        </div>
      ))}
    </PublicShell>
  );
}
