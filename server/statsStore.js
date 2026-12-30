'use strict';

// Zero-dependency atomic JSON persistence for player ELO ratings & leaderboard.
// Only records genuine human-vs-human matches to prevent bot farming.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ELO = 1200;
const K_FACTOR = 32;

class StatsStore {
  constructor(filePath = path.join(__dirname, '..', 'data', 'stats.json')) {
    this.filePath = filePath;
    this.data = { version: 1, players: {}, matches: 0 };
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.players && typeof parsed.players === 'object') {
        this.data = {
          version: 1,
          players: parsed.players,
          matches: Number(parsed.matches) || 0
        };
      }
    } catch {
      // If file is missing or corrupted, start cleanly without crashing
      this.data = { version: 1, players: {}, matches: 0 };
    }
  }

  _saveAtomic() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const content = JSON.stringify(this.data, null, 2);
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getPlayer(playerId) {
    if (!playerId) return null;
    const p = this.data.players[playerId];
    return p ? { ...p } : null;
  }

  getOrCreatePlayer(profile) {
    const id = String(profile.id || '').slice(0, 64);
    if (!id) return null;
    let rec = this.data.players[id];
    if (!rec) {
      rec = {
        id,
        name: String(profile.name || 'Player').slice(0, 24),
        avatar: String(profile.avatar || 'crown'),
        skin: String(profile.skin || 'classic'),
        elo: DEFAULT_ELO,
        wins: 0,
        losses: 0,
        games: 0,
        currentStreak: 0,
        bestStreak: 0,
        captures: 0,
        updatedAt: Date.now()
      };
      this.data.players[id] = rec;
    } else {
      if (profile.name) rec.name = String(profile.name).slice(0, 24);
      if (profile.avatar) rec.avatar = String(profile.avatar);
      if (profile.skin) rec.skin = String(profile.skin);
    }
    return rec;
  }

  /**
   * Record a completed match result.
   * Strictly ignores any match that includes bots so players cannot farm ELO!
   * Returns a map of { playerId: { oldElo, newElo, delta } }.
   */
  recordMatch({ players = [], winnerSeats = [], mode = 'ffa' } = {}) {
    const deltas = {};
    if (!Array.isArray(players) || players.length < 2) {
      return { ranked: false, deltas };
    }

    // Must be 100% genuine human players
    if (players.some((p) => p.isBot)) {
      return { ranked: false, deltas };
    }

    const humanPlayers = players.filter((p) => !p.isBot && p.profileId);
    if (humanPlayers.length < 2) {
      return { ranked: false, deltas };
    }

    // Prevent self-farming with duplicate profileId
    const uniqueIds = new Set(humanPlayers.map((p) => p.profileId));
    if (uniqueIds.size < 2) {
      return { ranked: false, deltas };
    }

    const winSet = new Set(winnerSeats);
    const records = humanPlayers.map((p) => ({
      player: p,
      rec: this.getOrCreatePlayer({
        id: p.profileId,
        name: p.name,
        avatar: p.avatar,
        skin: p.skin
      }),
      won: winSet.has(p.seat)
    }));

    const winners = records.filter((r) => r.won);
    const losers = records.filter((r) => !r.won);

    if (winners.length === 0 || losers.length === 0) {
      return { ranked: false, deltas };
    }

    const avgWinnerElo = winners.reduce((acc, r) => acc + r.rec.elo, 0) / winners.length;
    const avgLoserElo = losers.reduce((acc, r) => acc + r.rec.elo, 0) / losers.length;

    const expectedWin = 1 / (1 + Math.pow(10, (avgLoserElo - avgWinnerElo) / 400));
    const baseGain = Math.max(8, Math.round(K_FACTOR * (1 - expectedWin)));
    const scaledLoss = Math.max(6, Math.round(baseGain * (winners.length / losers.length)));

    for (const item of records) {
      const oldElo = item.rec.elo;
      const delta = item.won ? baseGain : -scaledLoss;
      item.rec.elo = Math.max(400, oldElo + delta);
      item.rec.games += 1;
      item.rec.captures = (item.rec.captures || 0) + (Number(item.player.captures) || 0);
      item.rec.updatedAt = Date.now();
      if (item.won) {
        item.rec.wins += 1;
        item.rec.currentStreak += 1;
        if (item.rec.currentStreak > item.rec.bestStreak) {
          item.rec.bestStreak = item.rec.currentStreak;
        }
      } else {
        item.rec.losses += 1;
        item.rec.currentStreak = 0;
      }

      deltas[item.player.profileId] = {
        oldElo,
        newElo: item.rec.elo,
        delta: item.rec.elo - oldElo
      };
    }

    this.data.matches += 1;
    this._saveAtomic();
    return { ranked: true, mode, deltas };
  }

  getLeaderboard(limit = 50) {
    const entries = Object.values(this.data.players)
      .filter((p) => p.games > 0)
      .map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        skin: p.skin,
        elo: p.elo,
        wins: p.wins,
        losses: p.losses,
        games: p.games,
        winRate: p.games > 0 ? Math.round((p.wins / p.games) * 100) : 0,
        bestStreak: p.bestStreak || 0,
        captures: p.captures || 0
      }))
      .sort((a, b) => (b.elo - a.elo) || (b.wins - a.wins) || (a.losses - b.losses))
      .slice(0, Math.min(100, Math.max(1, limit)));

    return {
      totalMatches: this.data.matches,
      entries
    };
  }
}

module.exports = { StatsStore, DEFAULT_ELO };
