# Supabase — Blaze backend

Blaze needs Supabase for everything that must be **real and shared**:

- **Accounts** — phone-number sign-up/login (Part 2)
- **Points wallet** — the ledger behind Pending / Available balances (Part 3)
- **Game scores** — validated scores feeding the weekly tournament (Parts 4–7)
- **Payouts** — USDT / naira / data requests and their status (Part 9)
- **Admin** — settings, user flags, payout approvals (Part 10)
- **Revenue** — internal estimated vs settled ad revenue (Part 8, internal only)

Until Supabase is connected, the integrated parts run on demo/local data,
clearly labelled. Pages and design do not change when we switch over —
only where the data comes from.

## Setup (one time, ~10 minutes, free tier)

1. Create a project at [supabase.com](https://supabase.com) named `blaze`.
2. In the project's **SQL Editor**, paste and run `supabase/schema.sql`.
3. In **Project Settings → API**, copy three values into **Vercel**
   (Project → Settings → Environment Variables) — never into GitHub or chat:
   - `NEXT_PUBLIC_SUPABASE_URL` — the Project URL
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` — the anon/public key
   - `SUPABASE_SERVICE_ROLE_KEY` — the service_role secret key
4. Tell Muse it's done; the parts get wired to the real database one by one.

## Later, at Part 2 integration

Phone OTP needs an SMS provider configured in Supabase Auth
(e.g. Termii or Twilio). That is a separate, later step with its own
small per-SMS cost; the demo OTP in Part 2 stands in until then.
