# Blaze — Build Plan

## Parts (each has its own chat; Blaze - Supervisor coordinates)
1. Foundation & Homepage — v1 built (prototype), integrated here as the landing page
2. Accounts & Anti-Farming — v1 built (prototype): register, simulated OTP, login, device fingerprint, 1 account per phone/device
3. Points Wallet & Conversions — v1 built (prototype): Pending/Available points, convert to USDT or MB
4. Game: Stroop Rush — v1 built (prototype, playable)
5. Game: Pattern Recall — v1 built (prototype, playable)
6. Game: Perfect Timing — building
7. Weekly Tournament & Leaderboard — building (top 20, USDT, tiered split)
8. Ads & Revenue — v1 built (prototype): rewarded-ad demo + internal revenue tracker
9. Payouts & Withdrawals — v1 built (prototype): USDT, naira bank, MB/data
10. Admin Panel — v1 built (prototype): settings, users, payout approvals

## Integration roadmap
- [x] Create GitHub repo and push the initial scaffold
- [ ] Connect repo to Vercel and confirm the blaze.vercel.app preview
- [ ] Port each part prototype into this codebase, one part at a time, reviewing on the live preview
- [ ] Add Supabase (accounts, points ledger) and a real OTP provider
- [ ] Add real ad network code, data provider and payout providers
- [ ] Custom domain when ready to launch

## Key rules
- Conversion anchor: 1,000 points = 0.5 USDT; MB equivalent is an admin setting (code fallback 1,854 MB per 1,000 points); final MB rate follows data provider per-GB price
- No hard earning cap. Safeguards: Pending -> Available hold, conversion against settled revenue only, anti-fraud circuit-breaker
- Never disclose the internal revenue-share percentage in user-facing copy

- Public config: GET /api/public-config serves conversion + minimums from admin_settings so static pages (homepage) display live rates instead of hardcoded ones.
