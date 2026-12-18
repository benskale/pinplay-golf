// Dry-run harness for Shamble Team Points (owner spec Dec 18 2026).
// Runs the ACTUAL TS engines via esbuild bundle: config-scoring, game-logic,
// settlement. Point table: eagle 8 / birdie 4 / par 2 / bogey 1 / dbl 0 / trp+ -1.
import { scoreHoleWithConfig } from "../client/src/lib/config-scoring";
import { getGameStatus, getLeaderboard, GAME_DEFINITIONS } from "../client/src/lib/game-logic";
import { computeMainGameBalances } from "../client/src/lib/settlement";
import { presetToConfig } from "../client/src/lib/preset-mappings";


let total = 0, failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  total++;
  if (cond) console.log("  ✓", name);
  else { failed++; console.log("  ✗ FAIL:", name, detail); }
};

const players = ["Ben", "Nick", "Tom", "Sam"];
const teams = [["Ben", "Nick"], ["Tom", "Sam"]];
const SHAMBLE_CFG = presetToConfig({ gameType: "shamble", playerNames: players } as any)!;

const mkGame = (holeHistory: any[], settings: any = {}) => ({
  id: "g1", players, teams, gameType: "shamble", currentHole: holeHistory.length + 1,
  pars: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4],
  totalScores: {}, holeHistory, gameSettings: { shambleMode: "teamPoints", ...settings },
  handicaps: {}, stakes: 0,
});
const mkHistory = (strokesList: Record<string, number>[]) =>
  strokesList.map((strokes, i) => {
    const r = scoreHoleWithConfig(mkGame([]) as any, SHAMBLE_CFG, {
      hole: i + 1, par: 4, strokes, metadata: {},
    });
    return { hole: i + 1, strokes, points: r.pointDeltas, result: r.result, metadata: {} };
  });

// ── 1. POINT TABLE ────────────────────────────────────────────
console.log("\n1. POINT TABLE (par 4)");
const table: [number, number][] = [[2, 8], [3, 4], [4, 2], [5, 1], [6, 0], [7, -1], [9, -1]];
for (const [gross, expected] of table) {
  const r = scoreHoleWithConfig(mkGame([]) as any, SHAMBLE_CFG, {
    hole: 1, par: 4, strokes: { Ben: gross, Nick: 4, Tom: 4, Sam: 4 }, metadata: {},
  });
  ok(`gross ${gross} → ${expected} pts`, r.pointDeltas["Ben"] === expected, `got ${r.pointDeltas["Ben"]}`);
}
// floor is -1 (snowman on par 4 is 4 over → still -1, covered above with 9... wait 9=+5)
// 8 on par 4 = quadruple → -1
{
  const r = scoreHoleWithConfig(mkGame([]) as any, SHAMBLE_CFG, {
    hole: 1, par: 4, strokes: { Ben: 8, Nick: 4, Tom: 4, Sam: 4 }, metadata: {},
  });
  ok("quadruple bogey still -1 (floor)", r.pointDeltas["Ben"] === -1, `got ${r.pointDeltas["Ben"]}`);
}
// eagle+ (albatross 2 on par 5... test d<=-2 on par 5): hole-in-one 1 on par 3 = 8
{
  const r = scoreHoleWithConfig(mkGame([]) as any, SHAMBLE_CFG, {
    hole: 1, par: 3, strokes: { Ben: 1, Nick: 3, Tom: 3, Sam: 3 }, metadata: {},
  });
  ok("ace on par 3 caps at 8", r.pointDeltas["Ben"] === 8, `got ${r.pointDeltas["Ben"]}`);
}

