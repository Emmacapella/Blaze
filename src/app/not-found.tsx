import SiteFooter from "@/components/SiteFooter";

export const metadata = { title: "Page not found — Blaze" };

export default function NotFound() {
  return (
    <>
      <style>{`body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 52%,#86198F 100%);background-attachment:fixed}`}</style>
      <main style={{ width: "min(680px,94vw)", margin: "0 auto", padding: "70px 0 20px", textAlign: "center" }}>
        <div style={{ fontSize: 64 }}>🔥</div>
        <div style={{ fontFamily: "inherit", fontSize: 72, fontWeight: 900, lineHeight: 1, background: "linear-gradient(90deg,#FBBF24,#F472B6)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>404</div>
        <h1 style={{ fontSize: 26, margin: "10px 0 8px" }}>This page went up in smoke</h1>
        <p style={{ color: "#EDE9FE", fontSize: 15.5, lineHeight: 1.6, maxWidth: 440, margin: "0 auto" }}>
          The page you're looking for doesn't exist — it may have moved, or the link is wrong. The games, though, are very real.
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", marginTop: 22 }}>
          <a href="/" style={{ background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Back home</a>
          <a href="/account" style={{ background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.5)", color: "#fff", fontWeight: 800, padding: "13px 24px", borderRadius: 12, textDecoration: "none" }}>Go to the games lobby</a>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
