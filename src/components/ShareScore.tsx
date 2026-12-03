"use client";

import { SITE_URL } from "@/lib/site";

// ShareScore — a WhatsApp share button for game result screens.
// Built by the Supervisor as a shared component (like AdSlot): game
// pages render <ShareScore game="Stroop Rush" score={5500} /> next to
// their Play again button. Pure link, no state, no tracking — the text
// is the player's own brag, prefilled for them to send or edit.
export default function ShareScore({ game, score }: { game: string; score: number }) {
  const text = encodeURIComponent(
    `I just scored ${score.toLocaleString()} on ${game} at Blaze 🔥 Play free, earn tokens and convert them to mobile data or USDT: ${SITE_URL}`
  );
  return (
    <a
      href={`https://wa.me/?text=${text}`}
      target="_blank"
      rel="noreferrer"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        background: "#25D366",
        color: "#052e16",
        fontWeight: 800,
        fontSize: 14,
        padding: "10px 18px",
        borderRadius: 999,
        textDecoration: "none",
      }}
    >
      <span aria-hidden="true">💬</span> Share on WhatsApp
    </a>
  );
}
