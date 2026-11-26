"use client";

// Standard Blaze ad slots — placement rules set by Emmanuel (26 Nov 2026,
// counts updated same day: he wants ~6-8+ units per page so revenue and
// user balances grow faster, provided data stays light and play is never
// disturbed):
//   - Homepage: NO ads, ever.
//   - Lobby (/account): a stack of 12 units at the BOTTOM only.
//   - Game pages, wallet, tournament, payouts: a small stack at the top
//     (2 units) and the main stack at the bottom (10 units) — 12 per page,
//     neatly arranged in a grid, never overlaying or interrupting gameplay.
//   - LIGHT above all: ads must never consume more data than users earn.
//     These placeholders are pure CSS/text (zero image/network weight).
//     When Part 8 plugs real networks into this component: small capped
//     creatives only, units lazy-load as they approach the viewport (a
//     stack of 8 rarely loads all 8), no autoplay video, no fast refresh —
//     the whole stack must still weigh far less than what users earn.
const PROMOS: { text: string; bg: string }[] = [
  { text: "🏆 Weekly Tournament — top 20 win USDT!", bg: "linear-gradient(90deg,#f59e0b,#ef4444)" },
  { text: "🫧 Bubble Shooter is NEW — play it now!", bg: "linear-gradient(90deg,#0ea5e9,#6366f1)" },
  { text: "📶 Convert points to free data — up to 3,072 MB per 1,000 pts", bg: "linear-gradient(90deg,#10b981,#0ea5e9)" },
  { text: "🧩 Maze Chase — outsmart the shades, clear the maze!", bg: "linear-gradient(90deg,#6366f1,#a855f7)" },
  { text: "🍉 Fruit Slash — slice combos, dodge the bombs!", bg: "linear-gradient(90deg,#ec4899,#f59e0b)" },
  { text: "💣 Minesweeper — clear the board for a +500 bonus", bg: "linear-gradient(90deg,#334155,#0ea5e9)" },
  { text: "🎨 Stroop Rush — how fast is your brain?", bg: "linear-gradient(90deg,#a855f7,#ec4899)" },
  { text: "🔥 Blaze — play, earn tokens, convert to USDT, naira or data", bg: "linear-gradient(90deg,#ef4444,#f59e0b)" },
  { text: "🧠 Pattern Recall — train your memory, earn tokens", bg: "linear-gradient(90deg,#06b6d4,#6366f1)" },
  { text: "⏱️ Perfect Timing — stop the bar dead centre!", bg: "linear-gradient(90deg,#f43f5e,#f59e0b)" },
  { text: "🏅 Climb the weekly ranks — top 20 get paid in USDT", bg: "linear-gradient(90deg,#8b5cf6,#ec4899)" },
  { text: "💱 Points → USDT, naira or data. Your choice.", bg: "linear-gradient(90deg,#0d9488,#84cc16)" },
];

export default function AdSlot({
  placement,
  count,
}: {
  placement: "top" | "bottom" | "lobby";
  count?: number;
}) {
  const n = count ?? (placement === "lobby" ? 12 : placement === "bottom" ? 10 : 2);
  return (
    <div
      data-ad-slot={placement}
      aria-label="Advertisements"
      style={{ margin: placement === "top" ? "10px 0 14px" : "14px 0 10px" }}
    >
      <div
        style={{
          fontSize: 9, letterSpacing: 1.5, fontWeight: 700,
          opacity: 0.55, marginBottom: 6, textTransform: "uppercase",
        }}
      >
        Advertisements
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {Array.from({ length: n }, (_, i) => {
          const promo = PROMOS[i % PROMOS.length];
          return (
            <div
              key={i}
              style={{
                flex: "1 1 150px", minHeight: 54, borderRadius: 12,
                display: "flex", alignItems: "center", justifyContent: "center",
                padding: "8px 10px", textAlign: "center", color: "#fff",
                background: promo.bg, boxShadow: "0 4px 12px rgba(0,0,0,.22)",
                position: "relative", overflow: "hidden",
                fontSize: 12.5, fontWeight: 700, lineHeight: 1.3,
              }}
            >
              <span style={{ position: "absolute", top: 3, left: 6, fontSize: 8, letterSpacing: 1, opacity: 0.75, fontWeight: 700 }}>
                AD
              </span>
              {promo.text}
            </div>
          );
        })}
      </div>
    </div>
  );
}
