import type { ReactNode } from "react";
import SiteFooter from "./SiteFooter";

// Bright Blaze shell for the public/site pages (Part 1): vivid gradient
// background, simple top bar, centred column, shared footer. Ad-free by
// design — never add ad slots to pages using this shell.
export default function PublicShell({ kicker, title, children }: { kicker: string; title: string; children: ReactNode }) {
  return (
    <>
      <style>{`
        body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 52%,#86198F 100%);background-attachment:fixed}
        .pub-wrap{width:min(860px,94vw);margin:0 auto;padding:26px 0 10px}
        .pub-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:26px}
        .pub-links{display:flex;gap:16px;flex-wrap:wrap;font-size:13.5px;font-weight:700}
        .pub-links a{color:#EDE9FE;text-decoration:none;padding:9px 2px}
        .pub-card{background:linear-gradient(165deg,rgba(255,255,255,.15),rgba(255,255,255,.05));border:1px solid rgba(255,255,255,.32);border-radius:18px;padding:20px;margin-top:16px}
        .pub-card h2{font-size:19px;margin:0 0 8px}
        .pub-card p,.pub-card li{color:#F1EFFF;font-size:15px;line-height:1.65}
        .pub-card ul{margin:8px 0 0;padding-left:20px}
        .pub-card li{margin:5px 0}
        details.pub-faq{background:#fff;border:1px solid #C7D2FE;border-radius:14px;margin-top:10px;box-shadow:0 8px 22px rgba(20,0,60,.25)}
        details.pub-faq summary{padding:15px 18px;font-weight:800;cursor:pointer;list-style:none;color:#1E1B4B;font-size:15.5px}
        details.pub-faq summary::-webkit-details-marker{display:none}
        details.pub-faq p{padding:0 18px 16px;color:#57507A;margin:0;font-size:14.5px;line-height:1.6}
        a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #FBBF24;outline-offset:2px;border-radius:6px}
        details.pub-faq summary:focus-visible{outline-color:#B45309}
      `}</style>
      <main className="pub-wrap">
        <div className="pub-nav">
          <a href="/" style={{ fontSize: 22, fontWeight: 800, color: "#fff", textDecoration: "none" }}>🔥 BLAZE<span style={{ color: "#FBBF24" }}>.</span></a>
          <nav className="pub-links">
            <a href="/account">Games</a>
            <a href="/tournament">Tournament</a>
            <a href="/about">About</a>
            <a href="/faq">FAQ</a>
            <a href="/contact">Contact</a>
          </nav>
        </div>
        <div style={{ color: "#FCD34D", fontWeight: 800, letterSpacing: 1.5, textTransform: "uppercase", fontSize: 12 }}>{kicker}</div>
        <h1 style={{ fontSize: 34, margin: "8px 0 4px", lineHeight: 1.1 }}>{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
