// Shared game-card data for the lobby strip and the /games page.
// Each card carries its primary category (cat); the filter chips are
// generated from these categories, so chips and cards can never drift apart.
export const GAME_CARDS = [
  { cat: "Reaction", href: "/games/stroop-rush", art: "⚡", name: "Stroop Rush", tag: "REACTION · 60S", badge: "STREAK ×5", grad: "linear-gradient(140deg,#7c3aed,#db2777)" },
  { cat: "Memory", href: "/games/pattern-recall", art: "🧠", name: "Pattern Recall", tag: "MEMORY · LEVELS", badge: "ENDLESS", grad: "linear-gradient(140deg,#0f766e,#22c55e)" },
  { cat: "Precision", href: "/games/perfect-timing", art: "🎯", name: "Perfect Timing", tag: "PRECISION · 1 TAP", badge: "BONUS ×4", grad: "linear-gradient(140deg,#ea580c,#dc2626)" },
  { cat: "Arcade", href: "/games/bubble-shooter", art: "🫧", name: "Bubble Shooter", tag: "ARCADE · AIM & POP", badge: "NEW", grad: "linear-gradient(140deg,#2563eb,#06b6d4,#ec4899)" },
  { cat: "Arcade", href: "/games/bubble-blast", art: "🔮", name: "Bubble Blast", tag: "ARCADE · MARBLE CHAIN", badge: "NEW", grad: "linear-gradient(140deg,#7c3aed,#ec4899,#f59e0b)", sub: "Stop the marble chain · Match 3+ to pop" },
  { cat: "Logic", href: "/games/minesweeper", art: "💣", name: "Minesweeper", tag: "LOGIC · DODGE & CLEAR", badge: "NEW", grad: "linear-gradient(140deg,#334155,#ef4444)" },
  { cat: "Action", href: "/games/fruit-slash", art: "🍉", name: "Fruit Slash", tag: "ACTION · SLICE & COMBO", badge: "NEW", grad: "linear-gradient(140deg,#16a34a,#f97316)" },
  { cat: "Arcade", href: "/games/maze-chase", art: "👾", name: "Maze Chase", tag: "ARCADE · MAZE RUN", badge: "NEW", grad: "linear-gradient(140deg,#312e81,#7c3aed,#eab308)" },
  { cat: "Arithmetic", href: "/games/math-sprint", art: "➗", name: "Math Sprint", tag: "ARITHMETIC · SPEED", badge: "NEW", grad: "linear-gradient(140deg,#2563eb,#7c3aed)" },
  { cat: "Spot It", href: "/games/odd-one-out", art: "🔍", name: "Odd One Out", tag: "SPOT IT · FOCUS", badge: "NEW", grad: "linear-gradient(140deg,#0d9488,#84cc16)" },
  { cat: "Classic", href: "/games/snake", art: "🐍", name: "Snake", tag: "CLASSIC · SURVIVAL", badge: "NEW", grad: "linear-gradient(140deg,#14532d,#84cc16)" },
  { cat: "Quiz", href: "/games/trivia-quiz", art: "❓", name: "Trivia Quiz", tag: "QUIZ · KNOWLEDGE", badge: "NEW", grad: "linear-gradient(140deg,#9333ea,#0891b2)" },
  { cat: "Tournament", href: "/tournament", art: "🏆", name: "Tournament", tag: "WEEKLY · TOP 20", badge: "USDT PRIZES", grad: "linear-gradient(140deg,#b45309,#eab308)" },
  { cat: "Staking", href: "/games/crash", art: "🚀", name: "Crash", tag: "STAKING · MULTIPLIER", badge: "LIVE", grad: "linear-gradient(140deg,#dc2626,#f97316)", sub: "Stake points · Cash out in time" },
  { cat: "Staking", href: "/games/dice", art: "🎲", name: "Dice", tag: "STAKING · ROLL OVER", badge: "LIVE", grad: "linear-gradient(140deg,#b91c1c,#f97316)", sub: "Stake points · roll over to win" },
  { cat: "Staking", href: "/games/plinko", art: "🎯", name: "Plinko", tag: "STAKING · DROP & BOUNCE", badge: "LIVE", grad: "linear-gradient(140deg,#db2777,#9333ea)", sub: "Stake points · drop and bounce to win" },
  { cat: "Staking", href: "/games/wheel", art: "🎡", name: "Wheel", tag: "STAKING · SPIN", badge: "LIVE", grad: "linear-gradient(140deg,#d97706,#fde047)", sub: "Stake points · spin to win" },
  { cat: "Staking", href: "/games/limbo", art: "🚀", name: "Limbo", tag: "STAKING · MULTIPLIER", badge: "LIVE", grad: "linear-gradient(140deg,#6d28d9,#2563eb)", sub: "Stake points · beat the multiplier" },
  { cat: "Staking", href: "/games/coin-flip", art: "🪙", name: "Coin Flip", tag: "STAKING · HEADS OR TAILS", badge: "LIVE", grad: "linear-gradient(140deg,#065f46,#2dd4bf)", sub: "Stake points · heads or tails" },
  { cat: "Staking", href: "/games/hi-lo", art: "🃏", name: "Hi-Lo", tag: "STAKING · HIGHER OR LOWER", badge: "LIVE", grad: "linear-gradient(140deg,#3730a3,#06b6d4)", sub: "Stake points · higher or lower" },
  { cat: "Staking", href: "/games/mines", art: "💎", name: "Mines", tag: "STAKING · TILE PICK", badge: "LIVE", grad: "linear-gradient(140deg,#1e293b,#7c3aed)", sub: "Pick tiles, dodge the mines · Cash out anytime" },
  { cat: "Staking", href: "/games/keno", art: "🎱", name: "Keno", tag: "STAKING · NUMBER DRAW", badge: "LIVE", grad: "linear-gradient(140deg,#1d4ed8,#06b6d4)", sub: "Pick numbers, match the draw" },
  { cat: "Staking", href: "/games/hash-dice", art: "#️⃣", name: "Hash Dice", tag: "STAKING · HASH ROLL", badge: "LIVE", grad: "linear-gradient(140deg,#0ea5e9,#7c3aed)", sub: "Pick a payout · Roll under the hash" },
  { cat: "Staking", href: "/games/tower-legend", art: "🗼", name: "Tower Legend", tag: "STAKING · TOWER CLIMB", badge: "LIVE", grad: "linear-gradient(140deg,#78350f,#f59e0b)", sub: "Climb the tower · Dodge the traps" },
  { cat: "Staking", href: "/games/double", art: "🔴", name: "Double", tag: "STAKING · RED OR BLACK", badge: "LIVE", grad: "linear-gradient(140deg,#dc2626,#111827)", sub: "Stake points · red, black or diamond" },
];

export const CHIP_EMOJI: Record<string, string> = {
  "All games": "🔥", Reaction: "⚡", Memory: "🧠", Precision: "🎯", Arcade: "🕹️",
  Logic: "🧩", Action: "💥", Arithmetic: "➗", "Spot It": "🔍", Classic: "🎲",
  Quiz: "❓", Tournament: "🏆", Staking: "🚀",
};
