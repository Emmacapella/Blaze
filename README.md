# Blaze

Blaze is a reward-gaming platform: play light, innovative games, earn points, and convert points to mobile data (MB) or USDT.

**Tagline:** Play. Earn points. Convert to data or USDT.

## How it works
1. Play games (Stroop Rush, Pattern Recall, Perfect Timing)
2. Earn points from games and rewarded ads
3. Convert points to MB/data or USDT, or compete in the weekly tournament

## Locked decisions
- Points anchor (launch example, adjustable): **1,000 points = 0.005 USDT = 30.72 MB** (1 USDT = 200,000 points = 6,144 MB). Final MB rate depends on the data provider's per-GB price.
- Weekly tournament: open to all players, prizes in USDT, **top 20 only**.
- Safeguard model (no hard earning cap): points are Pending, then Available after a hold; conversion only against settled revenue share; anti-fraud circuit-breaker for abnormal activity.
- Anti-farming: phone verification (OTP), 1 account per phone, device fingerprinting / phone recognition.
- INTERNAL ONLY: users receive 45% of the ad revenue their account generates, as points. Never disclose this percentage in user-facing copy.

## Structure
- `src/app/` — the web app (frontend + backend API routes, deployed together on Vercel)
- `docs/` — planning documents
- `parts/` — status of the 10 build parts

## Deployment
Deployed on Vercel from this repository (frontend + backend together). Preview/production URL: blaze.vercel.app (no custom domain yet).
