import { SITE_NAME, SUPPORT_PHONE_DISPLAY, SUPPORT_TELEGRAM_URL, SUPPORT_WHATSAPP_URL } from "@/lib/site";

// Shared footer for Blaze's public pages (homepage + about/faq/terms/
// privacy/contact). Other parts' pages keep their own bottom nav — do not
// render this there.
const COLS: { title: string; links: [string, string][] }[] = [
  { title: "Play", links: [["Games lobby", "/account"], ["Tournament", "/tournament"], ["Wallet", "/wallet"]] },
  { title: "Company", links: [["About", "/about"], ["FAQ", "/faq"], ["Contact", "/contact"]] },
  { title: "Legal", links: [["Terms", "/terms"], ["Privacy", "/privacy"]] },
];

export default function SiteFooter() {
  return (
    <footer style={{ background: "linear-gradient(180deg,#1E1B4B,#0D0824)", borderTop: "2px solid #DB2777", boxShadow: "0 -4px 30px rgba(219,39,119,.35)", color: "#C7D2FE", marginTop: 56 }}>
      <style>{`footer a:focus-visible{outline:3px solid #FBBF24;outline-offset:2px;border-radius:6px}`}</style>
      <div style={{ maxWidth: 1120, margin: "0 auto", padding: "34px 18px 26px", display: "flex", flexWrap: "wrap", gap: 28 }}>
        <div style={{ flex: "1 1 240px", minWidth: 220 }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: "#fff" }}>🔥 {SITE_NAME}<span style={{ color: "#FBBF24" }}>.</span></div>
          <p style={{ fontSize: 13.5, lineHeight: 1.6, margin: "10px 0 0", maxWidth: 300 }}>
            Quick, skill-based games that pay out in mobile data, naira and USDT. Funded by ads, not by your wallet.
          </p>
          <p style={{ fontSize: 13.5, lineHeight: 1.6, margin: "12px 0 0", maxWidth: 300 }}>
            Support: <span style={{ color: "#fff", fontWeight: 800 }}>{SUPPORT_PHONE_DISPLAY}</span>
            <span style={{ display: "flex", flexWrap: "wrap", gap: "0 14px" }}>
              <a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer" style={{ color: "#C7D2FE", fontWeight: 800, padding: "8px 0" }}>WhatsApp</a>
              <a href={SUPPORT_TELEGRAM_URL} target="_blank" rel="noreferrer" style={{ color: "#C7D2FE", fontWeight: 800, padding: "8px 0" }}>Telegram</a>
            </span>
          </p>
        </div>
        {COLS.map((col) => (
          <nav key={col.title} aria-label={col.title} style={{ flex: "0 1 150px", minWidth: 120 }}>
            <div style={{ color: "#fff", fontWeight: 800, fontSize: 13, letterSpacing: 1, textTransform: "uppercase", marginBottom: 10 }}>{col.title}</div>
            {col.links.map(([label, href]) => (
              <a key={href} href={href} style={{ display: "block", color: "#C7D2FE", textDecoration: "none", fontSize: 14, fontWeight: 600, padding: "10px 0" }}>{label}</a>
            ))}
          </nav>
        ))}
      </div>
      <div style={{ borderTop: "1px solid rgba(255,255,255,.14)", padding: "14px 18px 20px", textAlign: "center", fontSize: 12.5, color: "#A5B4FC" }}>
        © {new Date().getFullYear()} {SITE_NAME}. All rights reserved. · Play fair — one account per device.
      </div>
    </footer>
  );
}
