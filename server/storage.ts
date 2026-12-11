import { eq, desc, and, or, ilike, sql as sqlOp, count, asc } from "drizzle-orm";
import { db, pool } from "./db";
import { games, users, otpCodes, oauthAccounts, favorites, tournaments, tournamentPlayers, tournamentTeams, tournamentRounds, gameTemplates, globalGameTemplates, tournamentMatches, sideBets, gameParticipants, courseProfiles } from "@shared/schema";
import type { Game, InsertGame, UpdateGame, User, InsertUser, OAuthAccount, Favorite, Tournament, InsertTournament, TournamentPlayer, InsertTournamentPlayer, LeaderboardEntry, HoleDetail, HoleDetailResult, SkinsHoleDetail, TournamentTeam, TournamentRound, InsertTournamentRound, GameTemplate, InsertGameTemplate, TournamentMatch, InsertTournamentMatch, SideBet, InsertSideBet, GlobalGameTemplate } from "@shared/schema";
import { generateInviteCode } from "@shared/schema";
import { randomUUID } from "crypto";
import session from "express-session";
import connectPg from "connect-pg-simple";
import createMemoryStore from "memorystore";

const PostgresSessionStore = connectPg(session);
const MemoryStore = createMemoryStore(session);

// ── Storage interface ─────────────────────────────────────────────────────────

export interface IStorage {
  // Games
  getGame(id: string): Promise<Game | undefined>;
  createGame(game: InsertGame): Promise<Game>;
  updateGame(id: string, updates: UpdateGame): Promise<Game | undefined>;
  deleteGame(id: string): Promise<boolean>;
  getGamesByUser(userId: number): Promise<Game[]>;
  getGamesByPlayerName(name: string): Promise<Game[]>;
  addGameParticipant(gameId: string, userId: number, playerName: string): Promise<void>;
  getGamesByParticipant(userId: number): Promise<Game[]>;
  getGamesBySession(sessionId: string): Promise<Game[]>;
  getGamesByIds(ids: string[]): Promise<Game[]>;
  linkGamesToUser(sessionId: string, userId: number): Promise<number>;
  getGamesByTournament(tournamentId: string): Promise<Game[]>;

  // Users
  getUser(id: number): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByPhone(phone: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUser(id: number, updates: Partial<InsertUser>): Promise<User | undefined>;

  // OTP
  createOtp(contact: string, code: string, expiresAt: Date): Promise<void>;
  verifyOtp(contact: string, code: string): Promise<boolean>;

  // OAuth
  getOAuthAccount(provider: string, providerId: string): Promise<OAuthAccount | undefined>;
  createOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<OAuthAccount>;
  linkOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<OAuthAccount | undefined>;

  // Favorites
  getFavorites(userId: number): Promise<(Favorite & { avatarUrl: string | null; handicapIndex: number | null })[]>;
  addFavorite(userId: number, favoriteUserId: number, favoriteName: string): Promise<Favorite>;
  removeFavorite(userId: number, favoriteUserId: number): Promise<boolean>;
  searchUsers(query: string, excludeUserId: number): Promise<User[]>;

  // Tournaments
  createTournament(data: Omit<InsertTournament, "inviteCode">): Promise<Tournament>;
  getTournament(id: string): Promise<Tournament | undefined>;
  getTournamentByInviteCode(code: string): Promise<Tournament | undefined>;
  updateTournament(id: string, updates: Partial<Tournament>): Promise<Tournament | undefined>;
  deleteTournament(id: string): Promise<boolean>;
  joinTournament(tournamentId: string, userId: number | null, playerName: string, isGuest?: boolean): Promise<TournamentPlayer>;
  addTournamentPlayer(tournamentId: string, playerName: string, userId?: number | null): Promise<TournamentPlayer>;
  joinTournament(tournamentId: string, userId: number | null, playerName: string, isGuest?: boolean, handicap?: number | null): Promise<TournamentPlayer>;
  setTournamentPlayerHandicap(tournamentId: string, playerName: string, handicap: number | null): Promise<void>;
  leaveTournament(tournamentId: string, userId: number): Promise<boolean>;
  getTournamentPlayers(tournamentId: string): Promise<(TournamentPlayer & { avatarUrl: string | null })[]>;
  getTournamentGames(tournamentId: string): Promise<Game[]>;
  getTournamentLeaderboard(tournamentId: string, view?: string): Promise<LeaderboardEntry[]>;
  getSkinsHoleDetail(tournamentId: string): Promise<SkinsHoleDetail>;
  updateTournamentStatus(tournamentId: string, status: string): Promise<Tournament | undefined>;
  getTournamentsByUser(userId: number): Promise<(Tournament & { playerCount: number })[]>;
  getTournamentsByCreator(userId: number): Promise<Tournament[]>;
  updateTournamentPlayerStatus(tournamentId: string, userId: number, status: string): Promise<void>;
  updateTournamentPlayerStatusByName(tournamentId: string, playerName: string, status: string): Promise<void>;

  // Tournament Teams (Phase 3)
  createTournamentTeam(tournamentId: string, teamName: string, teamColor: string): Promise<TournamentTeam>;
  getTournamentTeams(tournamentId: string): Promise<(TournamentTeam & { memberCount: number })[]>;
  updateTournamentTeam(teamId: number, updates: { teamName?: string; teamColor?: string }): Promise<TournamentTeam | undefined>;
  deleteTournamentTeam(teamId: number): Promise<boolean>;
  assignPlayerToTeam(tournamentId: string, playerName: string, teamId: number): Promise<void>;
  removePlayerFromTeam(tournamentId: string, playerName: string): Promise<void>;

  // Course Profiles (self-healing course data cache)
  getCourseProfile(courseKey: string): Promise<{ courseKey: string; name: string; city: string; state: string; par: number | null; pars: number[] | null; hcpRanks: number[] | null; source: string } | null>;
  upsertCourseProfile(profile: { courseKey: string; name: string; city?: string; state?: string; par?: number | null; pars?: number[] | null; hcpRanks?: number[] | null; source?: string }): Promise<void>;

  // Session store
  sessionStore: session.Store;

  // Account deletion
  deleteUser(id: number): Promise<boolean>;

  // Tournament Rounds
  getTournamentRounds(tournamentId: string): Promise<TournamentRound[]>;
  createTournamentRound(insertRound: InsertTournamentRound): Promise<TournamentRound>;
  deleteTournamentRound(id: number): Promise<void>;

  // Game Templates
  getGameTemplates(userId: number): Promise<GameTemplate[]>;
  createGameTemplate(insertTemplate: InsertGameTemplate): Promise<GameTemplate>;
  deleteGameTemplate(id: number, userId: number): Promise<void>;

  // Global Game Templates (community-shared custom games)
  getGlobalGameTemplates(): Promise<GlobalGameTemplate[]>;
  createGlobalGameTemplate(configId: string, name: string, description: string | null, config: any, createdBy?: number): Promise<GlobalGameTemplate>;
  incrementGlobalTemplateUsage(configId: string): Promise<void>;

  // Tournament Matches (Phase 5.2: Ryder Cup & pairings)
  getTournamentMatches(tournamentId: string): Promise<TournamentMatch[]>;
  createTournamentMatch(insertMatch: InsertTournamentMatch): Promise<TournamentMatch>;
  updateTournamentMatch(id: number, updates: Partial<TournamentMatch>): Promise<TournamentMatch | undefined>;
  deleteTournamentMatch(id: number): Promise<void>;
  getRyderCupScore(tournamentId: string): Promise<{ team1Points: number; team2Points: number; matches: TournamentMatch[] }>;

  // Side Bets (Phase 5.3)
  getSideBets(tournamentId: string): Promise<SideBet[]>;
  getGameSideBets(gameId: string): Promise<SideBet[]>;
  createSideBet(insertBet: InsertSideBet): Promise<SideBet>;
  updateSideBetStatus(id: number, status: string, result?: { winnerId?: number; winnerName?: string }): Promise<SideBet | undefined>;
  deleteSideBet(id: number): Promise<void>;

  // Multi-day cumulative leaderboard (Phase 5.1)
  getMultiDayLeaderboard(tournamentId: string, view?: string): Promise<{ leaderboard: LeaderboardEntry[]; rounds: TournamentRound[] }>;
}

// ── DatabaseStorage ───────────────────────────────────────────────────────────

export class DatabaseStorage implements IStorage {
  sessionStore: session.Store;

  constructor() {
    this.sessionStore = new PostgresSessionStore({
      pool,
      createTableIfMissing: true,
    });
  }

  // Games ──────────────────────────────────────────────────────────────────────

  async getGame(id: string): Promise<Game | undefined> {
    const [game] = await db.select().from(games).where(eq(games.id, id));
    return game;
  }

  async createGame(insertGame: InsertGame): Promise<Game> {
    const players = insertGame.players as string[];
    const scores: Record<string, number[]> = {};
    const strokes: Record<string, number[]> = {};
    const totalScores: Record<string, number> = {};
    const wolfCounts: Record<string, number> = {};
    players.forEach(p => {
      scores[p] = [];
      strokes[p] = [];
      totalScores[p] = 0;
      wolfCounts[p] = 0;
    });

    const defaultPars = Array(18).fill(4);

    const [game] = await db.insert(games).values({
      id: randomUUID(),
      gameType: insertGame.gameType ?? "wolf",
      userId: insertGame.userId ?? null,
      players,
      teams: (insertGame.teams as string[][] | undefined) ?? [],
      handicaps: (insertGame.handicaps as Record<string, number> | undefined) ?? {},
      courseName: insertGame.courseName ?? "",
      pars: (insertGame.pars && insertGame.pars.length === 18) ? insertGame.pars as number[] : defaultPars,
      strokeIndexes: (insertGame.strokeIndexes && (insertGame.strokeIndexes as number[]).length === 18)
        ? insertGame.strokeIndexes as number[]
        : Array.from({ length: 18 }, (_, i) => i + 1),
      currentHole: 1,
      currentWolfIndex: 0,
      tieCarryover: insertGame.tieCarryover ?? false,
      scores,
      strokes,
      totalScores,
      wolfCounts,
      holeHistory: [],
      active: true,
      miniGames: (insertGame as any).miniGames ?? {},
      gameSettings: (insertGame as any).gameSettings ?? {},
      gameConfig: (insertGame as any).gameConfig ?? {},
      tournamentId: (insertGame as any).tournamentId ?? null,
    }).returning();

    return game;
  }

