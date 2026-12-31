<div align="center">

<img src="public/icons/icon-192.png" alt="Ludo Royale App Icon" width="112" height="112" />

# 👑 Ludo Royale

**A stunning, realistic, mobile-first, installable multiplayer Ludo game**
built with pure **Node.js** and **zero external runtime dependencies**.

<p>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518.0-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/Dependencies-Zero-d8aa54?style=for-the-badge&logo=npm&logoColor=white" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/WebSocket-RFC%206455-246bc7?style=for-the-badge" alt="RFC 6455 WebSocket" />
  <img src="https://img.shields.io/badge/PWA-Installable-7b3fb5?style=for-the-badge&logo=pwa&logoColor=white" alt="Installable PWA" />
  <img src="https://img.shields.io/badge/Players-2--6%20(Square%20%26%20Hex)-cf3832?style=for-the-badge" alt="2 to 6 Players" />
  <img src="https://img.shields.io/badge/Tests-27%20Passing-23864d?style=for-the-badge" alt="27 Tests Passing" />
  <img src="https://img.shields.io/badge/License-MIT-ef7f1a?style=for-the-badge" alt="MIT License" />
</p>

<p>
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-game-modes">Game Modes</a> •
  <a href="#-rulesets--toggles">Rulesets</a> •
  <a href="#-visuals--customization">Themes & Skins</a> •
  <a href="#-4-tier-ai">AI</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-api--websocket">API</a> •
  <a href="#-testing">Tests</a>
</p>

</div>

---

## ✨ Highlights

- **Zero runtime dependencies** — pure Node.js HTTP server, custom RFC 6455 WebSocket engine (with fragmentation & ping/pong keepalive), atomic JSON ELO store, and vanilla HTML5 Canvas / CSS / ES6 JS frontend (no build step!).
- **Dual Board Geometry** — seamless **4-Player classic 15×15 square board** (52 outer squares, 8 safe spots) and **6-Player 12-sided dodecagonal board** (78 outer squares, 6 radial rows per arm, 12 safe spots, plus **3v3 Teams**), both sharing the same crisp, clean grid pattern with outer player nameplate tabs.
- **Tactile Realism & Game Feel** — high-DPI procedural boards, **2.5D sculpted turned pawns**, 8× sub-stepped deterministic die throw physics, drag-to-throw aim guide (local player only, with bank bounce preview & cancel dead zone), smooth board auto-rotation, velocity-scaled Web Audio foley, haptics, `0.6×` slow-motion last-turn replay, particles, danger halos, and victory confetti.
- **Offline-First Installable PWA** — full-screen standalone manifest, app shortcuts, custom generated PNG icons (`180`, `192`, `512`, `maskable-512`) + SVG favicon, versioned service worker (`ludo-royale-v27`), update refresh banner, Screen Wake Lock, auto-saved local match resume, and iOS Safari *Add to Home Screen* guide.
- **Mobile-First Responsive Design** — crafted for desktop (`1100×800`), small portrait phones (`360×800`), and compact phone landscape (`844×390`) with `viewport-fit=cover`, safe-area insets, dark-themed modal scrollbars, and sticky modal footers.
- **Fair Competitive Rankings** — persistent online ELO leaderboard strictly counts **genuine human-vs-human matches** (no bot farming or duplicate profile IDs).

---

## 🚀 Quick Start

**Requirements:** Node.js `>= 18.0.0` (no `npm install` needed!)

```bash
# 1. Start the server
npm start

# 2. Open in your browser
#    http://localhost:3000
```

### Scripts

| Command | Description |
| :--- | :--- |
| `npm start` | Start the HTTP + WebSocket server (`server.js`) |
| `npm test` | Run the automated `node:test` suite (`27` tests) |
| `npm run icons` | Regenerate all custom PNG app icons via `scripts/generate-icons.js` |

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Network interface to bind |

> **Tip:** Open `http://localhost:3000` on two browser tabs (or your phone on the same Wi-Fi) to test **Quick Match**, **Private Room** invite links (`?room=CODE`), and **Spectator Mode**!

---

## 🎮 Game Modes

