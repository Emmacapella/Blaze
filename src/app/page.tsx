export default function Home() {
  return (
    <main className="wrap">
      <div className="hero">
        <div className="logo">🔥 <span>BLAZE</span></div>
        <h1>Play. Earn points.<br /><span className="grad">Convert to data or USDT.</span></h1>
        <p className="sub">Light, skill-based games. Earn points as you play, convert them to mobile data or USDT — and compete in the weekly tournament where the top 20 win USDT prizes.</p>
      </div>

      <section className="grid" aria-label="How it works">
        <div className="card"><h3>1. Play</h3><p>Quick, skill-based games built for any phone: Stroop Rush, Pattern Recall and Perfect Timing.</p></div>
        <div className="card"><h3>2. Earn points</h3><p>Every game and rewarded ad earns you points. The more you play, the more you earn.</p></div>
        <div className="card"><h3>3. Convert</h3><p>Turn points into mobile data or USDT. Launch example rate: 1,000 points = 0.5 USDT = 3,072 MB. Rates are adjustable.</p></div>
      </section>

      <section className="grid" aria-label="Games and tournament">
        <div className="card"><span className="badge">COMING SOON</span><h3>Stroop Rush</h3><p>Pick the colour, not the word. A 60-second reaction battle.</p></div>
        <div className="card"><span className="badge">COMING SOON</span><h3>Pattern Recall</h3><p>Watch the pattern, repeat it back as it grows. Pure memory skill.</p></div>
        <div className="card"><span className="badge">COMING SOON</span><h3>Perfect Timing</h3><p>One tap. Stop it in the perfect zone. Closer means more points.</p></div>
        <div className="card"><span className="badge">WEEKLY</span><h3>Tournament</h3><p>Open to all players, every week. USDT prizes for the top 20 only.</p></div>
      </section>

      <footer>Blaze is in active development. This is the live preview build — pages and games are being added part by part.</footer>
    </main>
  );
}
