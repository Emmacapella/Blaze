"use client";

// Standard Blaze ad slot — placement rules set by Emmanuel (26 Nov 2026):
//   - Homepage: NO ads, ever.
//   - Lobby (/account): bottom area only.
//   - Game pages, wallet, tournament, payouts: one slim slot at the top
//     and one at the bottom, neatly arranged — never overlaying or
//     interrupting gameplay or content.
//   - LIGHT above all: ads must never consume more data than users earn.
//     This placeholder is pure CSS/text (zero image/network weight) and the
//     slot reserves a fixed height so pages never shift. When Part 8 plugs
//     real ad networks into this component, creatives must stay small
//     banner formats, lazy-loaded, no autoplay video, no fast refresh.
export default function AdSlot({ placement }: { placement: "top" | "bottom" | "lobby" }) {
  const isLobby = placement === "lobby";
  return (
    <div
      data-ad-slot={placement}
      aria-label="Advertisement"
      style={{
        minHeight: isLobby ? 92 : 56,
        borderRadius: 14,
        margin: placement === "top" ? "10px 0 14px" : "14px 0 10px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        padding: "10px 14px",
        textAlign: "center",
        color: "#fff",
        background: isLobby
          ? "linear-gradient(90deg,#0ea5e9,#6366f1,#a855f7)"
          : "linear-gradient(90deg,#f59e0b,#ef4444,#ec4899)",
        boxShadow: "0 6px 18px rgba(0,0,0,.25)",
        position: "relative",
        overflow: "hidden",
      }}
    >
      <span
        style={{
          position: "absolute", top: 4, left: 8, fontSize: 9,
          letterSpacing: 1.5, opacity: 0.75, fontWeight: 700,
        }}
      >
        AD
      </span>
      <span style={{ fontSize: isLobby ? 16 : 14, fontWeight: 800, lineHeight: 1.25 }}>
        {isLobby
          ? "🏆 Weekly Tournament — top 20 win USDT. Play any game to climb the board!"
          : "🔥 Blaze — play, earn tokens, convert to USDT, naira or data."}
      </span>
    </div>
  );
}
