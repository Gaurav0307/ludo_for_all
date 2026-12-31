(function () {
  'use strict';

  const C = window.LudoConstants;
  const P = window.LudoPhysics;
  const R = window.LudoRules;
  const B = window.LudoBot;
  const T = window.LudoTextures;
  const LudoRenderer = window.LudoRenderer;
  const LudoAudio = window.LudoAudio;
  const LudoNet = window.LudoNet;

  // ===== Storage helpers =====
  const LS_PROFILE = 'ludo_profile_v1';
  const LS_STATS = 'ludo_local_stats_v1';
  const LS_THEME = 'ludo_theme_v1';
  const LS_ONBOARD = 'ludo_onboard_done_v1';
  const LS_PUZZLES = 'ludo_puzzles_done_v1';
  const LS_PREFS = 'ludo_prefs_v1';
  const LS_H2H = 'ludo_h2h_v1';
  const LS_SAVED_MATCH = 'ludo_saved_match_v1';

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
  }

  function makeProfileId() {
    return 'u_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  const profile = Object.assign({
    id: makeProfileId(),
    name: 'Player ' + (Math.floor(Math.random() * 900) + 100),
    avatar: 'crown',
    skin: 'classic',
    elo: 1200
  }, loadJSON(LS_PROFILE, {}));
  saveJSON(LS_PROFILE, profile);

  const localStats = Object.assign({
    wins: 0,
    losses: 0,
    games: 0,
    currentStreak: 0,
    bestStreak: 0,
    captures: 0,
    achievements: []
  }, loadJSON(LS_STATS, {}));

  const completedPuzzles = new Set(loadJSON(LS_PUZZLES, []));
  const prefs = Object.assign({
    diceSkin: 'ivory',
    autoMove: true,
    dangerHalos: true,
    colorBlind: false,
    reducedMotion: (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) || false
  }, loadJSON(LS_PREFS, {}));
  const h2hStore = loadJSON(LS_H2H, {});
  let selectedTheme = localStorage.getItem(LS_THEME) || 'heirloom';
  if (!C.THEMES[selectedTheme]) selectedTheme = 'heirloom';
  let selectedRuleset = 'classic';
  let selectedStrict = false;
  let selectedDoubleDice = false;
  let selectedPodium = true;
  let selectedSeries = false;
  let onboardingDone = localStorage.getItem(LS_ONBOARD) === '1';

  // ===== DOM Refs =====
  const $ = (id) => document.getElementById(id);

  const views = {
    lobby: $('lobbyView'),
    waiting: $('waitingRoomView'),
    game: $('gameView')
  };

  const audio = new LudoAudio();
  const net = new LudoNet();
  const canvas = $('gameCanvas');
  const renderer = new LudoRenderer(canvas);
  renderer.setTheme(selectedTheme);
  renderer.setDiceSkin(prefs.diceSkin);
  renderer.setOptions({ colorBlind: prefs.colorBlind, showDanger: prefs.dangerHalos, reducedMotion: prefs.reducedMotion });

  function savePrefs() {
    saveJSON(LS_PREFS, prefs);
    renderer.setDiceSkin(prefs.diceSkin);
    renderer.setOptions({ colorBlind: prefs.colorBlind, showDanger: prefs.dangerHalos, reducedMotion: prefs.reducedMotion });
  }

  function setEventFeed(text) {
    const el = $('eventFeedLine');
    if (el) el.textContent = text;
  }

  function persistLocalMatch() {
    if ((appMode === 'local' || appMode === 'bots') && gameState && gameState.phase !== 'finished') {
      saveJSON(LS_SAVED_MATCH, { appMode, selfSeat, gameState, ts: Date.now() });
    } else if (gameState && gameState.phase === 'finished') {
      try { localStorage.removeItem(LS_SAVED_MATCH); } catch { /* ignore */ }
    }
  }

  function refreshResumeBanner() {
    const saved = loadJSON(LS_SAVED_MATCH, null);
    const banner = $('resumeBanner');
    if (!banner) return;
    if (saved && saved.gameState && saved.gameState.phase !== 'finished' && (Date.now() - (saved.ts || 0) < 1000 * 60 * 60 * 24 * 3)) {
      $('resumeBannerMeta').textContent = `${saved.appMode === 'bots' ? 'vs AI' : 'Pass & Play'} · ${saved.gameState.players.length}P · Turn ${saved.gameState.turnCount}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  function recordH2H(oppName, didWin) {
    if (!oppName) return;
    const rec = h2hStore[oppName] || { w: 0, l: 0 };
    if (didWin) rec.w += 1;
    else rec.l += 1;
    h2hStore[oppName] = rec;
    saveJSON(LS_H2H, h2hStore);
  }

  function showFloatingCallout(senderName, text) {
    const layer = $('reactionLayer');
    const el = document.createElement('div');
    el.className = 'floating-callout';
    el.textContent = `${senderName}: ${text}`;
    layer.appendChild(el);
    audio.playCallout();
    setTimeout(() => el.remove(), 2250);
  }

  // ===== App State =====
  let appMode = 'lobby';      // 'lobby' | 'waiting' | 'local' | 'bots' | 'puzzle' | 'online'
  let gameState = null;       // live authoritative/local game state
  let roomData = null;        // server room object when online
  let selfPlayerId = null;    // server session/player id
  let selfSeat = 0;           // our seat id in online / bots / puzzle
  let isSpectator = false;
  let activePuzzle = null;
  let localUndoStack = [];    // saved ONLY on human turns
  let lastTurnSnapshot = null; // { preState, dieSim, action } for 0.6x slow-mo replay
  let replayActive = false;
  let replayState = null;
  let pendingAnimLock = false;
  let botTimer = null;
  let autoMoveTimer = null;
  let puzzleAutoRollTimer = null;
  let selectedDieIndex = 0;
  let mmTimer = null;
  let mmStartedAt = 0;
  let reconnectTickTimer = null;
  let rematchTickTimer = null;
  let turnTimerTick = null;
  let swapSelectedSeat = null;
  let localSeriesWins = {};
  let localRoundNumber = 1;
  let wakeLockSentinel = null;
  let deferredInstallPrompt = null;
  let swWaitingWorker = null;
  let victoryCelebratedKey = null;
  let localTurnCompletedCount = 0;

  // Pointer drag-to-throw state
  let dragState = {
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    aimX: 0,
    aimY: -1,
    power: 0,
    cancel: false
  };

  // ===== Utility UI =====
  function toast(msg, duration = 2600) {
    const stack = $('toastStack');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  function vibrate(pattern) {
    if (replayActive) return; // Never vibrate during replays
    try {
      if (navigator.vibrate) navigator.vibrate(pattern);
    } catch { /* ignore */ }
  }

  function avatarGlyph(id) {
    const a = C.AVATARS.find((x) => x.id === id);
    return a ? a.glyph : '♛';
  }

  function avatarBg(id) {
    const a = C.AVATARS.find((x) => x.id === id);
    return a ? a.bg : '#7c4d14';
  }

  function showView(name) {
    Object.entries(views).forEach(([k, el]) => {
      el.classList.toggle('hidden', k !== name);
    });
    const inGame = name === 'game';
    document.body.classList.toggle('in-game', inGame);
    if (inGame) {
      requestWakeLock();
      setTimeout(() => renderer.resize(), 30);
    } else {
      releaseWakeLock();
    }
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function applyTheme(themeId) {
    if (!C.THEMES[themeId]) return;
    selectedTheme = themeId;
    document.body.setAttribute('data-theme', themeId);
    renderer.setTheme(themeId);
    try { localStorage.setItem(LS_THEME, themeId); } catch { /* ignore */ }
    document.querySelectorAll('.swatch-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === themeId);
    });
  }

  function cycleTheme() {
    const ids = C.THEME_LIST.map((t) => t.id);
    const next = ids[(ids.indexOf(selectedTheme) + 1) % ids.length];
    applyTheme(next);
    toast(`Board: ${C.THEMES[next].name}`);
    audio.playClick();
  }

  function updateSoundButtons() {
    const icon = audio.muted ? '🔇' : '🔊';
    $('soundToggleBtn').textContent = icon;
    $('gameSoundBtn').textContent = icon;
  }

  function syncProfileUI() {
    $('profileChipAvatar').textContent = avatarGlyph(profile.avatar);
    $('profileChipAvatar').style.background = avatarBg(profile.avatar);
    $('profileChipName').textContent = profile.name;
    $('profileChipElo').textContent = `${profile.elo} ELO`;
    $('puzzleBadge').textContent = `${completedPuzzles.size} / ${C.PUZZLES.length} Done`;
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
      }
    } catch { /* ignore */ }
  }
  function releaseWakeLock() {
    try {
      if (wakeLockSentinel) { wakeLockSentinel.release(); wakeLockSentinel = null; }
    } catch { /* ignore */ }
  }

  // ===== Achievements =====
  function unlockAchievement(id) {
    if (localStats.achievements.includes(id)) return;
    const def = C.ACHIEVEMENTS.find((a) => a.id === id);
    if (!def) return;
    localStats.achievements.push(id);
    saveJSON(LS_STATS, localStats);
    toast(`Achievement unlocked: ${def.icon} ${def.name}`, 3600);
    audio.playAchievement();
  }

  function evaluatePostMatchAchievements(state, didWin) {
    if (didWin) unlockAchievement('first_win');
    if (didWin && state.ruleset === 'fast') unlockAchievement('speed_demon');

    const mySeat = appMode === 'local'
      ? (state.winnerSeats[0] || 0)
      : selfSeat;
    const me = state.players.find((p) => p.seat === mySeat);
    if (me) {
      if (me.captures >= 3) unlockAchievement('capture_ace');
      if (me.homeRunHit) unlockAchievement('home_run');
      if (didWin && me.timesCaptured === 0) unlockAchievement('flawless');
      if (state.telemetry.bySeat[mySeat] && state.telemetry.bySeat[mySeat].doubles >= 1) {
        unlockAchievement('six_streak');
      }
    }
    if (didWin && appMode === 'bots') {
      const beatGM = state.players.some((p) => p.isBot && p.botDifficulty === 'grandmaster' && !state.winnerSeats.includes(p.seat));
      if (beatGM) unlockAchievement('bot_slayer');
    }
  }

  // ===== Theme Swatches, Reactions, Profile Modal =====
  function initThemeSwatches() {
    const box = $('themeSwatches');
    box.innerHTML = '';
    for (const th of C.THEME_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn' + (th.id === selectedTheme ? ' active' : '');
      btn.dataset.theme = th.id;
      btn.title = th.name;
      btn.setAttribute('aria-label', th.name);
      btn.innerHTML = `<span style="background:${th.swatch[0]}"></span><span style="background:${th.swatch[1]}"></span>`;
      btn.addEventListener('click', () => { applyTheme(th.id); audio.playClick(); });
      box.appendChild(btn);
    }
  }

  function initCalloutBar() {
    const bar = $('calloutBar');
    if (!bar) return;
    bar.innerHTML = '';
    for (const phrase of C.QUICK_CALLOUTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'callout-chip';
      btn.textContent = phrase;
      btn.addEventListener('click', () => {
        audio.playClick();
        if (appMode === 'online') net.send({ type: 'callout', text: phrase });
        else showFloatingCallout(profile.name, phrase);
      });
      bar.appendChild(btn);
    }
  }

  function initReactionBar() {
    const bar = $('reactionBar');
    bar.innerHTML = '';
    for (const emoji of C.QUICK_REACTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'react-btn';
      btn.textContent = emoji;
      btn.addEventListener('click', () => {
        audio.playClick();
        if (appMode === 'online') {
          net.send({ type: 'reaction', emoji });
        } else {
          showFloatingEmoji(emoji);
        }
      });
      bar.appendChild(btn);
    }
  }

  function showFloatingEmoji(emoji) {
    const layer = $('reactionLayer');
    const el = document.createElement('div');
    el.className = 'floating-emoji';
    el.textContent = emoji;
    el.style.left = `${18 + Math.random() * 64}%`;
    layer.appendChild(el);
    setTimeout(() => el.remove(), 2150);
  }

  function renderProfileModal() {
    $('profileNameInput').value = profile.name;

    const avBox = $('avatarPicker');
    avBox.innerHTML = '';
    for (const a of C.AVATARS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'avatar-opt' + (profile.avatar === a.id ? ' active' : '');
      btn.style.background = a.bg;
      btn.textContent = a.glyph;
      btn.title = a.label;
      btn.addEventListener('click', () => {
        profile.avatar = a.id;
        saveJSON(LS_PROFILE, profile);
        syncProfileUI();
        renderProfileModal();
        audio.playClick();
      });
      avBox.appendChild(btn);
    }

    const skinBox = $('skinPicker');
    skinBox.innerHTML = '';
    for (const sk of C.SKIN_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skin-opt' + (profile.skin === sk.id ? ' active' : '');
      const sw = document.createElement('canvas');
      sw.width = 84;
      sw.height = 84;
      sw.className = 'skin-swatch-canvas';
      const sctx = sw.getContext('2d');
      T.drawToken(sctx, 42, 42, 28, C.SEATS[0], sk.id, {});
      btn.appendChild(sw);
      const meta = document.createElement('div');
      meta.className = 'skin-meta';
      meta.innerHTML = `<strong>${sk.name}</strong><span>${sk.desc}</span>`;
      btn.appendChild(meta);
      btn.addEventListener('click', () => {
        profile.skin = sk.id;
        saveJSON(LS_PROFILE, profile);
        renderProfileModal();
        // Update live skin on local/bot player immediately
        if (gameState && (appMode === 'bots' || appMode === 'puzzle')) {
          const me = gameState.players.find((p) => p.seat === selfSeat);
          if (me) me.skin = sk.id;
        }
        audio.playClick();
      });
      skinBox.appendChild(btn);
    }

    // Dice skin picker
    const diceBox = $('diceSkinPicker');
    if (diceBox) {
      diceBox.innerHTML = '';
      for (const dk of C.DICE_SKIN_LIST) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dice-opt' + (prefs.diceSkin === dk.id ? ' active' : '');
        btn.innerHTML = `<span class="dice-swatch" style="background:linear-gradient(135deg,${dk.topA},${dk.topB});border-color:${dk.rim}"></span><span>${dk.name}</span>`;
        btn.addEventListener('click', () => {
          prefs.diceSkin = dk.id;
          savePrefs();
          renderProfileModal();
          audio.playClick();
        });
        diceBox.appendChild(btn);
      }
    }

    // Gameplay & Accessibility toggles
    if ($('prefAutoMove')) $('prefAutoMove').checked = prefs.autoMove;
    if ($('prefDangerHalos')) $('prefDangerHalos').checked = prefs.dangerHalos;
    if ($('prefColorBlind')) $('prefColorBlind').checked = prefs.colorBlind;
    if ($('prefReducedMotion')) $('prefReducedMotion').checked = prefs.reducedMotion;
    if ($('accountStatusLine')) {
      $('accountStatusLine').textContent = profile.handle
        ? `Signed in as @${profile.handle} — ELO syncs across devices.`
        : 'Playing as guest — claim a handle to sync ELO across devices.';
    }
    $('accountSignOutBtn')?.classList.toggle('hidden', !profile.handle);
    $('accountRegisterBtn')?.classList.toggle('hidden', Boolean(profile.handle));
    $('accountLoginBtn')?.classList.toggle('hidden', Boolean(profile.handle));

    // Stats tab
    const totalGames = localStats.games || 0;
    const winRate = totalGames > 0 ? Math.round((localStats.wins / totalGames) * 100) : 0;
    $('statsSummaryGrid').innerHTML = `
      <div class="stat-tile"><strong>${profile.elo}</strong><span>Online ELO</span></div>
      <div class="stat-tile"><strong>${localStats.wins}</strong><span>Total Wins</span></div>
      <div class="stat-tile"><strong>${winRate}%</strong><span>Win Rate</span></div>
      <div class="stat-tile"><strong>${localStats.bestStreak}</strong><span>Best Streak</span></div>
    `;

    const achBox = $('achievementsGrid');
    achBox.innerHTML = '';
    for (const ach of C.ACHIEVEMENTS) {
      const unlocked = localStats.achievements.includes(ach.id);
      const el = document.createElement('div');
      el.className = 'ach-card' + (unlocked ? ' unlocked' : '');
      el.innerHTML = `<div class="ach-icon">${ach.icon}</div><div><strong>${ach.name}</strong><span>${ach.desc}</span></div>`;
      achBox.appendChild(el);
    }
  }

  function renderPuzzlesBrowser() {
    const grid = $('puzzlesGrid');
    grid.innerHTML = '';
    for (const puz of C.PUZZLES) {
      const done = completedPuzzles.has(puz.id);
      const el = document.createElement('div');
      el.className = 'puzzle-item' + (done ? ' done' : '');
      el.innerHTML = `
        <div class="puzzle-item-meta">
          <strong>${done ? '✅ ' : ''}${puz.title} <span class="corner-badge badge-amber">${puz.difficulty}</span></strong>
          <span>${puz.subtitle} · ${puz.moveLimit} move${puz.moveLimit > 1 ? 's' : ''}</span>
        </div>
        <button type="button" class="btn ${done ? 'btn-secondary' : 'btn-gold'} btn-sm">${done ? 'Replay' : 'Play'}</button>
      `;
      el.querySelector('button').addEventListener('click', () => {
        closeModal('puzzlesModal');
        startPuzzle(puz);
      });
      grid.appendChild(el);
    }
  }

  async function openLeaderboard() {
    openModal('leaderboardModal');
    const list = $('leaderboardList');
    list.innerHTML = '<div class="empty-state">Loading rankings…</div>';
    try {
      const data = await net.fetchLeaderboard();
      if (!data.entries || data.entries.length === 0) {
        list.innerHTML = '<div class="empty-state">No ranked human matches yet. Play Quick Match to claim #1!</div>';
        return;
      }
      list.innerHTML = data.entries.map((p, idx) => `
        <div class="lb-row">
          <div class="lb-left">
            <span class="lb-rank">#${idx + 1}</span>
            <span class="avatar-dot">${avatarGlyph(p.avatar)}</span>
            <span class="lb-name">${escapeHtml(p.name)}</span>
          </div>
          <div class="lb-right">
            <div class="lb-elo">${p.elo} ELO</div>
            <div class="lb-sub">${p.wins}W–${p.losses}L (${p.winRate}%)</div>
          </div>
        </div>
      `).join('');
    } catch {
      list.innerHTML = '<div class="empty-state">Offline — connect to view online rankings.</div>';
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  // ===== Turn / Role Helpers =====
  function isLocalControlTurn() {
    if (!gameState || gameState.phase === 'finished' || isSpectator || replayActive || pendingAnimLock) return false;
    const active = R.getActivePlayer(gameState);
    if (!active) return false;
    if (appMode === 'local') return true;
    if (appMode === 'bots' || appMode === 'puzzle') return !active.isBot;
    if (appMode === 'online') return active.id === selfPlayerId;
    return false;
  }

  function getActiveDieIndex() {
    if (!gameState || !Array.isArray(gameState.pendingDice) || gameState.pendingDice.length === 0) return 0;
    return selectedDieIndex >= 0 && selectedDieIndex < gameState.pendingDice.length ? selectedDieIndex : 0;
  }

  function getActiveDieValue() {
    if (!gameState) return null;
    if (Array.isArray(gameState.pendingDice) && gameState.pendingDice.length > 0) {
      return gameState.pendingDice[getActiveDieIndex()];
    }
    return gameState.currentDie;
  }

  function getActiveLegalMoves() {
    if (!gameState || gameState.phase !== 'waiting_move') return [];
    const dieVal = getActiveDieValue();
    if (dieVal === null || !isLocalControlTurn()) return [];
    return R.getLegalMoves(gameState, dieVal);
  }

  function updateBoardRotation() {
    if (!gameState) return;
    const bt = gameState.boardType || (gameState.players.length > 4 ? 'hex' : 'square');
    renderer.setBoardType(bt);
    canvas.classList.toggle('hex-board', bt === 'hex');
    if (appMode === 'local') {
      const active = R.getActivePlayer(gameState);
      renderer.setRotationForSeat(active ? active.seat : 0);
    } else {
      renderer.setRotationForSeat(selfSeat);
    }
  }

  function cancelReplay() {
    if (!replayActive && !renderer.dieAnim?.isReplay) return;
    replayActive = false;
    replayState = null;
    if (renderer.dieAnim && renderer.dieAnim.isReplay) renderer.dieAnim = null;
    renderer.tokenAnims = renderer.tokenAnims.filter((a) => !a.isReplay);
    renderer.captureAnims = renderer.captureAnims.filter((a) => !a.isReplay);
  }

  function clearBotTimer() {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (autoMoveTimer) { clearTimeout(autoMoveTimer); autoMoveTimer = null; }
    if (puzzleAutoRollTimer) { clearTimeout(puzzleAutoRollTimer); puzzleAutoRollTimer = null; }
  }

  function clearOnlineTimers() {
    clearInterval(reconnectTickTimer);
    reconnectTickTimer = null;
    clearInterval(rematchTickTimer);
    rematchTickTimer = null;
    clearInterval(turnTimerTick);
    turnTimerTick = null;
    $('reconnectBanner')?.classList.add('hidden');
    $('turnTimerBadge')?.classList.add('hidden');
    $('victoryRematchNote')?.classList.add('hidden');
    renderer.turnProgress = null;
  }

  function resetMatchRuntime() {
    clearBotTimer();
    clearOnlineTimers();
    cancelReplay();
    pendingAnimLock = false;
    selectedDieIndex = 0;
    swapSelectedSeat = null;
    victoryCelebratedKey = null;
    lastTurnSnapshot = null;
    localUndoStack = [];
    localTurnCompletedCount = 0;
    renderer.clearTrails();
    renderer.hoverToken = null;
    renderer.updateRemoteAim(null);
    $('chatDrawer')?.classList.add('hidden');
    if ($('chatMessages') && appMode !== 'online') $('chatMessages').innerHTML = '';
    setEventFeed('Ready to roll!');
    if ($('victoryRematchBtn')) $('victoryRematchBtn').disabled = false;
    closeModal('victoryModal');
    closeModal('undoModal');
  }

  // ===== Start Offline Modes =====
  function startBotsMatch() {
    resetMatchRuntime();
    audio.playClick();
    appMode = 'bots';
    activePuzzle = null;
    isSpectator = false;
    selfSeat = 0;

    const tier = $('botTierSelect').value;
    const fmt = $('botFormatSelect').value;
    const mode = fmt.endsWith('_teams') ? 'teams' : 'ffa';
    const count = fmt.startsWith('6') ? 6 : (fmt.startsWith('4') ? 4 : 2);
    const skins = ['ivory', 'marble', 'obsidian', 'crown', 'classic'];
    const botNames = ['Atlas AI', 'Sable AI', 'Vega AI', 'Orion AI', 'Lyra AI'];

    const players = [{
      id: 'human_0',
      name: profile.name,
      avatar: profile.avatar,
      skin: profile.skin,
      seat: 0,
      team: 0,
      isBot: false
    }];

    if (count === 2) {
      players.push({
        id: 'bot_2',
        name: `${C.BOT_TIERS[tier].name} AI`,
        avatar: 'knight',
        skin: skins[0],
        seat: 2,
        team: 1,
        isBot: true,
        botDifficulty: tier
      });
    } else {
      for (let s = 1; s < count; s++) {
        players.push({
          id: `bot_${s}`,
          name: `${botNames[(s - 1) % botNames.length]}`,
          avatar: C.AVATARS[(s + 1) % C.AVATARS.length].id,
          skin: skins[s % skins.length],
          seat: s,
          team: mode === 'teams' ? (s % 2 === 0 ? 0 : 1) : s,
          isBot: true,
          botDifficulty: tier
        });
      }
    }

    gameState = R.createGameState({
      players,
      ruleset: selectedRuleset,
      strict: selectedStrict,
      doubleDice: selectedDoubleDice,
      playForPodium: selectedPodium,
      mode,
      matchLength: selectedSeries ? 3 : 1,
      turnTimer: 0,
      seed: Date.now() & 0x7fffffff,
      roundNumber: localRoundNumber
    });
    updateBoardRotation();
    showView('game');
    setEventFeed('Match started — good luck!');
    persistLocalMatch();
    updateGameHUD();
    maybeShowOnboarding();
  }

  function startPassAndPlay() {
    resetMatchRuntime();
    audio.playClick();
    appMode = 'local';
    activePuzzle = null;
    isSpectator = false;
    selfSeat = 0;

    const fmt = $('localFormatSelect').value;
    const mode = fmt.endsWith('_teams') ? 'teams' : 'ffa';
    const count = fmt.startsWith('6') ? 6 : (fmt.startsWith('4') ? 4 : 2);
    const names = [profile.name, 'Player 2', 'Player 3', 'Player 4', 'Player 5', 'Player 6'];
    const seats = count === 2 ? [0, 2] : (count === 4 ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5]);

    const players = seats.map((s, idx) => ({
      id: `local_${s}`,
      name: names[idx],
      avatar: idx === 0 ? profile.avatar : C.AVATARS[idx % C.AVATARS.length].id,
      skin: idx === 0 ? profile.skin : C.SKIN_LIST[idx % C.SKIN_LIST.length].id,
      seat: s,
      team: mode === 'teams' ? R.getSeatInfo(s).team : s,
      isBot: false
    }));

    gameState = R.createGameState({
      players,
      ruleset: selectedRuleset,
      strict: selectedStrict,
      doubleDice: selectedDoubleDice,
      playForPodium: selectedPodium,
      mode,
      matchLength: selectedSeries ? 3 : 1,
      turnTimer: 0,
      seed: Date.now() & 0x7fffffff,
      roundNumber: localRoundNumber
    });
    updateBoardRotation();
    showView('game');
    setEventFeed('Match started — good luck!');
    persistLocalMatch();
    updateGameHUD();
    maybeShowOnboarding();
  }

  function startPuzzle(puzzle) {
    resetMatchRuntime();
    audio.playClick();
    appMode = 'puzzle';
    activePuzzle = puzzle;
    isSpectator = false;
    selfSeat = 0;

    const players = puzzle.setup.players.map((sp, idx) => ({
      id: idx === 0 ? 'human_puz' : `rival_${sp.seat}`,
      name: idx === 0 ? profile.name : sp.name,
      avatar: idx === 0 ? profile.avatar : 'shield',
      skin: idx === 0 ? profile.skin : 'ivory',
      seat: sp.seat,
      tokens: sp.tokens.slice(),
      isBot: idx !== 0
    }));

    gameState = R.createGameState({
      players,
      ruleset: puzzle.ruleset || 'classic',
      strict: Boolean(puzzle.strict),
      diceQueue: puzzle.diceQueue.slice(),
      puzzleId: puzzle.id,
      moveLimit: puzzle.moveLimit,
      seed: 42
    });
    updateBoardRotation();
    showView('game');
    updateGameHUD();
    // Auto-roll deterministic first puzzle die for instant clarity!
    if (gameState.diceQueue && gameState.diceQueue.length > 0) {
      puzzleAutoRollTimer = setTimeout(() => {
        puzzleAutoRollTimer = null;
        if (appMode === 'puzzle' && activePuzzle?.id === puzzle.id && gameState && gameState.phase === 'waiting_roll') {
          performLocalRoll({ aimX: 0.2, aimY: -0.95, power: 0.72 });
        }
      }, 280);
    }
  }

  // ===== Onboarding =====
  function maybeShowOnboarding() {
    if (onboardingDone || appMode === 'puzzle' || isSpectator) {
      $('onboardingHint').classList.add('hidden');
      return;
    }
    if (!isLocalControlTurn()) return;
    $('onboardingHint').classList.remove('hidden');
    if (gameState.phase === 'waiting_roll') {
      $('onboardingStepText').textContent = '1/2: Pull back or tap Roll';
    } else if (gameState.phase === 'waiting_move') {
      $('onboardingStepText').textContent = '2/2: Tap a glowing pawn';
    }
  }

  function completeOnboardingIfReady() {
    if (onboardingDone) return;
    localTurnCompletedCount += 1;
    if (localTurnCompletedCount >= 1) {
      onboardingDone = true;
      try { localStorage.setItem(LS_ONBOARD, '1'); } catch { /* ignore */ }
      $('onboardingHint').classList.add('hidden');
    }
  }

  // ===== Gameplay Actions (Local / Bots / Puzzle) =====
  function performLocalRoll(aim = { aimX: 0.15, aimY: -0.95, power: 0.72 }) {
    if (!gameState || gameState.phase !== 'waiting_roll' || pendingAnimLock) return;
    cancelReplay();

    const active = R.getActivePlayer(gameState);
    // Save local undo snapshot ONLY on human turns!
    if (active && !active.isBot && appMode !== 'online') {
      localUndoStack.push(R.cloneState(gameState));
      if (localUndoStack.length > 12) localUndoStack.shift();
    }

    const preState = R.cloneState(gameState);
    const dieValue = (gameState.diceQueue && gameState.diceQueue.length > 0)
      ? gameState.diceQueue[0]
      : (Math.floor(Math.random() * 6) + 1);
    const rolledDice = gameState.doubleDice ? [dieValue, Math.floor(Math.random() * 6) + 1] : [dieValue];

    const animSeed = Math.floor(Math.random() * 0x7fffffff);
    const res = R.applyRoll(gameState, rolledDice);
    if (!res.ok) return;

    const finalDice = Array.isArray(gameState.pendingDice) && gameState.pendingDice.length > 0
      ? gameState.pendingDice.slice()
      : (Array.isArray(gameState.lastDice) && gameState.lastDice.length > 0 ? gameState.lastDice.slice() : rolledDice);
    const sim = P.simulateDieThrow({ seed: animSeed, targetFace: finalDice[0], aimX: aim.aimX, aimY: aim.aimY, power: aim.power });
    const secondSim = finalDice.length > 1
      ? P.simulateDieThrow({ seed: (animSeed ^ 0x5bd1e995) >>> 0, targetFace: finalDice[1], aimX: -aim.aimX * 0.6, aimY: aim.aimY, power: aim.power })
      : null;

    setEventFeed(`${active.name} is rolling…`);
    lastTurnSnapshot = { preState, dieSim: sim, secondSim, action: null, rolledLabel: finalDice.join(' & ') };
    pendingAnimLock = true;
    audio.playDiceThrow(aim.power);
    renderer.startDieRoll(sim, { speed: 1, isReplay: false, secondSim });

    // Resolve post-roll when animation finishes via onDieFinish hook
    renderer._pendingRollResult = res;
    updateGameHUD();
  }

  function performLocalMove(tokenIdx, dieIndex = null) {
    if (!gameState || gameState.phase !== 'waiting_move' || pendingAnimLock) return;
    cancelReplay();

    const active = R.getActivePlayer(gameState);
    const wasHuman = active && !active.isBot;
    const useDieIdx = dieIndex !== null ? dieIndex : getActiveDieIndex();
    const res = R.applyMove(gameState, tokenIdx, useDieIdx);
    if (!res.ok) return;
    selectedDieIndex = 0;

    if (lastTurnSnapshot) lastTurnSnapshot.action = res.action;
    pendingAnimLock = true;
    renderer.hoverToken = null;
    renderer.startTokenMove(res.action, { speed: 1, isReplay: false });
    renderer._pendingMoveResult = { res, wasHuman };
    updateGameHUD();
  }

  function handleAnimationDieDone(isReplay) {
    if (isReplay) {
      if (lastTurnSnapshot && lastTurnSnapshot.action) {
        renderer.startTokenMove(lastTurnSnapshot.action, { speed: C.PHYSICS.REPLAY_SPEED, isReplay: true });
      } else {
        replayActive = false;
        replayState = null;
      }
      return;
    }

    pendingAnimLock = false;
    const res = renderer._pendingRollResult;
    renderer._pendingRollResult = null;
    if (!res) { updateGameHUD(); return; }

    const active = R.getActivePlayer(gameState);
    if (res.foul) {
      audio.playFoul();
      vibrate([40, 40, 70]);
      toast('Triple 6 Foul! Turn forfeited.', 2400);
      setEventFeed('Triple 6 Foul — turn forfeited!');
    } else if (res.autoPass) {
      const rolledLabel = Array.isArray(gameState.lastDice) && gameState.lastDice.length > 1
        ? gameState.lastDice.join(' & ')
        : gameState.lastDie;
      toast(`Rolled ${rolledLabel} — no legal moves.`, 1800);
      setEventFeed(`Rolled ${rolledLabel} — no legal moves.`);
    } else if (active && lastTurnSnapshot?.rolledLabel) {
      setEventFeed(`${active.name} rolled ${lastTurnSnapshot.rolledLabel}!`);
    }

    // Auto-select if only 1 distinct legal move (and only 1 die pending or 1 die legal)
    selectedDieIndex = 0;
    updateBoardRotation();
    updateGameHUD();
    maybeShowOnboarding();

    if (gameState.phase === 'finished') {
      celebrateMatchEnd(gameState);
      return;
    }

    persistLocalMatch();
    if (appMode === 'bots' && R.getActivePlayer(gameState)?.isBot) {
      scheduleLocalBotTurn();
    } else if (prefs.autoMove && isLocalControlTurn() && gameState.phase === 'waiting_move' && appMode !== 'puzzle') {
      const legal = R.getLegalMoves(gameState, getActiveDieValue());
      const distinct = legal.filter((m) => !m.redundantBase);
      const multiDice = Array.isArray(gameState.pendingDice) && gameState.pendingDice.length > 1;
      if (distinct.length === 1 && !multiDice) {
        autoMoveTimer = setTimeout(() => {
          autoMoveTimer = null;
          if (isLocalControlTurn() && gameState && gameState.phase === 'waiting_move' && !pendingAnimLock) {
            performLocalMove(distinct[0].tokenIdx, 0);
          }
        }, 320);
      }
    }
  }

  function handleAnimationTokenDone(action, isReplay) {
    if (isReplay) {
      replayActive = false;
      replayState = null;
      updateGameHUD();
      return;
    }

    pendingAnimLock = false;
    const mover = gameState.players.find((p) => p.seat === action.seat);
    if (action.captured && action.captured.length > 0) {
      audio.playCapture();
      vibrate([50, 30, 80]);
      setEventFeed(`${mover ? mover.name : 'Player'} captured a rival! (+${action.pointsDelta})`);
    } else if (action.finishesHome) {
      audio.playHome();
      vibrate([30, 25, 60]);
      setEventFeed(`${mover ? mover.name : 'Player'} brought a pawn Home! 👑`);
    } else if (action.isSafe && action.to <= R.getBoardSpec(gameState).homeEntryRel && !action.exitsBase) {
      audio.playSafe();
      setEventFeed(`${mover ? mover.name : 'Player'} reached a Safe Star!`);
    } else if (mover) {
      const spec = R.getBoardSpec(gameState);
      if (action.to === spec.finishPos - 1) audio.playHeartbeat();
      setEventFeed(`${mover.name} moved ${action.dieValue}.`);
    }
    persistLocalMatch();

    const meta = renderer._pendingMoveResult || {};
    renderer._pendingMoveResult = null;
    if (meta.wasHuman) completeOnboardingIfReady();

    // Puzzle outcome check
    if (appMode === 'puzzle' && activePuzzle) {
      const outcome = R.evaluatePuzzleOutcome(activePuzzle, gameState);
      if (outcome === 'won') {
        completedPuzzles.add(activePuzzle.id);
        saveJSON(LS_PUZZLES, Array.from(completedPuzzles));
        syncProfileUI();
        if (completedPuzzles.size >= 3) unlockAchievement('puzzle_master');
        gameState.phase = 'finished';
        gameState.winnerSeats = [0];
        gameState.winReason = 'puzzle_complete';
        celebrateMatchEnd(gameState, { puzzleOutcome: 'won' });
        return;
      }
      if (outcome === 'failed') {
        gameState.phase = 'finished';
        gameState.winReason = 'puzzle_failed';
        toast('Out of moves! Try Retry or check the Hint.', 3200);
        updateGameHUD();
        return;
      }
      // Queue next deterministic die for multi-step puzzle!
      if (gameState.phase === 'waiting_roll' && gameState.diceQueue && gameState.diceQueue.length > 0) {
        puzzleAutoRollTimer = setTimeout(() => {
          puzzleAutoRollTimer = null;
          if (appMode === 'puzzle' && gameState && gameState.phase === 'waiting_roll') {
            performLocalRoll({ aimX: 0.15, aimY: -0.95, power: 0.72 });
          }
        }, 380);
        return;
      }
    }

    if (gameState.phase === 'finished') {
      celebrateMatchEnd(gameState);
      return;
    }

    updateBoardRotation();
    updateGameHUD();
    maybeShowOnboarding();

    if (appMode === 'bots' && R.getActivePlayer(gameState)?.isBot) {
      scheduleLocalBotTurn();
    } else if (meta.res && !meta.res.bonusRoll && appMode !== 'puzzle') {
      audio.playTurnBell();
    }
  }

  function scheduleLocalBotTurn() {
    clearBotTimer();
    const active = R.getActivePlayer(gameState);
    if (!active || !active.isBot || gameState.phase === 'finished') return;
    const delay = B.getThinkDelay(active.botDifficulty || 'club');
    botTimer = setTimeout(() => {
      botTimer = null;
      if (appMode !== 'bots' || !gameState || gameState.phase === 'finished' || pendingAnimLock) return;
      const curr = R.getActivePlayer(gameState);
      if (!curr || !curr.isBot) return;
      if (gameState.phase === 'waiting_roll') {
        const aim = B.generateBotAim(curr.botDifficulty || 'club');
        renderer.updateRemoteAim(null);
        performLocalRoll(aim);
      } else if (gameState.phase === 'waiting_move') {
        const chosen = B.chooseMove(gameState, curr.botDifficulty || 'club');
        if (chosen !== null) {
          renderer.updateRemoteAim({ seat: curr.seat, aiming: false, hoverToken: chosen });
          botTimer = setTimeout(() => {
            botTimer = null;
            renderer.updateRemoteAim(null);
            if (appMode === 'bots' && gameState && gameState.phase === 'waiting_move') performLocalMove(chosen, 0);
          }, 260);
        }
      }
    }, delay);
  }

  // ===== Slow-Mo (0.6×) Last-Turn Replay =====
  function startSlowMoReplay() {
    if (!lastTurnSnapshot || replayActive || pendingAnimLock) {
      toast('Complete a turn first to replay it.');
      return;
    }
    audio.playClick();
    replayActive = true;
    replayState = R.cloneState(lastTurnSnapshot.preState);
    renderer.startDieRoll(lastTurnSnapshot.dieSim, { speed: C.PHYSICS.REPLAY_SPEED, isReplay: true, secondSim: lastTurnSnapshot.secondSim || null });
    toast('Playing 0.6× slow-mo replay…', 1400);
  }

  // ===== Undo =====
  function triggerUndo() {
    audio.playClick();
    if (appMode === 'online') {
      net.send({ type: 'request_undo' });
      return;
    }
    if (localUndoStack.length === 0) {
      toast('Nothing to undo yet.');
      return;
    }
    clearBotTimer();
    cancelReplay();
    pendingAnimLock = false;
    selectedDieIndex = 0;
    gameState = localUndoStack.pop();
    renderer.dieAnim = null;
    renderer.tokenAnims = [];
    renderer.hoverToken = null;
    renderer._pendingRollResult = null;
    renderer._pendingMoveResult = null;
    renderer.updateRemoteAim(null);
    updateBoardRotation();
    updateGameHUD();
    setEventFeed('Turn undone — ready to roll!');
    toast('Undid last turn.');
  }

  // ===== Victory Celebration (guaranteed to fire EXACTLY ONCE per match!) =====
  function celebrateMatchEnd(state, extra = {}) {
    const key = `${appMode}_${state.seed}_${state.turnCount}_${state.winnerSeats.join(',')}`;
    if (victoryCelebratedKey === key) return;
    victoryCelebratedKey = key;

    clearBotTimer();
    cancelReplay();
    pendingAnimLock = false;

    const winnerName = R.getWinnerDisplayName(state);
    const didHumanWin = appMode === 'local'
      ? true
      : state.winnerSeats.includes(selfSeat);

    const seriesBoard = $('victorySeriesBoard');
    const isSeries = (state.matchLength === 3) || (roomData && roomData.settings && roomData.settings.matchLength === 3);
    const activeSeriesWins = appMode === 'online'
      ? (roomData && roomData.seriesWins ? roomData.seriesWins : {})
      : localSeriesWins;

    if (appMode !== 'online' && isSeries && extra.puzzleOutcome !== 'won') {
      for (const ws of state.winnerSeats) {
        const wp = state.players.find((p) => p.seat === ws);
        if (wp) localSeriesWins[wp.name] = (localSeriesWins[wp.name] || 0) + 1;
      }
    }
    const maxSeriesWins = Object.values(activeSeriesWins).reduce((m, v) => Math.max(m, v), 0);
    const isSeriesChamp = extra.puzzleOutcome !== 'won' && isSeries && maxSeriesWins >= 2;

    if (isSeriesChamp) audio.playSeriesWin();
    else audio.playVictory();
    vibrate([60, 40, 100]);
    renderer.spawnConfetti(105);

    if (appMode !== 'puzzle' && !isSpectator) {
      localStats.games += 1;
      if (didHumanWin && appMode !== 'local') {
        localStats.wins += 1;
        localStats.currentStreak += 1;
        localStats.bestStreak = Math.max(localStats.bestStreak, localStats.currentStreak);
      } else if (appMode !== 'local') {
        localStats.losses += 1;
        localStats.currentStreak = 0;
      }
      saveJSON(LS_STATS, localStats);
      evaluatePostMatchAchievements(state, didHumanWin);
    }

    $('victoryRematchBtn').classList.toggle('hidden', isSpectator);
    if (extra.puzzleOutcome === 'won') {
      $('victoryTitle').textContent = 'Puzzle Solved!';
      $('victorySubtitle').textContent = activePuzzle.title;
      const nextIdx = C.PUZZLES.findIndex((p) => p.id === activePuzzle.id) + 1;
      $('victoryRematchBtn').textContent = nextIdx < C.PUZZLES.length ? 'Next Puzzle' : 'Replay Puzzle';
      if (seriesBoard) seriesBoard.classList.add('hidden');
    } else {
      if (isSeriesChamp) {
        $('victoryTitle').textContent = 'Series Champion!';
      } else if (isSeries) {
        $('victoryTitle').textContent = `Round ${state.roundNumber || localRoundNumber} Complete`;
      } else {
        $('victoryTitle').textContent = state.winReason === 'points_limit' ? 'Final Scores!' : 'Victory!';
      }
      $('victorySubtitle').textContent = state.mode === 'teams' ? `${winnerName} Win!` : `${winnerName} Wins!`;
      $('victoryRematchBtn').textContent = (isSeries && !isSeriesChamp) ? 'Next Round' : 'Rematch';

      if (seriesBoard && isSeries && Object.keys(activeSeriesWins).length > 0) {
        seriesBoard.innerHTML = Object.entries(activeSeriesWins)
          .sort((a, b) => b[1] - a[1])
          .map(([n, w]) => `<span class="series-chip">${escapeHtml(n)}: ${w}W</span>`)
          .join('');
        seriesBoard.classList.remove('hidden');
      } else if (seriesBoard) {
        seriesBoard.classList.add('hidden');
      }
    }

    // ELO delta badge (online ranked human matches only)
    const eloBadge = $('victoryEloBadge');
    if (extra.eloDeltas && extra.eloDeltas[profile.id]) {
      const d = extra.eloDeltas[profile.id];
      profile.elo = d.newElo;
      saveJSON(LS_PROFILE, profile);
      syncProfileUI();
      eloBadge.classList.remove('hidden', 'negative');
      if (d.delta < 0) eloBadge.classList.add('negative');
      eloBadge.textContent = `${d.delta >= 0 ? '+' : ''}${d.delta} ELO (${d.newElo})`;
    } else {
      eloBadge.classList.add('hidden');
    }

    const h2hEl = $('victoryH2hLine');
    if (appMode !== 'puzzle' && appMode !== 'local' && !isSpectator) {
      const opp = state.players.find((p) => p.seat !== selfSeat);
      if (opp) {
        recordH2H(opp.name, didHumanWin);
        const rec = h2hStore[opp.name];
        if (h2hEl && rec) {
          h2hEl.textContent = `Head-to-Head vs ${opp.name}: ${rec.w}W – ${rec.l}L`;
          h2hEl.classList.remove('hidden');
        }
      }
    } else if (h2hEl) {
      h2hEl.classList.add('hidden');
    }

    const ordered = state.players.slice().sort((a, b) => {
      if (a.finishRank && b.finishRank) return a.finishRank - b.finishRank;
      if (a.finishRank) return -1;
      if (b.finishRank) return 1;
      return b.finishedCount - a.finishedCount || b.score - a.score;
    });
    const medals = { 1: '🥇 ', 2: '🥈 ', 3: '🥉 ' };
    $('victoryBreakdown').innerHTML = ordered.map((p) => `
      <div class="vb-row">
        <strong>${medals[p.finishRank] || ''}${escapeHtml(p.name)}</strong>
        <span>${p.finishedCount}/4 Home · ${p.captures} Cap · ${p.score} pts</span>
      </div>
    `).join('');

    try { localStorage.removeItem(LS_SAVED_MATCH); } catch { /* ignore */ }
    refreshResumeBanner();

    updateGameHUD();
    openModal('victoryModal');
  }

  // ===== HUD Update =====
  function updateGameHUD() {
    if (!gameState) return;
    const active = R.getActivePlayer(gameState);
    const activeMeta = active ? R.getSeatInfo(active.seat) : C.SEATS[0];
    const myTurn = isLocalControlTurn();

    // Opponent badge (row 2 on mobile, single row on desktop/landscape)
    const activeIsOther = active && active.seat !== selfSeat;
    const opp = (appMode === 'local')
      ? active
      : ((activeIsOther ? active : null) || gameState.players.find((p) => p.seat !== selfSeat) || gameState.players[0]);
    if (opp) {
      const rivalCount = gameState.players.filter((p) => p.seat !== selfSeat).length;
      $('oppAvatar').textContent = avatarGlyph(opp.avatar);
      $('oppName').textContent = opp.name;
      $('oppMeta').textContent = appMode === 'local'
        ? `${opp.finishedCount}/4 Home`
        : `${opp.finishedCount}/4 · ${opp.score} pts${rivalCount > 1 ? ` · ${rivalCount} rivals` : ''}`;
    }

    // Turn status bar
    const pendingDice = Array.isArray(gameState.pendingDice) && gameState.pendingDice.length > 0
      ? gameState.pendingDice
      : (gameState.currentDie !== null ? [gameState.currentDie] : []);
    const diceLabel = pendingDice.length > 1 ? pendingDice.join(' & ') : (pendingDice[0] ?? '');
    if (selectedDieIndex >= pendingDice.length) selectedDieIndex = 0;

    const isRollingNow = Boolean(renderer.dieAnim && !replayActive);
    const shortLabel = (name) => String(name || '').replace('Grandmaster AI', 'GM AI');
    const turnName = active ? shortLabel(active.name) : '';
    $('turnDot').style.background = activeMeta.primary;
    let status = '';
    if (gameState.phase === 'finished' && !isRollingNow) {
      status = gameState.winReason === 'puzzle_failed' ? 'Out of moves — Retry!' : `${shortLabel(R.getWinnerDisplayName(gameState))} wins!`;
    } else if (isRollingNow) {
      status = `${turnName} rolling…`;
    } else if (isSpectator) {
      status = `Watching ${turnName}…`;
    } else if (gameState.phase === 'waiting_roll') {
      status = myTurn ? 'Your turn — Pull or tap Roll!' : `${turnName} is rolling…`;
    } else if (gameState.phase === 'waiting_move') {
      status = myTurn ? `Rolled ${diceLabel} — Pick pawn` : `${turnName} rolled ${diceLabel}…`;
    }
    $('turnStatusText').textContent = status;

    const rrEl = $('recentRollsStrip');
    if (rrEl) {
      if (isRollingNow) {
        rrEl.innerHTML = '';
      } else if (myTurn && gameState.phase === 'waiting_move' && pendingDice.length > 1) {
        rrEl.innerHTML = pendingDice.map((d, idx) => {
          const hasMove = R.getLegalMoves(gameState, d).length > 0;
          return `<button type="button" class="die-pick-btn ${idx === selectedDieIndex ? 'active' : ''}" data-die-idx="${idx}" ${hasMove ? '' : 'disabled'} title="Use die ${d}">${d}</button>`;
        }).join('');
        rrEl.querySelectorAll('[data-die-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedDieIndex = Number(btn.dataset.dieIdx) || 0;
            audio.playClick();
            updateGameHUD();
          });
        });
      } else if (active && Array.isArray(active.recentRolls)) {
        rrEl.innerHTML = active.recentRolls.slice(-5).map((r) => `<span class="roll-pip-dot">${r}</span>`).join('');
      }
    }

    // Players strip (2x2 for 3-4 players, 3x2 grid when 5-6 players!)
    const strip = $('playersStrip');
    strip.classList.toggle('four-up', gameState.players.length >= 3 && gameState.players.length <= 4);
    strip.classList.toggle('six-up', gameState.players.length >= 5);
    strip.innerHTML = gameState.players.map((p) => `
      <div class="p-chip ${active && p.seat === active.seat ? 'active' : ''}">
        <span class="p-chip-name" style="color:${R.getSeatInfo(p.seat).light}">${escapeHtml(p.name)}</span>
        <span class="p-chip-stat">${p.finishedCount}/4${gameState.ruleset === 'fast' ? ` · ${p.score}p` : ''}</span>
      </div>
    `).join('');

    // Roll button state
    const canRoll = myTurn && gameState.phase === 'waiting_roll' && !pendingAnimLock;
    $('rollBtn').disabled = !canRoll;
    $('rollBtnLabel').textContent = isRollingNow
      ? 'Rolling…'
      : (gameState.phase === 'waiting_move'
        ? `Rolled: ${pendingDice.join(', ')}`
        : (canRoll ? (gameState.doubleDice ? 'Roll Dice' : 'Roll Die') : 'Wait…'));

    // Online indicators
    $('pingPill').classList.toggle('hidden', appMode !== 'online' || !net.pingMs);
    if (net.pingMs) $('pingPill').textContent = `${net.pingMs} ms`;
    $('spectatorPill').classList.toggle('hidden', !isSpectator);
    $('undoBtn').disabled = isSpectator || (appMode !== 'online' && localUndoStack.length === 0);

    // Puzzle bar
    $('puzzleBar').classList.toggle('hidden', appMode !== 'puzzle' || !activePuzzle);
    if (appMode === 'puzzle' && activePuzzle) {
      $('puzzleTitle').textContent = activePuzzle.title;
      $('puzzleGoal').textContent = activePuzzle.goalText;
      const left = Math.max(0, activePuzzle.moveLimit - gameState.movesUsed);
      $('puzzleMovesLeft').textContent = `${left} move${left === 1 ? '' : 's'} left`;
    }

    maybeShowOnboarding();
  }

  // ===== Waiting Room UI =====
  function renderWaitingRoom() {
    if (!roomData) return;
    $('waitingRoomCode').textContent = roomData.code;
    $('waitingSpectators').textContent = `👁 ${roomData.spectatorCount || 0}`;
    const isHost = roomData.hostId === selfPlayerId;
    const swapHint = $('seatSwapHint');
    if (swapHint) swapHint.classList.toggle('hidden', !isHost);

    const maxSeats = roomData.settings.maxPlayers === 2
      ? [0, 2]
      : (roomData.settings.maxPlayers === 4 ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5]);
    if (swapSelectedSeat !== null && !maxSeats.includes(swapSelectedSeat)) swapSelectedSeat = null;
    const grid = $('seatGrid');
    grid.innerHTML = '';
    for (const seatId of maxSeats) {
      const seatMeta = R.getSeatInfo(seatId);
      const occupant = roomData.players.find((p) => p.seat === seatId);
      const card = document.createElement('div');
      card.className = 'seat-card' + (isHost ? ' swappable' : '') + (swapSelectedSeat === seatId ? ' swap-selected' : '');
      card.style.borderColor = seatMeta.primary;
      if (occupant) {
        const kickBtn = (isHost && occupant.id !== selfPlayerId)
          ? `<button type="button" class="btn btn-ghost btn-xs" data-kick="${occupant.id}">✕</button>`
          : '';
        card.innerHTML = `
          <div class="seat-card-left">
            <span class="avatar-dot" style="background:${avatarBg(occupant.avatar)}">${avatarGlyph(occupant.avatar)}</span>
            <div>
              <div class="seat-name">${escapeHtml(occupant.name)}${occupant.id === roomData.hostId ? ' 👑' : ''}</div>
              <div class="seat-meta">${seatMeta.shortLabel}${roomData.settings.mode === 'teams' ? ` · Team ${seatMeta.team + 1}` : ''} · ${occupant.isBot ? `Bot (${occupant.botDifficulty})` : `${occupant.elo} ELO`}</div>
            </div>
          </div>
          ${kickBtn}
        `;
        const kb = card.querySelector('[data-kick]');
        if (kb) kb.addEventListener('click', (e) => {
          e.stopPropagation();
          swapSelectedSeat = null;
          net.send({ type: 'remove_player', playerId: occupant.id });
        });
      } else {
        card.innerHTML = `
          <div class="seat-card-left">
            <span class="avatar-dot">+</span>
            <div>
              <div class="seat-name muted">Empty Seat</div>
              <div class="seat-meta">${seatMeta.shortLabel}${roomData.settings.mode === 'teams' ? ` · Team ${seatMeta.team + 1}` : ''}</div>
            </div>
          </div>
        `;
      }
      if (isHost) {
        card.addEventListener('click', () => {
          if (swapSelectedSeat === null) {
            swapSelectedSeat = seatId;
            audio.playClick();
            renderWaitingRoom();
          } else if (swapSelectedSeat === seatId) {
            swapSelectedSeat = null;
            renderWaitingRoom();
          } else {
            net.send({ type: 'swap_seats', seatA: swapSelectedSeat, seatB: seatId });
            swapSelectedSeat = null;
            audio.playClick();
          }
        });
      }
      grid.appendChild(card);
    }

    $('hostControls').classList.toggle('hidden', !isHost);
    if (isHost) {
      $('roomVisSelect').value = roomData.settings.visibility;
      $('roomMaxPlayersSelect').value = String(roomData.settings.maxPlayers);
      $('roomModeSelect').value = roomData.settings.mode;
      $('roomRulesetSelect').value = roomData.settings.ruleset;
      $('roomStrictSelect').value = roomData.settings.strict ? '1' : '0';
      $('roomTimerSelect').value = String(roomData.settings.turnTimer);
      if ($('roomDoubleDiceSelect')) $('roomDoubleDiceSelect').value = roomData.settings.doubleDice ? '1' : '0';
      if ($('roomPodiumSelect')) $('roomPodiumSelect').value = roomData.settings.playForPodium === false ? '0' : '1';
      if ($('roomSeriesSelect')) $('roomSeriesSelect').value = String(roomData.settings.matchLength === 3 ? 3 : 1);
    }
  }

  function renderRoomsList(rooms) {
    const box = $('roomsList');
    if (!rooms || rooms.length === 0) {
      box.innerHTML = '<div class="empty-state">No public rooms open yet — create one to play!</div>';
      return;
    }
    box.innerHTML = rooms.map((r) => `
      <div class="room-row">
        <div class="room-row-info">
          <div class="room-row-title">
            <strong>${escapeHtml(r.hostName)}'s Table</strong>
            <span class="corner-badge badge-gold">${r.ruleset === 'fast' ? 'Fast' : 'Classic'}${r.strict ? ' · Strict' : ''}</span>
            ${r.doubleDice ? '<span class="corner-badge badge-amber">2× Dice</span>' : ''}
            ${r.mode === 'teams' ? '<span class="corner-badge badge-emerald">Teams</span>' : ''}
            ${r.matchLength === 3 ? '<span class="corner-badge badge-gold">Bo3</span>' : ''}
            <span class="corner-badge badge-slate">${r.playerCount}/${r.maxPlayers}${r.maxPlayers >= 5 ? ' Hex' : ''}</span>
          </div>
          <div class="room-row-meta">Code: ${r.code} · ${r.status === 'playing' ? 'In Progress' : 'Waiting'} · 👁 ${r.spectatorCount}</div>
        </div>
        <div class="room-row-actions">
          ${r.status === 'waiting' && r.playerCount < r.maxPlayers
            ? `<button type="button" class="btn btn-gold btn-sm" data-join="${r.code}">Join</button>`
            : ''}
          <button type="button" class="btn btn-secondary btn-sm" data-watch="${r.code}">Watch</button>
        </div>
      </div>
    `).join('');

    box.querySelectorAll('[data-join]').forEach((b) => {
      b.addEventListener('click', () => net.send({ type: 'join_room', code: b.dataset.join, spectate: false, profile }));
    });
    box.querySelectorAll('[data-watch]').forEach((b) => {
      b.addEventListener('click', () => net.send({ type: 'join_room', code: b.dataset.watch, spectate: true, profile }));
    });
  }

  // ===== Canvas Pointer Controls (Drag Anywhere + Tap Die + Tap Token) =====
  function getCanvasPos(ev) {
    const rect = canvas.getBoundingClientRect();
    return [ev.clientX - rect.left, ev.clientY - rect.top];
  }

  canvas.addEventListener('pointermove', (ev) => {
    const [x, y] = getCanvasPos(ev);

    if (dragState.active && ev.pointerId === dragState.pointerId) {
      const dx = dragState.startX - x;
      const dy = dragState.startY - y;
      const dist = Math.hypot(dx, dy);
      const maxPull = renderer.cssSize * 0.32;
      const normPower = P.clamp(dist / maxPull, 0, 1);
      const cancel = normPower < C.PHYSICS.MIN_DRAG_CANCEL_RATIO;
      dragState.aimX = dist > 1 ? dx / dist : 0;
      dragState.aimY = dist > 1 ? dy / dist : -1;
      dragState.power = normPower;
      dragState.cancel = cancel;

      renderer.localAim = {
        active: true,
        cancel,
        aimX: dragState.aimX,
        aimY: dragState.aimY,
        power: normPower
      };
      if (!cancel) {
        const pct = Math.round(Math.max(25, normPower * 100));
        $('powerSlider').value = String(pct);
        $('powerReadout').textContent = `${pct}%`;
      }
      if (appMode === 'online') {
        net.send({ type: 'aim_update', aiming: !cancel, aimX: dragState.aimX, aimY: dragState.aimY, power: normPower });
      }
      return;
    }

    // Token hover preview path
    if (gameState && gameState.phase === 'waiting_move' && isLocalControlTurn()) {
      const legal = getActiveLegalMoves();
      const hit = renderer.hitTestToken(gameState, legal, x, y);
      const prev = renderer.hoverToken ? renderer.hoverToken.tokenIdx : null;
      renderer.hoverToken = hit !== null ? { tokenIdx: hit } : null;
      if (hit !== prev && appMode === 'online') {
        net.send({ type: 'aim_update', aiming: false, hoverToken: hit });
      }
    }
  });

  canvas.addEventListener('pointerdown', (ev) => {
    audio.unlock();
    if (!gameState || !isLocalControlTurn() || pendingAnimLock || replayActive) return;

    const [x, y] = getCanvasPos(ev);

    // Phase: waiting_move -> tap glowing token
    if (gameState.phase === 'waiting_move') {
      const legal = getActiveLegalMoves();
      const hit = renderer.hitTestToken(gameState, legal, x, y);
      if (hit === null) return; // early return BEFORE setPointerCapture!
      const useDieIdx = getActiveDieIndex();
      if (appMode === 'online') {
        net.send({ type: 'move_token', tokenIdx: hit, dieIndex: useDieIdx });
      } else {
        performLocalMove(hit, useDieIdx);
      }
      return;
    }

    // Phase: waiting_roll -> confirm valid drag BEFORE calling setPointerCapture()!
    if (gameState.phase === 'waiting_roll') {
      dragState = {
        active: true,
        pointerId: ev.pointerId,
        startX: x,
        startY: y,
        aimX: 0,
        aimY: -1,
        power: 0,
        cancel: true
      };
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
    }
  });

  function finishDrag(ev) {
    if (!dragState.active || ev.pointerId !== dragState.pointerId) return;
    const [x, y] = getCanvasPos(ev);
    const wasTap = Math.hypot(x - dragState.startX, y - dragState.startY) < 12;
    const wasCancel = dragState.cancel && !wasTap;
    const aim = {
      aimX: dragState.aimX,
      aimY: dragState.aimY,
      power: wasTap ? (Number($('powerSlider').value) / 100) : Math.max(0.28, dragState.power)
    };

    dragState.active = false;
    dragState.pointerId = null;
    renderer.localAim.active = false;

    if (appMode === 'online') {
      net.send({ type: 'aim_update', aiming: false, power: 0 });
    }

    if (wasCancel) return;
    if (wasTap && !renderer.isPointInDieZone(x, y)) return;

    if (appMode === 'online') {
      net.send({ type: 'roll_dice', ...aim });
    } else {
      performLocalRoll(aim);
    }
  }
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', finishDrag);

  // ===== Network Event Wiring =====
  function handleServerRoomUpdate(room) {
    cancelReplay(); // ALWAYS cancel active replay when server sends new state!
    roomData = room;
    if (room.players) {
      const me = room.players.find((p) => p.id === selfPlayerId);
      if (me) selfSeat = me.seat;
    }

    if (room.reconnectNotice && room.reconnectNotice.deadline > Date.now()) {
      startReconnectCountdown(room.reconnectNotice.playerName, room.reconnectNotice.deadline);
    } else {
      clearInterval(reconnectTickTimer);
      $('reconnectBanner').classList.add('hidden');
    }

    if (room.chat) renderChatMessages(room.chat);

    if (room.status === 'waiting') {
      appMode = 'waiting';
      showView('waiting');
      renderWaitingRoom();
    } else if (room.status === 'playing' || room.status === 'finished') {
      appMode = 'online';
      gameState = room.gameState;
      updateBoardRotation();
      showView('game');
      updateGameHUD();
      updateTurnTimer(room.turnDeadline);
    }
  }

  function startReconnectCountdown(name, deadline) {
    clearInterval(reconnectTickTimer);
    const update = () => {
      const sec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      $('reconnectBanner').classList.remove('hidden');
      $('reconnectText').textContent = `${name} disconnected — waiting ${sec}s…`;
      if (sec <= 0) {
        clearInterval(reconnectTickTimer);
        $('reconnectBanner').classList.add('hidden');
      }
    };
    update();
    reconnectTickTimer = setInterval(update, 500);
  }

  function updateTurnTimer(deadline) {
    clearInterval(turnTimerTick);
    const badge = $('turnTimerBadge');
    if (!deadline) {
      badge.classList.add('hidden');
      renderer.turnProgress = null;
      return;
    }
    const durMs = (roomData && roomData.turnDurationMs) || 30000;
    badge.classList.remove('hidden');
    const tick = () => {
      const remain = Math.max(0, deadline - Date.now());
      const sec = Math.ceil(remain / 1000);
      badge.textContent = `${sec}s`;
      renderer.turnProgress = Math.max(0, Math.min(1, remain / durMs));
      if (remain <= 0) {
        clearInterval(turnTimerTick);
        turnTimerTick = null;
      }
    };
    tick();
    turnTimerTick = setInterval(tick, 200);
  }

  function renderChatMessages(entries) {
    const box = $('chatMessages');
    box.innerHTML = entries.map((e) => `
      <div class="chat-msg"><strong>${escapeHtml(e.senderName)}:</strong>${escapeHtml(e.text)}</div>
    `).join('');
    box.scrollTop = box.scrollHeight;
  }

  net.on('welcome', (msg) => {
    $('onlineCount').textContent = String(msg.onlineCount || 1);
    net.send({ type: 'set_profile', profile });
    net.send({ type: 'list_rooms' });
  });
  net.on('presence', (msg) => {
    $('onlineCount').textContent = String(msg.onlineCount || 1);
  });
  net.on('rooms_list', (msg) => renderRoomsList(msg.rooms || []));
  net.on('error', (msg) => toast(msg.message || 'Server error.'));
  net.on('kicked', (msg) => {
    clearOnlineTimers();
    swapSelectedSeat = null;
    toast(msg.message || 'Removed from room.');
    roomData = null;
    isSpectator = false;
    appMode = 'lobby';
    net.clearSessionRoom();
    showView('lobby');
  });
  net.on('reconnect_failed', (msg) => {
    clearOnlineTimers();
    swapSelectedSeat = null;
    toast(msg.message || 'Reconnect window expired.', 3200);
    if (appMode === 'online' || appMode === 'waiting') {
      roomData = null;
      isSpectator = false;
      appMode = 'lobby';
      showView('lobby');
    }
  });
  net.on('status', ({ offline }) => {
    $('offlinePill').classList.toggle('hidden', !offline);
  });

  net.on('quick_match_searching', () => {
    mmStartedAt = Date.now();
    $('mmBotOffer').classList.add('hidden');
    openModal('matchmakingModal');
    clearInterval(mmTimer);
    mmTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - mmStartedAt) / 1000);
      $('mmElapsed').textContent = `Elapsed: ${sec}s`;
    }, 500);
  });
  net.on('quick_match_bot_offer', () => {
    $('mmBotOffer').classList.remove('hidden');
  });
  net.on('quick_match_cancelled', () => {
    clearInterval(mmTimer);
    closeModal('matchmakingModal');
  });

  net.on('room_joined', (msg) => {
    clearInterval(mmTimer);
    closeModal('matchmakingModal');
    selfPlayerId = msg.selfPlayerId;
    isSpectator = Boolean(msg.isSpectator);
    resetMatchRuntime();
    handleServerRoomUpdate(msg.room);
  });
  net.on('room_update', (msg) => handleServerRoomUpdate(msg.room));
  net.on('game_started', (msg) => {
    resetMatchRuntime();
    handleServerRoomUpdate(msg.room);
    audio.playTurnBell();
  });
  net.on('aim_update', (msg) => {
    renderer.updateRemoteAim(msg);
  });
  net.on('turn_rolled', (msg) => {
    cancelReplay();
    const preState = gameState ? R.cloneState(gameState) : R.cloneState(msg.room.gameState);
    const onlineDice = Array.isArray(msg.room?.gameState?.pendingDice) && msg.room.gameState.pendingDice.length > 0
      ? msg.room.gameState.pendingDice
      : (Array.isArray(msg.room?.gameState?.lastDice) && msg.room.gameState.lastDice.length > 0
        ? msg.room.gameState.lastDice
        : (Array.isArray(msg.dice) ? msg.dice : [msg.dieValue]));
    const sim = P.simulateDieThrow({
      seed: msg.animSeed,
      targetFace: onlineDice[0],
      aimX: msg.aim.aimX,
      aimY: msg.aim.aimY,
      power: msg.aim.power
    });
    const secondSim = onlineDice.length > 1
      ? P.simulateDieThrow({
        seed: (msg.animSeed ^ 0x5bd1e995) >>> 0,
        targetFace: onlineDice[1],
        aimX: -msg.aim.aimX * 0.6,
        aimY: msg.aim.aimY,
        power: msg.aim.power
      })
      : null;
    lastTurnSnapshot = { preState, dieSim: sim, secondSim, action: null, rolledLabel: onlineDice.join(' & ') };
    audio.playDiceThrow(msg.aim.power);
    renderer.startDieRoll(sim, { speed: 1, isReplay: false, secondSim });
    roomData = msg.room;
    gameState = msg.room.gameState;
    selectedDieIndex = 0;
    if (msg.foul) {
      audio.playFoul();
      toast('Triple 6 Foul!');
      setEventFeed('Triple 6 Foul — turn forfeited!');
    } else if (msg.autoPass) {
      const rolledLabel = Array.isArray(msg.dice) && msg.dice.length > 1 ? msg.dice.join(' & ') : msg.dieValue;
      toast(`Rolled ${rolledLabel} — no legal moves.`, 1800);
      setEventFeed(`Rolled ${rolledLabel} — no legal moves.`);
    } else {
      const roller = gameState.players.find((p) => p.seat === msg.seat);
      setEventFeed(`${roller ? roller.name : 'Player'} rolled ${onlineDice.join(' & ')}!`);
    }
    updateGameHUD();
    updateTurnTimer(msg.room.turnDeadline);
  });
  net.on('token_moved', (msg) => {
    cancelReplay();
    if (lastTurnSnapshot) lastTurnSnapshot.action = msg.action;
    roomData = msg.room;
    gameState = msg.room.gameState;
    selectedDieIndex = 0;
    renderer.startTokenMove(msg.action, { speed: 1, isReplay: false });
    const mover = gameState.players.find((p) => p.seat === msg.seat);
    if (msg.action.captured?.length) {
      audio.playCapture();
      vibrate([50, 30, 80]);
      setEventFeed(`${mover ? mover.name : 'Player'} captured a rival! (+${msg.action.pointsDelta})`);
    } else if (msg.action.finishesHome) {
      audio.playHome();
      vibrate([30, 25, 60]);
      setEventFeed(`${mover ? mover.name : 'Player'} brought a pawn Home! 👑`);
    } else if (msg.action.isSafe && msg.action.to <= R.getBoardSpec(gameState).homeEntryRel && !msg.action.exitsBase) {
      audio.playSafe();
      setEventFeed(`${mover ? mover.name : 'Player'} reached a Safe Star!`);
    } else if (mover) {
      setEventFeed(`${mover.name} moved ${msg.action.dieValue}.`);
    }
    if (msg.seat === selfSeat) completeOnboardingIfReady();
    updateGameHUD();
    updateTurnTimer(msg.room.turnDeadline);
  });
  net.on('game_over', (msg) => {
    roomData = msg.room;
    gameState = msg.room.gameState;
    celebrateMatchEnd(gameState, { eloDeltas: msg.eloDeltas });
  });
  net.on('rematch_status', (msg) => {
    roomData = msg.room || roomData;
    const note = $('victoryRematchNote');
    const rBtn = $('victoryRematchBtn');
    if (rBtn && Array.isArray(msg.readyIds) && msg.readyIds.includes(selfPlayerId)) {
      rBtn.disabled = true;
      rBtn.textContent = 'Waiting…';
    }
    if (!note) return;
    clearInterval(rematchTickTimer);
    const update = () => {
      const sec = Math.max(0, Math.ceil(((msg.deadline || Date.now()) - Date.now()) / 1000));
      note.textContent = `Rematch ready: ${msg.readyCount}/${msg.totalCount} — starting in ${sec}s…`;
      note.classList.remove('hidden');
      if (sec <= 0) {
        clearInterval(rematchTickTimer);
        rematchTickTimer = null;
      }
    };
    update();
    rematchTickTimer = setInterval(update, 300);
  });
  net.on('undo_requested', (msg) => {
    if (msg.requesterId !== selfPlayerId && !isSpectator) {
      $('undoModalText').textContent = `${msg.requesterName} asked to undo the last turn.`;
      openModal('undoModal');
    } else {
      toast('Undo request sent…');
    }
  });
  net.on('undo_applied', (msg) => {
    closeModal('undoModal');
    handleServerRoomUpdate(msg.room);
    setEventFeed('Turn undone — ready to roll!');
    toast('Undo applied!');
  });
  net.on('undo_declined', (msg) => {
    closeModal('undoModal');
    toast(msg.message || 'Undo declined.');
  });
  net.on('chat_message', (msg) => {
    if (!roomData) return;
    roomData.chat = roomData.chat || [];
    roomData.chat.push(msg.entry);
    renderChatMessages(roomData.chat);
  });
  net.on('callout', (msg) => {
    showFloatingCallout(msg.senderName || 'Player', msg.text);
  });
  net.on('reaction', (msg) => {
    showFloatingEmoji(msg.emoji);
  });

  // ===== Main Animation Loop =====
  let lastTs = performance.now();
  function frame(ts) {
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;

    if (!views.game.classList.contains('hidden')) {
      renderer.step(dt, {
        onDieImpact: (spd, kind) => audio.playDieBounce(spd, kind),
        onDieFinish: (isReplay) => handleAnimationDieDone(isReplay),
        onTokenHop: (step) => audio.playTokenHop(step),
        onTokenFinish: (action, isReplay) => handleAnimationTokenDone(action, isReplay)
      });
      renderer.render(gameState, {
        legalMoves: getActiveLegalMoves(),
        canRoll: Boolean(gameState && gameState.phase === 'waiting_roll' && isLocalControlTurn()),
        isLocalTurn: isLocalControlTurn(),
        timeSec: ts / 1000,
        replayState: replayActive ? replayState : null,
        selectedDieIndex: getActiveDieIndex()
      });
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ===== Event Bindings =====
  window.addEventListener('resize', () => renderer.resize());
  window.addEventListener('online', () => { $('offlinePill').classList.add('hidden'); net.connect(); });
  window.addEventListener('offline', () => { $('offlinePill').classList.remove('hidden'); });

  // Ruleset strip
  document.querySelectorAll('.seg-btn[data-ruleset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn[data-ruleset]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedRuleset = btn.dataset.ruleset;
      audio.playClick();
    });
  });
  $('openRulesetsBtn')?.addEventListener('click', () => {
    openModal('rulesetsModal');
    audio.playClick();
  });
  $('closeRulesetsBtn')?.addEventListener('click', () => closeModal('rulesetsModal'));
  $('rulesetsDoneBtn')?.addEventListener('click', () => closeModal('rulesetsModal'));

  $('strictToggle').addEventListener('change', (e) => { selectedStrict = e.target.checked; audio.playClick(); });
  $('doubleDiceToggle')?.addEventListener('change', (e) => { selectedDoubleDice = e.target.checked; audio.playClick(); });
  $('podiumToggle')?.addEventListener('change', (e) => { selectedPodium = e.target.checked; audio.playClick(); });
  $('seriesToggle')?.addEventListener('change', (e) => { selectedSeries = e.target.checked; audio.playClick(); });

  $('resumeMatchBtn')?.addEventListener('click', () => {
    const saved = loadJSON(LS_SAVED_MATCH, null);
    if (!saved || !saved.gameState) return;
    resetMatchRuntime();
    appMode = saved.appMode;
    selfSeat = saved.selfSeat || 0;
    gameState = saved.gameState;
    updateBoardRotation();
    showView('game');
    updateGameHUD();
    if (appMode === 'bots' && R.getActivePlayer(gameState)?.isBot) {
      scheduleLocalBotTurn();
    }
    toast('Match resumed!');
  });
  $('discardResumeBtn')?.addEventListener('click', () => {
    try { localStorage.removeItem(LS_SAVED_MATCH); } catch { /* ignore */ }
    refreshResumeBanner();
  });

  ['prefAutoMove', 'prefDangerHalos', 'prefColorBlind', 'prefReducedMotion'].forEach((id) => {
    $(id)?.addEventListener('change', () => {
      prefs.autoMove = $('prefAutoMove').checked;
      prefs.dangerHalos = $('prefDangerHalos').checked;
      prefs.colorBlind = $('prefColorBlind').checked;
      prefs.reducedMotion = $('prefReducedMotion').checked;
      savePrefs();
    });
  });

  $('dailyPuzzleBtn')?.addEventListener('click', () => {
    const dp = C.getDailyPuzzle();
    startPuzzle(dp);
    toast(`Daily Puzzle (${dp.dailyDate}) — ${dp.title}`);
  });

  $('victoryShareBtn')?.addEventListener('click', () => {
    if (!gameState) return;
    const winner = R.getWinnerDisplayName(gameState);
    const txt = `🎲 ${winner} won a ${gameState.players.length}P Ludo Royale match in ${gameState.turnCount} turns!`;
    if (navigator.share) {
      navigator.share({ title: 'Ludo Royale', text: txt, url: location.origin }).catch(() => {});
    } else {
      navigator.clipboard?.writeText(txt).then(() => toast('Match summary copied!')).catch(() => toast(txt));
    }
  });

  // Close dismissible modals on backdrop click or Escape key
  const DISMISSIBLE_MODALS = ['profileModal', 'leaderboardModal', 'puzzlesModal', 'rulesetsModal', 'iosInstallModal'];
  DISMISSIBLE_MODALS.forEach((id) => {
    $(id)?.addEventListener('click', (e) => {
      if (e.target === $(id)) closeModal(id);
    });
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      for (const id of DISMISSIBLE_MODALS) {
        if (!$(id)?.classList.contains('hidden')) {
          closeModal(id);
          return;
        }
      }
      if (!$('chatDrawer')?.classList.contains('hidden')) {
        $('chatDrawer').classList.add('hidden');
        return;
      }
    }
    if (views.game.classList.contains('hidden')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
    if ((e.code === 'Space' || e.code === 'Enter') && isLocalControlTurn() && gameState && gameState.phase === 'waiting_roll') {
      e.preventDefault();
      $('rollBtn').click();
    } else if (['1', '2', '3', '4'].includes(e.key) && isLocalControlTurn() && gameState && gameState.phase === 'waiting_move') {
      const ti = Number(e.key) - 1;
      const legal = getActiveLegalMoves();
      if (legal.some((m) => m.tokenIdx === ti)) {
        const useDieIdx = getActiveDieIndex();
        if (appMode === 'online') net.send({ type: 'move_token', tokenIdx: ti, dieIndex: useDieIdx });
        else performLocalMove(ti, useDieIdx);
      }
    } else if (e.key === 'r' || e.key === 'R') {
      startSlowMoReplay();
    } else if (e.key === 'u' || e.key === 'U') {
      triggerUndo();
    }
  });

  // Lobby buttons
  $('profileChipBtn').addEventListener('click', () => { renderProfileModal(); openModal('profileModal'); audio.playClick(); });
  $('closeProfileBtn').addEventListener('click', () => closeModal('profileModal'));
  $('profileDoneBtn').addEventListener('click', () => {
    const val = $('profileNameInput').value.trim().slice(0, 20);
    if (val) {
      profile.name = val;
      saveJSON(LS_PROFILE, profile);
      syncProfileUI();
      net.send({ type: 'set_profile', profile });
    }
    closeModal('profileModal');
    audio.playClick();
  });
  document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('tabCustomize').classList.toggle('hidden', btn.dataset.tab !== 'customize');
      $('tabStats').classList.toggle('hidden', btn.dataset.tab !== 'stats');
    });
  });

  $('leaderboardBtn').addEventListener('click', openLeaderboard);
  $('closeLeaderboardBtn').addEventListener('click', () => closeModal('leaderboardModal'));
  $('lbCloseDoneBtn').addEventListener('click', () => closeModal('leaderboardModal'));
  $('themeCycleBtn').addEventListener('click', cycleTheme);
  $('gameThemeBtn').addEventListener('click', cycleTheme);
  $('soundToggleBtn').addEventListener('click', () => { audio.toggleMute(); updateSoundButtons(); });
  $('gameSoundBtn').addEventListener('click', () => { audio.toggleMute(); updateSoundButtons(); });

  $('quickMatchBtn').addEventListener('click', () => { audio.playClick(); net.send({ type: 'quick_match', profile }); });
  $('mmCancelBtn').addEventListener('click', () => { net.send({ type: 'cancel_quick_match' }); closeModal('matchmakingModal'); });
  $('mmAcceptBotBtn').addEventListener('click', () => { net.send({ type: 'quick_match_bot', difficulty: 'club', profile }); });

  $('playBotsBtn').addEventListener('click', () => { localSeriesWins = {}; localRoundNumber = 1; startBotsMatch(); });
  $('playLocalBtn').addEventListener('click', () => { localSeriesWins = {}; localRoundNumber = 1; startPassAndPlay(); });
  $('openPuzzlesBtn').addEventListener('click', () => { renderPuzzlesBrowser(); openModal('puzzlesModal'); audio.playClick(); });
  $('closePuzzlesBtn').addEventListener('click', () => closeModal('puzzlesModal'));

  $('createPublicRoomBtn').addEventListener('click', () => {
    net.send({ type: 'create_room', profile, settings: { visibility: 'public', ruleset: selectedRuleset, strict: selectedStrict, doubleDice: selectedDoubleDice, playForPodium: selectedPodium, matchLength: selectedSeries ? 3 : 1, maxPlayers: 2 } });
  });
  $('createPrivateRoomBtn').addEventListener('click', () => {
    net.send({ type: 'create_room', profile, settings: { visibility: 'private', ruleset: selectedRuleset, strict: selectedStrict, doubleDice: selectedDoubleDice, playForPodium: selectedPodium, matchLength: selectedSeries ? 3 : 1, maxPlayers: 2 } });
  });
  $('refreshRoomsBtn').addEventListener('click', () => net.send({ type: 'list_rooms' }));
  $('joinCodeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('joinCodeInput').value.trim().toUpperCase();
    if (!code) return;
    net.send({ type: 'join_room', code, profile });
  });

  // Waiting room controls
  $('leaveWaitingBtn').addEventListener('click', () => {
    clearOnlineTimers();
    net.send({ type: 'leave_room' });
    net.clearSessionRoom();
    roomData = null;
    isSpectator = false;
    appMode = 'lobby';
    showView('lobby');
  });
  $('copyRoomCodeBtn').addEventListener('click', () => {
    if (!roomData) return;
    const link = `${location.origin}/?room=${roomData.code}`;
    navigator.clipboard?.writeText(link).then(() => toast('Invite link copied!')).catch(() => toast(`Room code: ${roomData.code}`));
  });
  // Optional lightweight account claim / sign-in / sign-out
  async function submitAccount(kind) {
    const handle = ($('accountHandleInput')?.value || '').trim();
    const passcode = ($('accountPassInput')?.value || '').trim();
    const editedName = ($('profileNameInput')?.value || '').trim().slice(0, 20);
    if (editedName && kind === 'register') profile.name = editedName;
    const statusEl = $('accountStatusLine');
    if (!handle || !passcode) {
      if (statusEl) statusEl.textContent = 'Enter both @handle and passcode (4+ chars).';
      return;
    }
    try {
      const res = await fetch(`/api/account/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, passcode, profile })
      });
      const data = await res.json();
      if (!data.ok) {
        if (statusEl) statusEl.textContent = data.error || 'Could not sync account.';
        return;
      }
      profile.id = data.profile.id;
      profile.handle = data.handle;
      profile.name = data.profile.name || profile.name;
      profile.avatar = data.profile.avatar || profile.avatar;
      profile.skin = data.profile.skin || profile.skin;
      profile.elo = data.profile.elo || profile.elo;
      if ($('accountPassInput')) $('accountPassInput').value = '';
      if ($('accountHandleInput')) $('accountHandleInput').value = '';
      saveJSON(LS_PROFILE, profile);
      syncProfileUI();
      renderProfileModal();
      net.send({ type: 'set_profile', profile });
      toast(kind === 'register' ? `Claimed @${data.handle}!` : `Signed in as @${data.handle}!`);
    } catch {
      if (statusEl) statusEl.textContent = 'Offline — connect to sync account.';
    }
  }
  $('accountRegisterBtn')?.addEventListener('click', () => submitAccount('register'));
  $('accountLoginBtn')?.addEventListener('click', () => submitAccount('login'));
  $('accountSignOutBtn')?.addEventListener('click', () => {
    delete profile.handle;
    profile.id = makeProfileId();
    profile.elo = 1200;
    saveJSON(LS_PROFILE, profile);
    syncProfileUI();
    renderProfileModal();
    net.send({ type: 'set_profile', profile });
    toast('Signed out — playing as guest.');
  });

  ['roomVisSelect', 'roomMaxPlayersSelect', 'roomModeSelect', 'roomRulesetSelect', 'roomStrictSelect', 'roomTimerSelect', 'roomDoubleDiceSelect', 'roomPodiumSelect', 'roomSeriesSelect'].forEach((id) => {
    $(id)?.addEventListener('change', () => {
      net.send({
        type: 'update_settings',
        settings: {
          visibility: $('roomVisSelect').value,
          maxPlayers: Number($('roomMaxPlayersSelect').value),
          mode: $('roomModeSelect').value,
          ruleset: $('roomRulesetSelect').value,
          strict: $('roomStrictSelect').value === '1',
          turnTimer: Number($('roomTimerSelect').value),
          doubleDice: $('roomDoubleDiceSelect') ? $('roomDoubleDiceSelect').value === '1' : false,
          playForPodium: $('roomPodiumSelect') ? $('roomPodiumSelect').value === '1' : true,
          matchLength: $('roomSeriesSelect') ? Number($('roomSeriesSelect').value) : 1
        }
      });
    });
  });
  $('addBotBtn').addEventListener('click', () => net.send({ type: 'add_bot', difficulty: $('addBotTierSelect').value }));
  $('startRoomGameBtn').addEventListener('click', () => net.send({ type: 'start_game' }));

  // In-game controls
  $('gameBackBtn').addEventListener('click', () => {
    clearBotTimer();
    clearOnlineTimers();
    cancelReplay();
    pendingAnimLock = false;
    persistLocalMatch();
    if (appMode === 'online') {
      net.send({ type: 'leave_room' });
      net.clearSessionRoom();
      roomData = null;
      isSpectator = false;
    }
    $('chatDrawer')?.classList.add('hidden');
    appMode = 'lobby';
    showView('lobby');
    refreshResumeBanner();
    net.send({ type: 'list_rooms' });
  });
  $('rollBtn').addEventListener('click', () => {
    audio.unlock();
    if (!isLocalControlTurn() || !gameState || gameState.phase !== 'waiting_roll') return;
    const pwr = Number($('powerSlider').value) / 100;
    const aim = { aimX: (Math.random() - 0.5) * 0.6, aimY: -0.95, power: pwr };
    if (appMode === 'online') net.send({ type: 'roll_dice', ...aim });
    else performLocalRoll(aim);
  });
  $('powerSlider').addEventListener('input', (e) => {
    $('powerReadout').textContent = `${e.target.value}%`;
  });
  $('replayBtn').addEventListener('click', startSlowMoReplay);
  $('undoBtn').addEventListener('click', triggerUndo);
  $('onboardingDismissBtn').addEventListener('click', () => {
    onboardingDone = true;
    try { localStorage.setItem(LS_ONBOARD, '1'); } catch { /* ignore */ }
    $('onboardingHint').classList.add('hidden');
  });

  $('puzzleHintBtn').addEventListener('click', () => {
    if (activePuzzle) toast(`Hint: ${activePuzzle.hint}`, 5200);
  });
  $('puzzleRetryBtn').addEventListener('click', () => {
    if (activePuzzle) startPuzzle(activePuzzle);
  });

  $('chatToggleBtn').addEventListener('click', () => $('chatDrawer').classList.toggle('hidden'));
  $('closeChatBtn').addEventListener('click', () => $('chatDrawer').classList.add('hidden'));
  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const txt = $('chatInput').value.trim();
    if (!txt) return;
    $('chatInput').value = '';
    if (appMode === 'online') net.send({ type: 'chat', text: txt });
    else {
      const box = $('chatMessages');
      const div = document.createElement('div');
      div.className = 'chat-msg';
      div.innerHTML = `<strong>${escapeHtml(profile.name)}:</strong>${escapeHtml(txt)}`;
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }
  });

  $('undoAcceptBtn').addEventListener('click', () => { net.send({ type: 'respond_undo', accept: true }); closeModal('undoModal'); });
  $('undoDeclineBtn').addEventListener('click', () => { net.send({ type: 'respond_undo', accept: false }); closeModal('undoModal'); });

  $('victoryRematchBtn').addEventListener('click', () => {
    if (appMode === 'online') {
      net.send({ type: 'rematch' });
      $('victoryRematchBtn').disabled = true;
      return;
    }
    closeModal('victoryModal');
    if (appMode === 'puzzle' && activePuzzle) {
      const idx = C.PUZZLES.findIndex((p) => p.id === activePuzzle.id);
      const next = C.PUZZLES[(idx + 1) % C.PUZZLES.length];
      startPuzzle(next);
    } else if (appMode === 'bots') {
      const maxW = Object.values(localSeriesWins).reduce((m, v) => Math.max(m, v), 0);
      if (maxW >= 2 || !selectedSeries) { localSeriesWins = {}; localRoundNumber = 1; }
      else localRoundNumber += 1;
      startBotsMatch();
    } else if (appMode === 'local') {
      const maxW = Object.values(localSeriesWins).reduce((m, v) => Math.max(m, v), 0);
      if (maxW >= 2 || !selectedSeries) { localSeriesWins = {}; localRoundNumber = 1; }
      else localRoundNumber += 1;
      startPassAndPlay();
    }
  });
  $('victoryLobbyBtn').addEventListener('click', () => {
    clearOnlineTimers();
    closeModal('victoryModal');
    if (appMode === 'online') {
      net.send({ type: 'leave_room' });
      net.clearSessionRoom();
      roomData = null;
      isSpectator = false;
    }
    appMode = 'lobby';
    showView('lobby');
  });

  // ===== PWA Install & Service Worker =====
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('installBtn').classList.remove('hidden');
    if (!isStandalone) $('installBanner').classList.remove('hidden');
  });

  async function triggerInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      $('installBanner').classList.add('hidden');
    } else if (isIOS && !isStandalone) {
      openModal('iosInstallModal');
    }
  }
  $('installBtn').addEventListener('click', triggerInstall);
  $('installBannerBtn').addEventListener('click', triggerInstall);
  $('installBannerDismiss').addEventListener('click', () => $('installBanner').classList.add('hidden'));
  $('iosCloseBtn').addEventListener('click', () => closeModal('iosInstallModal'));
  if (isIOS && !isStandalone) $('installBtn').classList.remove('hidden');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
      if (reg.waiting) {
        swWaitingWorker = reg.waiting;
        $('swUpdateBanner').classList.remove('hidden');
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            swWaitingWorker = nw;
            $('swUpdateBanner').classList.remove('hidden');
          }
        });
      });
    }).catch(() => { /* ignore */ });
  }
  $('swReloadBtn').addEventListener('click', () => {
    if (swWaitingWorker) swWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
    location.reload();
  });

  // ===== Bootstrap =====
  applyTheme(selectedTheme);
  initThemeSwatches();
  initReactionBar();
  initCalloutBar();
  syncProfileUI();
  updateSoundButtons();
  refreshResumeBanner();
  if (navigator.onLine === false) $('offlinePill').classList.remove('hidden');
  net.connect();

  // Check ?room=CODE or ?action=... shortcuts
  const params = new URLSearchParams(location.search);
  const joinCode = params.get('room');
  const action = params.get('action');
  if (joinCode) {
    setTimeout(() => net.send({ type: 'join_room', code: joinCode.toUpperCase(), profile }), 300);
  } else if (action === 'bots') {
    startBotsMatch();
  } else if (action === 'local') {
    startPassAndPlay();
  } else if (action === 'puzzles') {
    renderPuzzlesBrowser();
    openModal('puzzlesModal');
  } else if (action === 'quick') {
    setTimeout(() => net.send({ type: 'quick_match', profile }), 300);
  }
})();
