"use client";
import { useState } from "react";

// Persistent "verify your email" banner (confirmation-link
// verification, Emmanuel, 3 Dec 2026). Mounted by the lobby and
// /profile only while /api/auth/me reports the account unverified;
// it disappears permanently once verified because the parent stops
// rendering it — there is no dismiss button on purpose.
export default function VerifyEmailBanner({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "wait">("idle");

  async function resend() {
    if (state === "sending" || state === "sent") return;
    setState("sending");
    const token = localStorage.getItem("blaze_token") ?? "";
    const r = await fetch("/api/auth/resend-confirmation", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    }).catch(() => null);
    if (r && r.status === 429) { setState("wait"); return; }
    setState(r && r.ok ? "sent" : "idle");
  }

  return (
    <div
      role="status"
      style={{
        background: "linear-gradient(120deg,#B45309,#D97706)", border: "1px solid #FCD34D",
        borderRadius: 14, padding: "13px 15px", color: "#FFFBEB",
        display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap",
      }}
    >
      <span style={{ fontSize: 24 }} aria-hidden="true">📧</span>
      <span style={{ flex: 1, minWidth: 200, fontSize: 13.5, lineHeight: 1.45 }}>
        <strong style={{ display: "block", fontSize: 14.5 }}>Verify your email to unlock payouts</strong>
        We sent a confirmation link to {email}. Click it to verify — you can keep playing meanwhile.
      </span>
      <button
        type="button"
        onClick={resend}
        disabled={state === "sending" || state === "sent"}
        style={{
          background: "#FFFBEB", color: "#92400E", border: "none", borderRadius: 10,
          padding: "10px 14px", fontWeight: 800, fontSize: 13.5, fontFamily: "inherit",
          cursor: state === "sending" || state === "sent" ? "default" : "pointer",
          opacity: state === "sending" ? 0.7 : 1, minHeight: 40,
        }}
      >
        {state === "sent" ? "✓ Link sent" : state === "sending" ? "Sending…" : state === "wait" ? "Wait a minute, then retry" : "Resend link"}
      </button>
    </div>
  );
}
