import type { Express } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { storage } from "./storage";
import { setupAuth } from "./auth";
import { insertGameSchema, updateGameSchema, wsMessageSchema, validatePlayers, sanitizePlayerName, insertTournamentSchema } from "@shared/schema";
import type { Game } from "@shared/schema";
import { db } from "./db";
import { eq } from "drizzle-orm";
import * as schema from "@shared/schema";
import { parseGameConfig, parseGameConfigWithAnswers, PRESET_CATALOG } from "./game-config-parser";

const gameConnections = new Map<string, Set<WebSocket>>();
const tournamentConnections = new Map<string, Set<WebSocket>>();

// 2026-12-11: repointed from the legacy /v1 base (degraded to pars-only) to the
// current /api/v1 base — full scorecards (holes_data with handicap_index) at no cost.
const GOLF_API_BASE = "https://api.opengolfapi.org/api/v1";

// Known course data overrides — corrects bad OpenGolfAPI data (wrong pars, missing handicap ranks)
// Add entries here when the API returns incorrect scorecard data for a course.
const COURSE_OVERRIDES: Record<string, { name: string; par: number; pars: number[]; hcpRanks: number[] }> = {
  // Baylands Golf Links (formerly Palo Alto Municipal GC), Palo Alto CA — pars in OpenGolfAPI but
  // no handicap row. Men's hdcp from GolfPass scorecard (cross-checks with course card).
  "021e3ee1-644d-4a21-a548-e56cd0122eb5": {
    name: "Baylands Golf Links",
    par: 72,
    pars: [5, 4, 5, 3, 4, 4, 4, 3, 5, 4, 4, 3, 5, 4, 3, 4, 3, 5],
    hcpRanks: [17, 3, 5, 15, 9, 1, 13, 11, 7, 2, 4, 16, 10, 8, 18, 6, 14, 12],
  },
  // Presidio Golf Course, San Francisco CA — OpenGolfAPI degraded to pars-only (no handicap row).
  // Data from the course's official scorecard PDF (presidiogolf.com, PGC AO2024 v01), men's hdcp row.
  "514d7002-95eb-415b-a7f8-babb1e35772e": {
    name: "Presidio Golf Course",
    par: 72,
    pars: [4, 5, 4, 3, 4, 4, 3, 4, 5, 5, 4, 4, 3, 4, 3, 4, 4, 5],
    hcpRanks: [7, 15, 1, 17, 13, 3, 5, 9, 11, 10, 4, 2, 12, 14, 16, 8, 6, 18],
  },
  // Rock Hill Country Club, Rock Hill SC — API returns all par-5 for holes 1-13 and no handicap data
  "56d19e5f-ed82-4cf3-b9d1-d6066decb863": {
    name: "Rock Hill Country Club",
    par: 72,
    pars: [4, 3, 5, 4, 4, 3, 5, 4, 4, 4, 4, 3, 5, 4, 5, 4, 3, 4],
    hcpRanks: [11, 17, 7, 9, 3, 13, 15, 1, 5, 8, 2, 10, 6, 4, 12, 18, 16, 14],
  },
  // StoneTree Golf Club, Novato CA — not in OpenGolfAPI at all; comes through as an OSM result only.
  // Data from the course's official scorecard, cross-verified greenskeeper.org + mscorecard.
  "osm-way-688542342": {
    name: "StoneTree Golf Club",
    par: 72,
    pars: [4, 4, 3, 4, 4, 5, 4, 3, 4, 3, 4, 5, 4, 5, 4, 5, 3, 4],
    hcpRanks: [15, 11, 17, 5, 3, 9, 7, 13, 1, 18, 14, 8, 12, 10, 2, 6, 16, 4],
  },
  // Peacock Gap Golf Club, San Rafael CA — OpenGolfAPI has pars but NO handicap row, so
  // handicap games fell back to sequential stroke indexes. Data from the course's printed
  // scorecard (read off the physical card on-site Oct 30, 2026); cross-checked against
  // flashcaddie.com and 18birdies.com, which agree on 16/18 holes but swap holes 6/9 vs
  // the printed card. Pars independently confirmed by flashcaddie + 18birdies + golflink.
  "f21695c0-00f3-414a-966b-0365e36b22ba": {
    name: "Peacock Gap Golf Club",
    par: 71,
    pars: [4, 4, 3, 5, 4, 3, 4, 5, 4, 3, 4, 5, 3, 5, 4, 3, 4, 4],
    hcpRanks: [7, 3, 9, 13, 1, 11, 15, 17, 5, 18, 2, 8, 6, 16, 12, 10, 14, 4],
  },
  // OSM duplicate of Peacock Gap that surfaces in course search with par 0 — same scorecard
  "osm-way-232461613": {
    name: "Peacock Gap Golf Club",
    par: 71,
    pars: [4, 4, 3, 5, 4, 3, 4, 5, 4, 3, 4, 5, 3, 5, 4, 3, 4, 4],
    hcpRanks: [7, 3, 9, 13, 1, 11, 15, 17, 5, 18, 2, 8, 6, 16, 12, 10, 14, 4],
  },
  // Foothills Golf Club, Phoenix AZ — OpenGolfAPI carries TWO rows for this course and BOTH
  // scorecards are wrong (pars sum to 68; course-level par 68 on the "Foothills Golf Club"
  // row, garbage phone 11219560899 marks it as a bad dedupe). Real par is 72 (course site,
  // GolfPass, TeeOff). Data read off the course's official scorecard PNG (thefoothillsgc.com,
  // men's HCP row); black-tee yardages cross-checked.
  "1564ebd1-4f1b-4757-9759-7f527f69e2ed": {
    name: "Foothills Golf Club",
    par: 72,
    pars: [4, 5, 4, 3, 4, 4, 3, 5, 4, 4, 4, 5, 3, 4, 4, 3, 5, 4],
    hcpRanks: [3, 7, 1, 17, 11, 15, 13, 9, 5, 6, 10, 12, 16, 14, 2, 18, 8, 4],
  },
  // Same physical course, second upstream row ("Foothills Golf Club (Phoenix)") — same
  // wrong scorecard, same fix.
  "ca481b87-356a-4beb-816c-03fbfea3e4ac": {
    name: "Foothills Golf Club",
    par: 72,
    pars: [4, 5, 4, 3, 4, 4, 3, 5, 4, 4, 4, 5, 3, 4, 4, 3, 5, 4],
    hcpRanks: [3, 7, 1, 17, 11, 15, 13, 9, 5, 6, 10, 12, 16, 14, 2, 18, 8, 4],
  },
};

/**
 * Self-heal strokes array from holeHistory.
 * Reconstructs each player's strokes array so it matches holeHistory exactly.
 * Returns the game object (mutates in place for efficiency on reads).
 */
function fixStrokes(game: Game): Game {
  if (!game.holeHistory || game.holeHistory.length === 0) return game;
  const fixed: Record<string, number[]> = {};
  for (const player of game.players) {
    fixed[player] = [];
  }
  for (const hole of game.holeHistory) {
    for (const [player, score] of Object.entries(hole.strokes)) {
      if (!fixed[player]) fixed[player] = [];
      fixed[player][hole.hole - 1] = score as number;
    }
  }
  // Fill any gaps with 0
  for (const player of game.players) {
    for (let i = 0; i < game.holeHistory.length; i++) {
      if (fixed[player][i] === undefined) fixed[player][i] = 0;
    }
  }
  game.strokes = fixed;
  return fixWolf5Points(game);
}

/**
 * Wolf 5-player rule change (Aug 22, 2026): no negative points — the losing
 * side scores 0 for the hole. Applied on read so games created under the old
 * zero-sum rule rescore automatically: per-hole points clamp at 0 and totals
 * recompute from the clamped history. Raw DB values are never rewritten.
 */
function fixWolf5Points(game: Game): Game {
  if (game.gameType !== "wolf_5" || !game.holeHistory || game.holeHistory.length === 0) return game;
  const totals: Record<string, number> = {};
  for (const player of game.players) totals[player] = 0;
  for (const hole of game.holeHistory) {
    if (hole.points) {
      for (const player of game.players) {
        const pts = Math.max(0, Number(hole.points[player]) || 0);
        hole.points[player] = pts;
        totals[player] = (totals[player] || 0) + pts;
      }
    }
  }
  game.totalScores = totals;
  return game;
}

/**
 * Net strokes under the client's handicap model (config-scoring.ts
 * configStrokesOnHole): diff-from-lowest, distributed across stroke
 * indexes, gross when the game's handicap play is off. Used by every
 * server-side scorer so the server and client always agree on results.
 */
function netStrokesForGame(game: Game, holeNumber: number, strokes: Record<string, number>): Record<string, number> {
  const players: string[] = game.players;
  const settings = (game as any).gameSettings || {};
  if (settings.useHandicap !== true) {
    const gross: Record<string, number> = {};
    players.forEach(p => { gross[p] = strokes[p] || 0; });
    return gross;
  }
  const handicaps = game.handicaps || {};
  const si = Array.isArray(game.strokeIndexes) && game.strokeIndexes.length === 18
    ? game.strokeIndexes
    : Array.from({ length: 18 }, (_, i) => i + 1);
  const lowest = Math.min(...players.map(p => handicaps[p] || 0));
  const net: Record<string, number> = {};
  for (const p of players) {
    const diff = Math.max(0, (handicaps[p] || 0) - lowest);
    const rank = si[holeNumber - 1] ?? holeNumber;
    const fullRounds = Math.floor(diff / 18);
    const remainder = diff % 18;
    const extra = remainder > 0 && rank <= remainder ? 1 : 0;
    net[p] = (strokes[p] || 0) - (fullRounds + extra);
  }
  return net;
}

/**
 * Server-side wolf hole scorer — exact port of the client's scoreWolf
 * (config-scoring.ts). Used by BOTH the stroke-edit rescorer and the
 * complete_hole handler so wolf points are computed by one implementation
 * on the server instead of trusted from the client.
 */
function scoreWolfHole(
  game: Game,
  holeNumber: number,
  strokes: Record<string, number>,
  wolfPlayer: string,
  wolfDecision: string,
): { points: Record<string, number>; result: string } {
  const players: string[] = game.players;
  const settings = (game as any).gameSettings || {};
  const s = netStrokesForGame(game, holeNumber, strokes);
  const deltas: Record<string, number> = {};
  players.forEach(p => { deltas[p] = 0; });

  const is3Player = players.length === 3;
  const is5Player = players.length === 5;
  const wolfStr = s[wolfPlayer] ?? 0;
  const nonWolves = players.filter(p => p !== wolfPlayer);
  const isSolo = wolfDecision === "alone" || wolfDecision === "blind";
  let result = "";

  if (is5Player) {
    // 5-player Wolf (wolf_5): no negative points — losing side scores 0.
    // Lone Wolf: wolf +4 or others +1 each. Team 2v3: pair +1.5 each or trio +1 each.
    // Best-ball ties push. Blind Wolf doubles.
    const mult = wolfDecision === "blind" ? 2 : 1;
    if (isSolo) {
      const bestOther = Math.min(...nonWolves.map(p => s[p] ?? 0));
      if (wolfStr < bestOther) {
        deltas[wolfPlayer] = 4 * mult;
        result = `${mult === 2 ? "BLIND " : ""}Lone Wolf wins +${4 * mult} (1v4)`;
      } else if (wolfStr > bestOther) {
        nonWolves.forEach(p => { deltas[p] = 1 * mult; });
        result = `${mult === 2 ? "BLIND " : ""}Lone Wolf loses · others +${1 * mult} each`;
      } else {
        result = "Lone Wolf · best ball tied — push";
      }
    } else {
      const partner = wolfDecision;
      const pair = [wolfPlayer, partner];
      const trio = players.filter(p => !pair.includes(p));
      const pairBest = Math.min(s[wolfPlayer] ?? 0, s[partner] ?? 0);
      const trioBest = Math.min(...trio.map(p => s[p] ?? 0));
      if (pairBest < trioBest) {
        pair.forEach(p => { deltas[p] = 1.5 * mult; });
        result = `Wolf + ${partner} · pair wins +${1.5 * mult}`;
      } else if (trioBest < pairBest) {
        trio.forEach(p => { deltas[p] = 1 * mult; });
        result = `Trio wins +${1 * mult} each`;
      } else {
        result = `Wolf + ${partner} · best balls tied — push`;
      }
    }
    return { points: deltas, result };
  }

  // 3/4-player Wolf (classic zero-sum rules)
  if (isSolo) {
    const bestOther = Math.min(...nonWolves.map(p => s[p] ?? 0));
    const baseWinPts = settings.wolfWinAlone ?? (is3Player ? 2 : 3);
    const baseLosePts = settings.wolfWinTeam ?? 1;
    const winPts = wolfDecision === "blind" ? baseWinPts * 2 : baseWinPts;
    const losePts = wolfDecision === "blind" ? baseLosePts * 2 : baseLosePts;
    if (wolfStr < bestOther) {
      deltas[wolfPlayer] = winPts;
    } else if (wolfStr > bestOther) {
      nonWolves.forEach(p => { deltas[p] = losePts; });
    }
  } else {
    const partner = wolfDecision;
    if (is3Player) {
      const wolfTeamBest = Math.min(s[wolfPlayer] ?? 0, s[partner] ?? 0);
      const lonePlayer = nonWolves.find(p => p !== partner)!;
      const loneStr = s[lonePlayer] ?? 0;
      const teamWinPts = settings.wolfWinTeam ?? 1;
      const loneWinPts = settings.wolfWinAlone ?? 2;
      if (wolfTeamBest < loneStr) {
        deltas[wolfPlayer] = teamWinPts;
        deltas[partner] = teamWinPts;
      } else if (wolfTeamBest > loneStr) {
        deltas[lonePlayer] = loneWinPts;
      }
    } else {
      const wolfTeam = [wolfPlayer, partner];
      const otherTeam = players.filter(p => !wolfTeam.includes(p));
      const wolfBest = Math.min(...wolfTeam.map(p => s[p] ?? 0));
      const otherBest = Math.min(...otherTeam.map(p => s[p] ?? 0));
      const teamWinPts = settings.wolfWinTeam ?? 1;
      if (wolfBest < otherBest) {
        wolfTeam.forEach(p => { deltas[p] = teamWinPts; });
      } else if (wolfBest > otherBest) {
        otherTeam.forEach(p => { deltas[p] = teamWinPts; });
      } else {
        const wolfSecond = wolfTeam.find(p => (s[p] ?? 0) !== wolfBest) ?? wolfTeam[0];
        const otherSecond = otherTeam.find(p => (s[p] ?? 0) !== otherBest) ?? otherTeam[0];
        if ((s[wolfSecond] ?? 0) < (s[otherSecond] ?? 0)) {
          wolfTeam.forEach(p => { deltas[p] = 1; });
        } else if ((s[otherSecond] ?? 0) < (s[wolfSecond] ?? 0)) {
          otherTeam.forEach(p => { deltas[p] = 1; });
        }
      }
    }
  }

  const wolfPts = deltas[wolfPlayer];
  const totalPts = Object.values(deltas).reduce((a: number, b: number) => a + b, 0);
  if (is3Player) {
    if (totalPts === 0) {
      result = "Tie — no points";
    } else if (isSolo) {
      const multiplier3 = wolfDecision === "blind" ? 2 : 1;
      result = wolfPts > 0
        ? `Wolf ${wolfDecision === "blind" ? "BLIND " : ""}alone wins (+${(settings.wolfWinAlone ?? 2) * multiplier3})`
        : `Team wins (+${(settings.wolfWinTeam ?? 1) * multiplier3} each)`;
    } else {
      result = wolfPts > 0
        ? `Wolf + ${wolfDecision} win (+1 each)`
        : `${nonWolves.find(p => p !== wolfDecision)} wins (+2)`;
    }
  } else {
    if (totalPts === 0) {
      result = isSolo
        ? `Wolf ${wolfDecision === "blind" ? "BLIND " : ""}alone · Tie`
        : `Wolf + ${wolfDecision} · Tie`;
    } else if (isSolo) {
      const multiplier = wolfDecision === "blind" ? 2 : 1;
      result = wolfPts > 0
        ? `Wolf ${wolfDecision === "blind" ? "BLIND " : ""}alone · Wolf wins (+${(settings.wolfWinAlone ?? 3) * multiplier})`
        : `Wolf ${wolfDecision === "blind" ? "BLIND " : ""}alone · Team wins (+${(settings.wolfWinTeam ?? 1) * multiplier} each)`;
    } else {
      result = wolfPts > 0
        ? `Wolf + ${wolfDecision} · Wolf's team wins (+1)`
        : `Wolf + ${wolfDecision} · Opponents win (+1)`;
    }
  }

  return { points: deltas, result };
}

