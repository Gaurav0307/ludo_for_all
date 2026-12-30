(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LudoConstants = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BOARD_CELLS = 15;
  const TRACK_LENGTH = 52;
  const HOME_STRETCH_LENGTH = 5; // relPos 51..55
  const FINISH_POS = 56;         // relPos 56 === home center triangle
  const BASE_POS = -1;
  const TOKENS_PER_PLAYER = 4;
  const MAX_PLAYERS = 6;

  // Hexagonal / 12-sided dodecagonal 6-player board constants (matches reference layout!)
  // Yard 0 sits centered straight at bottom (90°), Arms sit at 60°, 120°, 180°, 240°, 300°, 0°.
  // Each arm has 6 radial rows & 5 colored home-stretch squares (identical rhythm to classic 4P Ludo!).
  const HEX_ARMS = 6;
  const HEX_ARM_STEPS = 13;
  const HEX_TRACK_LENGTH = HEX_ARMS * HEX_ARM_STEPS; // 78 outer squares
  const HEX_HOME_ENTRY_REL = 76;                     // relPos 76 = outer tip center entry square
  const HEX_HOME_STRETCH_LENGTH = 5;                 // relPos 77..81 (5 colored home-stretch cells)
  const HEX_FINISH_POS = 82;                         // relPos 82 = center hex sanctuary
  const HEX_START_INDICES = [0, 13, 26, 39, 52, 65];
  const HEX_STAR_INDICES = [8, 21, 34, 47, 60, 73];
  const HEX_SAFE_INDICES = [...HEX_START_INDICES, ...HEX_STAR_INDICES].sort((a, b) => a - b);
  const HEX_SAFE_SET = Object.freeze(new Set(HEX_SAFE_INDICES));
  const HEX_BASE_ANGLE_DEG = 60; // Arm 0 sits at 60° (bottom-right of bottom Yard 0 at 90°)
  const HEX_RADIAL_LEVELS = [0.3885, 0.4815, 0.5745, 0.6675, 0.7605, 0.8535]; // 6 exact rows!
  const HEX_LATERAL_STEP = 0.098; // wide, bold, nearly square tiles (0.093 × 0.098)
  const HEX_HOME_STRETCH_LEVELS = [0.7605, 0.6675, 0.5745, 0.4815, 0.3885];
  const HEX_HOME_GOAL_RADIUS = 0.255;
  const HEX_ARM_INNER_R = 0.342;
  const HEX_ARM_OUTER_R = 0.900;

  // Convert local arm-polar (u radial [0..1], v lateral offset, armIdx 0..5) -> normalized board [x, y] in [-1, 1]
  function hexArmToNorm(armIdx, u, v = 0) {
    const rad = ((HEX_BASE_ANGLE_DEG + armIdx * 60) * Math.PI) / 180;
    const erx = Math.cos(rad);
    const ery = Math.sin(rad);
    // Clockwise perpendicular unit vector (+60° direction)
    const etx = -Math.sin(rad);
    const ety = Math.cos(rad);
    return [erx * u + etx * v, ery * u + ety * v];
  }

  // Convert wedge coordinate (between arm `armIdx` and `armIdx + 1`) -> normalized [x, y]
  function hexWedgeToNorm(armIdx, u, v = 0) {
    const rad = ((HEX_BASE_ANGLE_DEG + armIdx * 60 + 30) * Math.PI) / 180;
    const erx = Math.cos(rad);
    const ery = Math.sin(rad);
    const etx = -Math.sin(rad);
    const ety = Math.cos(rad);
    return [erx * u + etx * v, ery * u + ety * v];
  }

  function rotateNormPoint(nx, ny, angleRad) {
    const c = Math.cos(angleRad);
    const s = Math.sin(angleRad);
    return [nx * c - ny * s, nx * s + ny * c];
  }

  // Build exact 78-square hexagonal outer track (6 radial rows per arm!) in normalized [-1, 1] coords
  const HEX_OUTER_TRACK = [];
  for (let a = 0; a < HEX_ARMS; a++) {
    const nextArm = (a + 1) % HEX_ARMS;
    const w = HEX_LATERAL_STEP;
    // 0..4: inward along arm `a` clockwise rail (+w), starting 2nd from tip (level 4 -> level 0)
    HEX_OUTER_TRACK.push(hexArmToNorm(a, HEX_RADIAL_LEVELS[4], w)); // 0 (start, SAFE)
    HEX_OUTER_TRACK.push(hexArmToNorm(a, HEX_RADIAL_LEVELS[3], w)); // 1
    HEX_OUTER_TRACK.push(hexArmToNorm(a, HEX_RADIAL_LEVELS[2], w)); // 2
    HEX_OUTER_TRACK.push(hexArmToNorm(a, HEX_RADIAL_LEVELS[1], w)); // 3
    HEX_OUTER_TRACK.push(hexArmToNorm(a, HEX_RADIAL_LEVELS[0], w)); // 4
    // 5..10: outward along next arm `a+1` counter-clockwise rail (-w) (level 0 -> level 5)
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[0], -w)); // 5
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[1], -w)); // 6
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[2], -w)); // 7
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[3], -w)); // 8 (star, SAFE — 3rd from tip!)
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[4], -w)); // 9
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[5], -w)); // 10
    // 11..12: outer tip center (home entry for nextArm) and tip right (+w)
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[5], 0));  // 11
    HEX_OUTER_TRACK.push(hexArmToNorm(nextArm, HEX_RADIAL_LEVELS[5], w));  // 12
  }

  // Player color seats (0..3 used on classic square 2P/4P board; 0..5 used on 6P hex board)
  const SEATS = [
    {
      id: 0,
      key: 'red',
      label: 'Crimson',
      shortLabel: 'Red',
      cbSymbol: '●',
      startOffset: 0,
      hexStartOffset: 0,
      team: 0,
      primary: '#cf3832',
      light: '#ef6358',
      dark: '#881c18',
      accent: '#ffd8d0',
      tint: 'rgba(207, 56, 50, 0.16)',
      yardCenter: [11.5, 2.5],
      baseCoords: [
        [10.25, 1.25], [10.25, 3.75],
        [12.75, 1.25], [12.75, 3.75]
      ],
      homeStretch: [
        [13, 7], [12, 7], [11, 7], [10, 7], [9, 7]
      ],
      homeGoal: [7.88, 7],
      entryArrow: [14, 7]
    },
    {
      id: 1,
      key: 'green',
      label: 'Emerald',
      shortLabel: 'Green',
      cbSymbol: '▲',
      startOffset: 13,
      hexStartOffset: 13,
      team: 1,
      primary: '#23864d',
      light: '#44b874',
      dark: '#14512e',
      accent: '#ccf5dc',
      tint: 'rgba(35, 134, 77, 0.16)',
      yardCenter: [2.5, 2.5],
      baseCoords: [
        [1.25, 1.25], [1.25, 3.75],
        [3.75, 1.25], [3.75, 3.75]
      ],
      homeStretch: [
        [7, 1], [7, 2], [7, 3], [7, 4], [7, 5]
      ],
      homeGoal: [7, 6.12],
      entryArrow: [7, 0]
    },
    {
      id: 2,
      key: 'yellow',
      label: 'Amber',
      shortLabel: 'Yellow',
      cbSymbol: '■',
      startOffset: 26,
      hexStartOffset: 26,
      team: 0,
      primary: '#dfa019',
      light: '#f7c948',
      dark: '#966509',
      accent: '#fff3c4',
      tint: 'rgba(223, 160, 25, 0.18)',
      yardCenter: [2.5, 11.5],
      baseCoords: [
        [1.25, 10.25], [1.25, 12.75],
        [3.75, 10.25], [3.75, 12.75]
      ],
      homeStretch: [
        [1, 7], [2, 7], [3, 7], [4, 7], [5, 7]
      ],
      homeGoal: [6.12, 7],
      entryArrow: [0, 7]
    },
    {
      id: 3,
      key: 'blue',
      label: 'Cobalt',
      shortLabel: 'Blue',
      cbSymbol: '◆',
      startOffset: 39,
      hexStartOffset: 39,
      team: 1,
      primary: '#246bc7',
      light: '#5298f0',
      dark: '#144180',
      accent: '#cfe4ff',
      tint: 'rgba(36, 107, 199, 0.16)',
      yardCenter: [11.5, 11.5],
      baseCoords: [
        [10.25, 10.25], [10.25, 12.75],
        [12.75, 10.25], [12.75, 12.75]
      ],
      homeStretch: [
        [7, 13], [7, 12], [7, 11], [7, 10], [7, 9]
      ],
      homeGoal: [7, 7.88],
      entryArrow: [7, 14]
    },
    {
      id: 4,
      key: 'purple',
      label: 'Royal Violet',
      shortLabel: 'Violet',
      cbSymbol: '⬟',
      startOffset: 0,
      hexStartOffset: 52,
      team: 0,
      primary: '#7b3fb5',
      light: '#a86ee0',
      dark: '#4a1f73',
      accent: '#ebd9ff',
      tint: 'rgba(123, 63, 181, 0.16)',
      yardCenter: [11.5, 2.5],
      baseCoords: [
        [10.25, 1.25], [10.25, 3.75],
        [12.75, 1.25], [12.75, 3.75]
      ],
      homeStretch: [
        [13, 7], [12, 7], [11, 7], [10, 7], [9, 7]
      ],
      homeGoal: [7.88, 7],
      entryArrow: [14, 7]
    },
    {
      id: 5,
      key: 'orange',
      label: 'Tangerine',
      shortLabel: 'Orange',
      cbSymbol: '★',
      startOffset: 0,
      hexStartOffset: 65,
      team: 1,
      primary: '#ef7f1a',
      light: '#ffa64a',
      dark: '#a84f05',
      accent: '#ffe3c4',
      tint: 'rgba(239, 127, 26, 0.16)',
      yardCenter: [11.5, 2.5],
      baseCoords: [
        [10.25, 1.25], [10.25, 3.75],
        [12.75, 1.25], [12.75, 3.75]
      ],
      homeStretch: [
        [13, 7], [12, 7], [11, 7], [10, 7], [9, 7]
      ],
      homeGoal: [7.88, 7],
      entryArrow: [14, 7]
    }
  ];

  // Attach exact dodecagonal triangular yard center, 1-1-2 triangular base docks, home stretch & goal
  for (let i = 0; i < SEATS.length; i++) {
    SEATS[i].hexYardCenter = hexWedgeToNorm(i, 0.685, 0);
    // Reference Image 2 classic 1-1-2 triangular dock layout inside each white inner triangle!
    SEATS[i].hexBaseCoords = [
      hexWedgeToNorm(i, 0.770, -0.135),
      hexWedgeToNorm(i, 0.770, 0.135),
      hexWedgeToNorm(i, 0.695, 0),
      hexWedgeToNorm(i, 0.575, 0)
    ];
    SEATS[i].hexHomeStretch = HEX_HOME_STRETCH_LEVELS.map((u) => hexArmToNorm(i, u, 0));
    SEATS[i].hexHomeGoal = hexArmToNorm(i, HEX_HOME_GOAL_RADIUS, 0);
    SEATS[i].hexEntryPos = hexArmToNorm(i, HEX_RADIAL_LEVELS[5], 0);
  }

  // Canonical 52-square outer track [row, col] going clockwise from Red's start (13, 6)
  const OUTER_TRACK = [
    [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],                  // 0..4
    [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],              // 5..10
    [7, 0],                                                       // 11 (Green entry)
    [6, 0],                                                       // 12
    [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],                      // 13..17 (Green start = 13)
    [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],              // 18..23
    [0, 7],                                                       // 24 (Yellow entry)
    [0, 8],                                                       // 25
    [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],                      // 26..30 (Yellow start = 26)
    [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],         // 31..36
    [7, 14],                                                      // 37 (Blue entry)
    [8, 14],                                                      // 38
    [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],                  // 39..43 (Blue start = 39)
    [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],         // 44..49
    [14, 7],                                                      // 50 (Red entry)
    [14, 6]                                                       // 51
  ];

  // Safe squares on the outer track (4 start squares + 4 star squares)
  const START_INDICES = [0, 13, 26, 39];
  const STAR_INDICES = [8, 21, 34, 47];
  const SAFE_INDICES = [0, 8, 13, 21, 26, 34, 39, 47];
  const SAFE_SET = Object.freeze(new Set(SAFE_INDICES));

  // Rotation steps (number of 90° clockwise rotations) to bring seat to bottom-left
  function getRotationStepsForSeat(seatId) {
    return (4 - ((seatId | 0) % 4)) % 4;
  }

  // Rotate a grid coordinate [row, col] by k * 90° clockwise around board center (7, 7)
  function rotateGridCoord(row, col, cwSteps) {
    const s = ((cwSteps % 4) + 4) % 4;
    if (s === 0) return [row, col];
    if (s === 1) return [col, 14 - row];
    if (s === 2) return [14 - row, 14 - col];
    return [14 - col, row];
  }

  function unrotateGridCoord(row, col, cwSteps) {
    return rotateGridCoord(row, col, (4 - (cwSteps % 4)) % 4);
  }

  // 6 Curated Board Themes
  const THEMES = {
    heirloom: {
      id: 'heirloom',
      name: 'Classic Ivory',
      short: 'Ivory',
      frameOuter: '#432515',
      frameMid: '#683b21',
      frameInner: '#2e180c',
      frameGrainA: 'rgba(28, 12, 4, 0.28)',
      frameGrainB: 'rgba(196, 138, 86, 0.14)',
      hardware: '#d8aa54',
      hardwareLight: '#f6df98',
      hardwareDark: '#7a5418',
      boardBase: '#ffffff',
      boardAlt: '#f8f5ee',
      tileBorder: 'rgba(92, 62, 34, 0.34)',
      yardInner: '#ffffff',
      centerFill: '#171a20',
      starColor: '#45413c',
      bgTop: '#261811',
      bgBottom: '#120c08',
      swatch: ['#5e361f', '#fffdf8', '#d8aa54']
    },
    emerald: {
      id: 'emerald',
      name: 'Royal Club Emerald',
      short: 'Emerald',
      frameOuter: '#2d1412',
      frameMid: '#52221c',
      frameInner: '#1e0b0a',
      frameGrainA: 'rgba(18, 4, 4, 0.34)',
      frameGrainB: 'rgba(176, 92, 74, 0.14)',
      hardware: '#e0bc66',
      hardwareLight: '#fff0b8',
      hardwareDark: '#6c4d14',
      boardBase: '#164d38',
      boardAlt: '#134230',
      tileBorder: 'rgba(232, 206, 146, 0.34)',
      yardInner: '#0f3627',
      centerFill: '#0b1c15',
      starColor: '#e8c76f',
      bgTop: '#102a1f',
      bgBottom: '#07140e',
      swatch: ['#164d38', '#e8c76f', '#0f3627']
    },
    marble: {
      id: 'marble',
      name: 'Nordic Slate',
      short: 'Nordic',
      frameOuter: '#1f252c',
      frameMid: '#37404b',
      frameInner: '#14191f',
      frameGrainA: 'rgba(12, 16, 22, 0.32)',
      frameGrainB: 'rgba(180, 198, 218, 0.14)',
      hardware: '#c6ced8',
      hardwareLight: '#f3f7fb',
      hardwareDark: '#5b6572',
      boardBase: '#f4f7fb',
      boardAlt: '#eaf0f6',
      tileBorder: 'rgba(54, 65, 80, 0.28)',
      yardInner: '#ffffff',
      centerFill: '#181f28',
      starColor: '#4c596b',
      bgTop: '#1c2430',
      bgBottom: '#0c1016',
      swatch: ['#344254', '#f4f7fb', '#8ea3ba']
    },
    midnight: {
      id: 'midnight',
      name: 'Midnight Obsidian',
      short: 'Midnight',
      frameOuter: '#0c1018',
      frameMid: '#182030',
      frameInner: '#070a10',
      frameGrainA: 'rgba(0, 0, 0, 0.35)',
      frameGrainB: 'rgba(120, 150, 210, 0.12)',
      hardware: '#8ea8d8',
      hardwareLight: '#d8e4fc',
      hardwareDark: '#364a70',
      boardBase: '#181f2d',
      boardAlt: '#141a26',
      tileBorder: 'rgba(138, 164, 210, 0.28)',
      yardInner: '#111622',
      centerFill: '#0a0e16',
      starColor: '#c8d8f8',
      bgTop: '#141a28',
      bgBottom: '#07090f',
      swatch: ['#181f2d', '#7da0de', '#0a0e16']
    },
    parchment: {
      id: 'parchment',
      name: 'Vintage Espresso',
      short: 'Espresso',
      frameOuter: '#332218',
      frameMid: '#4f3524',
      frameInner: '#21150e',
      frameGrainA: 'rgba(20, 10, 4, 0.3)',
      frameGrainB: 'rgba(190, 146, 98, 0.14)',
      hardware: '#c9964f',
      hardwareLight: '#f0d29c',
      hardwareDark: '#6b4a1e',
      boardBase: '#f2e4c7',
      boardAlt: '#e8d7b6',
      tileBorder: 'rgba(116, 86, 52, 0.34)',
      yardInner: '#faf2e1',
      centerFill: '#241810',
      starColor: '#8c5f28',
      bgTop: '#2c1e15',
      bgBottom: '#140d08',
      swatch: ['#f2e4c7', '#4f3524', '#c9964f']
    },
    sandstone: {
      id: 'sandstone',
      name: 'Sunlit Terracotta',
      short: 'Terracotta',
      frameOuter: '#3b231c',
      frameMid: '#5c362c',
      frameInner: '#261611',
      frameGrainA: 'rgba(24, 10, 6, 0.28)',
      frameGrainB: 'rgba(218, 152, 128, 0.16)',
      hardware: '#d89b78',
      hardwareLight: '#f7d6c2',
      hardwareDark: '#7a4b32',
      boardBase: '#f7eee6',
      boardAlt: '#efe2d6',
      tileBorder: 'rgba(130, 88, 70, 0.30)',
      yardInner: '#fffaf5',
      centerFill: '#291a16',
      starColor: '#b06444',
      bgTop: '#2e1c18',
      bgBottom: '#140c0a',
      swatch: ['#d07b5c', '#f7eee6', '#3b231c']
    }
  };
  const THEME_LIST = Object.values(THEMES);

  // 5 Custom Token Skins
  const SKINS = {
    classic: {
      id: 'classic',
      name: 'Lacquered Wood',
      desc: 'Turned hardwood pawns with clearcoat luster',
      style: 'wood',
      ring: '#f2e1bc',
      highlight: 0.72
    },
    ivory: {
      id: 'ivory',
      name: 'Ivory & Brass',
      desc: 'Cream inlaid collar with brushed brass rim',
      style: 'ivory',
      ring: '#d8aa54',
      highlight: 0.85
    },
    obsidian: {
      id: 'obsidian',
      name: 'Obsidian Glass',
      desc: 'Smoked crystal dome with inner jewel core',
      style: 'glass',
      ring: '#1d222b',
      highlight: 0.96
    },
    marble: {
      id: 'marble',
      name: 'Royal Marble',
      desc: 'Veined stone finish with gilded pedestal',
      style: 'marble',
      ring: '#c7d0dc',
      highlight: 0.78
    },
    crown: {
      id: 'crown',
      name: 'Imperial Gold',
      desc: '24K gilt crown finial & enamel inlay',
      style: 'gold',
      ring: '#f5cb5c',
      highlight: 0.92
    }
  };
  const SKIN_LIST = Object.values(SKINS);

  // 5 Custom Dice Skins
  const DICE_SKINS = {
    ivory: {
      id: 'ivory',
      name: 'Classic Ivory',
      desc: 'Cream bone die with crimson 1 & 6',
      topA: '#fffffb', topB: '#e6d4b3', skirt: '#9e845c', rim: '#826238',
      pipDark: '#1d1815', pipAccent: '#a81c19'
    },
    onyx_gold: {
      id: 'onyx_gold',
      name: 'Onyx & Gold',
      desc: 'Matte obsidian die with gilded pips',
      topA: '#363a45', topB: '#151820', skirt: '#090b10', rim: '#d8aa54',
      pipDark: '#f2ca63', pipAccent: '#ffe89c'
    },
    amber_resin: {
      id: 'amber_resin',
      name: 'Amber Resin',
      desc: 'Translucent honey resin with ivory pips',
      topA: '#f7b952', topB: '#b85b0a', skirt: '#6e3104', rim: '#ffd984',
      pipDark: '#fff7e0', pipAccent: '#ffffff'
    },
    obsidian: {
      id: 'obsidian',
      name: 'Night Sapphire',
      desc: 'Deep smoked navy crystal with cyan pips',
      topA: '#2d456b', topB: '#101c30', skirt: '#070e1c', rim: '#78b4f0',
      pipDark: '#b8e0ff', pipAccent: '#ff9690'
    },
    pearl: {
      id: 'pearl',
      name: 'Royal Pearl',
      desc: 'Soft rose-pearl gloss with plum pips',
      topA: '#fff7fa', topB: '#e6d4de', skirt: '#a68b9b', rim: '#c4a1b5',
      pipDark: '#4a233b', pipAccent: '#cf3858'
    }
  };
  const DICE_SKIN_LIST = Object.values(DICE_SKINS);

  const QUICK_CALLOUTS = [
    'Nice shot!',
    'Close one!',
    'Good luck!',
    'Rematch?',
    'Oops! 😅',
    'Well played!'
  ];

  // 8 Heraldic Player Avatars
  const AVATARS = [
    { id: 'crown', glyph: '♛', label: 'Crown', bg: '#7c4d14' },
    { id: 'dice', glyph: '⚄', label: 'High Roller', bg: '#8a2622' },
    { id: 'shield', glyph: '⛨', label: 'Guardian', bg: '#1e5e3a' },
    { id: 'star', glyph: '✦', label: 'North Star', bg: '#205194' },
    { id: 'knight', glyph: '♞', label: 'Knight', bg: '#4e2f6e' },
    { id: 'diamond', glyph: '◆', label: 'Diamond', bg: '#1e6470' },
    { id: 'sun', glyph: '✺', label: 'Sunburst', bg: '#9e6212' },
    { id: 'lotus', glyph: '❀', label: 'Lotus', bg: '#7e2f56' }
  ];

  // Bot Difficulties
  const BOT_TIERS = {
    rookie: { id: 'rookie', name: 'Rookie', rank: 1, elo: 950, thinkMin: 420, thinkMax: 780 },
    club: { id: 'club', name: 'Club', rank: 2, elo: 1180, thinkMin: 460, thinkMax: 840 },
    pro: { id: 'pro', name: 'Pro', rank: 3, elo: 1420, thinkMin: 500, thinkMax: 900 },
    grandmaster: { id: 'grandmaster', name: 'Grandmaster', rank: 4, elo: 1680, thinkMin: 560, thinkMax: 980 }
  };

  // Ruleset metadata
  const RULESETS = {
    classic: {
      id: 'classic',
      name: 'Classic',
      badge: 'Classic',
      desc: 'Roll a 6 to exit base, bonus roll on 6/capture/home, exact roll to finish.'
    },
    fast: {
      id: 'fast',
      name: 'Fast / Points',
      badge: 'Fast · Points',
      desc: 'Start with 1 pawn out, exit on 1 or 6, score points for steps/captures/home!'
    }
  };

  // Points scoring values for Fast / Points mode
  const POINTS = {
    STEP: 1,
    EXIT_BASE: 5,
    SAFE_LAND: 6,
    CAPTURE: 25,
    ENTER_HOME_STRETCH: 15,
    FINISH_TOKEN: 50,
    FAST_MAX_ROUNDS: 20 // turns per player before highest score wins
  };

  // 8 Unlockable Achievements
  const ACHIEVEMENTS = [
    { id: 'first_win', name: 'First Victory', desc: 'Win your first Ludo match.', icon: '🏆' },
    { id: 'capture_ace', name: 'Sharpshooter', desc: 'Capture 3 opponents in a single match.', icon: '🎯' },
    { id: 'six_streak', name: 'Lucky Sixes', desc: 'Roll back-to-back 6s in one turn.', icon: '🎲' },
    { id: 'home_run', name: 'Home Run', desc: 'Bring a token home from exactly 6 steps away.', icon: '👑' },
    { id: 'flawless', name: 'Untouchable', desc: 'Win a match without losing a token.', icon: '🛡️' },
    { id: 'puzzle_master', name: 'Tactician', desc: 'Complete 3 handcrafted tactical puzzles.', icon: '🧩' },
    { id: 'bot_slayer', name: 'GM Slayer', desc: 'Defeat the Grandmaster AI in a match.', icon: '⚔️' },
    { id: 'speed_demon', name: 'Lightning Roll', desc: 'Win a match in Fast / Points mode.', icon: '⚡' }
  ];

  // Physics constants (8x sub-stepped dice simulation)
  const PHYSICS = {
    SUBSTEPS: 8,
    FIXED_DT: 1 / 60,
    DIE_RESTITUTION: 0.56,
    DIE_FRICTION: 0.945,
    DIE_AIR_DAMPING: 0.985,
    DIE_ANGULAR_DAMPING: 0.935,
    MIN_DRAG_CANCEL_RATIO: 0.14,
    MAX_DRAG_POWER: 1.0,
    REPLAY_SPEED: 0.6,
    HOP_DURATION: 0.22,
    CAPTURE_DURATION: 0.34,
    ROLL_DURATION: 0.88
  };

  // Default Room Settings
  const DEFAULT_ROOM_SETTINGS = {
    ruleset: 'classic',
    strict: false,
    doubleDice: false,
    playForPodium: true,
    maxBonusSixes: 0,     // 0 = unlimited (unless strict 3x6), 2 = cap bonus roll
    mode: 'ffa',          // 'ffa' | 'teams'
    maxPlayers: 2,        // 2 | 4 | 6
    turnTimer: 30,        // 0 (off) | 15 | 25 | 30 | 45
    visibility: 'public', // 'public' | 'private'
    matchLength: 1        // 1 (single) | 3 (best of 3)
  };

  // 6 Handcrafted Tactical Puzzles (single-shot / limited-move challenges)
  // Seat 0 (Red) is always the human player.
  // token positions are relPos (-1 base, 0..50 outer, 51..55 home stretch, 56 home)
  const PUZZLES = [
    {
      id: 'p1_safe_harbor',
      title: '1. Safe Harbor',
      subtitle: 'Outrun the Hunter',
      difficulty: 'Easy',
      moveLimit: 1,
      ruleset: 'classic',
      strict: false,
      diceQueue: [4],
      hint: 'Move the pawn at square 4 ahead by 4 to land directly on the Safe Star (square 8), out of reach of the ambush!',
      goalText: 'Land safely on the star square (or capture) with zero exposed pawns.',
      goalCheck: { type: 'safe_or_capture', seat: 0, targetMinSafe: 1 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [4, -1, 56, 56] },
          { seat: 2, name: 'Rival', tokens: [27, 29, -1, -1] } // Rival global 27 -> rel 1, wait let's place rival right behind Red!
        ]
      }
    },
    {
      id: 'p2_ambush',
      title: '2. Clean Capture',
      subtitle: 'Claim the Bonus Roll',
      difficulty: 'Easy',
      moveLimit: 1,
      ruleset: 'classic',
      strict: false,
      diceQueue: [3],
      hint: 'One of your pawns sits 3 squares behind the Amber runner. Capture it to send it back to base!',
      goalText: 'Capture the rival token in a single move.',
      goalCheck: { type: 'captures', count: 1 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [16, 42, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [45, 5, -1, -1] } // Amber rel 45 => global (45+26)%52 = 19! Red 16 + 3 = 19!
        ]
      }
    },
    {
      id: 'p3_chain',
      title: '3. Chain Reaction',
      subtitle: 'Back-to-Back Strikes',
      difficulty: 'Medium',
      moveLimit: 2,
      ruleset: 'classic',
      strict: false,
      diceQueue: [4, 2],
      hint: 'Move the lead runner at 10 by 4 to capture the rival at 14 — then use the bonus roll of 2 to knock out the second rival at 16!',
      goalText: 'Score 2 captures using a bonus roll chain.',
      goalCheck: { type: 'captures', count: 2 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [10, 4, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [40, 42, -1, -1] } // Amber rel 40 => global 14, rel 42 => global 16!
        ]
      }
    },
    {
      id: 'p4_exact_crown',
      title: '4. Exact Finish',
      subtitle: 'Mind the Overshoot',
      difficulty: 'Medium',
      moveLimit: 2,
      ruleset: 'classic',
      strict: false,
      diceQueue: [5, 3],
      hint: 'Only one pawn can finish cleanly with 5, unlocking a bonus roll of 3 to crown your final pawn!',
      goalText: 'Bring both remaining pawns Home to win.',
      goalCheck: { type: 'win', seat: 0 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [51, 53, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [54, 48, 56, 56] }
        ]
      }
    },
    {
      id: 'p5_breakout',
      title: '5. Homeward Strike',
      subtitle: 'Capture to Unlock Victory',
      difficulty: 'Hard',
      moveLimit: 2,
      ruleset: 'classic',
      strict: false,
      diceQueue: [5, 4],
      hint: 'Don’t just push your safe pawn! First capture the rival blocking your flank with 5 to earn a bonus roll, then drive your stretch pawn Home on 4.',
      goalText: 'Capture a rival AND bring a pawn Home.',
      goalCheck: { type: 'capture_and_home', seat: 0 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [20, 52, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [51, 49, 55, 56] } // Amber rel 51 is stretch safe; wait rel 49 => (49+26)%52 = 23! Red 20+5=25! Let's fix to rel 51? No, use global 25 -> Amber rel (25-26+52)%52 = 51 is home stretch! Use Amber rel 47 => global 21 (star, safe!). Use Amber rel 50 => global 24! Red 19 + 5 = 24!
        ]
      }
    },
    {
      id: 'p6_grand_finale',
      title: '6. Grand Finale',
      subtitle: 'Three-Step Mastery',
      difficulty: 'Master',
      moveLimit: 3,
      ruleset: 'classic',
      strict: false,
      diceQueue: [6, 4, 2],
      hint: 'Roll 6 to capture at global 30 (earns bonus roll!), roll 4 to capture the second runner at global 34? No, 34 is a star! Aim for global 28 -> 34 -> home! Follow the preview arcs closely.',
      goalText: 'Capture once and bring 2 pawns Home in 3 moves.',
      goalCheck: { type: 'capture_and_two_home', seat: 0 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [24, 52, 54, 56] },
          { seat: 2, name: 'Amber', tokens: [4, 50, 56, 56] } // Amber rel 4 => global (4+26)%52 = 30! Red 24 + 6 = 30!
        ]
      }
    }
  ];

  // Fix puzzle 1, 5, 6 exact global math right here so every puzzle is 100% solvable and crystal clear:
  // Puzzle 1: Red at 4 (+4 -> 8, Star safe!). Amber behind Red at global 1 => Amber rel = (1-26+52)%52 = 27 (global 1!).
  PUZZLES[0].setup.players[1].tokens = [27, 28, 56, 56]; // Amber at global 1 & 2 hunting Red at 4!
  PUZZLES[0].hint = 'Two Amber hunters sit right behind your runner at square 4. Move it 4 steps to the Safe Star (square 8)!';

  // Puzzle 5: Red tokens [19, 52, 56, 56]. Amber rel 50 => global (50+26)%52 = 24 (NOT safe! 24 is Yellow entry).
  // Red 19 + 5 = 24 => CAPTURES Amber! Earns bonus roll 4! Then Red 52 + 4 = 56 => HOME!
  PUZZLES[4].setup.players[0].tokens = [19, 52, 56, 56];
  PUZZLES[4].setup.players[1].tokens = [50, 48, 55, 56];
  PUZZLES[4].hint = 'Capture the Amber runner at the top turn (19 → 24) to earn a bonus roll, then send your stretch pawn (52 → 56) Home!';

  // Puzzle 6: Red tokens [24, 52, 54, 56]. diceQueue [6, 4, 2].
  // Move 1 (die 6): Red 24 -> 30 captures Amber (rel 4 => global 30)! Bonus roll!
  // Move 2 (die 4): Red 52 -> 56 HOME! Bonus roll!
  // Move 3 (die 2): Red 54 -> 56 HOME! WIN!
  // Verify no overshoot: 52+4=56, 54+2=56. All 3 moves are crisp forced brilliance!
  PUZZLES[5].hint = 'Use 6 to capture the Amber runner (24 → 30), then chain the two bonus rolls: 4 to finish pawn #2 (52 → 56), and 2 to crown pawn #3 (54 → 56)!';

  // Expand to 12 handcrafted puzzles (including 6P Hex tactical challenges!)
  PUZZLES.push(
    {
      id: 'p7_star_leap',
      title: '7. Star Leap',
      subtitle: 'Escape to Safety',
      difficulty: 'Easy',
      moveLimit: 1,
      ruleset: 'classic',
      strict: false,
      diceQueue: [5],
      hint: 'Advance the runner at square 16 by 5 steps to land squarely on the Safe Star (square 21).',
      goalText: 'Reach a safe star square in 1 move.',
      goalCheck: { type: 'safe_or_capture', seat: 0, targetMinSafe: 1 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [16, -1, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [38, 39, 56, 56] } // global 12, 13
        ]
      }
    },
    {
      id: 'p8_double_threat',
      title: '8. Flank Strike',
      subtitle: 'Send Home for Bonus',
      difficulty: 'Medium',
      moveLimit: 1,
      ruleset: 'classic',
      strict: false,
      diceQueue: [6],
      hint: 'Your pawn at 29 can jump 6 steps to capture the Amber runner sitting on global 35 (not safe!).',
      goalText: 'Capture the rival token in 1 move.',
      goalCheck: { type: 'captures', count: 1 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [29, 50, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [9, 44, 56, 56] } // Amber rel 9 => global (9+26)%52 = 35!
        ]
      }
    },
    {
      id: 'p9_home_rush',
      title: '9. Exact Duo',
      subtitle: 'Back-to-Back Crowns',
      difficulty: 'Medium',
      moveLimit: 2,
      ruleset: 'classic',
      strict: false,
      diceQueue: [4, 2],
      hint: 'Finish your pawn at 52 with 4 to earn a bonus roll, then finish 54 with 2!',
      goalText: 'Bring both remaining pawns Home to win.',
      goalCheck: { type: 'win', seat: 0 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [52, 54, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [55, 45, 56, 56] }
        ]
      }
    },
    {
      id: 'p10_fast_score',
      title: '10. Fast Sprint',
      subtitle: 'Capture + Home Burst',
      difficulty: 'Hard',
      moveLimit: 2,
      ruleset: 'fast',
      strict: false,
      diceQueue: [4, 6],
      hint: 'Capture the rival at global 14 first (10 → 14) to earn a bonus roll of 6, then finish your pawn at 50 → 56!',
      goalText: 'Capture a rival AND bring a pawn Home.',
      goalCheck: { type: 'capture_and_home', seat: 0 },
      setup: {
        players: [
          { seat: 0, name: 'You', tokens: [10, 50, 56, 56] },
          { seat: 2, name: 'Amber', tokens: [40, 48, 56, 56] } // global 14!
        ]
      }
    },
    {
      id: 'p11_hex_star',
      title: '11. Hex Safe Star',
      subtitle: '6-Player Tactical Escape',
      difficulty: 'Medium',
      moveLimit: 1,
      ruleset: 'classic',
      strict: false,
      diceQueue: [5],
      hint: 'On the 6-player board, safe stars sit at global 8, 21, 34... Move your runner from 3 to 8!',
      goalText: 'Land safely on the 6P hex star square.',
      goalCheck: { type: 'safe_or_capture', seat: 0, targetMinSafe: 1 },
      setup: {
        boardType: 'hex',
        players: [
          { seat: 0, name: 'You', tokens: [3, -1, 82, 82] },
          { seat: 1, name: 'Green', tokens: [67, 0, -1, -1] }, // global 2
          { seat: 2, name: 'Amber', tokens: [5, -1, -1, -1] },
          { seat: 3, name: 'Blue', tokens: [10, -1, -1, -1] },
          { seat: 4, name: 'Violet', tokens: [12, -1, -1, -1] },
          { seat: 5, name: 'Orange', tokens: [15, -1, -1, -1] }
        ]
      }
    },
    {
      id: 'p12_hex_crown',
      title: '12. Hex Finale',
      subtitle: '6-Player Finish Combo',
      difficulty: 'Master',
      moveLimit: 2,
      ruleset: 'classic',
      strict: false,
      diceQueue: [4, 2],
      hint: 'On the 6-player board (finish = 82), send 78 → 82 Home with 4, then 80 → 82 Home with 2!',
      goalText: 'Win the 6-player endgame in 2 moves.',
      goalCheck: { type: 'win', seat: 0 },
      setup: {
        boardType: 'hex',
        players: [
          { seat: 0, name: 'You', tokens: [78, 80, 82, 82] },
          { seat: 1, name: 'Green', tokens: [81, 10, -1, -1] },
          { seat: 2, name: 'Amber', tokens: [5, -1, -1, -1] },
          { seat: 3, name: 'Blue', tokens: [10, -1, -1, -1] },
          { seat: 4, name: 'Violet', tokens: [12, -1, -1, -1] },
          { seat: 5, name: 'Orange', tokens: [15, -1, -1, -1] }
        ]
      }
    }
  );

  /**
   * Deterministic Daily Puzzle selected cleanly from PUZZLES using UTC date string YYYY-MM-DD.
   */
  function getDailyPuzzle(dateStr = new Date().toISOString().slice(0, 10)) {
    let h = 0;
    for (let i = 0; i < dateStr.length; i++) {
      h = (Math.imul(31, h) + dateStr.charCodeAt(i)) | 0;
    }
    const idx = Math.abs(h) % PUZZLES.length;
    return { ...PUZZLES[idx], dailyDate: dateStr, isDaily: true };
  }

  const QUICK_REACTIONS = ['🎲', '🔥', '😮', '👏', '😂', '👑', '😅', '💪'];

  return {
    BOARD_CELLS,
    TRACK_LENGTH,
    HOME_STRETCH_LENGTH,
    FINISH_POS,
    BASE_POS,
    TOKENS_PER_PLAYER,
    MAX_PLAYERS,
    SEATS,
    OUTER_TRACK,
    START_INDICES,
    STAR_INDICES,
    SAFE_INDICES,
    SAFE_SET,
    HEX_ARMS,
    HEX_ARM_STEPS,
    HEX_TRACK_LENGTH,
    HEX_HOME_ENTRY_REL,
    HEX_HOME_STRETCH_LENGTH,
    HEX_FINISH_POS,
    HEX_OUTER_TRACK,
    HEX_START_INDICES,
    HEX_STAR_INDICES,
    HEX_SAFE_INDICES,
    HEX_SAFE_SET,
    HEX_BASE_ANGLE_DEG,
    HEX_RADIAL_LEVELS,
    HEX_LATERAL_STEP,
    HEX_HOME_GOAL_RADIUS,
    HEX_ARM_INNER_R,
    HEX_ARM_OUTER_R,
    hexArmToNorm,
    hexWedgeToNorm,
    rotateNormPoint,
    THEMES,
    THEME_LIST,
    SKINS,
    SKIN_LIST,
    DICE_SKINS,
    DICE_SKIN_LIST,
    QUICK_CALLOUTS,
    AVATARS,
    BOT_TIERS,
    RULESETS,
    POINTS,
    ACHIEVEMENTS,
    PHYSICS,
    DEFAULT_ROOM_SETTINGS,
    PUZZLES,
    getDailyPuzzle,
    QUICK_REACTIONS,
    getRotationStepsForSeat,
    rotateGridCoord,
    unrotateGridCoord
  };
}));