  async updateGame(id: string, updates: UpdateGame): Promise<Game | undefined> {
    const [game] = await db
      .update(games)
      .set({ ...(updates as any), updatedAt: new Date() })
      .where(eq(games.id, id))
      .returning();
    return game;
  }

  async deleteGame(id: string): Promise<boolean> {
    // Clear participant links first (FK has no cascade; leaving rows would 500 the delete)
    await db.delete(gameParticipants).where(eq(gameParticipants.gameId, id));
    const result = await db.delete(games).where(eq(games.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  async getGamesByUser(userId: number): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(eq(games.userId, userId))
      .orderBy(desc(games.createdAt));
  }

  async getGamesByPlayerName(name: string): Promise<Game[]> {
    // JSONB contains: players array contains the name string
    return db
      .select()
      .from(games)
      .where(sqlOp`${games.players} @> ${JSON.stringify([name])}`)
      .orderBy(desc(games.createdAt));
  }

  async addGameParticipant(gameId: string, userId: number, playerName: string): Promise<void> {
    await db.insert(gameParticipants)
      .values({ gameId, userId, playerName })
      .onConflictDoNothing({ target: [gameParticipants.gameId, gameParticipants.userId] });
  }

  async getGameParticipant(gameId: string, userId: number): Promise<string | null> {
    const [row] = await db
      .select({ playerName: gameParticipants.playerName })
      .from(gameParticipants)
      .where(and(eq(gameParticipants.gameId, gameId), eq(gameParticipants.userId, userId)))
      .limit(1);
    return row?.playerName ?? null;
  }

  async getGamesByParticipant(userId: number): Promise<Game[]> {
    const rows = await db
      .select({ game: games })
      .from(gameParticipants)
      .innerJoin(games, eq(gameParticipants.gameId, games.id))
      .where(eq(gameParticipants.userId, userId))
      .orderBy(desc(gameParticipants.createdAt))
      .limit(200);
    return rows.map(r => r.game);
  }

  async getGamesBySession(sessionId: string): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(sqlOp`${games.sessionId} = ${sessionId}`);
  }

  async getGamesByIds(ids: string[]): Promise<Game[]> {
    if (ids.length === 0) return [];
    return db
      .select()
      .from(games)
      .where(sqlOp`${games.id} = ANY(${sqlOp.raw(`ARRAY[${ids.map(i => `'${i.replace(/'/g, "''")}'`).join(',')}]::varchar[]`)})`);
  }

  async linkGamesToUser(sessionId: string, userId: number): Promise<number> {
    const sessionGames = await this.getGamesBySession(sessionId);
    if (sessionGames.length === 0) return 0;
    // Only link games that don't already have a userId
    const unlinked = sessionGames.filter(g => g.userId === null);
    for (const game of unlinked) {
      await db.update(games).set({ userId }).where(sqlOp`${games.id} = ${game.id}`);
    }
    return unlinked.length;
  }

  async getGamesByTournament(tournamentId: string): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(eq(games.tournamentId, tournamentId))
      .orderBy(desc(games.createdAt));
  }

  // Users ──────────────────────────────────────────────────────────────────────

  async getUser(id: number): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    return user;
  }

