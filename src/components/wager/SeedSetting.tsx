"use client";

/**
 * SeedSetting — the shared BC.Game-style "Seed Setting" bottom sheet for the
 * per-user-seed wager games (Dice, Limbo, Coin Flip, Hi-Lo, Wheel, Plinko,
 * Mines, Keno, Tower Legend, Hash Dice). NOT for Crash / Double — their seeds
 * are per-round shared and already handled by their round fairness.
 *
 * MOUNT NOTE for game parts — render it next to the game's fairness area and
 * open it from a "Seed Setting" button there:
 *
 *   const [seedOpen, setSeedOpen] = useState(false);
 *   <button onClick={() => setSeedOpen(true)}>Seed Setting</button>
 *   <SeedSettingSheet
 *     token={token}                       // the same blaze_token Bearer token the game already holds
 *     game="limbo"                        // REQUIRED: this game's seed key (migration-016 per-game pairs)
 *     gameLabel="Limbo"                   // optional display name
 *     open={seedOpen}
 *     onClose={() => setSeedOpen(false)}
 *     onRotated={() => { void loadSeeds(); }}  // optional: refresh the game's own seed panel
 *   />
 *
 * Seed keys: dice, limbo, plinko, wheel, coin_flip, hi_lo, mines, hash_dice,
 * keno, tower_legend. Since migration-016 every game has its OWN seed pair
 * and nonce sequence — the sheet shows and rotates ONLY the pair of the game
 * it is mounted in. (Without a game prop it falls back to the retired legacy
 * shared pair; mounts must pass their key.)
 *
 * The sheet is fully self-contained: it reads GET /api/wager/seeds?game=…
 * and rotates via POST /api/wager/seeds/rotate { game, clientSeed }.
 * Rotation is refused server-side while a bet in THIS game is unsettled (the
 * bet finishes on the pair it started with); the old server seed is revealed
 * by the rotation response so old bets can be checked on /verify.
 */

import { useCallback, useEffect, useRef, useState } from "react";

type SeedsView = {
  serverSeedHash: string;
  clientSeed: string;
  nextNonce: number;
  nextServerSeedHash: string | null;
};

type Revealed = { serverSeed: string; serverSeedHash: string; clientSeed: string; bets: number };

const CLIENT_SEED_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function randomClientSeed(len = 16): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CLIENT_SEED_ALPHABET[b % CLIENT_SEED_ALPHABET.length]).join("");
}

const S = {
  overlay: {
    position: "fixed", inset: 0, zIndex: 90, background: "rgba(2,6,23,0.72)",
    display: "flex", alignItems: "flex-end", justifyContent: "center",
  } as React.CSSProperties,
  sheet: {
    background: "#1c1917", color: "#e7e5e4", width: "100%", maxWidth: 430,
    maxHeight: "92vh", overflowY: "auto", borderRadius: "18px 18px 0 0",
    padding: "18px 18px 22px", boxShadow: "0 -12px 40px rgba(0,0,0,0.5)",
  } as React.CSSProperties,
  titleRow: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 } as React.CSSProperties,
  title: { fontSize: 17, fontWeight: 800, color: "#fafaf9" } as React.CSSProperties,
  closeBtn: {
    background: "rgba(255,255,255,0.08)", border: "none", color: "#e7e5e4", width: 30, height: 30,
    borderRadius: 999, fontSize: 15, cursor: "pointer", lineHeight: 1,
  } as React.CSSProperties,
  banner: {
    background: "rgba(34,197,94,0.12)", border: "1px solid rgba(34,197,94,0.35)", color: "#bbf7d0",
    borderRadius: 12, padding: "10px 12px", fontSize: 12.5, lineHeight: 1.55, marginBottom: 14,
  } as React.CSSProperties,
  card: {
    background: "#292524", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 14,
    padding: "12px 14px", marginBottom: 12,
  } as React.CSSProperties,
  cardTitle: { fontSize: 12, fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#a8a29e", marginBottom: 10 } as React.CSSProperties,
  label: { fontSize: 12, color: "#a8a29e", marginBottom: 3 } as React.CSSProperties,
  hash: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5, color: "#fafaf9",
    wordBreak: "break-all", lineHeight: 1.5,
  } as React.CSSProperties,
  value: { fontSize: 13.5, color: "#fafaf9", wordBreak: "break-all" } as React.CSSProperties,
  row: { marginBottom: 10 } as React.CSSProperties,
  inputRow: { display: "flex", gap: 8, alignItems: "stretch" } as React.CSSProperties,
  input: {
    flex: 1, minWidth: 0, background: "#1c1917", border: "1px solid rgba(255,255,255,0.14)", borderRadius: 10,
    color: "#fafaf9", padding: "9px 11px", fontSize: 13.5, outline: "none",
  } as React.CSSProperties,
  regenBtn: {
    background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)", color: "#fafaf9",
    borderRadius: 10, width: 42, fontSize: 17, cursor: "pointer",
  } as React.CSSProperties,
  useBtn: {
    width: "100%", background: "#22c55e", color: "#052e16", border: "none", borderRadius: 12,
    padding: "13px 0", fontSize: 15, fontWeight: 800, cursor: "pointer", marginTop: 2,
  } as React.CSSProperties,
  err: { color: "#fca5a5", fontSize: 12.5, marginTop: 10, lineHeight: 1.5 } as React.CSSProperties,
  ok: { color: "#86efac", fontSize: 12.5, marginTop: 10, lineHeight: 1.5 } as React.CSSProperties,
  verifyLink: { color: "#4ade80", fontSize: 13, fontWeight: 700, textDecoration: "none" } as React.CSSProperties,
};