function isWolfGameType(gameType: string): boolean {
  return gameType === "wolf" || gameType === "wolf_3" || gameType === "wolf_5";
}

/**
 * wolf_5 finale wolf selection (user rule, Aug 22): the player currently in
 * LAST place by wolf points takes holes 16-18, re-evaluated before every
 * hole. Ties for last alternate — fewest prior finale assignments wins, never
 * the same player twice straight while another tied-last player is
 * available, rotation order breaks any remaining tie.
 */
function selectFinaleWolf(players: string[], standings: Record<string, number>, priorFinale: string[]): string {
  const minScore = Math.min(...players.map(p => standings[p] || 0));
  const tiedForLast = players.filter(p => (standings[p] || 0) === minScore);
  if (tiedForLast.length === 1) return tiedForLast[0];
  const lastAssigned = priorFinale[priorFinale.length - 1];
  let candidates = tiedForLast.filter(p => p !== lastAssigned);
  if (candidates.length === 0) candidates = tiedForLast;
  candidates = [...candidates].sort((a, b) => {
    const ca = priorFinale.filter(x => x === a).length;
    const cb = priorFinale.filter(x => x === b).length;
    return ca !== cb ? ca - cb : players.indexOf(a) - players.indexOf(b);
  });
  return candidates[0];
}

/**
 * Recalculate a single hole after stroke edit.
 * Returns a partial update object for storage.updateGame().
 * - Replaces the holeHistory entry with new strokes
 * - Recalculates points for that hole using calcHoleResult logic
 * - Recomputes totalScores from all holeHistory entries
 * - Updates the strokes array
 */
function recalculateHole(game: Game, holeNumber: number, newStrokes: Record<string, number>) {
  const holeIdx = game.holeHistory.findIndex(h => h.hole === holeNumber);
  if (holeIdx === -1) throw new Error(`Hole ${holeNumber} not found in history`);

  // Update strokes array for all players
  const updatedStrokes = { ...game.strokes };
  for (const [player, strokeCount] of Object.entries(newStrokes)) {
    if (!updatedStrokes[player]) updatedStrokes[player] = [];
    while (updatedStrokes[player].length < holeNumber) updatedStrokes[player].push(0);
    updatedStrokes[player][holeNumber - 1] = strokeCount;
  }

  // Recalculate points for this hole
  const oldEntry = game.holeHistory[holeIdx];
  const scored = recalcHolePoints(game, holeNumber, newStrokes, oldEntry);
  const newEntry = {
    ...oldEntry,
    strokes: newStrokes,
    points: scored.points,
    result: scored.result,
  };

  // Replace the entry
  const newHistory = [...game.holeHistory];
  newHistory[holeIdx] = newEntry;

  // Recompute totalScores from scratch
  // wolf_5 (Aug 22, 2026 rule): losing side scores 0 — clamp per-hole points at 0
  const totalScores: Record<string, number> = {};
  for (const player of game.players) totalScores[player] = 0;
  for (const hole of newHistory) {
    for (const [player, pts] of Object.entries(hole.points)) {
      const val = game.gameType === "wolf_5" ? Math.max(0, pts as number) : (pts as number);
      totalScores[player] = (totalScores[player] || 0) + val;
    }
  }

  return {
    strokes: updatedStrokes,
    holeHistory: newHistory,
    totalScores,
  };
}

/**
 * Recalculate points for a single hole based on game type and new strokes.
 * Wolf games re-derive points from the stored wolf metadata (wolfPlayer,
 * wolfDecision) using the same scorer as live hole completion, so editing
 * strokes on a wolf hole keeps the wolf point structure. Every other
 * format mirrors its client scorer (config-scoring.ts): match-play shapes
 * award +1 to the winning side only (the old generic winner-takes-all
 * redistribution produced ±N entries that never match real scoring and
 * corrupted team games). Metadata-driven formats keep their original
 * points — strokes alone cannot re-derive them.
 */
function recalcHolePoints(
  game: Game,
  holeNumber: number,
  newStrokes: Record<string, number>,
  oldEntry: Game["holeHistory"][number],
): { points: Record<string, number>; result: string } {
  const meta = (oldEntry as any).metadata || {};
  if (isWolfGameType(game.gameType) && meta.wolfPlayer && meta.wolfDecision) {
    return scoreWolfHole(game, holeNumber, newStrokes, meta.wolfPlayer, meta.wolfDecision);
  }
  // Net strokes under the client's model: handicap strokes only when the
  // game's useHandicap flag is on, diff-from-lowest across stroke indexes.
  // (The old raw-handicap netting — 1 stroke whenever hc >= strokeIdx —
  // over-awarded strokes and is gone.)
  const s = netStrokesForGame(game, holeNumber, newStrokes);
  const players: string[] = game.players;
  const teams: string[][] = (game as any).teams || [];
  const par = game.pars?.[holeNumber - 1] || 4;
  const deltas: Record<string, number> = {};
  players.forEach(p => { deltas[p] = 0; });
  const first = (n: string) => n.split(" ")[0];
  const twoTeams = teams.length >= 2
    ? [teams[0], teams[1]]
    : [players.slice(0, Math.ceil(players.length / 2)), players.slice(Math.ceil(players.length / 2))];
  const preserve = () => ({ points: oldEntry.points, result: oldEntry.result });

  switch (game.gameType) {
    // ── Individual match play: winner +1, loser 0, halved 0 ──────────────
    case "match_play":
    case "nassau":
    case "best_ball_2": {
      const [p1, p2] = players;
      if (s[p1] < s[p2]) { deltas[p1] = 1; return { points: deltas, result: `${first(p1)} wins hole` }; }
      if (s[p2] < s[p1]) { deltas[p2] = 1; return { points: deltas, result: `${first(p2)} wins hole` }; }
      return { points: deltas, result: "Halved" };
    }

    // ── Team match play (2v2 best ball): winning team +1 each, halved 0 ──
    case "best_ball_4":
    case "nassau_4": {
      const bestA = Math.min(...twoTeams[0].map(p => s[p] ?? 99));
      const bestB = Math.min(...twoTeams[1].map(p => s[p] ?? 99));
      if (bestA < bestB) {
        twoTeams[0].forEach(p => { deltas[p] = 1; });
        return { points: deltas, result: `Team ${twoTeams[0].map(first).join("+")} wins hole` };
      }
      if (bestB < bestA) {
        twoTeams[1].forEach(p => { deltas[p] = 1; });
        return { points: deltas, result: `Team ${twoTeams[1].map(first).join("+")} wins hole` };
      }
      return { points: deltas, result: "Halved" };
    }

    // ── Multi-team best ball: sole-lowest team +1 each, ties 0 ───────────
    case "team_best_ball": {
      const teamList = teams.length >= 2 ? teams : twoTeams;
      const bests = teamList.map(t => Math.min(...t.map(p => s[p] ?? 99)));
      const best = Math.min(...bests);
      const winningTeams = teamList.filter((t, i) => bests[i] === best);
      if (winningTeams.length === 1) {
        winningTeams[0].forEach(p => { deltas[p] = 1; });
        return { points: deltas, result: `${winningTeams[0].map(first).join("+")} wins` };
      }
      return { points: deltas, result: `Tied at ${best}` };
    }

    // ── Skins: sole winner takes the originally-awarded amount; ties carry ─
    case "skins":
    case "skins_3":
    case "skins_4": {
      const minStr = Math.min(...players.map(p => s[p] ?? 99));
      const winners = players.filter(p => s[p] === minStr);
      if (winners.length === 1) {
        // Keep the hole's original skin value (carry-ins included). If the
        // original was a tie, fall back to 1 skin — re-chaining downstream
        // carries is out of scope for a single-hole edit.
        const oldAward = Object.entries(oldEntry.points || {})
          .reduce((a, [, v]) => a + Math.max(0, Number(v) || 0), 0);
        deltas[winners[0]] = Math.max(1, oldAward);
        return { points: deltas, result: `${first(winners[0])} wins ${deltas[winners[0]]} skin${deltas[winners[0]] > 1 ? "s" : ""}` };
      }
      return { points: deltas, result: "Tie — skins carry" };
    }

    // ── Stroke play: points are (net) stroke counts ──────────────────────
    case "stroke_play": {
      players.forEach(p => { deltas[p] = s[p] ?? 0; });
      return { points: deltas, result: players.map(p => `${first(p)}: ${deltas[p]}`).join(" · ") };
    }

    // ── Team stroke formats: every member carries the team score ────────
    case "scramble":
    case "shamble":
    case "team_scramble":
    case "alternate_shot_4": {
      const teamList = teams.length >= 2 ? teams : twoTeams;
      teamList.forEach(t => {
        const teamScore = s[t[0]] ?? 0;
        t.forEach(p => { deltas[p] = teamScore; });
      });
      return { points: deltas, result: teamList.map(t => `${t.map(first).join("+")} ${s[t[0]] ?? 0}`).join(" vs ") };
    }
    case "alternate_shot": {
      players.forEach(p => { deltas[p] = s[p] ?? 0; });
      return { points: deltas, result: players.map(p => `${first(p)}: ${deltas[p]}`).join(" | ") };
    }

    // ── Points tables on net-vs-par ────────────────────────────────────
    case "par_birdie": {
      players.forEach(p => {
        const diff = (s[p] ?? par) - par;
        deltas[p] = diff <= -2 ? 4 : diff === -1 ? 2 : diff === 0 ? 1 : 0;
      });
      return { points: deltas, result: players.map(p => `${first(p)}: ${deltas[p]}pt`).join(" · ") };
    }
    case "stableford": {
      const table: Record<string, number> = { "-3": 6, "-2": 5, "-1": 4, "0": 3, "1": 2, "2": 1 };
      players.forEach(p => { deltas[p] = table[String((s[p] ?? par) - par)] ?? 0; });
      return { points: deltas, result: players.map(p => `${first(p)}: ${deltas[p]}pt`).join(" · ") };
    }

    // ── Hammer: winner +mult×losers, losers −mult; multiplier from meta ──
    case "hammer": {
      const mult = Number(meta.hammerValue) || 1;
      const minStr = Math.min(...players.map(p => s[p] ?? 99));
      const winners = players.filter(p => s[p] === minStr);
      if (winners.length === 1) {
        const losers = players.filter(p => p !== winners[0]);
        deltas[winners[0]] = mult * losers.length;
        losers.forEach(p => { deltas[p] = -mult; });
        return { points: deltas, result: `${first(winners[0])} wins${mult > 1 ? ` (×${mult} Hammer)` : ""}` };
      }
      return { points: deltas, result: "Tie — no winner" };
    }

    // ── Sixes family (3 players): rotating 2v1 ──────────────────────────
    case "sixes":
    case "split_sixes": {
      if (players.length !== 3) return preserve();
      const seg = holeNumber <= 6 ? 0 : holeNumber <= 12 ? 1 : 2;
      const teamPairs: [number, number][] = [[0, 1], [0, 2], [1, 2]];
      const [t0, t1] = teamPairs[seg];
      const loneSeg = [2, 1, 0][seg];
      const team = [players[t0], players[t1]];
      const lone = players[loneSeg];
      const teamBest = Math.min(s[team[0]] ?? 99, s[team[1]] ?? 99);
      const loneStr = s[lone] ?? 99;
      if (teamBest < loneStr) {
        team.forEach(p => { deltas[p] = 1; });
        return { points: deltas, result: `${team.map(first).join("+")} win hole` };
      }
      if (loneStr < teamBest) {
        deltas[lone] = 2;
        return { points: deltas, result: `${first(lone)} wins hole (+2)` };
      }
      return { points: deltas, result: "Halved" };
    }

    // ── Nine-point (3 players): 5/3/1 with tie groups splitting ─────────
    case "nine_point": {
      const sorted = [...players].sort((a, b) => (s[a] ?? 99) - (s[b] ?? 99));
      const base = [5, 3, 1];
      const scored = sorted.map((p, i) => ({ name: p, strokes: s[p] ?? 99, base: base[i] }));
      const groups: { players: string[]; total: number }[] = [];
      let gi = 0;
      while (gi < scored.length) {
        const gp = [scored[gi].name];
        let gj = gi + 1;
        while (gj < scored.length && scored[gj].strokes === scored[gi].strokes) { gp.push(scored[gj].name); gj++; }
        groups.push({ players: gp, total: scored.slice(gi, gj).reduce((a2, x) => a2 + x.base, 0) });
        gi = gj;
      }
      groups.forEach(g => {
        const share = g.total / g.players.length;
        g.players.forEach(p => { deltas[p] = Math.round(share * 10) / 10; });
      });
      return { points: deltas, result: players.map(p => `${first(p)}: ${deltas[p]}pt`).join(" · ") };
    }

    // Metadata-driven formats (bingo-bango-bongo, dots/junk, banker,
    // vegas) and unknown types: keep the original points — strokes alone
    // cannot re-derive them, and redistribution would corrupt the entry.
    default:
      return preserve();
  }
}