  async getUserByPhone(phone: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.phone, phone));
    return user;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async updateUser(id: number, updates: Partial<InsertUser>): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  // OTP ────────────────────────────────────────────────────────────────────────

  async createOtp(contact: string, code: string, expiresAt: Date): Promise<void> {
    await db.insert(otpCodes).values({ contact, code, expiresAt });
  }

  async verifyOtp(contact: string, code: string): Promise<boolean> {
    const [row] = await db
      .select()
      .from(otpCodes)
      .where(eq(otpCodes.contact, contact))
      .orderBy(desc(otpCodes.createdAt));

    if (!row) return false;
    if (row.used) return false;
    if (row.code !== code) return false;
    if (new Date() > row.expiresAt) return false;

    await db.update(otpCodes).set({ used: true }).where(eq(otpCodes.id, row.id));
    return true;
  }

  // OAuth ─────────────────────────────────────────────────────────────────────

  async getOAuthAccount(provider: string, providerId: string): Promise<OAuthAccount | undefined> {
    const [account] = await db
      .select()
      .from(oauthAccounts)
      .where(and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.providerId, providerId)));
    return account;
  }

  async createOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<OAuthAccount> {
    const [account] = await db
      .insert(oauthAccounts)
      .values({ userId, provider, providerId, email: email ?? null })
      .returning();
    return account;
  }

  async linkOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<OAuthAccount | undefined> {
    // Check if already linked
    const existing = await this.getOAuthAccount(provider, providerId);
    if (existing) return existing;
    return this.createOAuthAccount(userId, provider, providerId, email);
  }

  // Favorites ─────────────────────────────────────────────────────────────────

  async getFavorites(userId: number): Promise<(Favorite & { avatarUrl: string | null; handicapIndex: number | null })[]> {
    const rows = await db
      .select({
        id: favorites.id,
        userId: favorites.userId,
        favoriteUserId: favorites.favoriteUserId,
        favoriteName: favorites.favoriteName,
        createdAt: favorites.createdAt,
        avatarUrl: users.avatarUrl,
        handicapIndex: users.handicapIndex,
      })
      .from(favorites)
      .innerJoin(users, eq(favorites.favoriteUserId, users.id))
      .where(eq(favorites.userId, userId))
      .orderBy(favorites.favoriteName);
    return rows;
  }

  async addFavorite(userId: number, favoriteUserId: number, favoriteName: string): Promise<Favorite> {
    // Upsert — ignore if already exists
    const [fav] = await db
      .insert(favorites)
      .values({ userId, favoriteUserId, favoriteName })
      .onConflictDoNothing()
      .returning();
    if (fav) return fav;
    // Already exists — fetch it
    const [existing] = await db
      .select()
      .from(favorites)
      .where(and(eq(favorites.userId, userId), eq(favorites.favoriteUserId, favoriteUserId)));
    return existing!;
  }

  async removeFavorite(userId: number, favoriteUserId: number): Promise<boolean> {
    const result = await db
      .delete(favorites)
      .where(and(eq(favorites.userId, userId), eq(favorites.favoriteUserId, favoriteUserId)));
    return (result.rowCount ?? 0) > 0;
  }

  async searchUsers(query: string, excludeUserId: number): Promise<User[]> {
    const pattern = `%${query}%`;
    return db
      .select()
      .from(users)
      .where(
        and(
          or(
            ilike(users.name, pattern),
            ilike(users.email, pattern),
          ),
          sqlOp`${users.id} != ${excludeUserId}`
        )
      )
      .limit(10);
  }

  // Tournaments ───────────────────────────────────────────────────────────────

  async createTournament(data: Omit<InsertTournament, "inviteCode">): Promise<Tournament> {
    // Generate unique invite code
    let inviteCode = generateInviteCode();
    let existing = await this.getTournamentByInviteCode(inviteCode);
    while (existing) {
      inviteCode = generateInviteCode();
      existing = await this.getTournamentByInviteCode(inviteCode);
    }

    const [tournament] = await db
      .insert(tournaments)
      .values({
        ...data,
        inviteCode,
      })
      .returning();
    return tournament;
  }

  async getTournament(id: string): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.id, id));
    return tournament;
  }

  async getTournamentByInviteCode(code: string): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.inviteCode, code));
    return tournament;
  }

  async updateTournament(id: string, updates: Partial<Tournament>): Promise<Tournament | undefined> {
    const [tournament] = await db
      .update(tournaments)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(tournaments.id, id))
      .returning();
    return tournament;
  }

  async deleteTournament(id: string): Promise<boolean> {
    const result = await db.delete(tournaments).where(eq(tournaments.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  async joinTournament(tournamentId: string, userId: number | null, playerName: string, isGuest = false, handicap: number | null = null): Promise<TournamentPlayer> {
    // Check if already joined (by userId for logged-in users, by name for guests)
    if (userId !== null) {
      const [existing] = await db
        .select()
        .from(tournamentPlayers)
        .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.userId, userId)));
      if (existing) return existing;
    }
    // Check by name too (prevents duplicate names)
    const [existingByName] = await db
      .select()
      .from(tournamentPlayers)
      .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.playerName, playerName)));
    if (existingByName) return existingByName;

    const [tp] = await db
      .insert(tournamentPlayers)
      .values({ tournamentId, userId, playerName, isGuest, status: "registered", handicap })
      .returning();
    return tp;
  }

  async addTournamentPlayer(tournamentId: string, playerName: string, userId: number | null = null): Promise<TournamentPlayer> {
    // Check if player name already exists in this tournament
    const [existing] = await db
      .select()
      .from(tournamentPlayers)
      .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.playerName, playerName)));
    if (existing) return existing;

    const isGuest = userId === null;
    const [tp] = await db
      .insert(tournamentPlayers)
      .values({ tournamentId, userId, playerName, isGuest, status: "registered" })
      .returning();
    return tp;
  }

  async leaveTournament(tournamentId: string, userId: number): Promise<boolean> {
    const result = await db
      .delete(tournamentPlayers)
      .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.userId, userId)));
    return (result.rowCount ?? 0) > 0;
  }

  async getTournamentPlayers(tournamentId: string): Promise<(TournamentPlayer & { avatarUrl: string | null })[]> {
    const rows = await db
      .select({
        id: tournamentPlayers.id,
        tournamentId: tournamentPlayers.tournamentId,
        userId: tournamentPlayers.userId,
        playerName: tournamentPlayers.playerName,
        isGuest: tournamentPlayers.isGuest,
        status: tournamentPlayers.status,
        teamId: tournamentPlayers.teamId,
        handicap: tournamentPlayers.handicap,
        createdAt: tournamentPlayers.createdAt,
        avatarUrl: users.avatarUrl,
      })
      .from(tournamentPlayers)
      .leftJoin(users, eq(tournamentPlayers.userId, users.id))
      .where(eq(tournamentPlayers.tournamentId, tournamentId))
      .orderBy(tournamentPlayers.createdAt);
    return rows as any[];
  }

  async getTournamentGames(tournamentId: string): Promise<Game[]> {
    return this.getGamesByTournament(tournamentId);
  }

  // ── Position assignment helper (shared across all formats) ──
  private assignPositions(entries: LeaderboardEntry[]): LeaderboardEntry[] {
    entries.sort((a, b) => {
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      if (a.netStrokes !== b.netStrokes) return a.netStrokes - b.netStrokes;
      if (a.totalStrokes !== b.totalStrokes) return a.totalStrokes - b.totalStrokes;
      return b.holesCompleted - a.holesCompleted;
    });
    for (let i = 0; i < entries.length; i++) {
      if (i > 0) {
        const prev = entries[i - 1];
        const curr = entries[i];
        if (prev.complete === curr.complete &&
            prev.netStrokes === curr.netStrokes &&
            prev.totalStrokes === curr.totalStrokes) {
          entries[i].position = prev.position;
        } else {
          entries[i].position = i + 1;
        }
      } else {
        entries[i].position = 1;
      }
    }
    return entries;
  }

  // ── Handicap strokes for a specific hole ──
  private handicapStrokesForHole(handicap: number, strokeIndex: number): number {
    const base = Math.floor(handicap / 18);
    const extra = strokeIndex <= (handicap % 18) ? 1 : 0;
    return base + extra;
  }

  // ── Per-player hole-indexed scores for tournament leaderboards ──
  // The live score pipeline (update_strokes / complete_hole WS handlers)
  // writes `strokes` and `holeHistory` but never the legacy `scores` field,
  // so leaderboards must derive scores from holeHistory (the authoritative
  // record — holes are replaced in place on edits). Legacy games that DO
  // have `scores` populated keep using it.
  private holeScoresFor(game: Game): Record<string, number[]> {
    const legacy = (game.scores as Record<string, number[]>) || {};
    if (Object.values(legacy).some(arr => (arr || []).length > 0)) return legacy;
    const fixed: Record<string, number[]> = {};
    for (const hole of (game.holeHistory as Array<{ hole: number; strokes: Record<string, number> }>) || []) {
      for (const [player, score] of Object.entries(hole.strokes || {})) {
        if (!fixed[player]) fixed[player] = [];
        fixed[player][hole.hole - 1] = score as number;
      }
    }
    return fixed;
  }

  async getTournamentLeaderboard(tournamentId: string, view?: string): Promise<LeaderboardEntry[]> {
    const tournament = await this.getTournament(tournamentId);
    const format = tournament?.format ?? "stroke_play";

    // Individual view always uses stroke-play computation
    if (view === "individual" && (format === "best_ball" || format === "scramble")) {
      return this.getStrokePlayLeaderboard(tournamentId);
    }

    if (format === "skins") return this.getSkinsLeaderboard(tournamentId);
    if (format === "best_ball") return this.getBestBallLeaderboard(tournamentId);
    if (format === "scramble") return this.getScrambleLeaderboard(tournamentId);
    if (format === "stableford") return this.getStablefordLeaderboard(tournamentId);
    if (format === "match_play") return this.getMatchPlayLeaderboard(tournamentId);
    if (format === "ringer") return this.getRingerLeaderboard(tournamentId, false);
    if (format === "net_ringer") return this.getRingerLeaderboard(tournamentId, true);
    return this.getStrokePlayLeaderboard(tournamentId);
  }

  // ── Stroke Play (original logic) ──
  private async getStrokePlayLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);

    const entries: LeaderboardEntry[] = [];

    for (const game of tournamentGames) {
      const gamePlayers = game.players as string[];
      const totalScores = game.totalScores as Record<string, number>;
      const handicaps = game.handicaps as Record<string, number>;
      const holeHistory = game.holeHistory as Array<{ hole: number; strokes: Record<string, number> }>;
      const holesCompleted = holeHistory.length;

      // Ground-truth gross from hole-by-hole scores (totalScores may hold
      // per-game points, not strokes) and net relative to par of holes played
      const pars = (game.pars as number[]) || [];
      const strokeIdxs = (game.strokeIndexes as number[]) || [];
      const grossFromHistory: Record<string, number> = {};
      let parPlayedSum = 0;
      const strokesReceivedPerPlayer: Record<string, number> = {};
      for (const hole of holeHistory) {
        parPlayedSum += pars[hole.hole - 1] ?? 4;
        for (const [p, s] of Object.entries(hole.strokes || {})) {
          grossFromHistory[p] = (grossFromHistory[p] || 0) + (Number(s) || 0);
          const sIdx = strokeIdxs[hole.hole - 1] ?? hole.hole;
          strokesReceivedPerPlayer[p] = (strokesReceivedPerPlayer[p] || 0)
            + this.handicapStrokesForHole(handicaps[p] ?? 0, sIdx);
        }
      }

      for (const playerName of gamePlayers) {
        let matchedUserId: number | null = null;
        for (const tp of tPlayers) {
          if (tp.playerName === playerName) {
            matchedUserId = tp.userId;
            break;
          }
        }
        // Include players even if userId is null (guests), but only if registered
        const tPlayer = tPlayers.find(tp => tp.playerName === playerName);
        if (!tPlayer) continue;
        const totalStrokes = grossFromHistory[playerName] ?? 0;
        const handicap = handicaps[playerName] ?? 0;
        const netStrokes = totalStrokes - parPlayedSum - (strokesReceivedPerPlayer[playerName] ?? 0);

        entries.push({
          position: 0,
          playerName,
          userId: matchedUserId,
          avatarUrl: tPlayer.avatarUrl ?? null,
          totalStrokes,
          netStrokes,
          handicap,
          holesCompleted,
          complete: !game.active && holesCompleted > 0,
          gameId: game.id,
          format: "stroke_play",
        });
      }
    }

    return this.assignPositions(entries);
  }

  // ── Skins ──
  // Individual play. Each hole's lowest NET score wins a skin.
  // Ties carry over to the next hole.
  private async computeSkinsField(tournamentId: string) {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);

    // Gather all registered players' hole-by-hole data
    const allPlayers: Array<{
      playerName: string;
      userId: number | null;
      gameId: string;
      handicap: number;
      holeScores: number[];
      strokeIndexes: number[];
      totalGross: number;
      netToPar: number;
      holesCompleted: number;
      complete: boolean;
    }> = [];

    for (const game of tournamentGames) {
      const scores = this.holeScoresFor(game);
      const handicaps = game.handicaps as Record<string, number>;
      const strokeIndexes = (game.strokeIndexes as number[]) || [];
      const holeHistory = game.holeHistory as Array<any>;
      const pars = (game.pars as number[]) || [];
      // Ground truth for stroke totals is the hole-by-hole scores.
      // (game.totalScores holds per-game points — skins won, wolf points —
      // NOT stroke sums, so never use it as a gross stroke total here.)
      const grossFromHistory: Record<string, number> = {};
      for (const hole of holeHistory) {
        for (const [p, s] of Object.entries(hole.strokes || {})) {
          grossFromHistory[p] = (grossFromHistory[p] || 0) + (Number(s) || 0);
        }
      }
      // Net strokes relative to par, through the holes actually played:
      // sum(gross) - sum(par of played holes) - handicap strokes received on those holes.
      const parOfPlayed: number[] = [];
      for (const hole of holeHistory) {
        parOfPlayed.push(pars[hole.hole - 1] ?? 4);
      }
      const parPlayedSum = parOfPlayed.reduce((a, b) => a + b, 0);

      for (const playerName of game.players as string[]) {
        const tp = tPlayers.find(p => p.playerName === playerName);
        if (!tp) continue;
        const holeScores = scores[playerName] || [];
        if (holeScores.length === 0) continue;

        const hc = handicaps[playerName] ?? 0;
        // Handicap strokes received on the holes played so far
        let strokesReceived = 0;
        for (const hole of holeHistory) {
          const sIdx = strokeIndexes[hole.hole - 1] ?? hole.hole;
          strokesReceived += this.handicapStrokesForHole(hc, sIdx);
        }

        allPlayers.push({
          playerName,
          userId: tp.userId,
          gameId: game.id,
          handicap: hc,
          holeScores,
          strokeIndexes,
          totalGross: grossFromHistory[playerName] ?? 0,
          netToPar: (grossFromHistory[playerName] ?? 0) - parPlayedSum - strokesReceived,
          holesCompleted: holeHistory.length,
          complete: !game.active && holeHistory.length > 0,
        });
      }
    }

    // Compute skins hole-by-hole (keeping per-hole outcomes for the detail view)
    const holes: HoleDetail[] = [];
    const skinsWon = new Map<string, number>();
    let carryover = 0;
    const maxHoles = Math.max(...allPlayers.map(p => p.holeScores.length), 0);

    for (let holeIdx = 0; holeIdx < maxHoles; holeIdx++) {
      const holeResults: HoleDetailResult[] = [];

      for (const player of allPlayers) {
        if (holeIdx >= player.holeScores.length) continue;
        const gross = player.holeScores[holeIdx];
        if (!gross || gross === 0) continue;

        const strokeIdx = player.strokeIndexes[holeIdx] ?? (holeIdx + 1);
        const hs = this.handicapStrokesForHole(player.handicap, strokeIdx);
        holeResults.push({ playerName: player.playerName, gross, net: gross - hs, strokesReceived: hs });
      }

      if (holeResults.length === 0) continue;

      const minNet = Math.min(...holeResults.map(r => r.net));
      const winners = holeResults.filter(r => r.net === minNet);

      const carryoverIn = carryover;
      let winner: string | null = null;
      let skinsAwarded = 0;
      if (winners.length === 1) {
        winner = winners[0].playerName;
        skinsAwarded = 1 + carryover;
        skinsWon.set(winner, (skinsWon.get(winner) ?? 0) + skinsAwarded);
        carryover = 0;
      } else {
        carryover += 1;
      }

      holes.push({ hole: holeIdx + 1, carryoverIn, results: holeResults, winner, skinsAwarded, carryoverOut: carryover });
    }

    return { allPlayers, skinsWon, holes };
  }

  private async getSkinsLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const { allPlayers, skinsWon } = await this.computeSkinsField(tournamentId);

    // Build leaderboard entries ranked by skins won (desc)
    const entries: LeaderboardEntry[] = allPlayers.map(p => ({
      position: 0,
      playerName: p.playerName,
      userId: p.userId,
      totalStrokes: p.totalGross,
      netStrokes: p.netToPar,
      handicap: p.handicap,
      holesCompleted: p.holesCompleted,
      complete: p.complete,
      gameId: p.gameId,
      skinsWon: skinsWon.get(p.playerName) ?? 0,
      format: "skins",
    }));

    // Sort by skins won (desc), then net strokes (asc) as tiebreaker
    entries.sort((a, b) => {
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      const sk = (b.skinsWon ?? 0) - (a.skinsWon ?? 0);
      if (sk !== 0) return sk;
      if (a.netStrokes !== b.netStrokes) return a.netStrokes - b.netStrokes;
      return b.holesCompleted - a.holesCompleted;
    });
    for (let i = 0; i < entries.length; i++) {
      entries[i].position = i + 1;
      if (i > 0 && (entries[i - 1].skinsWon ?? 0) === (entries[i].skinsWon ?? 0) &&
          entries[i - 1].complete === entries[i].complete) {
        entries[i].position = entries[i - 1].position;
      }
    }

    return entries;
  }

  // Hole-by-hole skin outcomes for the tournament detail view
  async getSkinsHoleDetail(tournamentId: string): Promise<SkinsHoleDetail> {
    const { allPlayers, skinsWon, holes } = await this.computeSkinsField(tournamentId);
    return {
      format: "skins",
      players: allPlayers.map(p => ({
        playerName: p.playerName,
        handicap: p.handicap,
        skinsWon: skinsWon.get(p.playerName) ?? 0,
      })),
      holes,
    };
  }

  // ── Best Ball ──
  // Team format. Each game is a team's round. All players in a game
  // are on the same team. Best (lowest net) score per hole counts.
  private async getBestBallLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);
    const tTeams = await this.getTournamentTeams(tournamentId);
    const entries: LeaderboardEntry[] = [];
    let teamNum = 0;

    for (const game of tournamentGames) {
      const players = game.players as string[];
      const scores = this.holeScoresFor(game);
      const handicaps = game.handicaps as Record<string, number>;
      const strokeIndexes = (game.strokeIndexes as number[]) || [];
      const holeHistory = game.holeHistory as Array<any>;
      const holesCompleted = holeHistory.length;

      // A game can contain MULTIPLE teams going off together. Split by
      // game.teams when present, else by tournament-roster team assignments,
      // else one team = the whole group.
      let gameTeams: string[][];
      if (Array.isArray(game.teams) && game.teams.length > 0) {
        gameTeams = game.teams as string[][];
      } else {
        const byTeamId = new Map<string, string[]>();
        for (const p of players) {
          const tid = tPlayers.find(tp => tp.playerName === p)?.teamId ?? null;
          const key = tid === null ? `solo-${p}` : `team-${tid}`;
          if (!byTeamId.has(key)) byTeamId.set(key, []);
          byTeamId.get(key)!.push(p);
        }
        gameTeams = Array.from(byTeamId.values());
      }

      for (const roster of gameTeams) {
        const rosterPlayers = roster.filter(p => players.includes(p));
        if (rosterPlayers.length === 0) continue;
        teamNum++;
        const rosterTeamIds = new Set(rosterPlayers.map(p => tPlayers.find(tp => tp.playerName === p)?.teamId ?? null));
        const tTeam = tTeams.find(t => rosterTeamIds.has(t.id));
        const teamName = tTeam?.teamName ?? `Team ${teamNum}`;

        // Compute best-ball score per hole for THIS team only
        let bestBallGross = 0;
        let bestBallNet = 0;
        const maxHoles = Math.max(...rosterPlayers.map(p => (scores[p] || []).length), 0);

        for (let holeIdx = 0; holeIdx < maxHoles; holeIdx++) {
          let bestNet = Infinity;
          let bestGrossForHole = Infinity;

          for (const playerName of rosterPlayers) {
            const holeScores = scores[playerName] || [];
            if (holeIdx >= holeScores.length) continue;
            const gross = holeScores[holeIdx];
            if (!gross || gross === 0) continue;

            const handicap = handicaps[playerName] ?? 0;
            const strokeIdx = strokeIndexes[holeIdx] ?? (holeIdx + 1);
            const hs = this.handicapStrokesForHole(handicap, strokeIdx);
            const net = gross - hs;

            if (net < bestNet) {
              bestNet = net;
              bestGrossForHole = gross;
            }
          }

          if (bestNet !== Infinity) {
            bestBallNet += bestNet;
            bestBallGross += bestGrossForHole;
          }
        }

        entries.push({
          position: 0,
          playerName: teamName,
          userId: null,
          totalStrokes: bestBallGross,
          netStrokes: bestBallNet,
          handicap: 0,
          holesCompleted,
          complete: !game.active && holesCompleted > 0,
          gameId: game.id,
          teamName,
          teamPlayers: rosterPlayers,
          format: "best_ball",
        });
      }
    }

    return this.assignPositions(entries);
  }

  // ── Scramble ──
  // Team format. Each game is a team's round. Team plays one ball -
  // first player's scores represent the team score.
  // Team handicap = 25% of average player handicap.
  private async getScrambleLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);
    const tTeams = await this.getTournamentTeams(tournamentId);
    const entries: LeaderboardEntry[] = [];
    let teamNum = 0;

    for (const game of tournamentGames) {
      const players = game.players as string[];
      const handicaps = (game.handicaps as Record<string, number>) || {};
      const holeHistory = (game.holeHistory as Array<any>) || [];
      const pars = (game.pars as number[]) || [];
      const holeScores = this.holeScoresFor(game);

      // A game can contain MULTIPLE teams going off together (e.g. two 2-man
      // teams in one foursome). game.teams (array of rosters) holds the split;
      // for games started before rosters were saved, derive the split from the
      // tournament roster's team assignments.
      let gameTeams: string[][];
      if (Array.isArray(game.teams) && game.teams.length > 0) {
        gameTeams = game.teams as string[][];
      } else {
        const byTeamId = new Map<string, string[]>();
        for (const p of players) {
          const tid = tPlayers.find(tp => tp.playerName === p)?.teamId ?? null;
          const key = tid === null ? `solo-${p}` : `team-${tid}`;
          if (!byTeamId.has(key)) byTeamId.set(key, []);
          byTeamId.get(key)!.push(p);
        }
        gameTeams = Array.from(byTeamId.values());
      }

      // Par of the holes played (same for every team in this game)
      const parPlayed = holeHistory.reduce((sum, h) => sum + (pars[h.hole - 1] ?? 4), 0);
      const holesCompleted = holeHistory.length;

      for (const roster of gameTeams) {
        const rosterPlayers = roster.filter(p => players.includes(p));
        if (rosterPlayers.length === 0) continue;
        teamNum++;
        // Prefer the real team name/color from the tournament roster
        const rosterTeamIds = new Set(
          rosterPlayers.map(p => tPlayers.find(tp => tp.playerName === p)?.teamId ?? null)
        );
        const tTeam = tTeams.find(t => rosterTeamIds.has(t.id));
        const teamName = tTeam?.teamName ?? `Team ${teamNum}`;

        // Scramble gross: members share one score per hole; use the first member
        // with recorded scores. Ground truth = hole history.
        let teamGross = 0;
        const firstWithScores = rosterPlayers.find(p => (holeScores[p] || []).some(s => s > 0));
        if (firstWithScores) {
          teamGross = (holeScores[firstWithScores] || []).reduce((a, b) => a + (Number(b) || 0), 0);
        }

        // Team handicap allowance (corrected Oct 2026):
        //   2/3-man scramble: 25% of the SUM of handicaps
        //   4-man scramble: 20% of the SUM
        const handicapSum = rosterPlayers.reduce((sum, p) => sum + (handicaps[p] ?? 0), 0);
        const allowancePct = rosterPlayers.length >= 4 ? 0.20 : 0.25;
        const teamHandicap = Math.round(handicapSum * allowancePct);
        // Net relative to par through the holes played
        const teamNet = teamGross - parPlayed - teamHandicap;

        entries.push({
          position: 0,
          playerName: teamName,
          userId: null,
          totalStrokes: teamGross,
          netStrokes: teamNet,
          handicap: teamHandicap,
          holesCompleted,
          complete: !game.active && holesCompleted > 0,
          gameId: game.id,
          teamName,
          teamPlayers: rosterPlayers,
          format: "scramble",
        });
      }
    }

    return this.assignPositions(entries);
  }

  // ── Stableford ──
  // Individual play. Points per hole based on net score vs par:
  // Eagle(2-under)=5, Birdie=4, Par=3, Bogey=2, Dbl Bogey=1, Worse=0.
  // Quota = 36 - handicap. Higher points wins.
  private async getStablefordLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);

    const entries: LeaderboardEntry[] = [];

    for (const game of tournamentGames) {
      const scores = this.holeScoresFor(game);
      const handicaps = game.handicaps as Record<string, number>;
      const pars = (game.pars as number[]) || [];
      const strokeIndexes = (game.strokeIndexes as number[]) || [];
      const holeHistory = game.holeHistory as Array<any>;
      const holesCompleted = holeHistory.length;

      for (const playerName of game.players as string[]) {
        const tp = tPlayers.find(p => p.playerName === playerName);
        if (!tp) continue;
        const holeScores = scores[playerName] || [];
        if (holeScores.length === 0) continue;

        const handicap = handicaps[playerName] ?? 0;
        let points = 0;

        for (let i = 0; i < holeScores.length; i++) {
          const gross = holeScores[i];
          if (!gross || gross === 0) continue;
          const par = pars[i] ?? 4;
          const strokeIdx = strokeIndexes[i] ?? (i + 1);
          const hs = this.handicapStrokesForHole(handicap, strokeIdx);
          const net = gross - hs;
          const diff = net - par;
          if (diff <= -2) points += 5;
          else if (diff === -1) points += 4;
          else if (diff === 0) points += 3;
          else if (diff === 1) points += 2;
          else if (diff === 2) points += 1;
        }

        const totalGross = (game.totalScores as Record<string, number>)[playerName] ?? 0;
        const quota = Math.max(0, 36 - Math.round(handicap));

        entries.push({
          position: 0,
          playerName,
          userId: tp.userId,
          avatarUrl: tp.avatarUrl ?? null,
          totalStrokes: totalGross,
          netStrokes: totalGross - Math.round(handicap),
          handicap,
          holesCompleted,
          complete: !game.active && holesCompleted > 0,
          gameId: game.id,
          stablefordPoints: points,
          quota,
          format: "stableford",
        });
      }
    }

    entries.sort((a, b) => {
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      const pa = a.stablefordPoints ?? 0;
      const pb = b.stablefordPoints ?? 0;
      if (pa !== pb) return pb - pa;
      return b.holesCompleted - a.holesCompleted;
    });
    for (let i = 0; i < entries.length; i++) {
      entries[i].position = i + 1;
      if (i > 0 &&
          (entries[i - 1].stablefordPoints ?? 0) === (entries[i].stablefordPoints ?? 0) &&
          entries[i - 1].complete === entries[i].complete) {
        entries[i].position = entries[i - 1].position;
      }
    }
    return entries;
  }

  // ── Match Play ──
  // Each game is a 1v1 match. Leaderboard shows match results.
  private async getMatchPlayLeaderboard(tournamentId: string): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);

    const entries: LeaderboardEntry[] = [];

    for (const game of tournamentGames) {
      const players = game.players as string[];
      if (players.length < 2) continue;

      const scores = this.holeScoresFor(game);
      const handicaps = game.handicaps as Record<string, number>;
      const strokeIndexes = (game.strokeIndexes as number[]) || [];
      const holeHistory = game.holeHistory as Array<any>;
      const holesCompleted = holeHistory.length;

      let p1Wins = 0, p2Wins = 0;
      const p1 = players[0], p2 = players[1];

      for (let i = 0; i < holesCompleted; i++) {
        const s1 = scores[p1]?.[i] ?? 0;
        const s2 = scores[p2]?.[i] ?? 0;
        if (!s1 || !s2) continue;

        const h1 = handicaps[p1] ?? 0, h2 = handicaps[p2] ?? 0;
        const strokeIdx = strokeIndexes[i] ?? (i + 1);
        const net1 = s1 - this.handicapStrokesForHole(h1, strokeIdx);
        const net2 = s2 - this.handicapStrokesForHole(h2, strokeIdx);

        if (net1 < net2) p1Wins++;
        else if (net2 < net1) p2Wins++;
      }

      const holesRemaining = 18 - holesCompleted;
      const matchDiff = p1Wins - p2Wins;

      const statusFor = (isP1: boolean): { status: string; holesUp: number } => {
        const diff = isP1 ? matchDiff : -matchDiff;
        if (diff > 0) {
          if (diff > holesRemaining) {
            return { status: `${diff}&${holesRemaining}`, holesUp: diff };
          }
          return { status: `${diff}UP`, holesUp: diff };
        } else if (diff < 0) {
          const d = -diff;
          if (d > holesRemaining) {
            return { status: `${d}&${holesRemaining}`, holesUp: diff };
          }
          return { status: `${d}DN`, holesUp: diff };
        }
        return { status: "AS", holesUp: 0 };
      };

      const tp1 = tPlayers.find(p => p.playerName === p1);
      const tp2 = tPlayers.find(p => p.playerName === p2);
      // Gross strokes from hole history (totalScores may hold points, not strokes)
      const grossHist: Record<string, number> = {};
      const parsArr = (game.pars as number[]) || [];
      const strokeIdxArr = (game.strokeIndexes as number[]) || [];
      let parPlayed = 0;
      const strokesRecv: Record<string, number> = {};
      for (const hole of (game.holeHistory as Array<any>) || []) {
        parPlayed += parsArr[hole.hole - 1] ?? 4;
        for (const [p, s] of Object.entries(hole.strokes || {})) {
          grossHist[p] = (grossHist[p] || 0) + (Number(s) || 0);
          const sIdx = strokeIdxArr[hole.hole - 1] ?? hole.hole;
          strokesRecv[p] = (strokesRecv[p] || 0) + this.handicapStrokesForHole(handicaps[p] ?? 0, sIdx);
        }
      }
      const grossOf = (p: string) => grossHist[p] ?? 0;
      const netOf = (p: string) => grossOf(p) - parPlayed - (strokesRecv[p] ?? 0);

      if (tp1) {
        const st = statusFor(true);
        entries.push({
          position: 0, playerName: p1, userId: tp1.userId, avatarUrl: tp1.avatarUrl ?? null,
          totalStrokes: grossOf(p1), netStrokes: netOf(p1),
          handicap: handicaps[p1] ?? 0, holesCompleted, complete: !game.active && holesCompleted > 0, gameId: game.id,
          matchStatus: st.status, matchHolesUp: st.holesUp, format: "match_play",
        });
      }
      if (tp2) {
        const st = statusFor(false);
        entries.push({
          position: 0, playerName: p2, userId: tp2.userId, avatarUrl: tp2.avatarUrl ?? null,
          totalStrokes: grossOf(p2), netStrokes: netOf(p2),
          handicap: handicaps[p2] ?? 0, holesCompleted, complete: !game.active && holesCompleted > 0, gameId: game.id,
          matchStatus: st.status, matchHolesUp: st.holesUp, format: "match_play",
        });
      }
    }

    entries.sort((a, b) => {
      if (a.complete !== b.complete) return a.complete ? -1 : 1;
      return (b.matchHolesUp ?? 0) - (a.matchHolesUp ?? 0);
    });
    for (let i = 0; i < entries.length; i++) {
      entries[i].position = i + 1;
      if (i > 0 && entries[i - 1].matchHolesUp === entries[i].matchHolesUp &&
          entries[i - 1].complete === entries[i].complete) {
        entries[i].position = entries[i - 1].position;
      }
    }
    return entries;
  }

  // ── Ringer / Net Ringer ──
  // Best score on each hole across ALL of a player's games in the tournament.
  private async getRingerLeaderboard(tournamentId: string, useNet: boolean): Promise<LeaderboardEntry[]> {
    const tournamentGames = await this.getGamesByTournament(tournamentId);
    const tPlayers = await this.getTournamentPlayers(tournamentId);

    const playerData = new Map<string, {
      holeScores: number[]; playedMask?: boolean[]; holeCount: number; handicap: number;
      userId: number | null; avatarUrl: string | null; gameId: string | null; totalGross: number;
    }>();

    for (const game of tournamentGames) {
      const scores = this.holeScoresFor(game);
      const handicaps = game.handicaps as Record<string, number>;
      const strokeIndexes = (game.strokeIndexes as number[]) || [];
      const holeHistory = game.holeHistory as Array<any>;

      for (const playerName of game.players as string[]) {
        const tp = tPlayers.find(p => p.playerName === playerName);
        if (!tp) continue;
        const rawScores = scores[playerName] || [];
        if (rawScores.length === 0) continue;

        const handicap = handicaps[playerName] ?? 0;
        const existing = playerData.get(playerName);

        if (!existing) {
          // NOTE: net scores can legitimately be <= 0 (e.g. gross 3 with 3 strokes
          // received). We track "played" via a separate mask so 0/nets are never
          // mistaken for unplayed holes. Legacy games without the mask fall back
          // to the old >0 heuristic for GROSS ringers only.
          const processed: number[] = [];
          const playedMask: boolean[] = [];
          rawScores.forEach((gross, i) => {
            if (!gross || gross === 0) { processed.push(0); playedMask.push(false); return; }
            playedMask.push(true);
            if (useNet) {
              const strokeIdx = strokeIndexes[i] ?? (i + 1);
              const hs = this.handicapStrokesForHole(handicap, strokeIdx);
              processed.push(gross - hs);
            } else {
              processed.push(gross);
            }
          });
          playerData.set(playerName, {
            holeScores: processed, playedMask, holeCount: holeHistory.length, handicap,
            userId: tp.userId, avatarUrl: tp.avatarUrl ?? null, gameId: game.id,
            totalGross: (game.totalScores as Record<string, number>)[playerName] ?? 0,
          });
        } else {
          for (let i = 0; i < rawScores.length; i++) {
            const gross = rawScores[i];
            if (!gross || gross === 0) continue;
            let score = gross;
            if (useNet) {
              const strokeIdx = strokeIndexes[i] ?? (i + 1);
              const hs = this.handicapStrokesForHole(handicap, strokeIdx);
              score = gross - hs;
            }
            const played = existing.playedMask ? existing.playedMask[i] === true
                          : existing.holeScores[i] > 0; // legacy gross fallback
            if (i >= existing.holeScores.length) {
              existing.holeScores[i] = score;
              if (existing.playedMask) existing.playedMask[i] = true;
            } else if (!played || score < existing.holeScores[i]) {
              existing.holeScores[i] = score;
              if (existing.playedMask) existing.playedMask[i] = true;
            }
          }
          existing.holeCount = Math.max(existing.holeCount, holeHistory.length);
        }
      }
    }

    const entries: LeaderboardEntry[] = [];
    for (const [playerName, data] of Array.from(playerData.entries())) {
      const mask = data.playedMask;
      const ringerTotal = data.holeScores.reduce((sum: number, s: number, i: number) =>
        sum + (mask ? (mask[i] ? s : 0) : (s > 0 ? s : 0)), 0);
      const holesCompleted = data.holeScores.filter((s: number, i: number) =>
        mask ? mask[i] === true : s > 0).length;

      entries.push({
        position: 0, playerName, userId: data.userId, avatarUrl: data.avatarUrl,
        totalStrokes: useNet ? data.totalGross : ringerTotal, netStrokes: ringerTotal,
        handicap: data.handicap, holesCompleted, complete: false, gameId: data.gameId,
        format: useNet ? "net_ringer" : "ringer",
      });
    }

    return this.assignPositions(entries);
  }

  async updateTournamentStatus(tournamentId: string, status: string): Promise<Tournament | undefined> {
    return this.updateTournament(tournamentId, { status } as any);
  }

  async getTournamentsByUser(userId: number): Promise<(Tournament & { playerCount: number })[]> {
    // Get tournaments where user is a player
    const playerRows = await db
      .select({ tournamentId: tournamentPlayers.tournamentId })
      .from(tournamentPlayers)
      .where(eq(tournamentPlayers.userId, userId));

    const tournamentIds = playerRows.map(r => r.tournamentId);
    if (tournamentIds.length === 0) return [];

    const result: (Tournament & { playerCount: number })[] = [];
    for (const tid of tournamentIds) {
      const t = await this.getTournament(tid);
      if (!t) continue;
      const players = await this.getTournamentPlayers(tid);
      result.push({ ...t, playerCount: players.length });
    }

    // Sort by date descending, then status (in_progress > open > complete)
    result.sort((a, b) => {
      const statusOrder: Record<string, number> = { in_progress: 0, open: 1, complete: 2, cancelled: 3 };
      const statusDiff = (statusOrder[a.status] ?? 4) - (statusOrder[b.status] ?? 4);
      if (statusDiff !== 0) return statusDiff;
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });

    return result;
  }

  async getTournamentsByCreator(userId: number): Promise<Tournament[]> {
    return db
      .select()
      .from(tournaments)
      .where(eq(tournaments.creatorId, userId))
      .orderBy(desc(tournaments.createdAt));
  }

  async updateTournamentPlayerStatus(tournamentId: string, userId: number, status: string): Promise<void> {
    await db
      .update(tournamentPlayers)
      .set({ status })
      .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.userId, userId)));
  }

  async updateTournamentPlayerStatusByName(tournamentId: string, playerName: string, status: string): Promise<void> {
    await db
      .update(tournamentPlayers)
      .set({ status })
      .where(and(eq(tournamentPlayers.tournamentId, tournamentId), eq(tournamentPlayers.playerName, playerName)));
  }

  // Tournament Teams (Phase 3) ──────────────────────────────────────────────

  async createTournamentTeam(tournamentId: string, teamName: string, teamColor: string): Promise<TournamentTeam> {
    const [team] = await db
      .insert(tournamentTeams)
      .values({ tournamentId, teamName, teamColor })
      .returning();
    return team;
  }

  async getTournamentTeams(tournamentId: string): Promise<(TournamentTeam & { memberCount: number })[]> {
    const teams = await db
      .select()
      .from(tournamentTeams)
      .where(eq(tournamentTeams.tournamentId, tournamentId));

    const result: (TournamentTeam & { memberCount: number })[] = [];
    for (const team of teams) {
      const [{ value: mc }] = await db
        .select({ value: count() })
        .from(tournamentPlayers)
        .where(and(
          eq(tournamentPlayers.tournamentId, tournamentId),
          eq(tournamentPlayers.teamId, team.id),
        ));
      result.push({ ...team, memberCount: mc as number });
    }
    return result;
  }

  async updateTournamentTeam(teamId: number, updates: { teamName?: string; teamColor?: string }): Promise<TournamentTeam | undefined> {
    const [team] = await db
      .update(tournamentTeams)
      .set(updates)
      .where(eq(tournamentTeams.id, teamId))
      .returning();
    return team;
  }

  async deleteTournamentTeam(teamId: number): Promise<boolean> {
    // First unassign all players from this team
    await db
      .update(tournamentPlayers)
      .set({ teamId: null })
      .where(eq(tournamentPlayers.teamId, teamId));

    const result = await db.delete(tournamentTeams).where(eq(tournamentTeams.id, teamId));
    return (result.rowCount ?? 0) > 0;
  }

  async assignPlayerToTeam(tournamentId: string, playerName: string, teamId: number): Promise<void> {
    await db
      .update(tournamentPlayers)
      .set({ teamId })
      .where(and(
        eq(tournamentPlayers.tournamentId, tournamentId),
        eq(tournamentPlayers.playerName, playerName),
      ));
  }

  async removePlayerFromTeam(tournamentId: string, playerName: string): Promise<void> {
    await db
      .update(tournamentPlayers)
      .set({ teamId: null })
      .where(and(
        eq(tournamentPlayers.tournamentId, tournamentId),
        eq(tournamentPlayers.playerName, playerName),
      ));
  }

  async setTournamentPlayerHandicap(tournamentId: string, playerName: string, handicap: number | null): Promise<void> {
    await db
      .update(tournamentPlayers)
      .set({ handicap })
      .where(and(
        eq(tournamentPlayers.tournamentId, tournamentId),
        eq(tournamentPlayers.playerName, playerName),
      ));
  }

  // Account deletion ────────────────────────────────────────────────────────

  async deleteUser(id: number): Promise<boolean> {
    await db.transaction(async (tx) => {
      // 1. Delete favorites where user is the favoriter OR the favorite target
      await tx.delete(favorites).where(eq(favorites.userId, id));
      await tx.delete(favorites).where(eq(favorites.favoriteUserId, id));

      // 2. Delete oauth_accounts rows
      await tx.delete(oauthAccounts).where(eq(oauthAccounts.userId, id));

      // 3. Delete tournament_players rows (leave tournaments themselves)
      await tx.delete(tournamentPlayers).where(eq(tournamentPlayers.userId, id));

      // 4. Set games created by user to have userId = null (preserve other players' data)
      await tx.update(games).set({ userId: null }).where(eq(games.userId, id));

      // 5. Finally delete the user row
      const result = await tx.delete(users).where(eq(users.id, id));
      if ((result.rowCount ?? 0) === 0) {
        throw new Error("User not found");
      }
    });
    return true;
  }

  // ── Tournament Rounds ────────────────────────────────────────────────────────

  async getTournamentRounds(tournamentId: string): Promise<TournamentRound[]> {
    return db.select().from(tournamentRounds)
      .where(eq(tournamentRounds.tournamentId, tournamentId))
      .orderBy(asc(tournamentRounds.roundNumber));
  }

  async createTournamentRound(insertRound: InsertTournamentRound): Promise<TournamentRound> {
    const [round] = await db.insert(tournamentRounds).values(insertRound).returning();
    return round;
  }

  async deleteTournamentRound(id: number): Promise<void> {
    await db.delete(tournamentRounds).where(eq(tournamentRounds.id, id));
  }

  // ── Game Templates ───────────────────────────────────────────────────────────

  async getGameTemplates(userId: number): Promise<GameTemplate[]> {
    return db.select().from(gameTemplates)
      .where(eq(gameTemplates.userId, userId))
      .orderBy(desc(gameTemplates.createdAt));
  }

  async createGameTemplate(insertTemplate: InsertGameTemplate): Promise<GameTemplate> {
    const [template] = await db.insert(gameTemplates).values(insertTemplate).returning();
    return template;
  }

  async deleteGameTemplate(id: number, userId: number): Promise<void> {
    await db.delete(gameTemplates).where(and(eq(gameTemplates.id, id), eq(gameTemplates.userId, userId)));
  }

  // ── Course Profiles (self-healing course data cache) ────────────────────────
  async getCourseProfile(courseKey: string) {
    const rows = await db
      .select()
      .from(courseProfiles)
      .where(eq(courseProfiles.courseKey, courseKey))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      courseKey: r.courseKey,
      name: r.name,
      city: r.city,
      state: r.state,
      par: r.par ?? null,
      pars: (r.pars as number[] | null) ?? null,
      hcpRanks: (r.hcpRanks as number[] | null) ?? null,
      source: r.source,
    };
  }

  async upsertCourseProfile(profile: { courseKey: string; name: string; city?: string; state?: string; par?: number | null; pars?: number[] | null; hcpRanks?: number[] | null; source?: string }) {
    // Never overwrite good ranks with nothing
    const existing = await this.getCourseProfile(profile.courseKey);
    const hcpRanks = profile.hcpRanks && profile.hcpRanks.length === 18 ? profile.hcpRanks : existing?.hcpRanks ?? null;
    const pars = profile.pars && profile.pars.length === 18 ? profile.pars : existing?.pars ?? null;
    await db
      .insert(courseProfiles)
      .values({
        courseKey: profile.courseKey,
        name: profile.name,
        city: profile.city || "",
        state: profile.state || "",
        par: profile.par ?? existing?.par ?? null,
        pars,
        hcpRanks,
        source: profile.source || "community",
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: courseProfiles.courseKey,
        set: {
          name: profile.name,
          city: profile.city || existing?.city || "",
          state: profile.state || existing?.state || "",
          par: profile.par ?? existing?.par ?? null,
          pars,
          hcpRanks,
          updatedAt: new Date(),
        },
      });
  }

  // ── Global Game Templates (community-shared custom games) ────────────────────

  async getGlobalGameTemplates(): Promise<GlobalGameTemplate[]> {
    return db.select().from(globalGameTemplates)
      .orderBy(desc(globalGameTemplates.usageCount), desc(globalGameTemplates.createdAt));
  }

  async createGlobalGameTemplate(configId: string, name: string, description: string | null, config: any, createdBy?: number): Promise<GlobalGameTemplate> {
    const [template] = await db.insert(globalGameTemplates).values({
      configId,
      name,
      description,
      config,
      createdBy: createdBy || null,
    }).returning();
    return template;
  }

  async incrementGlobalTemplateUsage(configId: string): Promise<void> {
    await db.update(globalGameTemplates)
      .set({ usageCount: sqlOp`${globalGameTemplates.usageCount} + 1` })
      .where(eq(globalGameTemplates.configId, configId));
  }

  // ── Tournament Matches (Phase 5.2: Ryder Cup & pairings) ─────────────────────

  async getTournamentMatches(tournamentId: string): Promise<TournamentMatch[]> {
    return db.select().from(tournamentMatches)
      .where(eq(tournamentMatches.tournamentId, tournamentId))
      .orderBy(asc(tournamentMatches.id));
  }

  async createTournamentMatch(insertMatch: InsertTournamentMatch): Promise<TournamentMatch> {
    const result = insertMatch.result ?? {
      team1HolesUp: 0, team2HolesUp: 0, status: "pending", holesPlayed: 0, winner: null,
    };
    const [match] = await db.insert(tournamentMatches).values({
      ...insertMatch,
      result: { ...result, winner: result.winner ?? null },
    } as any).returning();
    return match;
  }

  async updateTournamentMatch(id: number, updates: Partial<TournamentMatch>): Promise<TournamentMatch | undefined> {
    const [match] = await db.update(tournamentMatches)
      .set(updates)
      .where(eq(tournamentMatches.id, id))
      .returning();
    return match;
  }

  async deleteTournamentMatch(id: number): Promise<void> {
    await db.delete(tournamentMatches).where(eq(tournamentMatches.id, id));
  }

  async getRyderCupScore(tournamentId: string): Promise<{ team1Points: number; team2Points: number; matches: TournamentMatch[] }> {
    const matches = await this.getTournamentMatches(tournamentId);
    const tournament = await this.getTournament(tournamentId);
    const ryderSinglesDouble = ((tournament as any)?.settings as any)?.ryderSinglesDouble === true;
    let team1Points = 0;
    let team2Points = 0;
    for (const m of matches) {
      const r = m.result as any;
      if (!r || r.status !== "complete") continue;
      // Traditional Ryder Cup scoring: every match is worth 1 point, halves
      // split 0.5/0.5. (The full Ryder Cup plays 28 matches: 16 team + 12
      // singles, all 1pt.) Leagues that want doubled singles can enable
      // tournament setting ryderSinglesDouble — dry-run tested, default off.
      const sess = (m as any).session || (r as any).session || "";
      const value = sess === "singles" && ryderSinglesDouble ? 2 : 1;
      if (r.winner === "team1") team1Points += value;
      else if (r.winner === "team2") team2Points += value;
      else if (r.winner === "halved") { team1Points += value / 2; team2Points += value / 2; }
    }
    return { team1Points, team2Points, matches };
  }

  // ── Side Bets (Phase 5.3) ────────────────────────────────────────────────────

  async getSideBets(tournamentId: string): Promise<SideBet[]> {
    return db.select().from(sideBets)
      .where(eq(sideBets.tournamentId, tournamentId))
      .orderBy(desc(sideBets.createdAt));
  }

  async getGameSideBets(gameId: string): Promise<SideBet[]> {
    return db.select().from(sideBets)
      .where(eq(sideBets.gameId, gameId))
      .orderBy(desc(sideBets.createdAt));
  }

  async createSideBet(insertBet: InsertSideBet): Promise<SideBet> {
    const [bet] = await db.insert(sideBets).values({
      ...insertBet,
      result: insertBet.result ?? { winnerId: null, winnerName: null, settledAt: null },
    } as any).returning();
    return bet;
  }

  async updateSideBetStatus(id: number, status: string, result?: { winnerId?: number; winnerName?: string }): Promise<SideBet | undefined> {
    const updates: any = { status };
    if (result) {
      updates.result = {
        winnerId: result.winnerId ?? null,
        winnerName: result.winnerName ?? null,
        settledAt: status === "completed" ? new Date().toISOString() : null,
      };
    }
    const [bet] = await db.update(sideBets)
      .set(updates)
      .where(eq(sideBets.id, id))
      .returning();
    return bet;
  }

  async deleteSideBet(id: number): Promise<void> {
    await db.delete(sideBets).where(eq(sideBets.id, id));
  }

  // ── Multi-Day Cumulative Leaderboard (Phase 5.1) ─────────────────────────────

  async getMultiDayLeaderboard(tournamentId: string, view?: string): Promise<{ leaderboard: LeaderboardEntry[]; rounds: TournamentRound[] }> {
    const rounds = await this.getTournamentRounds(tournamentId);
    if (rounds.length <= 1) {
      // Single round — fall back to normal leaderboard
      const leaderboard = await this.getTournamentLeaderboard(tournamentId, view);
      return { leaderboard, rounds };
    }

    // Multi-round: compute per-round leaderboards then aggregate
    const tournament = await this.getTournament(tournamentId);
    const allPlayers = await this.getTournamentPlayers(tournamentId);
    const allGames = await this.getGamesByTournament(tournamentId);

    // Group games by round
    const gamesByRound = new Map<number, Game[]>();
    for (const round of rounds) {
      gamesByRound.set(round.id, allGames.filter(g => g.tournamentRoundId === round.id));
    }

    // For each player, accumulate net strokes across all rounds
    const playerTotals = new Map<string, { totalStrokes: number; netStrokes: number; totalHoles: number; roundScores: Record<string, number>; handicap: number; userId: number | null; avatarUrl: string | null }>();

    for (const player of allPlayers) {
      playerTotals.set(player.playerName, {
        totalStrokes: 0,
        netStrokes: 0,
        totalHoles: 0,
        roundScores: {},
        handicap: 0,
        userId: player.userId,
        avatarUrl: (player as any).avatarUrl ?? null,
      });
    }

    // Process each round
    for (const round of rounds) {
      const roundGames = gamesByRound.get(round.id) || [];
      for (const game of roundGames) {
        const scores = this.holeScoresFor(game);
        const strokes = game.strokes as Record<string, number[]>;
        const handicaps = game.handicaps as Record<string, number>;
        const pars = game.pars as number[];
        for (const [playerName, holeScores] of Object.entries(scores)) {
          const playerData = playerTotals.get(playerName);
          if (!playerData) continue;
          const validScores = holeScores.filter(s => s > 0);
          const roundStrokes = validScores.reduce((a, b) => a + b, 0);
          const holes = validScores.length;
          playerData.totalStrokes += roundStrokes;
          playerData.totalHoles += holes;
          // Net using handicap
          const hc = handicaps[playerName] || 0;
          playerData.handicap = Math.max(playerData.handicap, hc);
          // Store round score
          playerData.roundScores[String(round.id)] = roundStrokes;
        }
      }
    }

    // Calculate net strokes using cumulative handicap across rounds
    const entries: LeaderboardEntry[] = [];
    for (const [playerName, data] of playerTotals) {
      if (data.totalHoles === 0) continue;
      entries.push({
        position: 0,
        playerName,
        userId: data.userId,
        avatarUrl: data.avatarUrl,
        totalStrokes: data.totalStrokes,
        netStrokes: data.totalStrokes - Math.round(data.handicap * (data.totalHoles / 18)),
        handicap: data.handicap,
        holesCompleted: data.totalHoles,
        complete: data.totalHoles >= rounds.length * 18,
        gameId: null,
        roundScores: data.roundScores,
        totalThroughRounds: data.totalStrokes,
        thruRound: Math.ceil(data.totalHoles / 18),
      });
    }

    // Sort by net strokes (low is good)
    entries.sort((a, b) => a.netStrokes - b.netStrokes);
    entries.forEach((e, i) => { e.position = i + 1; });

    return { leaderboard: entries, rounds };
  }
}

