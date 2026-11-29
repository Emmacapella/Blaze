import { NextResponse } from "next/server";
import { wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/step — Coin Flip / Hi-Lo progression. Skeleton only: those
// engines ship in their own change-sets after passing their test gates.
export async function POST(req: Request) {
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  return NextResponse.json({ error: "This game is not available yet" }, { status: 400 });
}