export default function SeedSettingSheet({
  token,
  game,
  gameLabel,
  open,
  onClose,
  onRotated,
}: {
  token: string | null;
  /** This game's seed key (migration-016 per-game pairs). See header for the key list. */
  game?: string;
  /** Optional display name shown under the title, e.g. "Limbo". */
  gameLabel?: string;
  open: boolean;
  onClose: () => void;
  onRotated?: () => void;
}) {
  const [seeds, setSeeds] = useState<SeedsView | null>(null);
  const [newClientSeed, setNewClientSeed] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const onRotatedRef = useRef(onRotated);
  onRotatedRef.current = onRotated;

  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(path, {
        ...init,
        cache: "no-store",
        headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    },
    [token],
  );

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    const { res, data } = await api(game ? `/api/wager/seeds?game=${encodeURIComponent(game)}` : "/api/wager/seeds");
    setLoading(false);
    if (!res.ok) {
      setError(data.error || "Could not load your seeds");
      return;
    }
    setSeeds({
      serverSeedHash: data.serverSeedHash,
      clientSeed: data.clientSeed,
      nextNonce: data.nextNonce,
      nextServerSeedHash: data.nextServerSeedHash ?? null,
    });
  }, [api, token, game]);

  useEffect(() => {
    if (!open) return;
    setRevealed(null);
    setError("");
    setNewClientSeed(randomClientSeed());
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  if (!open) return null;

  const clientSeedValid = /^[\x20-\x7E]{10,64}$/.test(newClientSeed.trim());

  async function useNewSeeds() {
    if (busy) return;
    setError("");
    if (!clientSeedValid) {
      setError("Client seed must be at least 10 characters (max 64, printable characters only).");
      return;
    }
    setBusy(true);
    const { res, data } = await api("/api/wager/seeds/rotate", {
      method: "POST",
      body: JSON.stringify({ clientSeed: newClientSeed.trim(), ...(game ? { game } : {}) }),
    });
    setBusy(false);
    if (!res.ok) {
      setError(data.error || "Could not rotate seeds");
      return;
    }
    setRevealed(data.revealed as Revealed);
    setSeeds({
      serverSeedHash: data.active.serverSeedHash,
      clientSeed: data.active.clientSeed,
      nextNonce: data.active.nextNonce,
      nextServerSeedHash: data.nextServerSeedHash ?? null,
    });
    setNewClientSeed(randomClientSeed());
    onRotatedRef.current?.();
    void load();
  }

  return (
    <div style={S.overlay} onClick={onClose} role="presentation">
      <div
        style={S.sheet}
        role="dialog"
        aria-modal="true"
        aria-label="Seed Setting"
        onClick={(e) => e.stopPropagation()}
        className="blaze-seed-sheet"
      >
        <div style={S.titleRow}>
          <span>
            <span style={S.title}>Seed Setting</span>
            {gameLabel || game ? (
              <span style={{ display: "block", fontSize: 12, color: "#a8a29e", marginTop: 2 }}>
                {gameLabel ?? game} — this game has its own seed pair
              </span>
            ) : null}
          </span>
          <button type="button" style={S.closeBtn} onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div style={S.banner}>
          You can set a new server seed and a new client seed — randomly generated, or customise your own
          client seed (at least 10 characters). When you switch, the number of bets (nonce) resets to zero,
          and your previous server seed is revealed so you can verify your old bets.
        </div>

        {!token ? (
          <p style={{ fontSize: 13.5, color: "#d6d3d1", lineHeight: 1.6 }}>
            Sign in to manage your seeds.
          </p>
        ) : loading && !seeds ? (
          <p style={{ fontSize: 13.5, color: "#a8a29e" }}>Loading your seeds…</p>
        ) : seeds ? (
          <>
            <div style={S.card}>
              <div style={S.cardTitle}>Current seeds</div>
              <div style={S.row}>
                <div style={S.label}>Server Seed (hash)</div>
                <div style={S.hash}>{seeds.serverSeedHash}</div>
              </div>
              <div style={S.row}>
                <div style={S.label}>Client Seed</div>
                <div style={S.value}>{seeds.clientSeed}</div>
              </div>
              <div>
                <div style={S.label}>Nonce</div>
                <div style={S.value}>{seeds.nextNonce}</div>
              </div>
            </div>

            <div style={S.card}>
              <div style={S.cardTitle}>New seeds</div>
              <div style={S.row}>
                <div style={S.label}>Server Seed (hash)</div>
                <div style={S.hash}>{seeds.nextServerSeedHash ?? "—"}</div>
              </div>
              <div style={S.row}>
                <div style={S.label}>Client Seed</div>
                <div style={S.inputRow}>
                  <input
                    style={S.input}
                    value={newClientSeed}
                    onChange={(e) => setNewClientSeed(e.target.value)}
                    maxLength={64}
                    aria-label="New client seed"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    style={S.regenBtn}
                    onClick={() => setNewClientSeed(randomClientSeed())}
                    aria-label="Generate a random client seed"
                    title="Generate a random client seed"
                  >
                    ↻
                  </button>
                </div>
                {newClientSeed.trim().length > 0 && !clientSeedValid ? (
                  <div style={{ ...S.err, marginTop: 6 }}>At least 10 characters.</div>
                ) : null}
              </div>
              <div>
                <div style={S.label}>Nonce</div>
                <div style={S.value}>0</div>
              </div>
            </div>

            <button type="button" style={{ ...S.useBtn, opacity: busy ? 0.6 : 1 }} onClick={useNewSeeds} disabled={busy}>
              {busy ? "Switching…" : "Use New Seeds"}
            </button>

            {error ? <div style={S.err}>{error}</div> : null}

            {revealed ? (
              <div style={{ ...S.card, marginTop: 12, borderColor: "rgba(34,197,94,0.4)" }}>
                <div style={S.cardTitle}>Previous seeds — now revealed</div>
                <div style={S.row}>
                  <div style={S.label}>Server Seed</div>
                  <div style={S.hash}>{revealed.serverSeed}</div>
                </div>
                <div style={S.row}>
                  <div style={S.label}>Client Seed</div>
                  <div style={S.value}>{revealed.clientSeed}</div>
                </div>
                <div style={S.row}>
                  <div style={S.label}>Bets made with this pair</div>
                  <div style={S.value}>{revealed.bets}</div>
                </div>
                <a
                  style={S.verifyLink}
                  href={`/verify?${game ? `game=${encodeURIComponent(game === "tower_legend" ? "tower" : game)}&` : ""}serverSeed=${encodeURIComponent(revealed.serverSeed)}&clientSeed=${encodeURIComponent(revealed.clientSeed)}`}
                >
                  Verify bets from this pair →
                </a>
              </div>
            ) : null}

            <div style={{ marginTop: 14, textAlign: "center" }}>
              <a style={S.verifyLink} href="/verify">
                Verify your bets →
              </a>
            </div>
          </>
        ) : (
          <>
            {error ? <div style={S.err}>{error}</div> : null}
            <div style={{ marginTop: 14, textAlign: "center" }}>
              <a style={S.verifyLink} href="/verify">
                Verify your bets →
              </a>
            </div>
          </>
        )}
      </div>
      <style>{`@media (min-width: 640px) { .blaze-seed-sheet { border-radius: 18px !important; margin-bottom: 24px; } }`}</style>
    </div>
  );
}