// ── 2. TEAM SUM + BEST-BALL DEFAULT ──────────────────────────
console.log("\n2. TEAM SUM & MODE DEFAULT");
{
  const r = scoreHoleWithConfig(mkGame([]) as any, SHAMBLE_CFG, {
    hole: 1, par: 4,
    strokes: { Ben: 3, Nick: 5, Tom: 4, Sam: 6 }, metadata: {},
  });
  // Ben birdie 4 + Nick bogey 1 = +5; Tom par 2 + Sam double 0 = +2
  ok("team 1 hole total = +5 (4+1)", r.pointDeltas.Ben + r.pointDeltas.Nick === 5,
    `${r.pointDeltas.Ben}+${r.pointDeltas.Nick}`);
  ok("team 2 hole total = +2 (2+0)", r.pointDeltas.Tom + r.pointDeltas.Sam === 2,
    `${r.pointDeltas.Tom}+${r.pointDeltas.Sam}`);
  ok("result string shows team totals", r.result.includes("Ben+Nick +5") && r.result.includes("Tom+Sam +2"), r.result);
}
{
  // no gameSettings → best-ball default must be untouched
  const r = scoreHoleWithConfig({
    ...mkGame([]), gameSettings: {},
  } as any, SHAMBLE_CFG, {
    hole: 1, par: 4, strokes: { Ben: 4, Nick: 5, Tom: 3, Sam: 6 }, metadata: {},
  });
  ok("no mode set → best-ball fallback (team stroke copy)", r.pointDeltas.Ben === 4 && r.pointDeltas.Nick === 4,
    JSON.stringify(r.pointDeltas));
}

// ── 3. STATUS + LEADERBOARD ─────────────────────────────────
console.log("\n3. STATUS & LEADERBOARD");
{
  const hist = mkHistory([
    { Ben: 3, Nick: 5, Tom: 4, Sam: 6 },  // T1 +5, T2 +2
    { Ben: 4, Nick: 4, Tom: 4, Sam: 5 },  // T1 +4, T2 +3
  ]);
  const g = mkGame(hist);
  hist.forEach(h => players.forEach(p => {
    (g.totalScores as any)[p] = ((g.totalScores as any)[p] || 0) + h.points[p];
  }));
  const status = getGameStatus(g as any);
  ok("status shows Ben+Nick +9 vs Tom+Sam +5", status === "Ben+Nick +9 vs Tom+Sam +5 · 16 to play", status);
  const lb = getLeaderboard(g as any);
  ok("leaderboard: Ben +6 first (points, higher-better)", lb[0].player === "Ben" && lb[0].score === 6,
    `${lb[0].player} ${lb[0].score}`);
  ok("leaderboard displays +points", lb[0].displayScore === "+6", lb[0].displayScore);
  ok("leaderboard: Sam +1 last", lb[lb.length - 1].player === "Sam" && lb[lb.length - 1].score === 1);
}

// ── 4. SETTLEMENT (team points diff, zero-sum) ───────────────
console.log("\n4. SETTLEMENT");
{
  const hist = mkHistory([
    { Ben: 3, Nick: 5, Tom: 4, Sam: 6 },
    { Ben: 4, Nick: 4, Tom: 4, Sam: 5 },
  ]);
  const g = mkGame(hist, { pointValue: 1 });
  hist.forEach(h => players.forEach(p => {
    (g.totalScores as any)[p] = ((g.totalScores as any)[p] || 0) + h.points[p];
  }));
  const s = computeMainGameBalances(g as any, 1);
  // Team totals +9 vs +5 → diff 4, split /2 = 2 per member
  ok("team diff split: Ben +2", Math.abs((s.balances as any).Ben - 2) < 1e-9, JSON.stringify(s.balances));
  ok("zero-sum", players.reduce((a, p) => a + (s.balances as any)[p], 0) === 0, JSON.stringify(s.balances));
  ok("mode label", (s as any).mode === "shamble team points diff", (s as any).mode);
}

// ── 5. BACK-COMPAT: best-ball shamble settlement unchanged ───
console.log("\n5. BACK-COMPAT");
{
  const g = {
    ...mkGame([{ hole: 1, strokes: { Ben: 4, Nick: 4, Tom: 3, Sam: 3 }, points: {}, result: "", metadata: {} }]),
    gameSettings: { pointValue: 1 },  // no shambleMode → strokes vs field
  } as any;
  (g as any).totalScores = { Ben: 4, Nick: 4, Tom: 3, Sam: 3 };
  const s = computeMainGameBalances(g, 1);
  ok("best-ball shamble still 'strokes vs field'", (s as any).mode === "strokes vs field", (s as any).mode);
}
{
  ok("game definition lists both modes", (GAME_DEFINITIONS as any).shamble.detailedDescription.includes("Team Points"));
}

console.log(`\n${total - failed}/${total} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