/**
 * Self-healing course cache: when a game starts with a course and NON-DEFAULT
 * hole handicap rankings (from an override, an upstream API with real data, or
 * the player's manual entry), remember them for that course. Future games on
 * the same course auto-fill even if upstream data degrades.
 */
async function rememberCourseProfile(courseName: string, city: string, state: string, pars: number[] | undefined, strokeIndexes: number[] | undefined, source = "community") {
  try {
    if (!courseName || !Array.isArray(strokeIndexes) || strokeIndexes.length !== 18) return;
    const isDefault = strokeIndexes.every((v, i) => v === i + 1);
    if (isDefault) return; // never learn the 1-18 fallback as "truth"
    const key = `${courseName.trim().toLowerCase()}|${(city || "").trim().toLowerCase()}`;
    await storage.upsertCourseProfile({
      courseKey: key,
      name: courseName.trim(),
      city: (city || "").trim(),
      state: (state || "").trim(),
      pars: Array.isArray(pars) && pars.length === 18 ? pars : undefined,
      hcpRanks: strokeIndexes,
      source,
    });
  } catch (e) {
    console.error("course profile cache write failed:", e);
  }
}

async function fetchGolfApi(path: string) {
  const res = await fetch(`${GOLF_API_BASE}${path}`);
  if (!res.ok) throw new Error(`Golf API error: ${res.status}`);
  return res.json();
}

/**
 * Search OpenStreetMap (Nominatim) for golf courses worldwide.
 * Returns name + location only — no scorecard/pars data.
 * Timeout ensures it never blocks the response if Nominatim is slow.
 */
