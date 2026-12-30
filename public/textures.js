(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../shared/constants'));
  } else {
    root.LudoTextures = factory(root.LudoConstants);
  }
}(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  const boardCache = new Map();

  function roundedRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawStar(ctx, cx, cy, outerR, innerR, points = 5) {
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = (i * Math.PI) / points - Math.PI / 2;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawOutlinedStar(ctx, cx, cy, outerR, innerR, strokeColor = '#4c4843') {
    ctx.save();
    drawStar(ctx, cx, cy, outerR, innerR, 5);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(1.2, outerR * 0.13);
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  function drawEntryArrow(ctx, cx, cy, size, angleRad, color) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angleRad);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.6, size * 0.13);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-size * 0.36, 0);
    ctx.lineTo(size * 0.34, 0);
    ctx.moveTo(size * 0.08, -size * 0.26);
    ctx.lineTo(size * 0.36, 0);
    ctx.lineTo(size * 0.08, size * 0.26);
    ctx.stroke();
    ctx.restore();
  }

  function getThemePalette(themeId) {
    const theme = C.THEMES[themeId] || C.THEMES.heirloom;
    if (theme.id === 'emerald') {
      return {
        theme,
        trackBg: '#164d38',
        gridLine: 'rgba(232, 214, 168, 0.38)',
        coloredGridLine: 'rgba(10, 32, 22, 0.34)',
        yardInner: '#0f3627',
        starStroke: '#e8c76f',
        outerBorder: '#0b1e16',
        centerWell: '#0a1a13',
        dockRing: 'rgba(232, 214, 168, 0.38)'
      };
    }
    if (theme.id === 'marble') {
      return {
        theme,
        trackBg: '#f4f7fb',
        gridLine: '#b4bfcc',
        coloredGridLine: 'rgba(0, 0, 0, 0.22)',
        yardInner: '#ffffff',
        starStroke: '#4c596b',
        outerBorder: '#232b36',
        centerWell: '#181f28',
        dockRing: 'rgba(30, 40, 52, 0.26)'
      };
    }
    if (theme.id === 'midnight') {
      return {
        theme,
        trackBg: '#181f2d',
        gridLine: 'rgba(142, 168, 216, 0.32)',
        coloredGridLine: 'rgba(8, 12, 20, 0.42)',
        yardInner: '#111622',
        starStroke: '#d4e2fc',
        outerBorder: '#070a10',
        centerWell: '#090d14',
        dockRing: 'rgba(200, 216, 248, 0.32)'
      };
    }
    if (theme.id === 'parchment') {
      return {
        theme,
        trackBg: '#f2e4c7',
        gridLine: '#b59c78',
        coloredGridLine: 'rgba(42, 24, 10, 0.24)',
        yardInner: '#faf2e1',
        starStroke: '#805522',
        outerBorder: '#2c1e14',
        centerWell: '#20150e',
        dockRing: 'rgba(62, 40, 20, 0.32)'
      };
    }
    if (theme.id === 'sandstone') {
      return {
        theme,
        trackBg: '#f7eee6',
        gridLine: '#c4aa96',
        coloredGridLine: 'rgba(54, 28, 20, 0.22)',
        yardInner: '#fffaf5',
        starStroke: '#a65d40',
        outerBorder: '#321e18',
        centerWell: '#261713',
        dockRing: 'rgba(92, 54, 42, 0.28)'
      };
    }
    return {
      theme,
      trackBg: '#ffffff',
      gridLine: '#9e978d',
      coloredGridLine: 'rgba(0, 0, 0, 0.22)',
      yardInner: '#ffffff',
      starStroke: '#45413c',
      outerBorder: '#221c18',
      centerWell: '#171a20',
      dockRing: 'rgba(24, 20, 16, 0.28)'
    };
  }

  function buildHexDodecagonVerts(cx, cy, R) {
    const rOut = C.HEX_ARM_OUTER_R;
    const halfArmW = C.HEX_LATERAL_STEP * 1.5;
    const verts = [];
    for (let a = 0; a < 6; a++) {
      const [ax0, ay0] = C.hexArmToNorm(a, rOut, -halfArmW);
      const [ax1, ay1] = C.hexArmToNorm(a, rOut, halfArmW);
      verts.push([cx + ax0 * R, cy + ay0 * R]);
      verts.push([cx + ax1 * R, cy + ay1 * R]);
    }
    return verts;
  }

  function tracePoly(ctx, pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  }

  /**
   * 4-Player Classic Square Ludo Board.
   * Exact clean 3×6 rectangular arms, solid colored yards with white inner squares,
   * crisp gridlines on ALL cells (including colored cells!), outlined stars,
   * thin entry arrows, 4-triangle center Home with dark circular die well.
   */
  function getBoardTexture(themeId = 'heirloom', cssSize = 540, dpr = 2) {
    const clampedDpr = Math.min(2.5, Math.max(1.5, dpr || 1.5));
    const bucketSize = Math.max(280, Math.round(cssSize / 32) * 32);
    const pxSize = Math.round(bucketSize * clampedDpr);
    const key = `sq_u16_${themeId}_${pxSize}`;
    if (boardCache.has(key)) return boardCache.get(key);

    const pal = getThemePalette(themeId);
    const canvas = document.createElement('canvas');
    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext('2d');

    // Slim outer margin so 4P player nameplates fit cleanly while maximizing mobile board size!
    const padX = Math.round(pxSize * 0.008);
    const padY = Math.round(pxSize * 0.046);
    const boardSize = Math.min(pxSize - padX * 2, pxSize - padY * 2);
    const ox0 = Math.round((pxSize - boardSize) / 2);
    const oy0 = Math.round((pxSize - boardSize) / 2);
    const borderW = Math.max(3, Math.round(boardSize * 0.008));
    const innerSize = boardSize - borderW * 2;
    const cell = innerSize / C.BOARD_CELLS;
    const ox = ox0 + borderW;
    const oy = oy0 + borderW;
    const cellXY = (r, c) => [ox + c * cell, oy + r * cell];

    // Slim uniform outer border
    roundedRectPath(ctx, ox0, oy0, boardSize, boardSize, borderW * 2);
    ctx.fillStyle = pal.outerBorder;
    ctx.fill();

    ctx.save();
    roundedRectPath(ctx, ox, oy, innerSize, innerSize, borderW * 1.2);
    ctx.clip();

    ctx.fillStyle = pal.trackBg;
    ctx.fillRect(ox, oy, innerSize, innerSize);

    // 1. Uniform outer track squares with crisp hairline gridlines
    const lw = Math.max(1, boardSize * 0.0020);
    for (let i = 0; i < C.OUTER_TRACK.length; i++) {
      const [r, c] = C.OUTER_TRACK[i];
      const [x, y] = cellXY(r, c);
      ctx.fillStyle = pal.trackBg;
      ctx.fillRect(x, y, cell, cell);
      ctx.strokeStyle = pal.gridLine;
      ctx.lineWidth = lw;
      ctx.strokeRect(x, y, cell, cell);
    }

    // 2. Solid colored Start squares & 5-cell Home Stretch columns WITH crisp visible gridlines!
    for (let s = 0; s < 4; s++) {
      const seat = C.SEATS[s];
      const [sr, sc] = C.OUTER_TRACK[seat.startOffset];
      const [sx, sy] = cellXY(sr, sc);
      ctx.fillStyle = seat.primary;
      ctx.fillRect(sx, sy, cell, cell);
      ctx.strokeStyle = pal.coloredGridLine;
      ctx.lineWidth = lw;
      ctx.strokeRect(sx, sy, cell, cell);

      for (const [hr, hc] of seat.homeStretch) {
        const [hx, hy] = cellXY(hr, hc);
        ctx.fillStyle = seat.primary;
        ctx.fillRect(hx, hy, cell, cell);
        ctx.strokeStyle = pal.coloredGridLine;
        ctx.lineWidth = lw;
        ctx.strokeRect(hx, hy, cell, cell);
      }

      const [er, ec] = seat.entryArrow;
      const [ex, ey] = cellXY(er, ec);
      const firstH = seat.homeStretch[0];
      const eAngle = Math.atan2(firstH[0] - er, firstH[1] - ec);
      drawEntryArrow(ctx, ex + cell / 2, ey + cell / 2, cell * 0.56, eAngle, seat.primary);
    }

    // 3. Outlined 5-point Safe Stars
    for (const idx of C.STAR_INDICES) {
      const [r, c] = C.OUTER_TRACK[idx];
      const [x, y] = cellXY(r, c);
      drawOutlinedStar(ctx, x + cell / 2, y + cell / 2, cell * 0.33, cell * 0.145, pal.starStroke);
    }

    // 4. Flat solid colored Home Yards + clean white inner squares + 4 circular docks
    const yardOrigins = [
      { seat: C.SEATS[0], r: 9, c: 0 },
      { seat: C.SEATS[1], r: 0, c: 0 },
      { seat: C.SEATS[2], r: 0, c: 9 },
      { seat: C.SEATS[3], r: 9, c: 9 }
    ];
    for (const yo of yardOrigins) {
      const [yx, yy] = cellXY(yo.r, yo.c);
      const ySize = cell * 6;
      ctx.fillStyle = yo.seat.primary;
      ctx.fillRect(yx, yy, ySize, ySize);

      const pad = cell * 0.92;
      const sq = ySize - pad * 2;
      ctx.fillStyle = pal.yardInner;
      ctx.fillRect(yx + pad, yy + pad, sq, sq);
      ctx.strokeStyle = 'rgba(0,0,0,0.16)';
      ctx.lineWidth = lw;
      ctx.strokeRect(yx + pad, yy + pad, sq, sq);

      for (const [br, bc] of yo.seat.baseCoords) {
        const bx = ox + (bc + 0.5) * cell;
        const by = oy + (br + 0.5) * cell;
        const rad = cell * 0.62;
        ctx.beginPath();
        ctx.arc(bx, by, rad, 0, Math.PI * 2);
        ctx.fillStyle = yo.seat.primary;
        ctx.fill();
        ctx.strokeStyle = pal.dockRing;
        ctx.lineWidth = Math.max(1.2, cell * 0.04);
        ctx.stroke();
      }
    }

    // 5. Clean solid 4-triangle center Home + minimal dark circular die well
    const [cx0, cy0] = cellXY(6, 6);
    const cSize = cell * 3;
    const midX = cx0 + cSize / 2;
    const midY = cy0 + cSize / 2;
    const triangles = [
      { seat: C.SEATS[0], pts: [[cx0, cy0 + cSize], [cx0 + cSize, cy0 + cSize], [midX, midY]] },
      { seat: C.SEATS[1], pts: [[cx0, cy0], [cx0, cy0 + cSize], [midX, midY]] },
      { seat: C.SEATS[2], pts: [[cx0, cy0], [cx0 + cSize, cy0], [midX, midY]] },
      { seat: C.SEATS[3], pts: [[cx0 + cSize, cy0], [cx0 + cSize, cy0 + cSize], [midX, midY]] }
    ];
    for (const tri of triangles) {
      tracePoly(ctx, tri.pts);
      ctx.fillStyle = tri.seat.primary;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.lineWidth = lw;
      ctx.stroke();
    }

    const wellR = cell * 0.80;
    ctx.beginPath();
    ctx.arc(midX, midY, wellR, 0, Math.PI * 2);
    ctx.fillStyle = pal.centerWell;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = Math.max(1.2, boardSize * 0.0028);
    ctx.stroke();

    ctx.restore();

    const result = { canvas, pxSize, frame: ox - ox0, innerSize, cell, ox, oy, ox0, oy0, boardSize };
    if (boardCache.size > 8) boardCache.delete(boardCache.keys().next().value);
    boardCache.set(key, result);
    return result;
  }

  /**
   * 6-Player 12-Sided Dodecagonal Ludo Board.
   * Uses the EXACT SAME straight parallel 3×6 row-and-column arm grid pattern as the 4P board!
   * (Every tile inside arm `a` is drawn strictly in arm `a`'s straight local coordinate frame —
   * zero Math.atan2 radial twisting, zero jagged stair-steps, zero gaps!)
   */
  function getHexBoardTexture(themeId = 'heirloom', cssSize = 540, dpr = 2) {
    const clampedDpr = Math.min(2.5, Math.max(1.5, dpr || 1.5));
    const bucketSize = Math.max(280, Math.round(cssSize / 32) * 32);
    const pxSize = Math.round(bucketSize * clampedDpr);
    const key = `hex_u16_${themeId}_${pxSize}`;
    if (boardCache.has(key)) return boardCache.get(key);

    const pal = getThemePalette(themeId);
    const canvas = document.createElement('canvas');
    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext('2d');

    const cx = pxSize / 2;
    const cy = pxSize / 2;
    const R = pxSize * 0.486;
    const toPx = (nx, ny) => [cx + nx * R, cy + ny * R];
    const rIn = C.HEX_ARM_INNER_R;
    const rOut = C.HEX_ARM_OUTER_R;
    const w = C.HEX_LATERAL_STEP;
    const halfArmW = w * 1.5;
    const rowStep = (rOut - rIn) / 6; // 0.093 exact uniform row height!
    const lw = Math.max(1, pxSize * 0.0020);

    // 1. Draw 6 clean protruding outer colored nameplate tabs (same clean style as 4P tabs!)
    for (let i = 0; i < 6; i++) {
      const seat = C.SEATS[i];
      const p0 = C.hexArmToNorm(i, rOut, halfArmW);
      const p1 = C.hexArmToNorm((i + 1) % 6, rOut, -halfArmW);
      const mx = (p0[0] + p1[0]) / 2;
      const my = (p0[1] + p1[1]) / 2;
      const [pmx, pmy] = toPx(mx, my);
      const edgeLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * R;
      const angMid = ((C.HEX_BASE_ANGLE_DEG + i * 60 + 30) * Math.PI) / 180;
      const tabW = edgeLen * 0.90;
      const tabH = R * 0.094;

      ctx.save();
      ctx.translate(pmx, pmy);
      ctx.rotate(angMid - Math.PI / 2);
      roundedRectPath(ctx, -tabW / 2, -tabH * 0.15, tabW, tabH * 1.05, tabH * 0.30);
      ctx.fillStyle = seat.primary;
      ctx.fill();
      ctx.strokeStyle = pal.outerBorder;
      ctx.lineWidth = Math.max(1.8, pxSize * 0.0038);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Main 12-sided dodecagonal body
    const dodecVerts = buildHexDodecagonVerts(cx, cy, R);
    tracePoly(ctx, dodecVerts);
    ctx.fillStyle = pal.trackBg;
    ctx.fill();

    ctx.save();
    tracePoly(ctx, dodecVerts);
    ctx.clip();

    // 3. Draw 6 flat solid colored triangular Home Yards + crisp white inner triangles + 4 circular docks
    const hexVertR = rIn / Math.cos(Math.PI / 6);
    for (let i = 0; i < 6; i++) {
      const seat = C.SEATS[i];
      const angMid = ((C.HEX_BASE_ANGLE_DEG + i * 60 + 30) * Math.PI) / 180;
      const pApex = toPx(Math.cos(angMid) * hexVertR, Math.sin(angMid) * hexVertR);
      const pA_in = toPx(...C.hexArmToNorm(i, rIn, halfArmW));
      const pA_out = toPx(...C.hexArmToNorm(i, rOut, halfArmW));
      const pB_out = toPx(...C.hexArmToNorm((i + 1) % 6, rOut, -halfArmW));
      const pB_in = toPx(...C.hexArmToNorm((i + 1) % 6, rIn, -halfArmW));

      tracePoly(ctx, [pApex, pA_in, pA_out, pB_out, pB_in]);
      ctx.fillStyle = seat.primary;
      ctx.fill();

      // Clean white inner triangle
      const triApex = toPx(...C.hexWedgeToNorm(i, 0.465, 0));
      const triL = toPx(...C.hexWedgeToNorm(i, 0.818, -0.240));
      const triR = toPx(...C.hexWedgeToNorm(i, 0.818, 0.240));
      tracePoly(ctx, [triApex, triL, triR]);
      ctx.fillStyle = pal.yardInner;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.16)';
      ctx.lineWidth = lw;
      ctx.stroke();

      // 4 flat colored circular base docks in 1-1-2 formation
      for (const [nx, ny] of seat.hexBaseCoords) {
        const [bx, by] = toPx(nx, ny);
        const rad = R * 0.056;
        ctx.beginPath();
        ctx.arc(bx, by, rad, 0, Math.PI * 2);
        ctx.fillStyle = seat.primary;
        ctx.fill();
        ctx.strokeStyle = pal.dockRing;
        ctx.lineWidth = Math.max(1.2, pxSize * 0.0022);
        ctx.stroke();
      }
    }

    // 4. DRAW ALL 6 STRAIGHT PARALLEL 3×6 ARMS (EXACT SAME ROW/COL PATTERN AS 4P BOARD!)
    // Local arm coords: +x = radially outward (rIn -> rOut), +y = clockwise rail (+w), -y = ccw rail (-w)
    const cellW = w * R;
    const cellH = rowStep * R;
    for (let a = 0; a < 6; a++) {
      const seat = C.SEATS[a];
      const armAng = ((C.HEX_BASE_ANGLE_DEG + a * 60) * Math.PI) / 180;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(armAng);

      // Draw crisp straight 6 rows × 3 columns grid
      for (let row = 0; row < 6; row++) {
        const x0 = (rIn + row * rowStep) * R;
        for (let col = 0; col < 3; col++) {
          // col 0 = ccw rail (-w), col 1 = center home stretch (0), col 2 = cw rail (+w)
          const y0 = (-halfArmW + col * w) * R;
          const isHomeStretch = col === 1 && row < 5;   // rows 0..4 (5 colored squares!)
          const isStartCell = col === 2 && row === 4;   // 2nd from outer tip on cw rail!
          const isStarCell = col === 0 && row === 3;    // 3rd from outer tip on ccw rail!
          const isEntryCell = col === 1 && row === 5;   // outer tip center!

          if (isHomeStretch || isStartCell) {
            ctx.fillStyle = seat.primary;
            ctx.fillRect(x0, y0, cellH, cellW);
            ctx.strokeStyle = pal.coloredGridLine;
            ctx.lineWidth = lw;
            ctx.strokeRect(x0, y0, cellH, cellW);
          } else {
            ctx.fillStyle = pal.trackBg;
            ctx.fillRect(x0, y0, cellH, cellW);
            ctx.strokeStyle = pal.gridLine;
            ctx.lineWidth = lw;
            ctx.strokeRect(x0, y0, cellH, cellW);
          }

          if (isStarCell) {
            drawOutlinedStar(ctx, x0 + cellH / 2, y0 + cellW / 2, cellW * 0.33, cellW * 0.145, pal.starStroke);
          }
          if (isEntryCell) {
            drawEntryArrow(ctx, x0 + cellH / 2, y0 + cellW / 2, cellW * 0.56, Math.PI, seat.primary);
          }
        }
      }

      // Crisp clean outer arm border rails separating arm cleanly from colored yards
      ctx.strokeStyle = pal.gridLine;
      ctx.lineWidth = lw;
      ctx.strokeRect(rIn * R, -halfArmW * R, (rOut - rIn) * R, halfArmW * 2 * R);
      ctx.restore();
    }

    // 5. Clean solid 6-triangle center Home + matching minimal dark circular die well
    const hexVertRPx = hexVertR * R;
    for (let a = 0; a < 6; a++) {
      const seat = C.SEATS[a];
      const angMid = ((C.HEX_BASE_ANGLE_DEG + a * 60) * Math.PI) / 180;
      const a0 = angMid - Math.PI / 6;
      const a1 = angMid + Math.PI / 6;
      tracePoly(ctx, [
        [cx, cy],
        [cx + Math.cos(a0) * hexVertRPx, cy + Math.sin(a0) * hexVertRPx],
        [cx + Math.cos(a1) * hexVertRPx, cy + Math.sin(a1) * hexVertRPx]
      ]);
      ctx.fillStyle = seat.primary;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.20)';
      ctx.lineWidth = lw;
      ctx.stroke();
    }

    const wellR = R * 0.175;
    ctx.beginPath();
    ctx.arc(cx, cy, wellR, 0, Math.PI * 2);
    ctx.fillStyle = pal.centerWell;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = Math.max(1.2, pxSize * 0.0028);
    ctx.stroke();

    ctx.restore();

    // Slim uniform outer dodecagon border matching 4P board
    tracePoly(ctx, dodecVerts);
    ctx.strokeStyle = pal.outerBorder;
    ctx.lineWidth = Math.max(2.4, pxSize * 0.0052);
    ctx.lineJoin = 'round';
    ctx.stroke();

    const result = { canvas, pxSize, R };
    if (boardCache.size > 10) boardCache.delete(boardCache.keys().next().value);
    boardCache.set(key, result);
    return result;
  }

  /**
   * Restored 2.5D Sculpted Turned Pawn Renderer (all 5 custom skins).
   */
  function drawToken(ctx, cx, cy, radius, seatMeta, skinId = 'classic', opts = {}) {
    const skin = C.SKINS[skinId] || C.SKINS.classic;
    const scaleX = opts.scaleX || 1;
    const scaleY = opts.scaleY || 1;
    const lift = opts.lift || 0;
    const highlight = Boolean(opts.legal);
    const hovered = Boolean(opts.hovered);

    ctx.save();

    const shOffX = radius * 0.20 + lift * 0.42;
    const shOffY = radius * 0.34 + lift * 0.62;
    ctx.beginPath();
    ctx.ellipse(cx + shOffX, cy + shOffY, radius * (1.02 + lift * 0.008), radius * (0.76 + lift * 0.006), 0.15, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(10, 6, 2, ${Math.max(0.12, 0.30 - lift * 0.006)})`;
    ctx.fill();
    if (lift < 3) {
      ctx.beginPath();
      ctx.ellipse(cx + radius * 0.06, cy + radius * 0.14, radius * 0.96, radius * 0.80, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(8, 4, 2, 0.36)';
      ctx.fill();
    }

    ctx.translate(cx, cy - lift);
    ctx.scale(scaleX, scaleY);

    if (highlight) {
      const pulse = opts.pulse !== undefined ? opts.pulse : 0.6;
      ctx.beginPath();
      ctx.arc(0, 0, radius * (1.26 + pulse * 0.18), 0, Math.PI * 2);
      ctx.strokeStyle = hovered ? '#fff8b5' : `rgba(255, 224, 96, ${0.60 + pulse * 0.38})`;
      ctx.lineWidth = Math.max(2, radius * 0.18);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.12, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 232, 128, ${hovered ? 0.36 : 0.15 + pulse * 0.12})`;
      ctx.fill();
    }

    const skirtDrop = radius * 0.18;
    const skirtGrad = ctx.createLinearGradient(-radius, 0, radius, 0);
    if (skin.style === 'gold') {
      skirtGrad.addColorStop(0, '#8a5b0c'); skirtGrad.addColorStop(0.32, '#f9dc84'); skirtGrad.addColorStop(0.7, '#b57a14'); skirtGrad.addColorStop(1, '#4a2e04');
    } else if (skin.style === 'ivory') {
      skirtGrad.addColorStop(0, '#8c7448'); skirtGrad.addColorStop(0.3, '#f7ecd1'); skirtGrad.addColorStop(0.75, '#bfa573'); skirtGrad.addColorStop(1, '#594726');
    } else if (skin.style === 'glass') {
      skirtGrad.addColorStop(0, '#0a0e14'); skirtGrad.addColorStop(0.35, '#4c5e74'); skirtGrad.addColorStop(0.75, '#19212b'); skirtGrad.addColorStop(1, '#05070a');
    } else if (skin.style === 'marble') {
      skirtGrad.addColorStop(0, '#626d7a'); skirtGrad.addColorStop(0.3, '#ffffff'); skirtGrad.addColorStop(0.75, '#b6c0cc'); skirtGrad.addColorStop(1, '#48525e');
    } else {
      skirtGrad.addColorStop(0, '#3a2410'); skirtGrad.addColorStop(0.3, '#c99f62'); skirtGrad.addColorStop(0.72, '#6f4820'); skirtGrad.addColorStop(1, '#261406');
    }
    ctx.beginPath();
    ctx.arc(0, skirtDrop, radius, 0, Math.PI * 2);
    ctx.fillStyle = skirtGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    const rimGrad = ctx.createLinearGradient(-radius, -radius, radius, radius);
    if (skin.style === 'gold') {
      rimGrad.addColorStop(0, '#fff7cc'); rimGrad.addColorStop(0.5, '#d89f2a'); rimGrad.addColorStop(1, '#684406');
    } else if (skin.style === 'ivory') {
      rimGrad.addColorStop(0, '#ffffff'); rimGrad.addColorStop(0.55, '#eadbc0'); rimGrad.addColorStop(1, '#987c45');
    } else if (skin.style === 'glass') {
      rimGrad.addColorStop(0, '#859ab0'); rimGrad.addColorStop(0.5, '#202833'); rimGrad.addColorStop(1, '#080b10');
    } else if (skin.style === 'marble') {
      rimGrad.addColorStop(0, '#ffffff'); rimGrad.addColorStop(0.55, '#dce2ea'); rimGrad.addColorStop(1, '#717d8c');
    } else {
      rimGrad.addColorStop(0, '#fae8c8'); rimGrad.addColorStop(0.52, '#be965a'); rimGrad.addColorStop(1, '#4b3114');
    }
    ctx.fillStyle = rimGrad;
    ctx.fill();

    const bodyR = radius * 0.80;
    ctx.beginPath();
    ctx.arc(0, radius * 0.02, bodyR * 1.05, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, -radius * 0.02, bodyR, 0, Math.PI * 2);
    const bg = ctx.createRadialGradient(-bodyR * 0.36, -bodyR * 0.42, bodyR * 0.06, 0, 0, bodyR * 1.12);
    if (skin.style === 'glass') {
      bg.addColorStop(0, '#ffffff'); bg.addColorStop(0.22, seatMeta.accent); bg.addColorStop(0.55, seatMeta.primary); bg.addColorStop(0.88, '#101622'); bg.addColorStop(1, seatMeta.light);
    } else {
      bg.addColorStop(0, '#fff9f0'); bg.addColorStop(0.18, seatMeta.light); bg.addColorStop(0.66, seatMeta.primary); bg.addColorStop(1, seatMeta.dark);
    }
    ctx.fillStyle = bg;
    ctx.fill();

    if (skin.style === 'marble') {
      ctx.save();
      ctx.beginPath(); ctx.arc(0, -radius * 0.02, bodyR, 0, Math.PI * 2); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.48)';
      ctx.lineWidth = Math.max(1, radius * 0.065);
      ctx.beginPath();
      ctx.moveTo(-bodyR, -bodyR * 0.25);
      ctx.bezierCurveTo(-bodyR * 0.2, bodyR * 0.45, bodyR * 0.25, -bodyR * 0.6, bodyR, -bodyR * 0.15);
      ctx.stroke();
      ctx.restore();
    } else if (skin.style === 'wood' || skin.style === 'ivory') {
      ctx.beginPath();
      ctx.arc(0, -radius * 0.02, bodyR * 0.66, 0, Math.PI * 2);
      ctx.strokeStyle = skin.style === 'ivory' ? 'rgba(246, 223, 152, 0.85)' : 'rgba(255, 255, 255, 0.34)';
      ctx.lineWidth = Math.max(1, radius * 0.075);
      ctx.stroke();
    }

    const finialR = bodyR * 0.40;
    ctx.beginPath();
    ctx.arc(radius * 0.05, radius * 0.08, finialR * 1.05, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, -radius * 0.09, finialR, 0, Math.PI * 2);
    const fg = ctx.createRadialGradient(-finialR * 0.38, -radius * 0.09 - finialR * 0.42, finialR * 0.08, 0, -radius * 0.09, finialR);
    if (skin.style === 'gold') {
      fg.addColorStop(0, '#ffffea'); fg.addColorStop(0.5, '#f6c84c'); fg.addColorStop(1, '#855606');
    } else if (skin.style === 'ivory') {
      fg.addColorStop(0, '#ffffff'); fg.addColorStop(0.65, '#f0e2c6'); fg.addColorStop(1, '#bfa476');
    } else if (skin.style === 'glass') {
      fg.addColorStop(0, '#ffffff'); fg.addColorStop(0.45, seatMeta.accent); fg.addColorStop(1, seatMeta.primary);
    } else {
      fg.addColorStop(0, '#ffffff'); fg.addColorStop(0.35, seatMeta.light); fg.addColorStop(0.8, seatMeta.primary); fg.addColorStop(1, seatMeta.dark);
    }
    ctx.fillStyle = fg;
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(-radius * 0.28, -radius * 0.34, radius * 0.28, radius * 0.14, -Math.PI * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 255, 255, ${skin.highlight * 0.62})`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(-radius * 0.12, -radius * 0.22, radius * 0.09, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, -radius * 0.02, bodyR * 0.96, 0.25, Math.PI * 0.72);
    ctx.strokeStyle = 'rgba(255, 240, 200, 0.28)';
    ctx.lineWidth = Math.max(0.8, radius * 0.055);
    ctx.stroke();

    // Optional color-blind friendly shape symbol cleanly stamped on pawn crown
    if (opts.colorBlind && seatMeta.cbSymbol) {
      ctx.font = `900 ${Math.round(radius * 0.64)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(1.5, radius * 0.14);
      ctx.strokeStyle = 'rgba(10, 10, 12, 0.85)';
      ctx.strokeText(seatMeta.cbSymbol, 0, -radius * 0.06);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(seatMeta.cbSymbol, 0, -radius * 0.06);
    }

    if (opts.stackCount && opts.stackCount > 1) {
      ctx.beginPath();
      ctx.arc(radius * 0.66, -radius * 0.64, radius * 0.44, 0, Math.PI * 2);
      ctx.fillStyle = '#1b1410';
      ctx.fill();
      ctx.strokeStyle = '#f6df98';
      ctx.lineWidth = Math.max(1.2, radius * 0.08);
      ctx.stroke();
      ctx.fillStyle = '#fff9e6';
      ctx.font = `800 ${Math.round(radius * 0.56)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(opts.stackCount), radius * 0.66, -radius * 0.62);
    }

    ctx.restore();
  }

  return {
    getBoardTexture,
    getHexBoardTexture,
    drawToken,
    drawStar,
    drawOutlinedStar,
    roundedRectPath
  };
}));