// ── Fallback in-memory (games only, no user persistence) ─────────────────────

export class MemStorage implements IStorage {
  private gameMap: Map<string, Game> = new Map();
  private courseProfiles: Map<string, { courseKey: string; name: string; city: string; state: string; par: number | null; pars: number[] | null; hcpRanks: number[] | null; source: string }> = new Map();
  private userMap: Map<number, User> = new Map();
  private tournamentMap: Map<string, Tournament> = new Map();
  private tournamentPlayerMap: Map<number, TournamentPlayer> = new Map();
  private teamMap: Map<number, TournamentTeam> = new Map();
  private gameParticipantList: { gameId: string; userId: number; playerName: string; createdAt: Date }[] = [];
  private nextUserId = 1;
  private nextTournamentPlayerId = 1;
  private nextTeamId = 1;
  sessionStore: session.Store;

  constructor() {
    this.sessionStore = new MemoryStore({ checkPeriod: 86400000 });
  }

  async getGame(id: string) { return this.gameMap.get(id); }
  async getGamesByUser(userId: number) {
    return [...this.gameMap.values()].filter(g => g.userId === userId);
  }
  async getGamesByPlayerName(name: string) {
    return [...this.gameMap.values()].filter(g => (g.players as string[]).includes(name));
  }
  async addGameParticipant(gameId: string, userId: number, playerName: string) {
    const exists = this.gameParticipantList.some(p => p.gameId === gameId && p.userId === userId);
    if (!exists) {
      this.gameParticipantList.push({ gameId, userId, playerName, createdAt: new Date() });
    }
  }
  async getGamesByParticipant(userId: number) {
    return this.gameParticipantList
      .filter(p => p.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(p => this.gameMap.get(p.gameId))
      .filter((g): g is Game => !!g);
  }
  async getGamesBySession(sessionId: string) {
    return [...this.gameMap.values()].filter(g => g.sessionId === sessionId);
  }
  async getGamesByIds(ids: string[]) {
    return [...this.gameMap.values()].filter(g => ids.includes(g.id));
  }
  async linkGamesToUser(sessionId: string, userId: number) {
    const sessionGames = [...this.gameMap.values()].filter(g => g.sessionId === sessionId && g.userId === null);
    for (const game of sessionGames) {
      game.userId = userId;
    }
    return sessionGames.length;
  }
  async getGamesByTournament(tournamentId: string) {
    return [...this.gameMap.values()].filter(g => g.tournamentId === tournamentId);
  }
  async createGame(insertGame: InsertGame): Promise<Game> {
    const id = randomUUID();
    const now = new Date();
    const players = insertGame.players as string[];
    const scores: Record<string, number[]> = {};
    const strokes: Record<string, number[]> = {};
    const totalScores: Record<string, number> = {};
    const wolfCounts: Record<string, number> = {};
    players.forEach(p => { scores[p] = []; strokes[p] = []; totalScores[p] = 0; wolfCounts[p] = 0; });
    const game: Game = {
      id, userId: insertGame.userId ?? null,
      sessionId: insertGame.sessionId ?? null,
      gameType: insertGame.gameType ?? "wolf", players,
      teams: (insertGame.teams as string[][] | undefined) ?? [],
      handicaps: (insertGame.handicaps as Record<string, number> | undefined) ?? {},
      courseName: insertGame.courseName ?? "",
      pars: (insertGame.pars && insertGame.pars.length === 18) ? insertGame.pars as number[] : Array(18).fill(4),
      strokeIndexes: (insertGame.strokeIndexes && (insertGame.strokeIndexes as number[]).length === 18)
        ? insertGame.strokeIndexes as number[] : Array.from({ length: 18 }, (_, i) => i + 1),
      currentHole: 1, currentWolfIndex: 0,
      tieCarryover: insertGame.tieCarryover ?? false,
      scores, strokes, totalScores, wolfCounts, holeHistory: [], active: true,
      miniGames: (insertGame as any).miniGames ?? {},
      gameSettings: (insertGame as any).gameSettings ?? {},
      gameConfig: (insertGame as any).gameConfig ?? {},
      tournamentId: (insertGame as any).tournamentId ?? null,
      tournamentRoundId: (insertGame as any).tournamentRoundId ?? null,
      createdAt: now, updatedAt: now,
    };
    this.gameMap.set(id, game);
    return game;
  }
  async updateGame(id: string, updates: UpdateGame) {
    const g = this.gameMap.get(id);
    if (!g) return undefined;
    const updated = { ...g, ...(updates as Partial<Game>), updatedAt: new Date() };
    this.gameMap.set(id, updated);
    return updated;
  }
  async deleteGame(id: string) { return this.gameMap.delete(id); }

  async getUser(id: number) { return this.userMap.get(id); }
  async getUserByEmail(email: string) { return [...this.userMap.values()].find(u => u.email === email); }
  async getUserByPhone(phone: string) { return [...this.userMap.values()].find(u => u.phone === phone); }
  async createUser(insertUser: InsertUser): Promise<User> {
    const user: User = { ...insertUser, id: this.nextUserId++, createdAt: new Date(), email: insertUser.email ?? null, phone: insertUser.phone ?? null, passwordHash: insertUser.passwordHash ?? null, handicapIndex: insertUser.handicapIndex ?? null, homeCourse: insertUser.homeCourse ?? null, avatarUrl: insertUser.avatarUrl ?? null };
    this.userMap.set(user.id, user);
    return user;
  }
  async updateUser(id: number, updates: Partial<InsertUser>) {
    const u = this.userMap.get(id);
    if (!u) return undefined;
    const updated = { ...u, ...updates };
    this.userMap.set(id, updated);
    return updated;
  }
  async createOtp(_contact: string, _code: string, _expiresAt: Date) {}
  async verifyOtp(_contact: string, _code: string) { return false; }

  // OAuth stubs (not supported in memory mode)
  async getOAuthAccount(_provider: string, _providerId: string): Promise<import("@shared/schema").OAuthAccount | undefined> { return undefined; }
  async createOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<import("@shared/schema").OAuthAccount> {
    return { id: 1, userId, provider, providerId, email: email ?? null, createdAt: new Date() };
  }
  async linkOAuthAccount(userId: number, provider: string, providerId: string, email?: string | null): Promise<import("@shared/schema").OAuthAccount | undefined> {
    return this.createOAuthAccount(userId, provider, providerId, email);
  }

  // Favorites stubs (not supported in memory mode)
  async getFavorites(_userId: number): Promise<(import("@shared/schema").Favorite & { avatarUrl: string | null; handicapIndex: number | null })[]> { return []; }
  async addFavorite(_userId: number, _favoriteUserId: number, _favoriteName: string): Promise<import("@shared/schema").Favorite> {
    return { id: 1, userId: _userId, favoriteUserId: _favoriteUserId, favoriteName: _favoriteName, createdAt: new Date() };
  }
  async removeFavorite(_userId: number, _favoriteUserId: number): Promise<boolean> { return true; }
  async searchUsers(_query: string, _excludeUserId: number): Promise<import("@shared/schema").User[]> { return []; }

  // Tournament stubs (not supported in memory mode)
  async createTournament(data: Omit<InsertTournament, "inviteCode">): Promise<Tournament> {
    const id = randomUUID();
    const now = new Date();
    const t: Tournament = {
      id,
      creatorId: data.creatorId ?? null,
      name: data.name,
      date: data.date,
      courseName: data.courseName ?? "",
      courseId: data.courseId ?? null,
      format: data.format ?? "stroke_play",
      maxPlayers: data.maxPlayers ?? null,
      inviteCode: generateInviteCode(),
      status: data.status ?? "open",
      settings: data.settings ?? {},
      createdAt: now,
      updatedAt: now,
    };
    this.tournamentMap.set(id, t);
    return t;
  }
  async getTournament(id: string): Promise<Tournament | undefined> { return this.tournamentMap.get(id); }
  async getTournamentByInviteCode(code: string): Promise<Tournament | undefined> {
    return [...this.tournamentMap.values()].find(t => t.inviteCode === code);
  }
  async updateTournament(id: string, updates: Partial<Tournament>): Promise<Tournament | undefined> {
    const t = this.tournamentMap.get(id);
    if (!t) return undefined;
    const updated = { ...t, ...updates, updatedAt: new Date() };
    this.tournamentMap.set(id, updated);
    return updated;
  }
  async deleteTournament(id: string): Promise<boolean> { return this.tournamentMap.delete(id); }
  async joinTournament(tournamentId: string, userId: number | null, playerName: string, isGuest = false, handicap: number | null = null): Promise<TournamentPlayer> {
    const existing = [...this.tournamentPlayerMap.values()].find(
      tp => tp.tournamentId === tournamentId && (userId !== null && tp.userId === userId)
    );
    if (existing) return existing;
    const existingByName = [...this.tournamentPlayerMap.values()].find(
      tp => tp.tournamentId === tournamentId && tp.playerName === playerName
    );
    if (existingByName) return existingByName;
    const tp: TournamentPlayer = {
      id: this.nextTournamentPlayerId++,
      tournamentId, userId, playerName,
      isGuest,
      status: "registered",
      teamId: null,
      handicap,
      createdAt: new Date(),
    };
    this.tournamentPlayerMap.set(tp.id, tp);
    return tp;
  }
  async addTournamentPlayer(tournamentId: string, playerName: string, userId: number | null = null): Promise<TournamentPlayer> {
    return this.joinTournament(tournamentId, userId, playerName, userId === null);
  }
  async leaveTournament(tournamentId: string, userId: number): Promise<boolean> {
    for (const [key, tp] of this.tournamentPlayerMap.entries()) {
      if (tp.tournamentId === tournamentId && tp.userId === userId) {
        this.tournamentPlayerMap.delete(key);
        return true;
      }
    }
    return false;
  }
  async getTournamentPlayers(tournamentId: string): Promise<(TournamentPlayer & { avatarUrl: string | null })[]> {
    return [...this.tournamentPlayerMap.values()]
      .filter(tp => tp.tournamentId === tournamentId)
      .map(tp => ({ ...tp, avatarUrl: null }));
  }
  async getTournamentGames(tournamentId: string): Promise<Game[]> {
    return this.getGamesByTournament(tournamentId);
  }
  async getTournamentLeaderboard(tournamentId: string, view?: string): Promise<LeaderboardEntry[]> { return []; }
  async updateTournamentStatus(tournamentId: string, status: string): Promise<Tournament | undefined> {
    return this.updateTournament(tournamentId, { status } as any);
  }
  async getTournamentsByUser(userId: number): Promise<(Tournament & { playerCount: number })[]> { return []; }
  async getTournamentsByCreator(userId: number): Promise<Tournament[]> { return []; }
  async updateTournamentPlayerStatus(tournamentId: string, userId: number, status: string): Promise<void> {}
  async updateTournamentPlayerStatusByName(tournamentId: string, playerName: string, status: string): Promise<void> {}

  // Tournament Teams (Phase 3)
  async createTournamentTeam(tournamentId: string, teamName: string, teamColor: string): Promise<TournamentTeam> {
    const team: TournamentTeam = {
      id: this.nextTeamId++,
      tournamentId, teamName, teamColor,
      createdAt: new Date(),
    };
    this.teamMap.set(team.id, team);
    return team;
  }
  async getTournamentTeams(tournamentId: string): Promise<(TournamentTeam & { memberCount: number })[]> {
    const teams = [...this.teamMap.values()].filter(t => t.tournamentId === tournamentId);
    return teams.map(t => ({
      ...t,
      memberCount: [...this.tournamentPlayerMap.values()].filter(
        tp => tp.tournamentId === tournamentId && tp.teamId === t.id
      ).length,
    }));
  }
  async updateTournamentTeam(teamId: number, updates: { teamName?: string; teamColor?: string }): Promise<TournamentTeam | undefined> {
    const t = this.teamMap.get(teamId);
    if (!t) return undefined;
    const updated = { ...t, ...updates };
    this.teamMap.set(teamId, updated);
    return updated;
  }
  async deleteTournamentTeam(teamId: number): Promise<boolean> {
    // Unassign players
    for (const tp of this.tournamentPlayerMap.values()) {
      if (tp.teamId === teamId) tp.teamId = undefined as any;
    }
    return this.teamMap.delete(teamId);
  }
  async assignPlayerToTeam(tournamentId: string, playerName: string, teamId: number): Promise<void> {
    for (const tp of this.tournamentPlayerMap.values()) {
      if (tp.tournamentId === tournamentId && tp.playerName === playerName) {
        tp.teamId = teamId;
      }
    }
  }
  async removePlayerFromTeam(tournamentId: string, playerName: string): Promise<void> {
    for (const tp of this.tournamentPlayerMap.values()) {
      if (tp.tournamentId === tournamentId && tp.playerName === playerName) {
        tp.teamId = undefined as any;
      }
    }
  }

  async deleteUser(id: number): Promise<boolean> {
    this.userMap.delete(id);
    return true;
  }

  async getTournamentRounds(_tournamentId: string): Promise<TournamentRound[]> { return []; }
  async createTournamentRound(_insertRound: InsertTournamentRound): Promise<TournamentRound> {
    throw new Error("Not implemented in MemStorage");
  }
  async deleteTournamentRound(_id: number): Promise<void> {}

  async getGameTemplates(_userId: number): Promise<GameTemplate[]> { return []; }
  async createGameTemplate(_insertTemplate: InsertGameTemplate): Promise<GameTemplate> {
    throw new Error("Not implemented in MemStorage");
  }
  async deleteGameTemplate(_id: number, _userId: number): Promise<void> {}

  // Global Game Templates stubs
  async getGlobalGameTemplates(): Promise<GlobalGameTemplate[]> { return []; }
  async createGlobalGameTemplate(_configId: string, _name: string, _description: string | null, _config: any, _createdBy?: number): Promise<GlobalGameTemplate> {
    throw new Error("Not implemented in MemStorage");
  }
  async incrementGlobalTemplateUsage(_configId: string): Promise<void> {}

  // Phase 5 stubs
  async getTournamentMatches(_tournamentId: string): Promise<TournamentMatch[]> { return []; }
  async createTournamentMatch(_insertMatch: InsertTournamentMatch): Promise<TournamentMatch> { throw new Error("Not implemented in MemStorage"); }
  async updateTournamentMatch(_id: number, _updates: Partial<TournamentMatch>): Promise<TournamentMatch | undefined> { return undefined; }
  async deleteTournamentMatch(_id: number): Promise<void> {}
  async getRyderCupScore(_tournamentId: string): Promise<{ team1Points: number; team2Points: number; matches: TournamentMatch[] }> { return { team1Points: 0, team2Points: 0, matches: [] }; }
  async getSideBets(_tournamentId: string): Promise<SideBet[]> { return []; }
  async getGameSideBets(_gameId: string): Promise<SideBet[]> { return []; }
  async createSideBet(_insertBet: InsertSideBet): Promise<SideBet> { throw new Error("Not implemented in MemStorage"); }

  async getCourseProfile(_courseKey: string) { return this.courseProfiles.get(_courseKey) || null; }
  async upsertCourseProfile(profile: { courseKey: string; name: string; city?: string; state?: string; par?: number | null; pars?: number[] | null; hcpRanks?: number[] | null; source?: string }): Promise<void> {
    this.courseProfiles.set(profile.courseKey, {
      courseKey: profile.courseKey,
      name: profile.name,
      city: profile.city || "",
      state: profile.state || "",
      par: profile.par ?? null,
      pars: profile.pars ?? null,
      hcpRanks: profile.hcpRanks ?? null,
      source: profile.source || "community",
    });
  }
  async updateSideBetStatus(_id: number, _status: string, _result?: { winnerId?: number; winnerName?: string }): Promise<SideBet | undefined> { return undefined; }
  async deleteSideBet(_id: number): Promise<void> {}
  async getMultiDayLeaderboard(_tournamentId: string, _view?: string): Promise<{ leaderboard: LeaderboardEntry[]; rounds: TournamentRound[] }> { return { leaderboard: [], rounds: [] }; }
}

// ── Export singleton ──────────────────────────────────────────────────────────

function createStorage(): IStorage {
  if (process.env.DATABASE_URL) {
    return new DatabaseStorage();
  }
  return new MemStorage();
}

export const storage = createStorage();