| Mode | Online / Offline | Description |
| :--- | :---: | :--- |
| ⚡ **Quick Match** | Online | Ranked 1v1 matchmaking queue with animated radar, elapsed timer, and a **12-second bot fallback offer** so nobody waits on an empty queue. |
| 🤖 **Play vs Bots** | Offline | **1v1 Duel**, **4P Free-for-All**, **2v2 Teams**, **6P Hex (FFA)**, or **6P Hex (3v3)** against 4 AI tiers. Auto-saves unfinished matches for instant resume! |
| 🎲 **Pass & Play** | Offline | Local multiplayer on one device for **2, 4, or 6 players** (FFA or Teams) with smooth automatic board rotation to the active player. |
| 🏠 **Public & Private Rooms** | Online | Browse live public tables with seat counts & ruleset badges, create private tables with **6-character shareable codes** (`?room=CODE`), and control bots, seat swaps, kicks, visibility, rules, mode, max players, and turn timers. |
| 👁️ **Spectator Mode** | Online | Watch in-progress rooms live with chat, quick callouts, and floating emoji reactions — without affecting gameplay or personal stats. |
| 🧩 **Tactical Puzzles** | Offline | **12 handcrafted challenges** (including **6P Hex** puzzles!) plus a deterministic **Daily Puzzle** with hints, move limits, completion badges, and retry/next flow. |

---

## 📜 Rulesets & Toggles

Tap the **`?`** button in the lobby to open the built-in **Rules Guide** anytime.

| Option | Effect |
| :--- | :--- |
| **Classic** | Traditional Ludo — roll a **6** to exit base, safe stars & start squares protect single pawns, bonus roll on **6**, **capture**, or **reaching Home**, and exact roll required to finish. |
| **Fast · Points** | Quick scoring mode — start with **1 pawn already out**, exit on **1 or 6**, and earn points (**+1**/step, **+5** exit base, **+6** safe star, **+25** capture, **+15** home stretch, **+50** Home). Highest score at the turn limit (or first all-home) wins. |
| **Strict Mode** | Tournament rules — rolling **three 6s in a row** forfeits your turn, and **two own pawns** on the same outer square form a blockade opponents cannot pass or capture. |
| **2× Dice** | Roll **two dice** each turn and split them across pawns (or click a die chip to choose which die to spend first). Bonus rolls on double-6, capture, or reaching Home. |
| **Podium (4P/6P)** | Keep playing after 1st place finishes to crown **🥇 1st**, **🥈 2nd**, **🥉 3rd**, and full rankings. |
| **Best of 3** | Tracks cumulative series wins across rematches. |

---

## 🎨 Visuals & Customization

### 6 Player Seats (with Color-Blind Symbols)

<p>
  <img src="https://img.shields.io/badge/%E2%97%8F%20Crimson-%23cf3832-cf3832?style=flat-square" alt="Crimson" />
  <img src="https://img.shields.io/badge/%E2%96%B2%20Emerald-%2323864d-23864d?style=flat-square" alt="Emerald" />
  <img src="https://img.shields.io/badge/%E2%96%A0%20Amber-%23dfa019-dfa019?style=flat-square" alt="Amber" />
  <img src="https://img.shields.io/badge/%E2%97%86%20Cobalt-%23246bc7-246bc7?style=flat-square" alt="Cobalt" />
  <img src="https://img.shields.io/badge/%E2%AC%9F%20Royal%20Violet-%237b3fb5-7b3fb5?style=flat-square" alt="Royal Violet" />
  <img src="https://img.shields.io/badge/%E2%98%85%20Tangerine-%23ef7f1a-ef7f1a?style=flat-square" alt="Tangerine" />
</p>

### 6 Curated Board Themes

