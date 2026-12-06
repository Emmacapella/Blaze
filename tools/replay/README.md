# Million-round replay harness — Phase 1

Replays fixed-seed rounds through the repo's **own** wager engine
functions and proves each game's return-to-player matches its derived
value — the net that catches the next C2 (Hi-Lo skip) or Crash-tie
defect before it ships. Non-production tooling: nothing here is
imported by the app.

## Run

```
npm run replay              # full: 1M rounds/line (master seed A) + 250k x2 confirmation reps
npm run replay -- --fast    # 100k/line smoke run
npm run replay -- --selftest  # also prove the harness catches the C2 mutant
```

Exit code 1 on any failure. Every run writes `report.json`
(git-ignored) with per-line theory, simulated RTP, z-scores and
timings.

## Method

- **Theories are derived independently** in `games.mjs` — from counting
  arguments (Dice: exactly 100c of 10001 roll values win; Limbo/Crash:
  `P(result >= T) = 97/T` by inverting the published formula, the floor
  drops out of the win condition; Hi-Lo: exact enumeration over the 13
  dealt ranks with the published first-step multiplier
  `floor(1261/win)`) — never by calling the function under test. A
  changed constant or comparison in a lib moves the simulation away
  from the theory and fails the run.
- **Statistics:** per-line z-test with the *exact* theoretical
  variance (not sample variance), fail at |z| > 4, three fixed master
  seeds per line, all reps must pass.
- **Named cases** pin deterministic behaviour: known-answer vectors
  from the production docs (Dice 15.46, Limbo 14.80x, Crash round 70 =
  1.89x), the **Crash tie rule** (an auto-cashout set exactly at the
  crash point pays), and the **Hi-Lo C2 draw sequence** (a skip
  consumes a draw; the following guess resolves against the *next*
  index, never a redraw of the revealed card).
- **`--selftest`** replays the Hi-Lo skip line under the pre-fix C2
  draw rule (draw at `cards.length`) and requires the harness to flag
  the resulting ~100% win rate — proof the tests can fail.

## Semantics map (what the simulations model, and where the server does it)

All lines stake 100 points, payout cap 10,000 (the `wager` settings
defaults from migration-010); payouts go through the libs'
`payoutFor(stake, cents, cap)` exactly as `server.ts` settles them.

| Game | Simulation calls | Server path mirrored |
|---|---|---|
| Dice | `diceOutcome(seed, client, nonce, mode, chance)`; win -> `payoutFor(stake, outcome.payoutCents, cap)` | `advanceDiceBet` in `src/lib/wager/server.ts` |
| Limbo | `limboResultCents(rFor(seed, client, nonce))`; win iff `isLimboWin(result, T)` -> `payoutFor(stake, T, cap)` | `advanceLimboBet` |
| Crash | `roundCrashCents(seed, round, 100000)`; `planFromCrashCents(crash, stake, autoCents, cap)`; win iff `winCeilCents != null` (ties pay) | `advanceRoundBet` / `resolveCrash` |
| Hi-Lo | Miniature port of `stepHiLo` in `games.mjs` (`playHiLo`): deal at index 0, every draw (guess or skip) takes the next index, skip replaces the current card, equal rank wins both ways, multiplier via `stepMultiplierCents`, cash-out only after >= 1 correct guess | `stepHiLo` / `advanceHiLo` |

**Fidelity limit, stated plainly:** the pure engine libs run headless;
`server.ts` itself (Supabase-coupled) does not. The Hi-Lo port is a
deliberate miniature of `stepHiLo` — if that function's semantics
change, the port and this map must change with it. The statistical
lines verify the libs' maths under the modelled semantics; the named
cases pin the two semantics that already shipped as defects once.

Phase 1 covers Crash, Dice, Limbo, Hi-Lo. Phase 2 (planned): Wheel,
Plinko, Mines, Keno, Tower Legend, Coin Flip, Hash Dice, Double, plus
multi-step Hi-Lo strategies. Limbo targets above 100x are excluded at
stake 100 because the 10,000-point payout cap binds there by design —
that is server behaviour, not an engine error.