async function searchOsmCourses(query: string, timeoutMs = 3000): Promise<any[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query + " golf course")}&format=json&limit=20&addressdetails=1&accept-language=en`;
    const res = await fetch(nominatimUrl, {
      headers: { "User-Agent": "PinPlayGolf/1.0" },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data: any[] = await res.json();
    const seen = new Set<string>();
    return data
      .filter((d: any) =>
        (d.class === "leisure" && d.type === "golf_course") ||
        (d.display_name || "").toLowerCase().includes("golf") ||
        (d.display_name || "").toLowerCase().includes("course"))
      .map((d: any) => {
        const addr = d.address || {};
        const name = d.name || (d.display_name || "").split(",")[0].trim();
        const city = addr.city || addr.town || addr.village || addr.hamlet || "";
        const state = addr.state || addr.county || "";
        const country = addr.country || "";
        const locKey = `${name}::${city}::${country}`.toLowerCase();
        const id = `osm-${d.osm_type}-${d.osm_id}`;
        return { id, name, city, state, country, locKey, par: 0, holes: 0 };
      })
      .filter((c: any) => {
        if (seen.has(c.locKey)) return false;
        seen.add(c.locKey);
        return true;
      })
      .slice(0, 8);
  } catch {
    return []; // timeout or error — never block the response
  } finally {
    clearTimeout(timer);
  }
}

// ── Tournament WebSocket broadcasting ────────────────────────────────────────

function joinTournamentRoom(tournamentId: string, ws: WebSocket) {
  if (!tournamentConnections.has(tournamentId)) tournamentConnections.set(tournamentId, new Set());
  tournamentConnections.get(tournamentId)!.add(ws);
}

function leaveTournamentRoom(tournamentId: string, ws: WebSocket) {
  const conns = tournamentConnections.get(tournamentId);
  if (conns) { conns.delete(ws); if (conns.size === 0) tournamentConnections.delete(tournamentId); }
}

function broadcastToTournament(tournamentId: string, message: any) {
  const conns = tournamentConnections.get(tournamentId);
  if (conns) {
    const str = JSON.stringify(message);
    conns.forEach(ws => { if (ws.readyState === WebSocket.OPEN) ws.send(str); });
  }
}

export async function registerRoutes(app: Express): Promise<Server> {
  // Auth routes (passport init happens inside)
  setupAuth(app);

  // Apple App Site Association (Universal Links / deep links)
  app.get("/.well-known/apple-app-site-association", (_req, res) => {
    res.set("Content-Type", "application/json");
    res.json({
      applinks: {
        details: [
          {
            appIDs: ["UP49GYJACS.com.silverspringsventures.pinplay"],
            components: [
              { "/": "/join/*", comment: "Tournament invite deep links" },
              { "/": "/tournament/*", comment: "Tournament pages" },
            ],
          },
        ],
      },
    });
  });

  // Health check
  app.get("/health", (_req, res) => {
    res.json({ status: "healthy", timestamp: new Date().toISOString(), uptime: process.uptime() });
  });

  // Admin stats (requires ADMIN_SECRET env var passed as ?key=...)
  app.get("/api/admin/stats", async (req, res) => {
    const adminSecret = process.env.ADMIN_SECRET;
    const providedKey = req.query.key as string;
    if (!adminSecret || providedKey !== adminSecret) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const [userCount, gameCount, activeGames, completedGames] = await Promise.all([
        db.select({ id: schema.users.id }).from(schema.users),
        db.select({ id: schema.games.id }).from(schema.games),
        db.select({ id: schema.games.id }).from(schema.games).where(eq(schema.games.active, true)),
        db.select({ id: schema.games.id }).from(schema.games).where(eq(schema.games.active, false)),
      ]);
      const oauthUsers = await db.select({ id: schema.oauthAccounts.id }).from(schema.oauthAccounts);

      res.json({
        users: userCount.length,
        games: gameCount.length,
        activeGames: activeGames.length,
        completedGames: completedGames.length,
        oauthConnections: oauthUsers.length,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  // Golf course search — US courses from OpenGolfAPI, international from OpenStreetMap
  app.get("/api/courses/search", async (req, res) => {
    const q = (req.query.q as string || "").trim();
    if (!q || q.length < 2) return res.json({ courses: [] });

    // Run both searches in parallel; OSM is timeout-guarded so it never blocks
    const [ogResult, osmResult] = await Promise.allSettled([
      fetchGolfApi(`/courses/search?q=${encodeURIComponent(q)}&limit=8`),
      searchOsmCourses(q),
    ]);

    // OpenGolfAPI results — US courses with scorecards
    let courses: any[] = [];
    if (ogResult.status === "fulfilled") {
      courses = (ogResult.value.courses || []).map((c: any) => ({
        id: c.id,
        name: c.name || c.course_name || c.club_name,
        city: c.city,
        state: c.state,
        country: "US",
        par: c.par || c.par_total,
        holes: c.holes || c.holes_count,
      }));
    }

    // OSM results — international courses (no scorecard)
    // Append after US courses, dedupe by name
    if (osmResult.status === "fulfilled" && osmResult.value.length > 0) {
      const existingNames = new Set(courses.map((c: any) => c.name.toLowerCase()));
      const osmCourses = osmResult.value
        .filter((c: any) => {
          const key = c.name.toLowerCase();
          if (existingNames.has(key)) return false;
          existingNames.add(key);
          return true;
        })
        .map((c: any) => ({
          id: c.id,
          name: c.name,
          city: c.city,
          state: c.state,
          country: c.country,
          par: 0,
          holes: 0,
        }));
      courses = [...courses, ...osmCourses];
    }

    res.json({ courses });
  });

  /**
 * Scorecard plausibility gate (Ben, Nov 24): OpenGolfAPI serves defective
 * scorecards for ~20% of courses (17 of 90 audited in our target market:
 * 9-hole cards on 18-hole courses, field-par != scorecard sum, all-par-4
 * padding, etc). Users who hit one get a silently corrupted game.
 * The gate flags suspicious data so the client can warn the user and offer
 * manual correction instead of trusting bad numbers.
 */
function scorecardWarnings(pars: number[], parField: number | null | undefined, rawHoleCount: number): string[] {
  const w: string[] = [];
  if (rawHoleCount === 0) {
    w.push("No scorecard data upstream (pars defaulted to all 4s)");
  } else if (rawHoleCount !== 18) {
    w.push(`Upstream scorecard has ${rawHoleCount} holes, not 18 (padded or truncated)`);
  }
  const sum = pars.slice(0, 18).reduce((a, b) => a + b, 0);
  if (pars.length === 18 && sum !== parField) {
    w.push(`Hole pars sum to ${sum} but course par says ${parField}`);
  }
  const n3 = pars.slice(0, 18).filter(p => p === 3).length;
  if (pars.length === 18 && (n3 < 2 || n3 > 6)) {
    w.push(`Implausible hole mix (${n3} par 3s) — scorecard may be wrong`);
  }
  return w;
}

// Golf course detail
  app.get("/api/courses/:id", async (req, res) => {
    // OSM courses have no upstream scorecard — serve override if we have one,
    // then the community cache (a card someone entered manually locks in here),
    // else 404. The client passes name/city so we can look up the cache key.
    if (req.params.id.startsWith("osm-")) {
      const osmOverride = COURSE_OVERRIDES[req.params.id];
      if (osmOverride) {
        return res.json({
          id: req.params.id,
          name: osmOverride.name,
          city: "",
          state: "",
          par: osmOverride.par,
          pars: osmOverride.pars,
          hcpRanks: osmOverride.hcpRanks,
          _overridden: true,
        });
      }
      const qName = (req.query.name as string || "").trim().toLowerCase();
      const qCity = (req.query.city as string || "").trim().toLowerCase();
      if (qName) {
        try {
          const cached = await storage.getCourseProfile(`${qName}|${qCity}`);
          if (cached?.pars && cached.hcpRanks) {
            return res.json({
              id: req.params.id,
              name: cached.name,
              city: cached.city,
              state: cached.state,
              par: cached.pars.reduce((a, b) => a + b, 0),
              pars: cached.pars,
              hcpRanks: cached.hcpRanks,
              _community: true,
            });
          }
        } catch {}
      }
      return res.status(404).json({ message: "International course — no scorecard data available" });
    }

    // Check overrides first — use corrected data when API data is known to be wrong
    const override = COURSE_OVERRIDES[req.params.id];
    if (override) {
      return res.json({
        id: req.params.id,
        name: override.name,
        city: "",
        state: "",
        par: override.par,
        pars: override.pars,
        hcpRanks: override.hcpRanks,
        _overridden: true,
      });
    }

    try {
      const data = await fetchGolfApi(`/courses/${req.params.id}`);
      const pars: number[] = [];
      const hcpRanks: number[] = [];
      // Current /api/v1 shape: holes_data[] with number/par/handicap_index (+ practice
      // holes numbered 19+ which we drop). Legacy /v1 shape: scorecard[] — kept as fallback.
      const holesRaw: any[] =
        Array.isArray(data.holes_data) && data.holes_data.length > 0
          ? data.holes_data.filter((h: any) => {
              const n = h.number ?? h.hole ?? h.hole_number ?? 0;
              return n >= 1 && n <= 18;
            })
          : Array.isArray(data.scorecard)
            ? data.scorecard
            : [];
      const rawHoleCount = holesRaw.length;
      if (rawHoleCount > 0) {
        const sorted = [...holesRaw].sort((a: any, b: any) => (a.number ?? a.hole ?? a.hole_number ?? 0) - (b.number ?? b.hole ?? b.hole_number ?? 0));
        sorted.forEach((h: any) => {
          pars.push(h.par || 4);
          const rank = h.handicap_index ?? h.handicap ?? h.stroke_index ?? h.hcp ?? h.strokeIndex ?? h.si ?? h.difficulty ?? null;
          hcpRanks.push(rank);
        });
      }
      while (pars.length < 18) pars.push(4);
      while (hcpRanks.length < 18) hcpRanks.push(null as any);
      let validHcpRanks = hcpRanks.length === 18 && hcpRanks.every(r => typeof r === "number" && r >= 1 && r <= 18) ? hcpRanks : null;
      const courseName = data.name || data.course_name || data.club_name || "";

      // Upstream had no (or partial) handicap rows: fall back to the community
      // course-profile cache before giving up — a course played correctly once
      // keeps its real rankings forever. Try the upstream name/city key first,
      // then the client-provided key (search-result name/city).
      if (!validHcpRanks && courseName) {
        const key = `${courseName.trim().toLowerCase()}|${(data.city || "").trim().toLowerCase()}`;
        try {
          const cached = await storage.getCourseProfile(key);
          if (cached?.hcpRanks && cached.hcpRanks.length === 18) {
            validHcpRanks = cached.hcpRanks;
          }
        } catch {}
      }
      if (!validHcpRanks) {
        const qName = (req.query.name as string || "").trim().toLowerCase();
        const qCity = (req.query.city as string || "").trim().toLowerCase();
        if (qName) {
          try {
            const cached = await storage.getCourseProfile(`${qName}|${qCity}`);
            if (cached?.hcpRanks && cached.hcpRanks.length === 18) {
              validHcpRanks = cached.hcpRanks;
              if (cached.pars && cached.pars.length === 18) {
                for (let i = 0; i < 18; i++) pars[i] = cached.pars[i];
              }
            }
          } catch {}
        }
      }

      const parField = data.par || data.par_total;
      const warnings = scorecardWarnings(pars, parField, rawHoleCount);
      res.json({ id: data.id, name: courseName, city: data.city, state: data.state, par: parField, pars: pars.slice(0, 18), hcpRanks: validHcpRanks, warnings });
    } catch {
      res.status(500).json({ message: "Could not load course data" });
    }
  });

// ── Community scorecard entry: manual + photo-read ───────────────────────────
  // Locks in a reviewed scorecard (pars + handicap ranks) for a course so every
  // future game on it auto-fills. Called after the user reviews/edits extracted
  // or manually-entered numbers. Nothing here touches games already played.
  app.post("/api/courses/manual", async (req, res) => {
    try {
      const { courseName, city, state, pars, hcpRanks } = req.body || {};
      if (!courseName || typeof courseName !== "string" || !courseName.trim()) {
        return res.status(400).json({ message: "Course name is required" });
      }
      if (!Array.isArray(pars) || pars.length !== 18 || pars.some((p: any) => typeof p !== "number" || p < 3 || p > 6)) {
        return res.status(400).json({ message: "Pars must be 18 hole values between 3 and 6" });
      }
      const validHcp =
        Array.isArray(hcpRanks) && hcpRanks.length === 18 &&
        hcpRanks.every((r: any) => typeof r === "number" && r >= 1 && r <= 18) &&
        new Set(hcpRanks).size === 18;
      if (!validHcp) {
        return res.status(400).json({ message: "Handicap ranks must be a 1-18 ranking with no repeats" });
      }
      const warnings = scorecardWarnings(pars, pars.reduce((a: number, b: number) => a + b, 0), 18);
      if (warnings.length > 0) {
        return res.status(400).json({ message: warnings[0] });
      }
      await rememberCourseProfile(courseName, city || "", state || "", pars, hcpRanks, "community");
      res.json({ saved: true, courseName: courseName.trim() });
    } catch (e) {
      console.error("manual course save failed:", e);
      res.status(500).json({ message: "Could not save course" });
    }
  });

  // Photo scorecard reading: image in, CANDIDATE pars/handicap rows out.
  // Nothing is saved here — the client shows the extracted numbers for review,
  // the user confirms/edits, and only then does /api/courses/manual (or game
  // creation) persist them.
  // Provider: fal.ai any-llm/vision via FAL_KEY (default, $0.01/read) or any
  // OpenAI-compatible vision API via VISION_API_KEY (+ VISION_API_BASE / VISION_MODEL).
  app.post("/api/courses/photo-read", async (req, res) => {
    const falKey = process.env.FAL_KEY;
    const openaiKey = process.env.VISION_API_KEY;
    if (!falKey && !openaiKey) {
      return res.status(501).json({ message: "Photo reading is not configured — enter the card manually" });
    }
    let image = req.body?.image;
    if (typeof image !== "string" || image.length < 100) {
      return res.status(400).json({ message: "No photo received" });
    }
    if (!image.startsWith("data:")) {
      image = `data:image/jpeg;base64,${image}`;
    }
    const READ_PROMPT =
      "This is a photo of a golf course scorecard. Read the MEN'S (or the only) par row and handicap/stroke-index row for holes 1 through 18. Reply with ONLY a JSON object, no other text, no markdown: {\"pars\": [18 numbers], \"handicaps\": [18 numbers 1-18]}. Use null for a value you genuinely cannot read. If the card has 9 holes only, still return 18 entries with nulls for the missing nine.";
    try {
      let text = "";
      if (falKey) {
        const apiRes = await fetch("https://fal.run/fal-ai/any-llm/vision", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Key ${falKey}` },
          body: JSON.stringify({
            prompt: READ_PROMPT,
            system_prompt: "Output only the JSON object requested. No markdown fences, no commentary.",
            model: process.env.VISION_MODEL || "google/gemini-2.5-flash-lite",
            image_urls: [image],
            max_tokens: 600,
          }),
        });
        if (!apiRes.ok) {
          console.error("fal vision error:", apiRes.status, (await apiRes.text()).slice(0, 300));
          return res.status(502).json({ message: "Photo reading failed — try retaking or enter manually" });
        }
        text = (await apiRes.json())?.output || "";
      } else {
        const base = (process.env.VISION_API_BASE || "https://api.openai.com/v1").replace(/\/$/, "");
        const model = process.env.VISION_MODEL || "gpt-4o-mini";
        const apiRes = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: READ_PROMPT },
                  { type: "image_url", image_url: { url: image } },
                ],
              },
            ],
            max_tokens: 600,
          }),
        });
        if (!apiRes.ok) {
          console.error("vision api error:", apiRes.status, (await apiRes.text()).slice(0, 300));
          return res.status(502).json({ message: "Photo reading failed — try retaking or enter manually" });
        }
        const completion = await apiRes.json();
        text = completion?.choices?.[0]?.message?.content || "";
      }
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return res.status(422).json({ message: "Could not read a scorecard from this photo — retake or enter manually" });
      }
      const parsed = JSON.parse(jsonMatch[0]);
      const pars: (number | null)[] = Array.isArray(parsed.pars) ? parsed.pars.slice(0, 18) : [];
      const hcps: (number | null)[] = Array.isArray(parsed.handicaps) ? parsed.handicaps.slice(0, 18) : [];
      while (pars.length < 18) pars.push(null);
      while (hcps.length < 18) hcps.push(null);
      const readablePars = pars.filter((p) => typeof p === "number") as number[];
      const readableHcps = hcps.filter((h) => typeof h === "number") as number[];
      const complete = readablePars.length === 18 && readableHcps.length === 18 && new Set(readableHcps).size === 18;
      res.json({
        pars,
        handicaps: hcps,
        complete, // client: complete=true can prefill the grid; false = partial fill, user completes
      });
    } catch (e) {
      console.error("photo-read failed:", e);
      res.status(500).json({ message: "Photo reading failed — try again or enter manually" });
    }
  });

  // Create game
  app.post("/api/games", async (req, res) => {
    try {
      // Sanitize player names
      if (req.body.players) {
        req.body.players = validatePlayers(req.body.players);
      }
      // Sanitize player names in handicaps keys
      if (req.body.handicaps && typeof req.body.handicaps === "object") {
        const clean: Record<string, number> = {};
        for (const [key, val] of Object.entries(req.body.handicaps)) {
          clean[sanitizePlayerName(key)] = val as number;
        }
        req.body.handicaps = clean;
      }
      // Sanitize course name
      if (typeof req.body.courseName === "string") {
        req.body.courseName = req.body.courseName.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 200);
      }
      const gameData = insertGameSchema.parse(req.body);
      // 5-player Wolf: randomize the starting wolf
      if (gameData.gameType === "wolf_5" && Array.isArray(gameData.players) && gameData.players.length === 5) {
        (gameData as any).currentWolfIndex = Math.floor(Math.random() * 5);
      }
      // Attach userId if logged in
      if (req.isAuthenticated?.() && req.user) {
        (gameData as any).userId = (req.user as any).id;
      }
      // Always store session ID so games can be linked if user logs in later
      (gameData as any).sessionId = req.sessionID;
      const game = await storage.createGame(gameData);
      await rememberCourseProfile(gameData.courseName || "", "", "", (gameData.pars as number[]) || undefined, (gameData.strokeIndexes as number[]) || undefined);
      res.json(game);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid game data" });
    }
  });

  // Get game
  app.get("/api/games/:id", async (req, res) => {
    try {
      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });
      res.json(fixStrokes(game));
    } catch {
      res.status(500).json({ message: "Failed to fetch game" });
    }
  });

  // Resolve multiple game IDs (for guest game recovery)
  // Returns only active (non-completed) games the caller has access to.
  app.post("/api/games/resolve", async (req, res) => {
    try {
      const ids: string[] = Array.isArray(req.body.ids) ? req.body.ids : [];
      if (ids.length === 0) return res.json({ games: [] });
      // Cap to prevent abuse
      const capped = ids.slice(0, 20);
      const found = await storage.getGamesByIds(capped);
      // Only return active games
      const activeGames = found
        .filter(g => g.active !== false)
        .map(g => fixStrokes(g));
      res.json({ games: activeGames });
    } catch (error) {
      console.error("games/resolve error:", error);
      res.status(500).json({ message: "Failed to resolve games" });
    }
  });

  // Delete game (only the creator can delete)
  app.delete("/api/games/:id", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ message: "Not authenticated" });
      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });
      const user = req.user as any;
      // Creator rule: only the person who started the game may delete it.
      // - games started while logged in: userId is set -> must match
      // - games started as a guest (userId null): the starter is whoever the server
      //   recorded as the creating session/player. We can't verify a guest session
      //   after the fact, so we allow delete only if the requesting user is listed
      //   as a player with the creator flag OR the game is unowned (guest-started)
      //   and the requester appears in the player list (they were there when it started).
      const isCreator = game.userId === user.id;
      const playerNames = Array.isArray(game.players) ? game.players.map(String) : [];
      const isGuestStarter = game.userId === null && playerNames.includes(user.name);
      if (!isCreator && !isGuestStarter) {
        return res.status(403).json({ message: "Only the person who started this game can delete it" });
      }
      await storage.deleteGame(req.params.id);
      broadcastToGame(req.params.id, { type: "game_updated", game: { ...game, active: false, deleted: true } });
      res.json({ message: "Game deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete game" });
    }
  });

  // Claim game — link a completed/shared game to the logged-in user
  app.post("/api/games/:id/claim", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ message: "Not authenticated" });
      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });
      const userId = (req.user as any).id;
      const { playerName } = req.body;
      // Set userId on the game if it doesn't have one (or it's this session's game)
      if (game.userId === null) {
        await storage.updateGame(req.params.id, { userId } as any);
      }
      res.json({ message: "Game claimed", playerName: playerName || null });
    } catch (error) {
      res.status(500).json({ message: "Failed to claim game" });
    }
  });

  // Link logged-in user to a game as a player (so it shows in their app)
  app.post("/api/games/:id/join-as-player", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ message: "Not authenticated" });
      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });
      const { playerName } = req.body as { playerName?: string };
      if (!playerName || !game.players.includes(playerName)) {
        return res.status(400).json({ message: "Player not in this game" });
      }
      await storage.addGameParticipant(req.params.id, (req.user as any).id, playerName);
      res.json({ message: "Linked to game" });
    } catch (error) {
      res.status(500).json({ message: "Failed to link game" });
    }
  });

  // Which player is the signed-in user in this game? (null if not linked)
  app.get("/api/games/:id/my-player", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) return res.json({ playerName: null });
      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });
      const playerName = await storage.getGameParticipant(req.params.id, (req.user as any).id);
      // Guard against stale links to renamed/removed players
      if (!playerName || !game.players.includes(playerName)) return res.json({ playerName: null });
      res.json({ playerName });
    } catch (error) {
      res.status(500).json({ message: "Failed to look up player" });
    }
  });

  // Update game
  app.patch("/api/games/:id", async (req, res) => {
    try {
      const updates = updateGameSchema.parse(req.body);
      const game = await storage.updateGame(req.params.id, updates);
      if (!game) return res.status(404).json({ message: "Game not found" });
      broadcastToGame(req.params.id, { type: "game_updated", game });
      // If this game is part of a tournament, broadcast tournament update
      if (game.tournamentId) {
        broadcastTournamentScoreUpdate(game.tournamentId, game);
      }
      res.json(game);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Invalid update data" });
    }
  });

  // Edit a completed hole's strokes — recalculates points and totals
  app.patch("/api/games/:id/hole/:holeNumber", async (req, res) => {
    try {
      const holeNumber = parseInt(req.params.holeNumber, 10);
      if (holeNumber < 1 || holeNumber > 18) return res.status(400).json({ message: "Invalid hole number" });
      const { strokes } = req.body as { strokes: Record<string, number> };
      if (!strokes || typeof strokes !== "object") return res.status(400).json({ message: "Missing strokes" });

      const game = await storage.getGame(req.params.id);
      if (!game) return res.status(404).json({ message: "Game not found" });

      const edited = recalculateHole(game, holeNumber, strokes);
      const updated = await storage.updateGame(req.params.id, edited);
      if (!updated) return res.status(500).json({ message: "Failed to update" });
      broadcastToGame(req.params.id, { type: "game_updated", game: fixStrokes(updated) });
      // If this game is part of a tournament, broadcast tournament update
      if (updated.tournamentId) {
        broadcastTournamentScoreUpdate(updated.tournamentId, updated);
      }
      res.json(fixStrokes(updated));
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Failed to edit hole" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TOURNAMENT ROUTES
  // ═══════════════════════════════════════════════════════════════════════════

  // Create tournament (auth required)
  app.post("/api/tournaments", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const { name, date, courseName, courseId, format, maxPlayers, settings, joinAsPlayer } = req.body;

      if (!name || typeof name !== "string" || name.trim().length < 1) {
        return res.status(400).json({ message: "Tournament name is required" });
      }
      if (!date) {
        return res.status(400).json({ message: "Tournament date is required" });
      }

      const tournament = await storage.createTournament({
        creatorId: user.id,
        name: name.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 200),
        date: new Date(date),
        courseName: courseName?.trim() || "",
        courseId: courseId || null,
        format: format || "stroke_play",
        maxPlayers: maxPlayers || null,
        settings: settings || {},
        status: "open",
      });

      // Auto-join the creator unless they chose to organize without playing.
      // Default is true so existing clients keep the old behavior; an
      // organizer-only creator can still join later via the invite link.
      if (joinAsPlayer !== false) {
        await storage.joinTournament(tournament.id, user.id, user.name);
      }

      const players = await storage.getTournamentPlayers(tournament.id);
      res.status(201).json({ ...tournament, players });
    } catch (error) {
      console.error("Create tournament error:", error);
      res.status(500).json({ message: "Failed to create tournament" });
    }
  });

  // Get tournament + players (public)
  app.get("/api/tournaments/:id", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const players = await storage.getTournamentPlayers(req.params.id);
      const games = await storage.getTournamentGames(req.params.id);
      const teams = await storage.getTournamentTeams(req.params.id);

      // Get creator info
      let creator = null;
      if (tournament.creatorId) {
        const creatorUser = await storage.getUser(tournament.creatorId);
        if (creatorUser) {
          const { passwordHash, ...safe } = creatorUser;
          creator = safe;
        }
      }

      // Check if current user is registered
      let isRegistered = false;
      let isCreator = false;
      if (req.isAuthenticated?.() && req.user) {
        const userId = (req.user as any).id;
        isRegistered = players.some(p => p.userId === userId);
        isCreator = tournament.creatorId === userId;
      }

      // Derive live "playing" status from ACTIVE GAMES, not the stored status
      // field — stale rows (from aborted starts or deleted games) otherwise
      // lock players out of starting new rounds.
      const activePlayers = new Set<string>();
      for (const g of games) {
        if (g.active !== false) {
          for (const p of (g.players as string[]) || []) activePlayers.add(p);
        }
      }
      const playersWithLiveStatus = players.map(p => ({
        ...p,
        status: activePlayers.has(p.playerName) ? "playing" : (p.status === "playing" ? "registered" : p.status),
      }));

      res.json({
        ...tournament,
        players: playersWithLiveStatus,
        games,
        teams,
        creator,
        isRegistered,
        isCreator,
        playerCount: players.length,
      });
    } catch (error) {
      console.error("Get tournament error:", error);
      res.status(500).json({ message: "Failed to fetch tournament" });
    }
  });

  // Get tournament leaderboard (public)
  app.get("/api/tournaments/:id/leaderboard", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const leaderboard = await storage.getTournamentLeaderboard(req.params.id, req.query.view as string);
      res.json(leaderboard);
    } catch (error) {
      console.error("Get leaderboard error:", error);
      res.status(500).json({ message: "Failed to fetch leaderboard" });
    }
  });

  // Join tournament (auth required)
  app.post("/api/tournaments/:id/join", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      // Check if tournament is joinable
      if (tournament.status === "cancelled") {
        return res.status(400).json({ message: "Tournament has been cancelled" });
      }
      if (tournament.status === "complete") {
        return res.status(400).json({ message: "Tournament is already complete" });
      }

      // Check max players
      if (tournament.maxPlayers) {
        const players = await storage.getTournamentPlayers(req.params.id);
        if (players.length >= tournament.maxPlayers) {
          return res.status(400).json({ message: "Tournament is full" });
        }
      }

      const tp = await storage.joinTournament(req.params.id, user.id, user.name, false, user.handicapIndex ?? null);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);

      // Broadcast tournament update
      const updatedTournament = await storage.getTournament(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...updatedTournament, players: updatedPlayers },
      });

      res.json({ player: tp, players: updatedPlayers });
    } catch (error) {
      console.error("Join tournament error:", error);
      res.status(500).json({ message: "Failed to join tournament" });
    }
  });

  // Set a tournament player's handicap (creator or the player themself)
  app.patch("/api/tournaments/:id/players/handicap", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const { playerName, handicap } = req.body;
      if (!playerName) return res.status(400).json({ message: "playerName is required" });

      const players = await storage.getTournamentPlayers(req.params.id);
      const target = players.find(p => p.playerName === playerName);
      if (!target) return res.status(404).json({ message: "Player not in this tournament" });

      const isCreator = tournament.creatorId === user.id;
      const isSelf = target.userId === user.id;
      if (!isCreator && !isSelf) {
        return res.status(403).json({ message: "Only the creator or the player can edit this handicap" });
      }

      const parsed = handicap === null || handicap === "" ? null : Number(handicap);
      if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 54)) {
        return res.status(400).json({ message: "Handicap must be between 0 and 54" });
      }

      await storage.setTournamentPlayerHandicap(req.params.id, playerName, parsed === null ? null : Math.round(parsed));

      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { players: updatedPlayers },
      });

      res.json({ message: "Handicap updated", players: updatedPlayers });
    } catch (error) {
      console.error("Set handicap error:", error);
      res.status(500).json({ message: "Failed to update handicap" });
    }
  });

  // Leave tournament (auth required)
  app.delete("/api/tournaments/:id/leave", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      // Creator can't leave their own tournament
      if (tournament.creatorId === user.id) {
        return res.status(400).json({ message: "Tournament creator cannot leave. Cancel the tournament instead." });
      }

      const ok = await storage.leaveTournament(req.params.id, user.id);
      if (!ok) return res.status(400).json({ message: "You are not registered for this tournament" });

      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...tournament, players: updatedPlayers },
      });

      res.json({ message: "Left tournament", players: updatedPlayers });
    } catch (error) {
      console.error("Leave tournament error:", error);
      res.status(500).json({ message: "Failed to leave tournament" });
    }
  });

  // Update tournament (creator only)
  app.patch("/api/tournaments/:id", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can update this" });
      }

      const { name, date, courseName, courseId, format, maxPlayers, settings } = req.body;
      const updates: any = {};
      if (name !== undefined) updates.name = name.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 200);
      if (date !== undefined) updates.date = new Date(date);
      if (courseName !== undefined) updates.courseName = courseName.trim();
      if (courseId !== undefined) updates.courseId = courseId;
      if (format !== undefined) updates.format = format;
      if (maxPlayers !== undefined) updates.maxPlayers = maxPlayers;
      if (settings !== undefined) updates.settings = settings;

      const updated = await storage.updateTournament(req.params.id, updates);
      if (!updated) return res.status(500).json({ message: "Failed to update tournament" });

      const players = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...updated, players },
      });

      res.json({ ...updated, players });
    } catch (error) {
      console.error("Update tournament error:", error);
      res.status(500).json({ message: "Failed to update tournament" });
    }
  });

  // Cancel tournament (creator only)
  app.delete("/api/tournaments/:id", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can cancel this" });
      }

      const updated = await storage.updateTournamentStatus(req.params.id, "cancelled");
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...updated, status: "cancelled" },
      });

      res.json({ message: "Tournament cancelled", tournament: updated });
    } catch (error) {
      console.error("Cancel tournament error:", error);
      res.status(500).json({ message: "Failed to cancel tournament" });
    }
  });

  // Start tournament (creator only)
  app.post("/api/tournaments/:id/start", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can start this" });
      }
      if (tournament.status !== "open") {
        return res.status(400).json({ message: "Tournament must be in 'open' status to start" });
      }

      // Handicap play gate: when net play is on, every player needs a handicap first
      const players = await storage.getTournamentPlayers(req.params.id);
      if ((tournament.settings as any)?.handicapPlay) {
        const missing = players.filter(p => p.handicap == null).map(p => p.playerName);
        if (missing.length > 0) {
          return res.status(400).json({
            message: `Handicap Play is on — enter handicaps for ${missing.map(n => n.split(" ")[0]).join(", ")} before starting`,
          });
        }
      }

      const updated = await storage.updateTournamentStatus(req.params.id, "in_progress");
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...updated, players, status: "in_progress" },
      });

      res.json({ ...updated, players });
    } catch (error) {
      console.error("Start tournament error:", error);
      res.status(500).json({ message: "Failed to start tournament" });
    }
  });

  // Get tournament hole-by-hole detail (skins format: who won each skin)
  app.get("/api/tournaments/:id/hole-detail", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.format !== "skins") {
        return res.json({ format: tournament.format, players: [], holes: [] });
      }
      const detail = await storage.getSkinsHoleDetail(req.params.id);
      res.json(detail);
    } catch (error) {
      console.error("Get hole detail error:", error);
      res.status(500).json({ message: "Failed to fetch hole detail" });
    }
  });

  // Complete tournament (creator only)
  app.post("/api/tournaments/:id/complete", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can complete this" });
      }
      if (tournament.status !== "in_progress") {
        return res.status(400).json({ message: "Tournament must be in progress to complete" });
      }

      const updated = await storage.updateTournamentStatus(req.params.id, "complete");
      const players = await storage.getTournamentPlayers(req.params.id);

      // Auto-update all player statuses to "finished"
      for (const player of players) {
        if (player.userId !== null) {
          await storage.updateTournamentPlayerStatus(req.params.id, player.userId, "finished");
        } else {
          await storage.updateTournamentPlayerStatusByName(req.params.id, player.playerName, "finished");
        }
      }

      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...updated, players, status: "complete" },
      });

      res.json({ ...updated, players });
    } catch (error) {
      console.error("Complete tournament error:", error);
      res.status(500).json({ message: "Failed to complete tournament" });
    }
  });

  // ── Tournament Teams (Phase 3: Teams and Groups) ──────────────────────────

  // Get teams for a tournament (public)
  app.get("/api/tournaments/:id/teams", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      const teams = await storage.getTournamentTeams(req.params.id);
      res.json(teams);
    } catch (error) {
      console.error("Get teams error:", error);
      res.status(500).json({ message: "Failed to fetch teams" });
    }
  });

  // Create a team (auth required)
  app.post("/api/tournaments/:id/teams", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const { teamName, teamColor } = req.body;
      if (!teamName?.trim()) {
        return res.status(400).json({ message: "Team name is required" });
      }

      const team = await storage.createTournamentTeam(
        req.params.id,
        teamName.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 100),
        teamColor || "#4A90D9",
      );

      const teams = await storage.getTournamentTeams(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams },
      });

      res.status(201).json(team);
    } catch (error) {
      console.error("Create team error:", error);
      res.status(500).json({ message: "Failed to create team" });
    }
  });

  // Update a team (creator only)
  app.patch("/api/tournaments/:id/teams/:teamId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can edit teams" });
      }

      const updates: { teamName?: string; teamColor?: string } = {};
      if (req.body.teamName !== undefined) {
        updates.teamName = req.body.teamName.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 100);
      }
      if (req.body.teamColor !== undefined) {
        updates.teamColor = req.body.teamColor;
      }

      const updated = await storage.updateTournamentTeam(parseInt(req.params.teamId), updates);
      if (!updated) return res.status(404).json({ message: "Team not found" });

      const teams = await storage.getTournamentTeams(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams },
      });

      res.json(updated);
    } catch (error) {
      console.error("Update team error:", error);
      res.status(500).json({ message: "Failed to update team" });
    }
  });

  // Delete a team (creator only)
  app.delete("/api/tournaments/:id/teams/:teamId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can delete teams" });
      }

      const ok = await storage.deleteTournamentTeam(parseInt(req.params.teamId));
      if (!ok) return res.status(404).json({ message: "Team not found" });

      const teams = await storage.getTournamentTeams(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams },
      });

      res.json({ message: "Team deleted" });
    } catch (error) {
      console.error("Delete team error:", error);
      res.status(500).json({ message: "Failed to delete team" });
    }
  });

  // Auto-split players into teams (creator only)
  app.post("/api/tournaments/:id/teams/auto-split", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can auto-split teams" });
      }

      const teamSize = parseInt(req.body.teamSize) || 4;
      if (teamSize < 2 || teamSize > 10) {
        return res.status(400).json({ message: "Team size must be between 2 and 10" });
      }

      const players = await storage.getTournamentPlayers(req.params.id);
      if (players.length < 2) {
        return res.status(400).json({ message: "Need at least 2 players to create teams" });
      }

      // Clear existing teams first
      const existingTeams = await storage.getTournamentTeams(req.params.id);
      for (const t of existingTeams) {
        await storage.deleteTournamentTeam(t.id);
      }

      // Shuffle players randomly
      const shuffled = [...players].sort(() => Math.random() - 0.5);
      const numTeams = Math.ceil(shuffled.length / teamSize);
      const TEAM_NAMES = ["Team Alpha", "Team Bravo", "Team Charlie", "Team Delta", "Team Echo", "Team Foxtrot", "Team Golf", "Team Hotel", "Team India", "Team Juliet", "Team Kilo", "Team Lima"];
      const TEAM_COLORS_SPLIT = ["#E5484D", "#3DD68C", "#0090FF", "#F5680A", "#7B61FF", "#EC4899", "#14B8A6", "#6366F1", "#F97316", "#FFC107", "#8B5CF6", "#06B6D4"];

      for (let i = 0; i < numTeams; i++) {
        const teamName = TEAM_NAMES[i] || `Team ${i + 1}`;
        const teamColor = TEAM_COLORS_SPLIT[i % TEAM_COLORS_SPLIT.length];
        const team = await storage.createTournamentTeam(req.params.id, teamName, teamColor);
        const slice = shuffled.slice(i * teamSize, (i + 1) * teamSize);
        for (const p of slice) {
          await storage.assignPlayerToTeam(req.params.id, p.playerName, team.id);
        }
      }

      const updatedTeams = await storage.getTournamentTeams(req.params.id);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams: updatedTeams, players: updatedPlayers },
      });

      res.json({ message: `Split ${players.length} players into ${numTeams} teams`, teams: updatedTeams });
    } catch (error) {
      console.error("Auto-split teams error:", error);
      res.status(500).json({ message: "Failed to auto-split teams" });
    }
  });

  // Join a team (registered players only)
  app.post("/api/tournaments/:id/teams/:teamId/join", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      // Must be registered for the tournament — auto-register if creator
      const players = await storage.getTournamentPlayers(req.params.id);
      let playerRecord = players.find(p => p.userId === user.id);
      if (!playerRecord && tournament.creatorId === user.id) {
        await storage.addTournamentPlayer(req.params.id, user.name, user.id);
        playerRecord = (await storage.getTournamentPlayers(req.params.id)).find(p => p.userId === user.id) || undefined;
      }
      if (!playerRecord) {
        return res.status(400).json({ message: "You must be registered for this tournament to join a team" });
      }

      // Check team size limit if set in tournament settings
      const teamSize = (tournament.settings as any)?.teamSize || 4;
      const teams = await storage.getTournamentTeams(req.params.id);
      const targetTeam = teams.find(t => t.id === parseInt(req.params.teamId));
      if (!targetTeam) return res.status(404).json({ message: "Team not found" });
      if (targetTeam.memberCount >= teamSize) {
        return res.status(400).json({ message: `Team is full (max ${teamSize})` });
      }

      await storage.assignPlayerToTeam(req.params.id, user.name, parseInt(req.params.teamId));

      const updatedTeams = await storage.getTournamentTeams(req.params.id);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams: updatedTeams, players: updatedPlayers },
      });

      res.json({ message: "Joined team", teams: updatedTeams });
    } catch (error) {
      console.error("Join team error:", error);
      res.status(500).json({ message: "Failed to join team" });
    }
  });

  // Leave a team (registered players only)
  app.delete("/api/tournaments/:id/teams/:teamId/leave", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      await storage.removePlayerFromTeam(req.params.id, user.name);

      const updatedTeams = await storage.getTournamentTeams(req.params.id);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams: updatedTeams, players: updatedPlayers },
      });

      res.json({ message: "Left team", teams: updatedTeams });
    } catch (error) {
      console.error("Leave team error:", error);
      res.status(500).json({ message: "Failed to leave team" });
    }
  });

  // Creator assigns a player to a team
  app.post("/api/tournaments/:id/teams/:teamId/assign", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can assign players" });
      }
      const { playerName } = req.body;
      if (!playerName) return res.status(400).json({ message: "playerName is required" });

      // Auto-register the player if they don't exist yet
      const existing = await storage.getTournamentPlayers(req.params.id);
      const found = existing.find(p => p.playerName === playerName);
      if (!found) {
        // Check max players
        if (tournament.maxPlayers && existing.length >= tournament.maxPlayers) {
          return res.status(400).json({ message: "Tournament is full" });
        }
        await storage.addTournamentPlayer(req.params.id, playerName);
      }

      // Check team size limit
      const teamSize = (tournament.settings as any)?.teamSize || 4;
      const teams = await storage.getTournamentTeams(req.params.id);
      const targetTeam = teams.find(t => t.id === parseInt(req.params.teamId));
      if (!targetTeam) return res.status(404).json({ message: "Team not found" });
      if (targetTeam.memberCount >= teamSize) {
        return res.status(400).json({ message: `Team is full (max ${teamSize})` });
      }

      await storage.assignPlayerToTeam(req.params.id, playerName, parseInt(req.params.teamId));

      const updatedTeams = await storage.getTournamentTeams(req.params.id);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams: updatedTeams, players: updatedPlayers },
      });

      res.json({ message: "Player assigned", teams: updatedTeams });
    } catch (error) {
      console.error("Assign player error:", error);
      res.status(500).json({ message: "Failed to assign player" });
    }
  });

  // Creator removes a player from a team
  app.delete("/api/tournaments/:id/teams/:teamId/players/:playerName", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can remove players" });
      }

      await storage.removePlayerFromTeam(req.params.id, req.params.playerName);

      const updatedTeams = await storage.getTournamentTeams(req.params.id);
      const updatedPlayers = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { teams: updatedTeams, players: updatedPlayers },
      });

      res.json({ message: "Player removed", teams: updatedTeams });
    } catch (error) {
      console.error("Remove player error:", error);
      res.status(500).json({ message: "Failed to remove player" });
    }
  });

  // Get tournament games
  app.get("/api/tournaments/:id/games", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const games = await storage.getTournamentGames(req.params.id);
      res.json(games);
    } catch (error) {
      console.error("Get tournament games error:", error);
      res.status(500).json({ message: "Failed to fetch tournament games" });
    }
  });

  // Start a game within a tournament (auth required)
  // Rule: a registered player can start their own round, and the tournament
  // HOST can start a round for ANY group (so the host can assemble groups —
  // "Mike is going out with these two guys" — and share the link).
  app.post("/api/tournaments/:id/games", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      if (tournament.status !== "in_progress") {
        return res.status(400).json({ message: "Tournament must be in progress to start games" });
      }

      const isCreator = tournament.creatorId === user.id;

      // Check if player is registered (by userId for authed users, by session for guests)
      const tPlayers = await storage.getTournamentPlayers(req.params.id);
      const playerRecord = tPlayers.find(p => p.userId === user.id);
      if (!playerRecord && !isCreator) {
        return res.status(400).json({ message: "You must be registered for this tournament to start a game" });
      }

      // Sanitize player names
      if (req.body.players) {
        req.body.players = validatePlayers(req.body.players);
      }
      // Team-based game launch: auto-populate players from team roster
      if (req.body.teamId && !req.body.players) {
        const allPlayers = await storage.getTournamentPlayers(req.params.id);
        const teamPlayers = allPlayers.filter(p => p.teamId === req.body.teamId);
        if (teamPlayers.length < 2) {
          return res.status(400).json({ message: "Team needs at least 2 players to start a team game" });
        }
        req.body.players = validatePlayers(teamPlayers.map(p => p.playerName));
        // Auto-build the teams array for the game
        req.body.teams = [validatePlayers(teamPlayers.map(p => p.playerName))];
      }
      if (req.body.handicaps && typeof req.body.handicaps === "object") {
        const clean: Record<string, number> = {};
        for (const [key, val] of Object.entries(req.body.handicaps)) {
          clean[sanitizePlayerName(key)] = val as number;
        }
        req.body.handicaps = clean;
      }
      if (typeof req.body.courseName === "string") {
        req.body.courseName = req.body.courseName.trim().replace(/[\x00-\x1F\x7F<>]/g, "").slice(0, 200);
      }

      // Players already in a live game can't be started in another one
      // (derived from active games — stored status can be stale)
      const activeGamePlayers = new Set<string>();
      for (const g of await storage.getTournamentGames(req.params.id)) {
        if (g.active !== false) for (const p of (g.players as string[]) || []) activeGamePlayers.add(p);
      }
      const requestedPlayers: string[] = Array.isArray(req.body.players) ? req.body.players : [];
      if (requestedPlayers.length > 0) {
        const alreadyPlaying = tPlayers
          .filter(p => activeGamePlayers.has(p.playerName) && requestedPlayers.includes(p.playerName));
        if (alreadyPlaying.length > 0) {
          const names = alreadyPlaying.map(p => p.playerName).join(", ");
          return res.status(400).json({
            message: `${names} ${alreadyPlaying.length === 1 ? "is" : "are"} already in a live game`,
          });
        }
      }

      const gameData = insertGameSchema.parse(req.body);
      (gameData as any).userId = user.id;
      (gameData as any).sessionId = req.sessionID;
      (gameData as any).tournamentId = req.params.id;

      // Inherit roster handicaps when the tournament plays net — any player in
      // this game without a handicap gets the one from their roster entry
      if ((tournament.settings as any)?.handicapPlay) {
        const gamePlayerNames = (gameData.players as string[]) || [];
        const mergedHandicaps: Record<string, number> = { ...((gameData.handicaps as Record<string, number>) || {}) };
        for (const name of gamePlayerNames) {
          if (mergedHandicaps[name] == null || mergedHandicaps[name] === 0) {
            const rp = tPlayers.find(p => p.playerName === name);
            if (rp?.handicap != null) mergedHandicaps[name] = rp.handicap;
          }
        }
        if (Object.keys(mergedHandicaps).length > 0) {
          (gameData as any).handicaps = mergedHandicaps;
        }
      }
      if (req.body.tournamentRoundId) {
        (gameData as any).tournamentRoundId = req.body.tournamentRoundId;
      }

      // Use tournament course if not specified
      if (!gameData.courseName && tournament.courseName) {
        gameData.courseName = tournament.courseName;
      }

      const game = await storage.createGame(gameData);
      await rememberCourseProfile(gameData.courseName || "", "", "", (gameData.pars as number[]) || undefined, (gameData.strokeIndexes as number[]) || undefined);

      // Update tournament player status to "playing"
      await storage.updateTournamentPlayerStatus(req.params.id, user.id, "playing");

      // Also update any other tournament players in this game by name
      const gamePlayers = (gameData.players as string[]) || [];
      for (const gPlayer of gamePlayers) {
        if (gPlayer !== user.name) {
          await storage.updateTournamentPlayerStatusByName(req.params.id, gPlayer, "playing");
        }
      }

      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...tournament },
      });

      res.json(game);
    } catch (error) {
      console.error("Create tournament game error:", error);
      res.status(400).json({ message: error instanceof Error ? error.message : "Failed to create game" });
    }
  });

  // Get tournaments for current user
  app.get("/api/auth/tournaments", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournaments = await storage.getTournamentsByUser(user.id);
      res.json(tournaments);
    } catch (error) {
      console.error("Get user tournaments error:", error);
      res.status(500).json({ message: "Failed to fetch tournaments" });
    }
  });

  // ── Tournament Rounds ─────────────────────────────────────────────────────────

  // Get all rounds for a tournament
  app.get("/api/tournaments/:id/rounds", async (req, res) => {
    try {
      const rounds = await storage.getTournamentRounds(req.params.id);
      res.json(rounds);
    } catch (error) {
      console.error("Get tournament rounds error:", error);
      res.status(500).json({ message: "Failed to fetch tournament rounds" });
    }
  });

  // Get tournament mini-games summary (aggregates mini-game config across all games)
  app.get("/api/tournaments/:id/mini-games", async (req, res) => {
    try {
      const games = await storage.getGamesByTournament(req.params.id);
      const allMiniGames: Record<string, { enabled: boolean; value: number; gameCount: number }> = {};

      for (const game of games) {
        const mg = (game as any).miniGames as Record<string, { enabled: boolean; value: number }> | undefined;
        if (!mg) continue;
        for (const [key, config] of Object.entries(mg)) {
          if (!config?.enabled) continue;
          if (!allMiniGames[key]) {
            allMiniGames[key] = { enabled: true, value: config.value || 0, gameCount: 1 };
          } else {
            allMiniGames[key].gameCount++;
          }
        }
      }

      // Dollar value per point from gameSettings
      let dollarPerPoint = 0;
      for (const game of games) {
        const gs = (game as any).gameSettings as Record<string, any> | undefined;
        if (gs?.dollarPerPoint) {
          dollarPerPoint = Math.max(dollarPerPoint, gs.dollarPerPoint);
        }
      }

      res.json({ miniGames: allMiniGames, dollarPerPoint, gameCount: games.length });
    } catch (error) {
      console.error("Get tournament mini-games error:", error);
      res.status(500).json({ message: "Failed to fetch tournament mini-games" });
    }
  });

  // Create a round for a tournament (creator only)
  app.post("/api/tournaments/:id/rounds", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can manage rounds" });
      }

      const existingRounds = await storage.getTournamentRounds(req.params.id);
      const roundNumber = existingRounds.length + 1;

      const round = await storage.createTournamentRound({
        tournamentId: req.params.id,
        roundNumber,
        name: req.body.name || `Round ${roundNumber}`,
        format: req.body.format || tournament.format,
        date: req.body.date || null,
      });
      res.json(round);
    } catch (error) {
      console.error("Create tournament round error:", error);
      res.status(400).json({ message: "Failed to create tournament round" });
    }
  });

  // Delete a round (creator only)
  app.delete("/api/tournaments/:id/rounds/:roundId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can manage rounds" });
      }
      await storage.deleteTournamentRound(parseInt(req.params.roundId));
      res.json({ success: true });
    } catch (error) {
      console.error("Delete tournament round error:", error);
      res.status(500).json({ message: "Failed to delete tournament round" });
    }
  });

  // ── Game Config Parser (LLM) ────────────────────────────────────────────────

  // Parse a natural language game format description into a GameConfig
  // Supports clarification mode: if the LLM needs more info, it returns
  // questions instead of a config. The client collects answers and sends
  // a second request with them.
  app.post("/api/game-config/parse", async (req, res) => {
    try {
      const { description, playerCount, answers, presetId } = req.body;

      if (!description || typeof description !== "string") {
        return res.status(400).json({ message: "description is required" });
      }
      if (!playerCount || typeof playerCount !== "number" || playerCount < 2) {
        return res.status(400).json({ message: "playerCount must be at least 2" });
      }

      // Fetch global templates for LLM matching context
      const globalTemplates = await storage.getGlobalGameTemplates();
      const templateInfos = globalTemplates.map(t => ({
        configId: t.configId,
        name: t.name,
        description: t.description,
      }));

      // If answers are provided, this is a follow-up call — always generates
      let result;
      if (answers && typeof answers === "object" && Object.keys(answers).length > 0) {
        result = await parseGameConfigWithAnswers(
          description.trim(),
          playerCount,
          answers as Record<string, string>,
          presetId,
          templateInfos,
        );
      } else {
        result = await parseGameConfig(description.trim(), playerCount, templateInfos);
      }

      // Preset mode (Tier 1) — exact preset match
      if (result.mode === "preset" && result.presetId) {
        const preset = PRESET_CATALOG.find(p => p.id === result.presetId);
        return res.json({
          mode: "preset",
          presetId: result.presetId,
          presetName: preset?.name || result.presetId,
          presetDescription: preset?.description || "",
        });
      }

      // Clarification mode (Tier 2) — return questions + presetId for the frontend
      if (result.mode === "clarify" && result.questions.length > 0) {
        return res.json({
          mode: "clarify",
          presetId: result.presetId,
          questions: result.questions,
        });
      }

      // Generate mode — check for errors
      if (result.error || !result.config) {
        return res.status(422).json({
          mode: "generate",
          message: result.error || "Failed to parse game config",
          raw: result.raw,
        });
      }

      // Tier 3 success — auto-save as a global template (fire-and-forget, non-blocking)
      const configId = result.config.id;
      const templateName = result.suggestedTemplateName || result.config.name;
      // Check if this configId already exists in global templates
      const existing = globalTemplates.find(t => t.configId === configId);
      if (!existing) {
        storage.createGlobalGameTemplate(
          configId,
          templateName,
          result.config.description || null,
          result.config,
          undefined, // createdBy — could be req.user?.id if auth is available
        ).catch(err => console.error("Failed to save global template:", err));
      }

      res.json({
        mode: "generate",
        config: result.config,
        suggestedTemplateName: result.suggestedTemplateName,
        isGlobalTemplate: !existing, // true if this is newly saved
      });
    } catch (error: any) {
      console.error("Game config parse error:", error);
      res.status(500).json({ message: error?.message || "Failed to parse game config" });
    }
  });

  // ── Global Game Templates (community-shared custom games) ─────────────────────

  app.get("/api/game-templates/global", async (_req, res) => {
    try {
      const templates = await storage.getGlobalGameTemplates();
      res.json(templates);
    } catch (error: any) {
      console.error("Error fetching global templates:", error);
      res.status(500).json({ message: "Failed to fetch global templates" });
    }
  });

  // ── Game Templates ────────────────────────────────────────────────────────────

  // Get all templates for the current user
  app.get("/api/game-templates", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const templates = await storage.getGameTemplates(user.id);
      res.json(templates);
    } catch (error) {
      console.error("Get game templates error:", error);
      res.status(500).json({ message: "Failed to fetch game templates" });
    }
  });

  // Create a game template
  app.post("/api/game-templates", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const template = await storage.createGameTemplate({
        userId: user.id,
        name: req.body.name || "Untitled Template",
        gameType: req.body.gameType || "stroke_play",
        playerCount: req.body.playerCount || 4,
        defaultHandicaps: req.body.defaultHandicaps || {},
        defaultMiniGames: req.body.defaultMiniGames || {},
        defaultGameSettings: req.body.defaultGameSettings || {},
        description: req.body.description || null,
      });
      res.json(template);
    } catch (error) {
      console.error("Create game template error:", error);
      res.status(400).json({ message: "Failed to create game template" });
    }
  });

  // Delete a game template
  app.delete("/api/game-templates/:id", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      await storage.deleteGameTemplate(parseInt(req.params.id), user.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Delete game template error:", error);
      res.status(500).json({ message: "Failed to delete game template" });
    }
  });

  // ── Phase 5: Tournament Matches (Ryder Cup & pairings) ──────────────────────

  app.get("/api/tournaments/:id/matches", async (req, res) => {
    try {
      const matches = await storage.getTournamentMatches(req.params.id);
      res.json(matches);
    } catch (error) {
      console.error("Get tournament matches error:", error);
      res.status(500).json({ message: "Failed to fetch tournament matches" });
    }
  });

  app.post("/api/tournaments/:id/matches", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can manage matches" });
      }
      const match = await storage.createTournamentMatch({
        tournamentId: req.params.id,
        roundId: req.body.roundId ?? null,
        session: req.body.session ?? "singles",
        matchType: req.body.matchType ?? "singles",
        team1Players: req.body.team1Players ?? [],
        team2Players: req.body.team2Players ?? [],
        gameId: req.body.gameId ?? null,
        result: { team1HolesUp: 0, team2HolesUp: 0, status: "pending", holesPlayed: 0, winner: null },
      });
      broadcastToTournament(req.params.id, { type: "tournament_match_update", tournamentId: req.params.id, matchId: match.id });
      res.json(match);
    } catch (error) {
      console.error("Create tournament match error:", error);
      res.status(500).json({ message: "Failed to create tournament match" });
    }
  });

  app.patch("/api/tournaments/:id/matches/:matchId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can manage matches" });
      }
      const match = await storage.updateTournamentMatch(parseInt(req.params.matchId), req.body);
      if (!match) return res.status(404).json({ message: "Match not found" });
      broadcastToTournament(req.params.id, { type: "tournament_match_update", tournamentId: req.params.id, matchId: match.id });
      res.json(match);
    } catch (error) {
      console.error("Update tournament match error:", error);
      res.status(500).json({ message: "Failed to update tournament match" });
    }
  });

  app.delete("/api/tournaments/:id/matches/:matchId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can manage matches" });
      }
      await storage.deleteTournamentMatch(parseInt(req.params.matchId));
      broadcastToTournament(req.params.id, { type: "tournament_match_update", tournamentId: req.params.id, matchId: parseInt(req.params.matchId) });
      res.json({ success: true });
    } catch (error) {
      console.error("Delete tournament match error:", error);
      res.status(500).json({ message: "Failed to delete tournament match" });
    }
  });

  app.get("/api/tournaments/:id/ryder-cup", async (req, res) => {
    try {
      const score = await storage.getRyderCupScore(req.params.id);
      res.json(score);
    } catch (error) {
      console.error("Get Ryder Cup score error:", error);
      res.status(500).json({ message: "Failed to fetch Ryder Cup score" });
    }
  });

  // ── Phase 5: Side Bets ───────────────────────────────────────────────────────

  app.get("/api/tournaments/:id/side-bets", async (req, res) => {
    try {
      const bets = await storage.getSideBets(req.params.id);
      res.json(bets);
    } catch (error) {
      console.error("Get side bets error:", error);
      res.status(500).json({ message: "Failed to fetch side bets" });
    }
  });

  app.post("/api/tournaments/:id/side-bets", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const bet = await storage.createSideBet({
        tournamentId: req.params.id,
        gameId: req.body.gameId ?? null,
        proposerId: req.body.proposerId ?? null,
        proposerName: req.body.proposerName ?? "Anonymous",
        targetIds: req.body.targetIds ?? [],
        amount: req.body.amount ?? 0,
        betType: req.body.betType ?? "custom",
        scope: req.body.scope ?? "round",
        holeNumber: req.body.holeNumber ?? null,
        description: req.body.description ?? null,
        status: "pending",
        result: { winnerId: null, winnerName: null, settledAt: null },
      });
      broadcastToTournament(req.params.id, { type: "side_bet_update", tournamentId: req.params.id, sideBetId: bet.id });
      res.json(bet);
    } catch (error) {
      console.error("Create side bet error:", error);
      res.status(500).json({ message: "Failed to create side bet" });
    }
  });

  app.patch("/api/tournaments/:id/side-bets/:betId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const bet = await storage.updateSideBetStatus(
        parseInt(req.params.betId),
        req.body.status,
        req.body.result ?? undefined,
      );
      if (!bet) return res.status(404).json({ message: "Side bet not found" });
      broadcastToTournament(req.params.id, { type: "side_bet_update", tournamentId: req.params.id, sideBetId: bet.id });
      res.json(bet);
    } catch (error) {
      console.error("Update side bet error:", error);
      res.status(500).json({ message: "Failed to update side bet" });
    }
  });

  app.delete("/api/tournaments/:id/side-bets/:betId", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      await storage.deleteSideBet(parseInt(req.params.betId));
      broadcastToTournament(req.params.id, { type: "side_bet_update", tournamentId: req.params.id, sideBetId: parseInt(req.params.betId) });
      res.json({ success: true });
    } catch (error) {
      console.error("Delete side bet error:", error);
      res.status(500).json({ message: "Failed to delete side bet" });
    }
  });

  // ── Game Side Bets (regular, non-tournament games) ──────────────────────────

  app.get("/api/games/:gameId/side-bets", async (req, res) => {
    try {
      const bets = await storage.getGameSideBets(req.params.gameId);
      res.json(bets);
    } catch (error) {
      console.error("Get game side bets error:", error);
      res.status(500).json({ message: "Failed to fetch game side bets" });
    }
  });

  app.post("/api/games/:gameId/side-bets", async (req, res) => {
    try {
      const bet = await storage.createSideBet({
        tournamentId: null,
        gameId: req.params.gameId,
        proposerId: null,
        proposerName: req.body.proposerName ?? "Anonymous",
        targetIds: [],
        targetNames: req.body.targetNames ?? [],
        amount: req.body.amount ?? 0,
        betType: req.body.betType ?? "custom",
        scope: req.body.scope ?? "round",
        holeNumber: req.body.holeNumber ?? null,
        description: req.body.description ?? null,
        status: "pending",
        result: { winnerId: null, winnerName: null, settledAt: null },
      });
      broadcastToGame(req.params.gameId, { type: "side_bet_update", gameId: req.params.gameId, sideBetId: bet.id });
      res.json(bet);
    } catch (error) {
      console.error("Create game side bet error:", error);
      res.status(500).json({ message: "Failed to create side bet" });
    }
  });

  app.patch("/api/games/:gameId/side-bets/:betId", async (req, res) => {
    try {
      const bet = await storage.updateSideBetStatus(
        parseInt(req.params.betId),
        req.body.status,
        req.body.result ?? undefined,
      );
      if (!bet) return res.status(404).json({ message: "Side bet not found" });
      broadcastToGame(req.params.gameId, { type: "side_bet_update", gameId: req.params.gameId, sideBetId: bet.id });
      res.json(bet);
    } catch (error) {
      console.error("Update game side bet error:", error);
      res.status(500).json({ message: "Failed to update side bet" });
    }
  });

  app.delete("/api/games/:gameId/side-bets/:betId", async (req, res) => {
    try {
      await storage.deleteSideBet(parseInt(req.params.betId));
      broadcastToGame(req.params.gameId, { type: "side_bet_update", gameId: req.params.gameId, sideBetId: parseInt(req.params.betId) });
      res.json({ success: true });
    } catch (error) {
      console.error("Delete game side bet error:", error);
      res.status(500).json({ message: "Failed to delete side bet" });
    }
  });

  // ── Phase 5: Multi-Day Leaderboard ──────────────────────────────────────────

  app.get("/api/tournaments/:id/multi-day-leaderboard", async (req, res) => {
    try {
      const view = req.query.view as string | undefined;
      const data = await storage.getMultiDayLeaderboard(req.params.id, view);
      res.json(data);
    } catch (error) {
      console.error("Get multi-day leaderboard error:", error);
      res.status(500).json({ message: "Failed to fetch multi-day leaderboard" });
    }
  });

  // Add player to tournament (creator only — manual add)
  app.post("/api/tournaments/:id/players", async (req, res) => {
    try {
      if (!req.isAuthenticated?.() || !req.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      const user = req.user as any;
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.creatorId !== user.id) {
        return res.status(403).json({ message: "Only the tournament creator can add players" });
      }

      const name = typeof req.body.name === "string" ? sanitizePlayerName(req.body.name) : "";
      if (!name || name.length < 1) {
        return res.status(400).json({ message: "Player name is required" });
      }
      if (name.length > 50) {
        return res.status(400).json({ message: "Player name must be 50 characters or less" });
      }

      // Check max players
      if (tournament.maxPlayers) {
        const players = await storage.getTournamentPlayers(req.params.id);
        if (players.length >= tournament.maxPlayers) {
          return res.status(400).json({ message: "Tournament is full" });
        }
      }

      const tp = await storage.addTournamentPlayer(req.params.id, name);
      const players = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...tournament, players },
      });

      res.json(tp);
    } catch (error) {
      console.error("Add tournament player error:", error);
      res.status(500).json({ message: "Failed to add player" });
    }
  });

  // Join tournament as guest (no auth required)
  app.post("/api/tournaments/:id/join-guest", async (req, res) => {
    try {
      const tournament = await storage.getTournament(req.params.id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (tournament.status === "cancelled" || tournament.status === "complete") {
        return res.status(400).json({ message: "Tournament is no longer accepting players" });
      }

      const name = typeof req.body.name === "string" ? sanitizePlayerName(req.body.name) : "";
      if (!name || name.length < 1) {
        return res.status(400).json({ message: "Player name is required" });
      }
      if (name.length > 50) {
        return res.status(400).json({ message: "Player name must be 50 characters or less" });
      }

      // Check max players
      if (tournament.maxPlayers) {
        const players = await storage.getTournamentPlayers(req.params.id);
        if (players.length >= tournament.maxPlayers) {
          return res.status(400).json({ message: "Tournament is full" });
        }
      }

      const tp = await storage.joinTournament(req.params.id, null, name, true);
      const players = await storage.getTournamentPlayers(req.params.id);
      broadcastToTournament(req.params.id, {
        type: "tournament_updated",
        tournament: { ...tournament, players },
      });

      res.json(tp);
    } catch (error) {
      console.error("Guest join error:", error);
      res.status(500).json({ message: "Failed to join tournament" });
    }
  });

  // Join via invite code — redirect handler
  app.get("/join/:inviteCode", async (req, res) => {
    try {
      const tournament = await storage.getTournamentByInviteCode(req.params.inviteCode);
      if (!tournament) {
        // Redirect to home with error
        return res.redirect("/?error=tournament_not_found");
      }

      // If tournament is cancelled
      if (tournament.status === "cancelled") {
        return res.redirect(`/?error=tournament_cancelled`);
      }

      // If not logged in, redirect to auth with return URL
      if (!req.isAuthenticated?.() || !req.user) {
        // Redirect to tournament page with guest flag so they can join by name
        return res.redirect(`/tournament/${tournament.id}?join=1`);
      }

      const user = req.user as any;

      // Auto-register
      try {
        await storage.joinTournament(tournament.id, user.id, user.name);
      } catch (e) {
        // Already registered, that's fine
      }

      // Redirect to tournament lobby
      res.redirect(`/tournament/${tournament.id}`);
    } catch (error) {
      console.error("Join invite error:", error);
      res.redirect("/?error=join_failed");
    }
  });

  // ── HTTP Server + WebSocket ────────────────────────────────────────────────

  const httpServer = createServer(app);

  // WebSocket
  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

  wss.on("connection", (ws) => {
    let currentGameId: string | null = null;
    let currentTournamentId: string | null = null;
    (ws as any)._isAlive = true;

    // ── Heartbeat / keepalive ──────────────────────────────────────────────
    // On each pong, mark alive. The interval below pings and terminates dead sockets.
    ws.on("pong", () => { (ws as any)._isAlive = true; });

    // Application-level ping/pong (works through proxies that strip WS control frames)
    ws.on("message", async (data) => {
      try {
        const message = wsMessageSchema.parse(JSON.parse(data.toString()));

        if (message.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
          return;
        }
        if (message.type === "pong") {
          (ws as any)._isAlive = true;
          return;
        }

        switch (message.type) {
          case "join_game": {
            if (currentGameId) leaveGame(currentGameId, ws);
            currentGameId = message.gameId;
            joinGame(message.gameId, ws);
            const game = await storage.getGame(message.gameId);
            if (game) ws.send(JSON.stringify({ type: "game_updated", game }));
            break;
          }
          case "update_strokes": {
            if (!currentGameId) break;
            const game = await storage.getGame(currentGameId);
            if (!game) break;
            const currentStrokes = { ...game.strokes };
            if (!currentStrokes[message.playerName]) currentStrokes[message.playerName] = [];
            while (currentStrokes[message.playerName].length < message.hole) currentStrokes[message.playerName].push(0);
            currentStrokes[message.playerName][message.hole - 1] = message.strokes;
            await storage.updateGame(currentGameId, { strokes: currentStrokes });
            const updated = await storage.getGame(currentGameId);
            if (updated) broadcastToGame(currentGameId, { type: "game_updated", game: fixStrokes(updated) });
            break;
          }
          case "complete_hole": {
            if (!currentGameId) break;
            const game = await storage.getGame(currentGameId);
            if (!game) break;
            // Wolf games: the server is authoritative — recompute points and
            // result from strokes + wolf metadata instead of trusting the
            // client's locally-computed values (guards against client scoring
            // glitches and stale-state sends).
            const inMeta = (message.holeData.metadata || {}) as Record<string, any>;
            let finalPoints = message.holeData.points as Record<string, number>;
            let finalResult = message.holeData.result as string;
            if (isWolfGameType(game.gameType) && inMeta.wolfPlayer && inMeta.wolfDecision) {
              const scored = scoreWolfHole(
                game,
                message.holeData.hole,
                message.holeData.strokes,
                inMeta.wolfPlayer,
                inMeta.wolfDecision,
              );
              finalPoints = scored.points;
              finalResult = scored.result;
            }
            // Idempotent completion: re-sending a hole that is already in
            // history REPLACES it in place instead of appending a duplicate
            // (double-tap / WS race could otherwise double-count the hole).
            const incomingHole = {
              hole: message.holeData.hole,
              strokes: message.holeData.strokes,
              points: finalPoints,
              result: finalResult,
              metadata: message.holeData.metadata,
            };
            const existingIdx = game.holeHistory.findIndex(h => h.hole === incomingHole.hole);
            const isReplace = existingIdx !== -1;
            const newHoleHistory = [...game.holeHistory];
            if (isReplace) {
              newHoleHistory[existingIdx] = incomingHole;
            } else {
              newHoleHistory.push(incomingHole);
            }
            const newTotalScores = { ...game.totalScores };
            if (!isReplace) {
              Object.entries(finalPoints).forEach(([player, points]) => {
                newTotalScores[player] = (newTotalScores[player] || 0) + (points as number);
              });
            }
            const newWolfCounts = { ...game.wolfCounts };
            const wolfPlayer = inMeta.wolfPlayer as string | undefined;
            if (wolfPlayer && !isReplace) newWolfCounts[wolfPlayer] = (newWolfCounts[wolfPlayer] || 0) + 1;
            // Update strokes array from hole data to prevent gaps
            const updatedStrokes = { ...game.strokes };
            const holeIndex = message.holeData.hole - 1;
            for (const [player, score] of Object.entries(message.holeData.strokes)) {
              if (!updatedStrokes[player]) updatedStrokes[player] = [];
              while (updatedStrokes[player].length <= holeIndex) updatedStrokes[player].push(0);
              updatedStrokes[player][holeIndex] = score as number;
            }
            const isGameComplete = game.currentHole >= 18;
            // Recompute totals under the no-negative rule: wolf_5 totals are
            // the sum of per-hole points clamped at 0, so holes scored before
            // the rule change stop dragging totals down. Regular wolf totals
            // are also rebuilt from history when this was a hole replacement,
            // so a replaced hole is not double-counted.
            let totalsAfterHole = newTotalScores;
            if (game.gameType === "wolf_5" || (isWolfGameType(game.gameType) && isReplace)) {
              totalsAfterHole = {};
              game.players.forEach(p => { totalsAfterHole[p] = 0; });
              newHoleHistory.forEach(h => {
                Object.entries(h.points || {}).forEach(([p, v]) => {
                  totalsAfterHole[p] = (totalsAfterHole[p] || 0) + (game.gameType === "wolf_5" ? Math.max(0, Number(v) || 0) : (Number(v) || 0));
                });
              });
            }
            // Wolf rotation — wolf_5 uses a catch-up finish on holes 16-18
            let nextWolfIndex: number;
            let nextSettings = game.gameSettings;
            if (game.gameType === "wolf_5" && Array.isArray(game.players) && game.players.length === 5 && !isGameComplete) {
              const players: string[] = game.players;
              const justCompleted = game.currentHole;
              if (justCompleted < 15) {
                // Straight rotation holes 1-15: everyone is wolf exactly 3 times
                nextWolfIndex = (game.currentWolfIndex + 1) % players.length;
              } else {
                // Holes 16-18 (user rule, Aug 22): LAST-place player by wolf
                // points is wolf, re-evaluated before EVERY hole — a wolf who
                // wins +4 and jumps out of last hands the role to the new
                // last-place player. Ties for last alternate. Supersedes the
                // cached gameSettings.wolfFinale array (computed once at hole
                // 15) — post-15 score edits now re-shape the finale.
                const settingsIn = (game.gameSettings as Record<string, any>) || {};
                const priorFinale = (Array.isArray(settingsIn.wolfFinaleAssignments)
                  ? settingsIn.wolfFinaleAssignments : []) as string[];
                const wolfPlayer = selectFinaleWolf(players, totalsAfterHole, priorFinale);
                nextWolfIndex = Math.max(0, players.indexOf(wolfPlayer));
                const { wolfFinale: _legacyCache, ...settingsWithoutLegacy } = settingsIn;
                nextSettings = { ...settingsWithoutLegacy, wolfFinaleAssignments: [...priorFinale, wolfPlayer] };
              }
            } else {
              nextWolfIndex = (game.currentWolfIndex + 1) % game.players.length;
            }
            const updateData: any = {
              currentHole: isGameComplete ? 18 : game.currentHole + 1,
              currentWolfIndex: nextWolfIndex,
              ...(game.gameType === "wolf_5" ? { gameSettings: nextSettings } : {}),
              totalScores: totalsAfterHole,
              wolfCounts: newWolfCounts,
              holeHistory: newHoleHistory,
              strokes: updatedStrokes,
              active: !isGameComplete,
            };

            await storage.updateGame(currentGameId, updateData);
            const updatedGame = await storage.getGame(currentGameId);
            if (updatedGame) {
              broadcastToGame(currentGameId, { type: "game_updated", game: fixStrokes(updatedGame) });

              // If this game is part of a tournament, broadcast score update
              // and auto-update player status when game completes
              if (updatedGame.tournamentId) {
                if (isGameComplete) {
                  // Mark all players in this game as "finished"
                  const gamePlayers = updatedGame.players as string[];
                  for (const playerName of gamePlayers) {
                    await storage.updateTournamentPlayerStatusByName(updatedGame.tournamentId, playerName, "finished");
                  }
                }
                broadcastTournamentScoreUpdate(updatedGame.tournamentId, updatedGame);
              }
            }
            break;
          }
          case "press_call": {
            // Correct press semantics (docs/PRESS-RULES.md): a press is a NEW side
            // match starting on the current hole, persisted in gameSettings.pressBets.
            if (!currentGameId) break;
            const pGame = await storage.getGame(currentGameId);
            if (!pGame) break;
            const side = message.side === "A" ? "A" : "B";
            // A press is called AFTER a hole is decided and starts on the NEXT TEE.
            const startHole = pGame.currentHole + 1;
            if (startHole > 18) break; // called on 18: nothing left to press
            // Nassau: the press runs to the end of the current nine-hole half
            // (starting 1-9 -> thru 9; starting 10-18 -> thru 18).
            // Other match games: the press restarts all-square and runs the
            // remaining holes of the round (thru 18).
            const segment = pGame.gameType === "nassau"
              ? (startHole <= 9 ? "front" : "back")
              : "overall";
            const presses = ((pGame.gameSettings as any)?.pressBets as any[]) ?? [];
            const unit = (typeof message.amount === "number" && message.amount >= 1)
              ? message.amount
              : ((pGame.gameConfig as any)?.betPools?.[0]?.value as number) ?? 5;
            const press = {
              id: `press-${presses.length + 1}`,
              side,
              calledBy: String(message.calledBy ?? ""),
              startHole,
              segment,
              amount: unit,
              status: "live",
            };
            const newSettings = { ...(pGame.gameSettings as any), pressBets: [...presses, press] };
            const updatedPressGame = await storage.updateGame(currentGameId, { gameSettings: newSettings } as any);
            if (updatedPressGame) {
              broadcastToGame(currentGameId, { type: "game_updated", game: fixStrokes(updatedPressGame) });
            }
            break;
          }

          case "edit_hole": {
            if (!currentGameId) break;
            const game = await storage.getGame(currentGameId);
            if (!game) break;
            try {
              const edited = recalculateHole(game, message.holeNumber, message.newStrokes);
              const updated = await storage.updateGame(currentGameId, edited);
              if (updated) {
                broadcastToGame(currentGameId, { type: "game_updated", game: fixStrokes(updated) });
                if (updated.tournamentId) {
                  broadcastTournamentScoreUpdate(updated.tournamentId, updated);
                }
              }
            } catch (err) {
              console.error("edit_hole error:", err);
              ws.send(JSON.stringify({ type: "error", message: err instanceof Error ? err.message : "Edit failed" }));
            }
            break;
          }
          case "join_tournament": {
            if (currentTournamentId) leaveTournamentRoom(currentTournamentId, ws);
            currentTournamentId = message.tournamentId;
            joinTournamentRoom(message.tournamentId, ws);
            // Send current tournament state
            const tournament = await storage.getTournament(message.tournamentId);
            if (tournament) {
              const players = await storage.getTournamentPlayers(message.tournamentId);
              ws.send(JSON.stringify({
                type: "tournament_updated",
                tournament: { ...tournament, players },
              }));
            }
            break;
          }
          case "leave_tournament": {
            if (currentTournamentId) {
              leaveTournamentRoom(currentTournamentId, ws);
              currentTournamentId = null;
            }
            break;
          }
        }
      } catch (error) {
        console.error("WebSocket message error:", error);
        ws.send(JSON.stringify({ type: "error", message: "Invalid message format" }));
      }
    });

    ws.on("close", () => {
      if (currentGameId) leaveGame(currentGameId, ws);
      if (currentTournamentId) leaveTournamentRoom(currentTournamentId, ws);
    });
  });

  // ── Server-side keepalive interval ─────────────────────────────────────
  // Ping every 30s. If no pong comes back by next interval, terminate.
  const keepalive = setInterval(() => {
    wss.clients.forEach((ws) => {
      const ext = ws as WebSocket & { _isAlive?: boolean };
      if (ext._isAlive === false) {
        ws.terminate();
        return;
      }
      ext._isAlive = false;
      ws.ping();
      // Also send app-level ping (redundant but survives proxies)
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    });
  }, 30_000);

  wss.on("close", () => clearInterval(keepalive));

  function joinGame(gameId: string, ws: WebSocket) {
    if (!gameConnections.has(gameId)) gameConnections.set(gameId, new Set());
    gameConnections.get(gameId)!.add(ws);
  }
  function leaveGame(gameId: string, ws: WebSocket) {
    const conns = gameConnections.get(gameId);
    if (conns) { conns.delete(ws); if (conns.size === 0) gameConnections.delete(gameId); }
  }
  function broadcastToGame(gameId: string, message: any) {
    const conns = gameConnections.get(gameId);
    if (conns) {
      const str = JSON.stringify(message);
      conns.forEach(ws => { if (ws.readyState === WebSocket.OPEN) ws.send(str); });
    }
  }

  /**
   * Broadcast a score update to all viewers of a tournament.
   * Sends the full updated leaderboard so the frontend can just swap it in.
   */
  // Track previous leaderboard positions for differential view (Phase 5.4)
  const prevTournamentPositions = new Map<string, Map<string, number>>();

  async function broadcastTournamentScoreUpdate(tournamentId: string, game: Game) {
    try {
      const leaderboard = await storage.getTournamentLeaderboard(tournamentId);

      // Compute movement deltas (Phase 5.4)
      const prevMap = prevTournamentPositions.get(tournamentId) || new Map<string, number>();
      for (const entry of leaderboard) {
        const prevPos = prevMap.get(entry.playerName);
        (entry as any).previousPosition = prevPos ?? null;
        // Compute birdie streak from game scores
        if (game && game.scores) {
          const playerScores = (game.scores as any)[entry.playerName];
          if (playerScores && Array.isArray(playerScores) && game.pars) {
            let streak = 0;
            for (let i = playerScores.length - 1; i >= 0; i--) {
              const s = playerScores[i];
              const p = game.pars[i];
              if (s > 0 && p > 0 && s < p) streak++;
              else break;
            }
            (entry as any).birdieStreak = streak;
          }
        }
      }
      // Store current positions for next comparison
      const newMap = new Map<string, number>();
      leaderboard.forEach(e => newMap.set(e.playerName, e.position));
      prevTournamentPositions.set(tournamentId, newMap);

      broadcastToTournament(tournamentId, {
        type: "tournament_score_update",
        tournamentId,
        leaderboard,
      });
    } catch (err) {
      console.error("broadcastTournamentScoreUpdate error:", err);
    }
  }

  // ── Demo outreach mailer (internal; token-authed) ─────────────────────────
  // Sends via Resend from the PinPlay domain. Used for course outreach emails.
  // Secured with OUTREACH_MAIL_TOKEN; no auth session, no user data touched.
  app.post("/api/outreach/send", async (req, res) => {
    const token = process.env.OUTREACH_MAIL_TOKEN;
    if (!token || req.headers.authorization !== `Bearer ${token}`) {
      return res.status(401).json({ message: "unauthorized" });
    }
    try {
      const key = process.env.RESEND_API_KEY;
      if (!key) return res.status(500).json({ message: "RESEND_API_KEY not configured" });
      const { from, to, subject, html, text, reply_to } = req.body;
      if (!to || !subject || (!html && !text)) {
        return res.status(400).json({ message: "to, subject, and html or text required" });
      }
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: from || "PinPlay <ben@pinplay.golf>", to, subject, html, text, reply_to }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return res.status(r.status).json({ message: "Send failed", detail: data });
      res.json({ id: data.id });
    } catch (e) {
      res.status(500).json({ message: String(e) });
    }
  });

  return httpServer;
}