| Theme | Palette |
| :--- | :--- |
| **Classic Ivory** (`heirloom`) | ![#5e361f](https://img.shields.io/badge/-5e361f-5e361f?style=flat-square) ![#fffdf8](https://img.shields.io/badge/-fffdf8-fffdf8?style=flat-square) ![#d8aa54](https://img.shields.io/badge/-d8aa54-d8aa54?style=flat-square) |
| **Royal Club Emerald** (`emerald`) | ![#164d38](https://img.shields.io/badge/-164d38-164d38?style=flat-square) ![#e8c76f](https://img.shields.io/badge/-e8c76f-e8c76f?style=flat-square) ![#0f3627](https://img.shields.io/badge/-0f3627-0f3627?style=flat-square) |
| **Nordic Slate** (`marble`) | ![#344254](https://img.shields.io/badge/-344254-344254?style=flat-square) ![#f4f7fb](https://img.shields.io/badge/-f4f7fb-f4f7fb?style=flat-square) ![#8ea3ba](https://img.shields.io/badge/-8ea3ba-8ea3ba?style=flat-square) |
| **Midnight Obsidian** (`midnight`) | ![#181f2d](https://img.shields.io/badge/-181f2d-181f2d?style=flat-square) ![#7da0de](https://img.shields.io/badge/-7da0de-7da0de?style=flat-square) ![#0a0e16](https://img.shields.io/badge/-0a0e16-0a0e16?style=flat-square) |
| **Vintage Espresso** (`parchment`) | ![#f2e4c7](https://img.shields.io/badge/-f2e4c7-f2e4c7?style=flat-square) ![#4f3524](https://img.shields.io/badge/-4f3524-4f3524?style=flat-square) ![#c9964f](https://img.shields.io/badge/-c9964f-c9964f?style=flat-square) |
| **Sunlit Terracotta** (`sandstone`) | ![#d07b5c](https://img.shields.io/badge/-d07b5c-d07b5c?style=flat-square) ![#f7eee6](https://img.shields.io/badge/-f7eee6-f7eee6?style=flat-square) ![#3b231c](https://img.shields.io/badge/-3b231c-3b231c?style=flat-square) |

### More Cosmetics & Accessibility

- **5 Pawn Skins (2.5D Sculpted Turned Pawns):** *Lacquered Wood*, *Ivory & Brass*, *Obsidian Glass*, *Royal Marble*, *Imperial Gold*
- **5 Dice Skins:** *Classic Ivory*, *Onyx & Gold*, *Amber Resin*, *Night Sapphire*, *Royal Pearl*
- **8 Player Avatars:** `♛` Crown · `⚄` High Roller · `⛨` Guardian · `✦` North Star · `♞` Knight · `◆` Diamond · `✺` Sunburst · `❀` Lotus
- **Accessibility Toggles:** Auto-move single legal pawn, incoming capture danger halos, color-blind shape emblems (`● ▲ ■ ◆ ⬟ ★`), and Reduced Motion mode (automatically respects `prefers-reduced-motion`).

---

## 🏆 8 Unlockable Achievements

| Badge | Achievement | Unlock Condition |
| :---: | :--- | :--- |
| 🏆 | **First Victory** | Win your first Ludo match |
| 🎯 | **Sharpshooter** | Capture 3 opponents in a single match |
| 🎲 | **Lucky Sixes** | Roll back-to-back 6s in one turn |
| 👑 | **Home Run** | Bring a token home from exactly 6 steps away |
| 🛡️ | **Untouchable** | Win a match without losing a token |
| 🧩 | **Tactician** | Complete 3 handcrafted tactical puzzles |
| ⚔️ | **GM Slayer** | Defeat the Grandmaster AI in a match |
| ⚡ | **Lightning Roll** | Win a match in Fast / Points mode |

---

## 🤖 4-Tier AI

| Tier | ELO | Play Style |
| :--- | :---: | :--- |
| **Rookie** | `950` | Relaxed and forgiving — occasionally misses captures or base exits. |
| **Club** | `1180` | Solid greedy heuristics prioritizing finishes, captures, home stretches, and safe stars. |
| **Pro** | `1420` | Threat-aware tactical evaluator balancing bonus chains, safety, and strict blockades. |
| **Grandmaster** | `1680` | **Expectimax lookahead** over all 6 possible next dice rolls (plus direct split-die evaluation in `2× Dice` mode). |

---

## 🕹️ Controls & Shortcuts

| Action | Touch / Mouse | Keyboard |
| :--- | :--- | :--- |
| Roll die / dice | Tap **Roll** button, tap center die, or **pull back anywhere** on the board | `Space` / `Enter` |
| Move pawn | Tap a glowing legal pawn (in `2× Dice`, tap either die chip first) | `1` `2` `3` `4` |
| `0.6×` Slow-Mo Replay | Tap `↺` in top HUD | `R` |
| Undo last turn | Tap `↶` in top HUD *(instant locally/vs bots; prompt vs humans)* | `U` |
| Close modal / chat | Tap `✕` or backdrop | `Esc` |

---

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph Client["Browser Client (public/)"]
    UI["app.js & styles.css"]
    REN["renderer.js & textures.js"]
    AUD["audio.js (Web Audio)"]
    NET["net.js (WebSocket)"]
    SW["sw.js (PWA Cache)"]
  end

  subgraph Shared["Shared Deterministic Core (shared/)"]
    CON["constants.js"]
    PHY["physics.js (8x sub-step)"]
    RUL["rules.js (4P & 6P)"]
    BOT["bot.js (4-Tier AI)"]
  end

  subgraph Server["Pure Node.js Server (server/)"]
    HTTP["server.js (Static & REST)"]
    WS["ws.js (RFC 6455)"]
    GS["gameServer.js (Authoritative)"]
    DB["statsStore.js (Atomic JSON)"]
  end

  UI --> REN
  UI --> AUD
  UI --> NET
  NET <-->|"WS /ws & REST /api/*"| WS
  HTTP --> WS
  WS --> GS
  GS --> DB
  Client -.-> Shared
  GS -.-> Shared
```

### Project Structure

```text
ludo_for_all/
├── server.js                  # HTTP static/PWA server, REST endpoints, WS bootstrap
├── server/
│   ├── ws.js                  # Zero-dep RFC 6455 WebSocket server + heartbeat
│   ├── gameServer.js          # Matchmaking, rooms, bots, timers, reconnects, chat, undo
│   └── statsStore.js          # Atomic write-temp-rename JSON ELO & leaderboard store
├── shared/                    # Single source of truth (UMD: Node + Browser)
│   ├── constants.js           # 4P & 6P geometry, themes, skins, dice, avatars, 12 puzzles
│   ├── physics.js             # Mulberry32 PRNG, 8× sub-stepped die throw, trajectory preview
│   ├── rules.js               # Pure rules engine, Classic/Fast/Strict/2× Dice/Podium/Teams
│   └── bot.js                 # Rookie, Club, Pro & Expectimax Grandmaster AI
├── public/                    # Vanilla HTML5 Canvas + CSS + ES6 JS (no build step)
│   ├── index.html             # Lobby, Waiting Room, Game HUD & modals
│   ├── styles.css             # Responsive 6-theme CSS (portrait, landscape, desktop)
│   ├── textures.js            # High-DPI board generator & 2.5D sculpted pawn renderer
│   ├── renderer.js            # Smooth rotation, animations, dice, VFX, particles, confetti
│   ├── audio.js               # Velocity-scaled synthesized Web Audio foley
│   ├── net.js                 # Auto-reconnecting WS client, ping RTT & offline detection
│   ├── app.js                 # State controller, local/online flows, PWA hooks, resume
│   ├── manifest.json          # Standalone PWA manifest & quick-launch shortcuts
│   ├── sw.js                  # Versioned Service Worker (ludo-royale-v27)
│   └── icons/                 # favicon.svg + 180 / 192 / 512 / maskable-512 PNGs
├── scripts/
│   └── generate-icons.js      # Procedural PNG app icon generator (zero dependencies)
└── tests/
    ├── engine.test.js         # Geometry, rotation, base setup, physics determinism
    ├── rules.test.js          # Classic, Fast, Strict, 2v2, AI tiers, all 12 puzzles
    ├── hex6p.test.js          # 6P hex track, docks, 3v3 teams, 6P online room flow
    ├── features.test.js       # 2× Dice, Podium, Daily Puzzle, GM 2× Dice, Fast turn limit
    └── server.test.js         # ELO store, REST/PWA/SW headers, WS integration tests
```

---

## 🔌 API & WebSocket

### REST Endpoints

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Service status, uptime, online player count, active rooms & queue length |
| `GET /api/rooms` | Live list of public rooms with seat counts, ruleset badges & spectators |
| `GET /api/leaderboard` | Ranked online leaderboard (`?limit=50`, human-vs-human matches only) |

### Key WebSocket Events (`/ws`)

- **Presence & Matchmaking:** `ping`/`pong`, `set_profile`, `quick_match`, `cancel_quick_match`, `quick_match_bot`, `quick_match_bot_offer`
- **Rooms:** `list_rooms`, `create_room`, `join_room` (player or spectator), `reconnect` (25s grace window), `leave_room`, `update_settings`, `add_bot`, `remove_player`, `swap_seats`, `start_game`, `rematch`
- **Gameplay & Social:** `aim_update`, `roll_dice`, `move_token`, `request_undo`, `respond_undo`, `chat`, `callout`, `reaction`

---

## 🧪 Testing

Run the full built-in Node.js test suite (`node:test` + `node:assert/strict`):

```bash
npm test
```

Covers **27 automated tests** across:
- Square (`52` cells) & 6P Hex (`78` cells) geometry, non-overlapping docks & board rotation
- Deterministic 8× sub-stepped die physics & bank-bounce aim trajectory
- Classic, Fast/Points, Strict (triple-6 & blockades), `2× Dice`, Podium, and 2v2 / 3v3 Teams rules
- All 4 AI tiers (including Grandmaster in `2× Dice`) and solvability of all **12 puzzles**
- Atomic human-only ELO persistence, REST/PWA/SW headers, PNG icon signatures, and full WebSocket integration

---

## 📱 Install as an App (PWA)

- **Chrome / Edge / Android:** Tap the **Install** banner or ⬇️ icon in the lobby header.
- **iOS Safari:** Tap **Share → Add to Home Screen** (built-in step-by-step guide included).
- Works offline for **Play vs Bots**, **Pass & Play**, and all **12 Tactical Puzzles**.

---

## 📄 License

Licensed under the **MIT License**. Built for fun, speed, and zero-dependency simplicity. 🎲
