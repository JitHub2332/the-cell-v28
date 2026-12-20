// THE CELL — Task 3: VR hand models & persistent trauma rendering.
//
// * 26-bone OpenXR humanoid hand hierarchy (wrist, palm, thumb x4, index/middle/ring/little x5),
//   every bone with +Z distal along the bone and +Y dorsal.
// * One skinned mesh per hand (<= 3,500 tris, 1 draw call, 1 material) with ONE 1024x1024 atlas
//   that packs albedo / normal / roughness (3 quadrants, sampled through repeat/offset).
//   Realistic topology: knuckle creases, tendon relief, finger nails, dark tactical wrist cuff
//   with a closed rounded end (no stump).
// * Per-hand persistent trauma mask: 512x512 RGBA8 canvas texture
//     R = micro-abrasions / erythema, G = subcutaneous bruising (colour ages with the bio clock),
//     B = vertex swelling (inflates the hand along the normal in the vertex shader),
//     A = accumulated surface blood (dark red, wet roughness).
//   Driven by 120 Hz fixed-step point-of-impact telemetry (HandTrauma) and cleared by
//   ResetMatchAndScene() (window.__game.reset()).
import * as THREE from 'three';

export const HAND_ATLAS_SIZE = 1024;
export const HAND_MASK_SIZE = 512;
export const HAND_TRI_BUDGET = 3500;
export const HAND_TELEMETRY_HZ = 120;
export const HAND_SWELL_MAX = 0.006; // metres at mask B = 1

export const HAND_JOINTS = [
  'wrist', 'palm',
  'thumb_metacarpal', 'thumb_proximal', 'thumb_distal', 'thumb_tip',
  'index_metacarpal', 'index_proximal', 'index_intermediate', 'index_distal', 'index_tip',
  'middle_metacarpal', 'middle_proximal', 'middle_intermediate', 'middle_distal', 'middle_tip',
  'ring_metacarpal', 'ring_proximal', 'ring_intermediate', 'ring_distal', 'ring_tip',
  'little_metacarpal', 'little_proximal', 'little_intermediate', 'little_distal', 'little_tip'
];

// Finger layout in hand-local OpenXR frame (right hand, metres): +Z distal, +Y dorsal, thumb at +X.
const FINGERS = [
  { id: 'index', x: 0.0300, mcpZ: 0.086, y: 0.004, len: [0.040, 0.025, 0.021], r: 0.0100, strip: 0 },
  { id: 'middle', x: 0.0100, mcpZ: 0.089, y: 0.005, len: [0.044, 0.028, 0.022], r: 0.0104, strip: 1 },
  { id: 'ring', x: -0.0100, mcpZ: 0.085, y: 0.004, len: [0.041, 0.026, 0.021], r: 0.0097, strip: 2 },
  { id: 'little', x: -0.0290, mcpZ: 0.077, y: 0.002, len: [0.032, 0.020, 0.018], r: 0.0085, strip: 3 }
];
const THUMB = {
  id: 'thumb', base: [0.032, -0.004, 0.018],
  dirs: [[0.70, -0.20, 0.69], [0.54, -0.10, 0.84], [0.36, -0.02, 0.93]],
  len: [0.040, 0.032, 0.026], r: 0.0112, strip: 4
};
// UV layout inside the atlas quadrant (u,v in 0..1): fingers are 5 strips, thumb = strip 4.
export const HAND_UV = {
  palm: { u0: 0.05, u1: 0.45, v0: 0.05, v1: 0.47 },
  cuff: { u0: 0.05, u1: 0.45, v0: 0.56, v1: 0.97 },
  stripW: 0.086, stripU0: 0.565, stripStep: 0.09, v0: 0.06, v1: 0.94
};
const fingerUc = (strip) => HAND_UV.stripU0 + strip * HAND_UV.stripStep;

const POSES = {
  relaxed: { fingers: [0.14, 0.22, 0.12], index: null, thumb: [0.10, 0.16, 0.12], opp: 0.10 },
  grip:    { fingers: [1.02, 1.28, 0.82], index: [0.86, 1.10, 0.70], thumb: [0.30, 0.42, 0.55], opp: 0.42 },
  knife:   { fingers: [1.05, 1.32, 0.88], index: [0.62, 1.12, 0.62], thumb: [0.36, 0.50, 0.62], opp: 0.46 },
  fist:    { fingers: [1.42, 1.62, 1.05], index: [1.40, 1.65, 1.05], thumb: [0.50, 0.72, 0.80], opp: 0.55 }
};

// ------------------------------------------------------------------ atlas (one 1024 canvas)
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function buildAtlas() {
  const Q = 512;
  const alb = document.createElement('canvas'); alb.width = alb.height = Q;
  const hgt = document.createElement('canvas'); hgt.width = hgt.height = Q;
  const rgh = document.createElement('canvas'); rgh.width = rgh.height = Q;
  const a = alb.getContext('2d'), h = hgt.getContext('2d'), r = rgh.getContext('2d');
  const rand = rng(0xce11);
  // within-quadrant pixel coordinates: x = u*Q, y = (1-v)*Q
  const R = (reg) => ({ x0: reg.u0 * Q, x1: reg.u1 * Q, y0: (1 - reg.v1) * Q, y1: (1 - reg.v0) * Q });
  const px = (u) => u * Q, py = (v) => (1 - v) * Q;

  // base skin / height / roughness
  a.fillStyle = '#c38f72'; a.fillRect(0, 0, Q, Q);
  h.fillStyle = '#808080'; h.fillRect(0, 0, Q, Q);
  r.fillStyle = '#8c8c8c'; r.fillRect(0, 0, Q, Q);
  // skin mottling
  for (let i = 0; i < 2600; i++) {
    const x = rand() * Q, y = rand() * Q, rad = 0.5 + rand() * 1.6;
    a.fillStyle = rand() < 0.5 ? 'rgba(150,92,70,0.10)' : 'rgba(226,176,146,0.10)';
    a.beginPath(); a.arc(x, y, rad, 0, 6.283); a.fill();
  }

  // ---- palm island (palm region: creases, tendons, thenar shading, veins)
  const pr = R(HAND_UV.palm);
  a.save(); a.beginPath(); a.rect(pr.x0, pr.y0, pr.x1 - pr.x0, pr.y1 - pr.y0); a.clip();
  a.fillStyle = 'rgba(214,155,128,0.55)'; a.fillRect(pr.x0, pr.y0, pr.x1 - pr.x0, pr.y1 - pr.y0);
  const cx = (pr.x0 + pr.x1) / 2, cy = (pr.y0 + pr.y1) / 2;
  // thenar (thumb side, u high = x high in palm texture? palm u runs around, dorsal centre at mid-u)
  let g = a.createRadialGradient(pr.x1 - 30, pr.y1 - 40, 4, pr.x1 - 30, pr.y1 - 40, 70);
  g.addColorStop(0, 'rgba(206,140,112,0.55)'); g.addColorStop(1, 'rgba(206,140,112,0)');
  a.fillStyle = g; a.fillRect(pr.x0, pr.y0, pr.x1 - pr.x0, pr.y1 - pr.y0);
  // tendons / veins on the back of hand
  for (let i = 0; i < 5; i++) {
    const tx = pr.x0 + 30 + i * 38;
    a.strokeStyle = i % 2 ? 'rgba(232,190,160,0.32)' : 'rgba(120,96,120,0.22)';
    a.lineWidth = i % 2 ? 4 : 2.2;
    a.beginPath(); a.moveTo(tx, pr.y0 + 6); a.bezierCurveTo(tx + 6, cy - 30, tx - 4, cy + 20, tx + 3, pr.y1 - 4); a.stroke();
    h.strokeStyle = i % 2 ? 'rgba(190,190,190,0.75)' : 'rgba(170,170,170,0.5)'; h.lineWidth = i % 2 ? 5 : 3;
    h.beginPath(); h.moveTo(tx, pr.y0 + 6); h.bezierCurveTo(tx + 6, cy - 30, tx - 4, cy + 20, tx + 3, pr.y1 - 4); h.stroke();
  }
  // palm creases (life line + heart line)
  const crease = (x0, y0, c1x, c1y, c2x, c2y, x1, y1, lw) => {
    a.strokeStyle = 'rgba(120,74,58,0.55)'; a.lineWidth = lw; a.lineCap = 'round';
    a.beginPath(); a.moveTo(x0, y0); a.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1); a.stroke();
    h.strokeStyle = 'rgba(60,60,60,0.85)'; h.lineWidth = lw + 1;
    h.beginPath(); h.moveTo(x0, y0); h.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1); h.stroke();
    r.strokeStyle = 'rgba(170,170,170,0.7)'; r.lineWidth = lw + 1;
    r.beginPath(); r.moveTo(x0, y0); r.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1); r.stroke();
  };
  crease(pr.x0 + 150, pr.y0 + 8, pr.x0 + 120, cy - 10, pr.x0 + 60, cy + 30, pr.x0 + 40, pr.y1 - 20, 3.2);
  crease(pr.x0 + 20, pr.y0 + 40, cx - 20, pr.y0 + 28, cx + 30, pr.y0 + 46, pr.x1 - 18, pr.y0 + 34, 2.6);
  a.restore();

  // ---- fingers + thumb strips
  const strips = [FINGERS[0], FINGERS[1], FINGERS[2], FINGERS[3], THUMB];
  const CREASES = [
    [[0.467, 9, 0.42], [0.687, 8, 0.36], [0.825, 6, 0.30]],
    [[0.456, 9, 0.42], [0.683, 8, 0.36], [0.827, 6, 0.30]],
    [[0.459, 9, 0.42], [0.683, 8, 0.36], [0.826, 6, 0.30]],
    [[0.484, 9, 0.42], [0.693, 8, 0.36], [0.823, 6, 0.30]],
    [[0.419, 9, 0.42], [0.707, 8, 0.36]]
  ];
  for (let i = 0; i < strips.length; i++) {
    const uc = fingerUc(i), x0 = px(uc - 0.043), x1 = px(uc + 0.043), y0 = py(0.94), y1 = py(0.06);
    a.save(); a.beginPath(); a.rect(x0, y0, x1 - x0, y1 - y0); a.clip();
    // skin gradient: base slightly redder, dorsal centre lighter
    const gg = a.createLinearGradient(x0, 0, x1, 0);
    gg.addColorStop(0, 'rgba(150,96,76,0.45)'); gg.addColorStop(0.28, 'rgba(0,0,0,0)');
    gg.addColorStop(0.5, 'rgba(232,190,160,0.35)'); gg.addColorStop(0.72, 'rgba(0,0,0,0)');
    gg.addColorStop(1, 'rgba(150,96,76,0.45)');
    a.fillStyle = gg; a.fillRect(x0, y0, x1 - x0, y1 - y0);
    for (let k = 0; k < 90; k++) {
      const kx = x0 + rand() * (x1 - x0), ky = y0 + rand() * (y1 - y0);
      a.fillStyle = rand() < 0.5 ? 'rgba(150,92,70,0.09)' : 'rgba(232,184,154,0.10)';
      a.beginPath(); a.arc(kx, ky, 1 + rand() * 2.2, 0, 6.283); a.fill();
    }
    // knuckle crease bands at the real joints: MCP, PIP, DIP (thumb: MCP, IP)
    for (const [tv, w, dark] of CREASES[i]) {
      const y = py(tv);
      const cg = a.createLinearGradient(0, y - w, 0, y + w);
      cg.addColorStop(0, 'rgba(110,66,52,0)'); cg.addColorStop(0.5, `rgba(110,66,52,${dark})`); cg.addColorStop(1, 'rgba(110,66,52,0)');
      a.fillStyle = cg; a.fillRect(x0, y - w, x1 - x0, w * 2);
      for (let j = -1; j <= 1; j++) {
        a.strokeStyle = 'rgba(96,56,44,0.5)'; a.lineWidth = 1.6;
        a.beginPath(); a.moveTo(x0 + 3, y + j * 3.2); a.lineTo(x1 - 3, y + j * 3.2); a.stroke();
        h.strokeStyle = 'rgba(48,48,48,0.9)'; h.lineWidth = 2.4;
        h.beginPath(); h.moveTo(x0 + 3, y + j * 3.2); h.lineTo(x1 - 3, y + j * 3.2); h.stroke();
      }
      r.strokeStyle = 'rgba(168,168,168,0.75)'; r.lineWidth = 6;
      r.beginPath(); r.moveTo(x0, y); r.lineTo(x1, y); r.stroke();
    }
    // tendon line along dorsal centre
    a.strokeStyle = 'rgba(238,200,172,0.20)'; a.lineWidth = 3;
    a.beginPath(); a.moveTo(px(uc), py(0.08)); a.lineTo(px(uc), py(0.84)); a.stroke();
    h.strokeStyle = 'rgba(168,168,168,0.55)'; h.lineWidth = 5;
    h.beginPath(); h.moveTo(px(uc), py(0.08)); h.lineTo(px(uc), py(0.84)); h.stroke();
    // fingernail bed: v 0.855..0.955 on the dorsal centre
    const nx0 = px(uc - 0.024), nx1 = px(uc + 0.024), ny0 = py(0.958), ny1 = py(0.856);
    const nw = nx1 - nx0, nh = ny1 - ny0, nr = Math.min(nw, nh) * 0.42;
    const nailPath = () => {
      a.beginPath(); a.moveTo(nx0 + nr, ny0); a.lineTo(nx1 - nr, ny0);
      a.quadraticCurveTo(nx1, ny0, nx1, ny0 + nr); a.lineTo(nx1, ny1 - nr * 1.4);
      a.quadraticCurveTo(nx1, ny1, nx1 - nr * 1.2, ny1); a.lineTo(nx0 + nr * 1.2, ny1);
      a.quadraticCurveTo(nx0, ny1, nx0, ny1 - nr * 1.4); a.lineTo(nx0, ny0 + nr);
      a.quadraticCurveTo(nx0, ny0, nx0 + nr, ny0); a.closePath();
    };
    nailPath(); a.fillStyle = '#e6c2ab'; a.fill();
    a.strokeStyle = 'rgba(150,104,88,0.85)'; a.lineWidth = 1.8; a.stroke();
    // free edge (tip highlight) + lunula
    a.fillStyle = 'rgba(248,236,224,0.75)'; a.fillRect(nx0 + 3, ny0, nw - 6, 4);
    a.fillStyle = 'rgba(240,214,198,0.55)'; a.beginPath(); a.ellipse(px(uc), ny1 - 7, nw * 0.24, 4, 0, 0, 6.283); a.fill();
    // height: raised nail plateau
    h.save(); h.beginPath(); h.rect(nx0, ny0, nw, nh); h.clip();
    const ng = h.createLinearGradient(0, ny0, 0, ny1);
    ng.addColorStop(0, 'rgba(215,215,215,0.95)'); ng.addColorStop(0.75, 'rgba(190,190,190,0.9)'); ng.addColorStop(1, 'rgba(150,150,150,0)');
    h.fillStyle = ng; h.fillRect(nx0, ny0, nw, nh); h.restore();
    r.save(); r.beginPath(); r.rect(nx0, ny0, nw, nh); r.clip();
    r.fillStyle = 'rgba(74,74,74,0.92)'; r.fillRect(nx0, ny0, nw, nh); r.restore();
    a.restore();
  }

  // ---- dark tactical cuff / wristband (cuff region)
  const cr = R(HAND_UV.cuff);
  a.save(); a.beginPath(); a.rect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0); a.clip();
  a.fillStyle = '#1e2126'; a.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
  // woven fabric noise
  for (let y = cr.y0; y < cr.y1; y += 3) {
    for (let x = cr.x0; x < cr.x1; x += 3) {
      const v = rand();
      if (v < 0.42) { a.fillStyle = `rgba(60,66,76,${0.12 + rand() * 0.20})`; a.fillRect(x, y, 2.4, 1.6); }
      else if (v > 0.72) { a.fillStyle = `rgba(8,9,12,${0.18 + rand() * 0.22})`; a.fillRect(x, y, 2.4, 1.6); }
    }
  }
  // rubber grip trim at the hand end + stitched seams
  a.fillStyle = '#121418'; a.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, 20); a.fillRect(cr.x0, cr.y1 - 14, cr.x1 - cr.x0, 14);
  a.fillStyle = 'rgba(92,100,112,0.75)';
  for (let x = cr.x0 + 4; x < cr.x1 - 4; x += 9) a.fillRect(x, cr.y0 + 25, 5, 2);
  for (let x = cr.x0 + 6; x < cr.x1 - 4; x += 9) a.fillRect(x, cr.y1 - 22, 5, 2);
  a.fillStyle = 'rgba(58,64,74,0.9)'; a.fillRect(cr.x0, cr.y0 + 46, cr.x1 - cr.x0, 5);
  a.restore();
  // height: raised cuff + weave + seams
  h.save(); h.beginPath(); h.rect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0); h.clip();
  h.fillStyle = 'rgba(205,205,205,0.95)'; h.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
  for (let i = 0; i < 2200; i++) {
    const x = cr.x0 + rand() * (cr.x1 - cr.x0), y = cr.y0 + rand() * (cr.y1 - cr.y0);
    h.fillStyle = rand() < 0.5 ? 'rgba(236,236,236,0.5)' : 'rgba(162,162,162,0.5)';
    h.fillRect(x, y, 3, 2);
  }
  h.fillStyle = 'rgba(255,255,255,0.9)'; h.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, 20); h.fillRect(cr.x0, cr.y1 - 14, cr.x1 - cr.x0, 14);
  for (let x = cr.x0 + 4; x < cr.x1 - 4; x += 9) { h.fillRect(x, cr.y0 + 25, 5, 3); h.fillRect(x + 2, cr.y1 - 22, 5, 3); }
  h.restore();
  // roughness: matte fabric
  r.save(); r.beginPath(); r.rect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0); r.clip();
  r.fillStyle = '#d8d8d8'; r.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
  for (let i = 0; i < 1400; i++) {
    const x = cr.x0 + rand() * (cr.x1 - cr.x0), y = cr.y0 + rand() * (cr.y1 - cr.y0);
    r.fillStyle = rand() < 0.5 ? 'rgba(245,245,245,0.6)' : 'rgba(190,190,190,0.6)';
    r.fillRect(x, y, 3, 2);
  }
  r.restore();

  // normal map from the height canvas (Sobel-lite), drawn into atlas quadrant (1,0)
  const hd = h.getImageData(0, 0, Q, Q).data;
  const nrm = document.createElement('canvas'); nrm.width = nrm.height = Q;
  const nctx = nrm.getContext('2d');
  const nimg = nctx.createImageData(Q, Q);
  const atm = (x, y) => hd[(Math.max(0, Math.min(Q - 1, y)) * Q + Math.max(0, Math.min(Q - 1, x))) * 4];
  const strength = 1.35;
  for (let y = 0; y < Q; y++) for (let x = 0; x < Q; x++) {
    const dx = (atm(x - 1, y) - atm(x + 1, y)) / 255 * strength * 3.0;
    const dy = (atm(x, y + 1) - atm(x, y - 1)) / 255 * strength * 3.0;
    const l = Math.hypot(dx, dy, 1);
    const o = (y * Q + x) * 4;
    nimg.data[o] = Math.round((dx / l * 0.5 + 0.5) * 255);
    nimg.data[o + 1] = Math.round((dy / l * 0.5 + 0.5) * 255);
    nimg.data[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
    nimg.data[o + 3] = 255;
  }
  nctx.putImageData(nimg, 0, 0);

  // ONE 1024x1024 atlas: [albedo | normal] / [roughness | spare]
  const atlas = document.createElement('canvas'); atlas.width = atlas.height = HAND_ATLAS_SIZE;
  const actx = atlas.getContext('2d');
  actx.fillStyle = '#c38f72'; actx.fillRect(0, 0, HAND_ATLAS_SIZE, HAND_ATLAS_SIZE);
  actx.drawImage(alb, 0, 0);
  actx.drawImage(nrm, Q, 0);
  actx.drawImage(rgh, 0, Q);
  return atlas;
}

function atlasTexture(atlasCanvas, ox, oy, colorSpace) {
  const t = new THREE.CanvasTexture(atlasCanvas);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.repeat.set(0.5, 0.5);
  t.offset.set(ox, oy);
  t.colorSpace = colorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------ geometry (one skinned mesh)
function buildHandGeometry(bi, sx = 1) {
  const pos = [], uvs = [], si = [], sw = [], idx = [];
  const mirror = sx < 0;
  const pushV = (x, y, z, u, v, b0, w0, b1, w1) => {
    const i = pos.length / 3;
    pos.push(x * sx, y, z); uvs.push(u, v);
    si.push(b0, b1 || 0, 0, 0); sw.push(w0, w1 || 0, 0, 0);
    return i;
  };
  const tri = (a, b, c, flip) => { if (flip !== mirror) idx.push(a, c, b); else idx.push(a, b, c); };
  const quad = (a, b, c, d, flip) => { tri(a, c, b, flip); tri(a, d, c, flip); };

  // --- palm loft (rings along +Z), UV = palm island
  const palmRings = [
    [0.000, 0.028, 0.0125], [0.020, 0.0305, 0.0135], [0.045, 0.037, 0.0145], [0.068, 0.041, 0.0135], [0.086, 0.0385, 0.0105]
  ];
  const PN = 10;
  const palmIdx = [];
  for (let ri = 0; ri < palmRings.length; ri++) {
    const [z, rx, ry] = palmRings[ri];
    const ring = [];
    for (let k = 0; k <= PN; k++) {
      const th = Math.PI + 2 * Math.PI * k / PN;
      const sx = Math.sin(th), cz = Math.cos(th);
      const e = 0.72;
      const x = rx * Math.sign(sx) * Math.pow(Math.abs(sx), e);
      const y = ry * Math.sign(cz) * Math.pow(Math.abs(cz), e);
      const u = HAND_UV.palm.u0 + (HAND_UV.palm.u1 - HAND_UV.palm.u0) * (k / PN);
      const v = HAND_UV.palm.v1 - (HAND_UV.palm.v1 - HAND_UV.palm.v0) * (z / 0.086);
      const b0 = ri === 0 ? bi.wrist : bi.palm, w0 = ri === 0 ? 0.6 : 1.0;
      const b1 = ri === 0 ? bi.palm : 0, w1 = ri === 0 ? 0.4 : 0;
      ring.push(pushV(x, y, z, u, v, b0, w0, b1, w1));
    }
    palmIdx.push(ring);
  }
  for (let ri = 0; ri < palmIdx.length - 1; ri++) {
    for (let k = 0; k < PN; k++) quad(palmIdx[ri][k], palmIdx[ri][k + 1], palmIdx[ri + 1][k + 1], palmIdx[ri + 1][k], false);
  }
  // knuckle-end cap
  const palmEndC = pushV(0, 0.001, 0.0905, (HAND_UV.palm.u0 + HAND_UV.palm.u1) / 2, 0.02, bi.palm, 1.0);
  for (let k = 0; k < PN; k++) tri(palmIdx[palmIdx.length - 1][k], palmEndC, palmIdx[palmIdx.length - 1][k + 1], false);

  // --- finger / thumb tubes (n = 8 sides)
  const FN = 8;
  function addTube({ base, dirs, lens, r0, r1, strip, prefix, boneSeq, bootBone }) {
    const total = lens.reduce((s, x) => s + x, 0);
    const uc = fingerUc(strip);
    let cum = 0;
    let prevRing = null, prevBone = bootBone;
    for (let s = 0; s < dirs.length; s++) {
      const dir = new THREE.Vector3(...dirs[s]).normalize();
      let right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      const up = new THREE.Vector3().crossVectors(dir, right).normalize();
      const len = lens[s];
      const baseS = new THREE.Vector3(...base).addScaledVector(dir, cum);
      const bone = bi[boneSeq[s]];
      const fr = [0, 0.5, 1];
      let ringStart = null, ringPrev = null;
      for (let fi = 0; fi < fr.length; fi++) {
        const f = fr[fi];
        if (f === 0 && s > 0 && prevRing) { ringStart = prevRing; ringPrev = prevRing; continue; }
        const t = (cum + len * f) / total;
        const rad = (r0 + (r1 - r0) * t) * ((f === 0 && s > 0) ? 1.07 : 1.0) * ((f === 0) ? 1.04 : 1.0);
        const c = baseS.clone().addScaledVector(dir, len * f);
        const ring = [];
        for (let k = 0; k <= FN; k++) {
          const th = Math.PI + 2 * Math.PI * k / FN;
          const p = c.clone().addScaledVector(up, Math.cos(th) * rad * 0.9).addScaledVector(right, Math.sin(th) * rad);
          const u = uc + (k / FN - 0.5) * HAND_UV.stripW;
          const v = HAND_UV.v0 + (HAND_UV.v1 - HAND_UV.v0) * t;
          const b0 = f === 0 ? (s === 0 ? bone : prevBone) : bone;
          const w0 = f === 0 ? (s === 0 ? 0.55 : 0.55) : 1.0;
          const b1 = f === 0 ? (s === 0 ? bootBone : bone) : 0;
          const w1 = f === 0 ? 0.45 : 0;
          ring.push(pushV(p.x, p.y, p.z, u, v, b0, w0, b1, w1));
        }
        if (ringPrev) {
          for (let k = 0; k < FN; k++) quad(ringPrev[k], ringPrev[k + 1], ring[k + 1], ring[k], false);
        }
        ringPrev = ring;
      }
      prevRing = ringPrev;
      prevBone = bone;
      cum += len;
    }
    // fingertip cap (tip bone)
    const tipBone = bi[prefix + '_tip'];
    const lastDir = new THREE.Vector3(...dirs[dirs.length - 1]).normalize();
    const tip = new THREE.Vector3(...base).addScaledVector(lastDir, total + 0.0035);
    const tipV = pushV(tip.x, tip.y, tip.z, uc, HAND_UV.v1, tipBone, 1.0);
    for (let k = 0; k < FN; k++) tri(prevRing[k], tipV, prevRing[k + 1], false);
  }

  for (const f of FINGERS) {
    const dirs = [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]];
    addTube({
      base: [f.x, f.y, 0.012], dirs, lens: [f.mcpZ - 0.012, f.len[0], f.len[1], f.len[2]],
      r0: f.r * 1.02, r1: f.r * 0.80, strip: f.strip, prefix: f.id,
      boneSeq: [f.id + '_metacarpal', f.id + '_proximal', f.id + '_intermediate', f.id + '_distal'],
      bootBone: bi.palm
    });
  }
  addTube({
    base: THUMB.base, dirs: THUMB.dirs, lens: THUMB.len,
    r0: THUMB.r * 1.02, r1: THUMB.r * 0.84, strip: THUMB.strip, prefix: 'thumb',
    boneSeq: ['thumb_metacarpal', 'thumb_proximal', 'thumb_distal'],
    bootBone: bi.palm
  });

  // --- dark cuff (closed rounded back end, no stump)
  const CN = 10;
  const cuffRings = [[-0.064, 0.034, 0.019], [-0.028, 0.036, 0.0205], [0.016, 0.0375, 0.0215]];
  const cuffIdx = [];
  for (let ri = 0; ri < cuffRings.length; ri++) {
    const [z, rx, ry] = cuffRings[ri];
    const ring = [];
    for (let k = 0; k <= CN; k++) {
      const th = Math.PI + 2 * Math.PI * k / CN;
      const x = rx * Math.sin(th), y = ry * Math.cos(th);
      const u = HAND_UV.cuff.u0 + (HAND_UV.cuff.u1 - HAND_UV.cuff.u0) * (k / CN);
      const v = 0.60 + (0.016 - z) / 0.080 * 0.34;
      ring.push(pushV(x, y, z, u, v, bi.wrist, 1.0));
    }
    cuffIdx.push(ring);
  }
  for (let ri = 0; ri < cuffIdx.length - 1; ri++) {
    for (let k = 0; k < CN; k++) quad(cuffIdx[ri][k], cuffIdx[ri][k + 1], cuffIdx[ri + 1][k + 1], cuffIdx[ri + 1][k], false);
  }
  // rounded closed end (fan with reversed winding)
  const cuffBack = pushV(0, 0, -0.076, (HAND_UV.cuff.u0 + HAND_UV.cuff.u1) / 2, 0.955, bi.wrist, 1.0);
  for (let k = 0; k < CN; k++) tri(cuffIdx[0][k], cuffIdx[0][k + 1], cuffBack, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// ------------------------------------------------------------------ HandModel
const _qTmp = new THREE.Quaternion();
const _eTmp = new THREE.Euler();

export class HandModel {
  constructor(side = 'R') {
    this.side = side === 'L' ? 'L' : 'R';
    this.sx = this.side === 'R' ? 1 : -1;
    this.group = new THREE.Group();
    this.group.name = 'hand_' + this.side;
    this.targetPose = 'relaxed';
    this.cur = { fingers: [0.14, 0.22, 0.12], index: [0.14, 0.22, 0.12], thumb: [0.10, 0.16, 0.12], opp: 0.10 };
    this.maskUploads = 0;
    this.swellMM = 0;

    // ---- 26 bones (OpenXR hierarchy, +Z distal / +Y dorsal)
    const bi = {}; const bones = {};
    const addBone = (name, parent, x, y, z, quat) => {
      bi[name] = Object.keys(bi).length;
      const b = new THREE.Bone(); b.name = name;
      b.position.set(x * this.sx, y, z);
      if (quat) b.quaternion.copy(quat);
      b.userData.rest = b.quaternion.clone();
      if (parent) bones[parent].add(b);
      bones[name] = b;
      return b;
    };
    const Z = new THREE.Vector3(0, 0, 1);
    addBone('wrist', null, 0, 0, 0);
    addBone('palm', 'wrist', 0, 0, 0.004);
    for (const f of FINGERS) {
      const L0 = f.mcpZ - 0.012, L1 = f.len[0], L2 = f.len[1], L3 = f.len[2];
      addBone(f.id + '_metacarpal', 'palm', f.x, f.y, 0.012);
      addBone(f.id + '_proximal', f.id + '_metacarpal', 0, 0, L0);
      addBone(f.id + '_intermediate', f.id + '_proximal', 0, 0, L1);
      addBone(f.id + '_distal', f.id + '_intermediate', 0, 0, L2);
      addBone(f.id + '_tip', f.id + '_distal', 0, 0, L3);
    }
    // thumb: bones aligned to the thumb directions
    const tq = THUMB.dirs.map((d) => {
      const v = new THREE.Vector3(d[0] * this.sx, d[1], d[2]).normalize();
      return new THREE.Quaternion().setFromUnitVectors(Z, v);
    });
    addBone('thumb_metacarpal', 'palm', THUMB.base[0], THUMB.base[1], THUMB.base[2], tq[0]);
    addBone('thumb_proximal', 'thumb_metacarpal', 0, 0, THUMB.len[0], tq[1]);
    addBone('thumb_distal', 'thumb_proximal', 0, 0, THUMB.len[1], tq[2]);
    addBone('thumb_tip', 'thumb_distal', 0, 0, THUMB.len[2]);
    this.bones = bones;
    this.boneList = HAND_JOINTS.map((n) => bones[n]);
    this.group.add(bones.wrist);

    // ---- ONE 1024x1024 atlas -> three quadrant textures (albedo / normal / roughness)
    if (!HandModel._atlas) HandModel._atlas = buildAtlas();
    this.atlas = HandModel._atlas;
    const albedo = atlasTexture(this.atlas, 0, 0.5, THREE.SRGBColorSpace);
    const normal = atlasTexture(this.atlas, 0.5, 0.5, THREE.NoColorSpace);
    const rough = atlasTexture(this.atlas, 0, 0, THREE.NoColorSpace);
    this.textures = { albedo, normal, rough };

    // ---- 512x512 RGBA8 trauma mask (flipY = false: sample UV (u,v) -> canvas pixel (u*S, v*S))
    this.maskCanvas = document.createElement('canvas');
    this.maskCanvas.width = this.maskCanvas.height = HAND_MASK_SIZE;
    this.maskCtx = this.maskCanvas.getContext('2d');
    this.maskImage = this.maskCtx.createImageData(HAND_MASK_SIZE, HAND_MASK_SIZE);
    this.maskData = new Float32Array(HAND_MASK_SIZE * HAND_MASK_SIZE * 4);
    this.maskDirty = false;
    this.maskTex = new THREE.CanvasTexture(this.maskCanvas);
    this.maskTex.flipY = false;
    this.maskTex.generateMipmaps = false;
    this.maskTex.minFilter = THREE.LinearFilter;
    this.maskTex.magFilter = THREE.LinearFilter;
    this.maskTex.colorSpace = THREE.NoColorSpace;
    this.bruiseColor = new THREE.Color(0.42, 0.10, 0.24);

    // ---- material: single pass skin shader (atlas + trauma mask hook)
    const mat = new THREE.MeshStandardMaterial({
      map: albedo, normalMap: normal, roughnessMap: rough, roughness: 1.0, metalness: 0.0
    });
    mat.normalScale.set(0.8, 0.8);
    this.uniforms = {
      uHandMask: { value: this.maskTex },
      uHandSwellAmp: { value: HAND_SWELL_MAX },
      uHandBruiseColor: { value: this.bruiseColor }
    };
    const U = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uHandMask = U.uHandMask;
      shader.uniforms.uHandSwellAmp = U.uHandSwellAmp;
      shader.uniforms.uHandBruiseColor = U.uHandBruiseColor;
      shader.vertexShader = 'uniform sampler2D uHandMask;\nuniform float uHandSwellAmp;\nvarying vec2 vHandUv;\n' + shader.vertexShader
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vHandUv = uv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vec4 handM = texture2D(uHandMask, vHandUv);\n  transformed += objectNormal * (handM.b * uHandSwellAmp);');
      shader.fragmentShader = 'uniform sampler2D uHandMask;\nuniform vec3 uHandBruiseColor;\nvarying vec2 vHandUv;\n' + shader.fragmentShader
        .replace('#include <map_fragment>', '#include <map_fragment>\n' +
          '  vec4 handMaskF = texture2D(uHandMask, vHandUv);\n' +
          '  float hR = clamp(handMaskF.r, 0.0, 1.0); float hG = clamp(handMaskF.g, 0.0, 1.0); float hA = clamp(handMaskF.a, 0.0, 1.0);\n' +
          '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.13, 0.11), clamp(hR * 0.85, 0.0, 0.88));\n' +
          '  diffuseColor.rgb = mix(diffuseColor.rgb, uHandBruiseColor, clamp(hG * 0.88, 0.0, 0.90));\n' +
          '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.012, 0.012), clamp(hA * 0.95, 0.0, 0.96));')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' +
          '  float handWet = clamp(texture2D(uHandMask, vHandUv).a, 0.0, 1.0);\n' +
          '  roughnessFactor = mix(roughnessFactor, 0.14, clamp(handWet * 0.92, 0.0, 0.92));');
    };
    mat.customProgramCacheKey = () => 'cell-handfx-v1';
    this.material = mat;

    // ---- one skinned mesh (one draw call) bound at identity
    const geo = buildHandGeometry(bi, this.sx);
    this.mesh = new THREE.SkinnedMesh(geo, mat);
    this.mesh.name = 'hand_' + this.side + '_mesh';
    this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.group.updateMatrixWorld(true); // rest-pose bone world matrices BEFORE bone inverses are taken
    this.skeleton = new THREE.Skeleton(this.boneList);
    this.mesh.bind(this.skeleton);
    this.group.add(this.mesh);
    this.group.updateMatrixWorld(true);
    this.tris = geo.index.count / 3;
    this.geo = geo;

    this._writeMask(); // zero mask uploaded once
  }

  // ---- pose blending
  setPose(mode) { if (POSES[mode]) this.targetPose = mode; }

  update(dt) {
    const tgt = POSES[this.targetPose] || POSES.relaxed;
    const k = 1 - Math.exp(-Math.min(0.1, dt) * 14);
    for (let i = 0; i < 3; i++) {
      this.cur.fingers[i] += (tgt.fingers[i] - this.cur.fingers[i]) * k;
      const ti = tgt.index || tgt.fingers;
      this.cur.index[i] += (ti[i] - this.cur.index[i]) * k;
      this.cur.thumb[i] += (tgt.thumb[i] - this.cur.thumb[i]) * k;
    }
    this.cur.opp += (tgt.opp - this.cur.opp) * k;
    const B = this.bones;
    for (const f of FINGERS) {
      const c = f.id === 'index' ? this.cur.index : this.cur.fingers;
      this._rot(B[f.id + '_proximal'], c[0], 0, 0);
      this._rot(B[f.id + '_intermediate'], c[1], 0, 0);
      this._rot(B[f.id + '_distal'], c[2], 0, 0);
    }
    // thumb: flex + opposition (mirrored for the left hand)
    this._rot(B.thumb_metacarpal, this.cur.thumb[0], -this.cur.opp * this.sx, 0);
    this._rot(B.thumb_proximal, this.cur.thumb[1], 0, 0);
    this._rot(B.thumb_distal, this.cur.thumb[2], 0, 0);
    // trauma mask upload (throttled) + swelling span
    this._uploadT = (this._uploadT || 0) + dt;
    if (this.maskDirty && this._uploadT >= 0.08) this.flushMask();
    this.swellMM = this.maxChannel(2) * HAND_SWELL_MAX * 1000;
  }

  _rot(bone, x, y, z) {
    _eTmp.set(x, y, z);
    _qTmp.setFromEuler(_eTmp);
    bone.quaternion.copy(bone.userData.rest).multiply(_qTmp);
  }

  // ---- trauma mask painting (colours are 0..1 amounts added with a soft radial falloff)
  paintTrauma({ u, v, radius = 0.05, r = 0, g = 0, b = 0, a = 0 }) {
    const S = HAND_MASK_SIZE;
    const cx = u * S, cy = v * S, rad = Math.max(1.2, radius * S);
    const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(S - 1, Math.ceil(cx + rad));
    const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(S - 1, Math.ceil(cy + rad));
    const d = this.maskData;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rad, dy = (y - cy) / rad;
        const q = 1 - (dx * dx + dy * dy);
        if (q <= 0) continue;
        const w = q * q;
        const o = (y * S + x) * 4;
        if (r) d[o] = Math.min(1, d[o] + r * w);
        if (g) d[o + 1] = Math.min(1, d[o + 1] + g * w);
        if (b) d[o + 2] = Math.min(1, d[o + 2] + b * w);
        if (a) d[o + 3] = Math.min(1, d[o + 3] + a * w);
      }
    }
    this.maskDirty = true;
  }

  _writeMask() {
    const S = HAND_MASK_SIZE, d = this.maskData, img = this.maskImage.data;
    for (let i = 0; i < d.length; i++) img[i] = Math.round(Math.min(1, d[i]) * 255);
    this.maskCtx.putImageData(this.maskImage, 0, 0);
    this.maskTex.needsUpdate = true;
    this.maskDirty = false;
    this._uploadT = 0;
    this.maskUploads++;
  }

  flushMask() { if (this.maskDirty) this._writeMask(); }

  clearTrauma() {
    this.maskData.fill(0);
    this._writeMask();
    this.swellMM = 0;
  }

  channelSums() {
    const d = this.maskData; const out = [0, 0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { out[0] += d[i]; out[1] += d[i + 1]; out[2] += d[i + 2]; out[3] += d[i + 3]; }
    const n = HAND_MASK_SIZE * HAND_MASK_SIZE;
    return { mean: out.map((x) => x / n), max: this.maxChannels(), coverage: out.map((x) => +((x / n) * 100).toFixed(3)) };
  }

  maxChannel(ch) {
    const d = this.maskData; let mx = 0;
    for (let i = ch; i < d.length; i += 4) if (d[i] > mx) mx = d[i];
    return mx;
  }

  maxChannels() { return [this.maxChannel(0), this.maxChannel(1), this.maxChannel(2), this.maxChannel(3)]; }

  summary() {
    const sums = this.channelSums();
    return {
      side: this.side, bones: this.boneList.length, joints: this.boneList.map((b) => b.name),
      tris: this.tris, meshes: 1, materials: 1, drawCalls: 1,
      atlasSize: HAND_ATLAS_SIZE, atlasCanvas: this.atlas.width + 'x' + this.atlas.height,
      maskSize: HAND_MASK_SIZE + 'x' + HAND_MASK_SIZE, maskRGBA8: true,
      mask: { r: +sums.max[0].toFixed(3), g: +sums.max[1].toFixed(3), b: +sums.max[2].toFixed(3), a: +sums.max[3].toFixed(3),
              mean: sums.mean.map((x) => +x.toFixed(4)), coveragePct: sums.coverage },
      swellMM: +this.swellMM.toFixed(3), pose: this.targetPose, maskUploads: this.maskUploads,
      bruiseColor: '#' + this.bruiseColor.getHexString()
    };
  }
}

// ------------------------------------------------------------------ 120 Hz impact telemetry + trauma doses
const IMPACT_SPOTS = {
  // spots in hand UV space for each kind of hand impact (all on the dorsal knuckles / palm)
  fist: [
    { u: fingerUc(0), v: 0.467, radius: 0.052, w: 0.95 }, { u: fingerUc(1), v: 0.456, radius: 0.056, w: 1.0 },
    { u: fingerUc(2), v: 0.459, radius: 0.048, w: 0.72 }, { u: fingerUc(3), v: 0.484, radius: 0.038, w: 0.45 },
    { u: 0.25, v: 0.34, radius: 0.10, w: 0.22 }
  ],
  hammer: [
    { u: 0.20, v: 0.22, radius: 0.085, w: 0.85 }, { u: 0.36, v: 0.26, radius: 0.075, w: 0.75 },
    { u: fingerUc(0), v: 0.14, radius: 0.05, w: 0.55 }, { u: fingerUc(1), v: 0.14, radius: 0.05, w: 0.55 }
  ],
  knife: [
    { u: 0.25, v: 0.20, radius: 0.10, w: 0.8 }, { u: 0.38, v: 0.30, radius: 0.08, w: 0.6 },
    { u: fingerUc(0), v: 0.20, radius: 0.06, w: 0.55 }, { u: fingerUc(1), v: 0.18, radius: 0.06, w: 0.5 }
  ]
};
const BLOOD_SPOTS = [
  { u: fingerUc(0), v: 0.467, radius: 0.06, w: 0.9 }, { u: fingerUc(1), v: 0.456, radius: 0.062, w: 1.0 },
  { u: fingerUc(2), v: 0.459, radius: 0.055, w: 0.8 }, { u: 0.27, v: 0.24, radius: 0.11, w: 0.7 },
  { u: 0.37, v: 0.34, radius: 0.07, w: 0.5 }
];

// Future strength rule: when the strength system is added, very high strength plus hand
// damage ON destroys your hands on a hard bare-knuckle punch (and the target's face takes
// the same scaled hit). Default strength is 1.0, so normal play is unchanged.
export const HAND_DESTROY = {
  strengthMin: 2.5,        // "very high strength"
  minSpeed: 8.0,           // must be a hard punch (m/s)
  powerRef: 10.0           // strength * kN * speedFactor needed to destroy a hand in one hit
};

export class HandTrauma {
  constructor(hands, { bioHours = null, enabled = true, strength = 1.0 } = {}) {
    this.hands = hands; // { R: HandModel, L: HandModel }
    this.bioHours = bioHours;
    this.enabled = enabled !== false;
    this.strength = Math.max(0.25, Math.min(5, +strength || 1));
    this.skipped = 0;        // impacts skipped while hand damage is OFF
    this.accum = 0;
    this.steps = 0;          // 120 Hz telemetry steps processed
    this.impacts = 0;
    this.samples = 0;        // force samples integrated during contact
    this.events = [];
    this.last = null;
    this.clears = 0;
    for (const h of Object.values(this.hands)) if (h) { h.integrity = 1; h.destroyed = false; }
  }

  setEnabled(on) { this.enabled = !!on; return this.enabled; }
  setStrength(x) { this.strength = Math.max(0.25, Math.min(5, +x || 1)); return this.strength; }
  resetHands() {
    for (const h of Object.values(this.hands)) if (h) { h.integrity = 1; h.destroyed = false; }
  }

  // queue a hand impact from a strike record (punch / hammer recoil / knife blood transfer)
  strike(side, rec) {
    if (!this.enabled) { this.skipped++; return null; }
    const hand = this.hands[side === 'L' ? 'L' : 'R'];
    if (!hand || !rec) return null;
    if (hand.integrity == null) hand.integrity = 1;
    const dmg = rec.damage || {};
    const weapon = rec.weapon || rec.type || 'fist';
    const peakN = Math.max(0, +(dmg.peakForceN ?? dmg.peakN) || 0);
    const energyJ = Math.max(0, +dmg.energyJ || 0);
    const contactMs = Math.max(4, +dmg.contactMs || 8);
    const tr = rec.trauma || {};
    const bloodSrc = tr.woundId ? 0.62 : (tr.cut ? 0.34 : 0);
    let dose;
    if (weapon === 'knife') {
      // no force on the wrist: blood transfers from the wound to the gripping hand
      const rate = Math.max(0, +(dmg.bleeding && dmg.bleeding.rateMLs) || +tr.bleedMLs || 0);
      const b = Math.max(bloodSrc, Math.min(0.85, 0.18 + rate * 0.10));
      dose = { r: 0, g: 0, b: 0, a: b * 0.85, steps: 30, kind: 'knife' };
    } else {
      const kn = peakN / 1000;
      const er = Math.min(0.85, Math.max(0, (kn - 0.35) / 3.0) * (weapon === 'hammer' ? 0.55 : 1.0) + (energyJ > 25 ? 0.08 : 0));
      const ab = kn > 2.4 ? Math.min(0.6, (kn - 2.4) / 2.2) : 0; // micro-abrasions when knuckles hit hard
      const br = Math.min(0.80, Math.max(0, (kn - 1.0) / 4.2) * (weapon === 'hammer' ? 0.5 : 1.0));
      const sw = Math.min(0.95, Math.max(0, (kn - 0.8) / 3.8) * (weapon === 'hammer' ? 0.65 : 1.0));
      dose = { r: Math.min(0.95, er + ab), g: br, b: sw, a: bloodSrc * 0.8, steps: Math.max(1, Math.round(contactMs / 1000 * HAND_TELEMETRY_HZ)), kind: weapon };
      // future strength rule: very high strength + hard bare-knuckle punch can destroy the hand
      const sp = +(rec.speed || dmg.speed || 0);
      if (weapon === 'fist' && this.strength >= HAND_DESTROY.strengthMin && sp >= HAND_DESTROY.minSpeed) {
        const power = this.strength * (peakN / 1000) * (sp / HAND_DESTROY.minSpeed);
        const loss = power / HAND_DESTROY.powerRef;
        hand.integrity = Math.max(0, hand.integrity - loss);
        if (hand.integrity <= 0.02) {
          hand.integrity = 0; hand.destroyed = true;
          dose = { r: 1.0, g: 1.0, b: 1.0, a: 1.0, steps: Math.max(1, Math.round(contactMs / 1000 * HAND_TELEMETRY_HZ)), kind: weapon, destroyed: true };
        }
      }
    }
    const ev = { side: hand.side, hand, weapon, peakN, energyJ, contactMs, dose, total: dose.steps, done: 0, destroyed: !!hand.destroyed };
    this.events.push(ev);
    this.impacts++;
    this.last = { side: ev.side, weapon, peakN, energyJ, contactMs, destroyed: ev.destroyed, dose: { r: dose.r, g: dose.g, b: dose.b, a: dose.a } };
    return ev;
  }

  // fixed 120 Hz stepping
  update(dt) {
    const H = 1 / HAND_TELEMETRY_HZ;
    this.accum += Math.min(0.25, Math.max(0, dt));
    let n = 0;
    while (this.accum >= H && n < 32) { this._step(H); this.accum -= H; n++; }
    if (n >= 32) this.accum = 0;
    // bruise colour follows the shared bio clock (fresh red-purple -> blue-purple -> green -> yellow)
    if (this.bioHours) {
      const hb = +this.bioHours();
      if (!Number.isFinite(hb)) return;
      const c = new THREE.Color();
      if (hb < 36) c.setRGB(0.42, 0.10, 0.24).lerp(new THREE.Color(0.30, 0.15, 0.44), Math.max(0, hb) / 36);
      else if (hb < 150) c.setRGB(0.30, 0.15, 0.44).lerp(new THREE.Color(0.30, 0.42, 0.20), (hb - 36) / 114);
      else if (hb < 230) c.setRGB(0.30, 0.42, 0.20).lerp(new THREE.Color(0.62, 0.56, 0.22), (hb - 150) / 80);
      else c.setRGB(0.62, 0.56, 0.22).lerp(new THREE.Color(0.55, 0.44, 0.30), Math.min(1, (hb - 230) / 120));
      for (const h of Object.values(this.hands)) if (h && h.bruiseColor) h.bruiseColor.copy(c);
    }
  }

  _step() {
    if (!this.events.length) return;
    this.steps++;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const ev = this.events[i];
      const d = ev.dose;
      const share = 1 / ev.total;
      const spots = IMPACT_SPOTS[d.kind] || IMPACT_SPOTS.fist;
      const isBloodPass = d.kind === 'knife';
      for (const sp of spots) {
        ev.hand.paintTrauma({
          u: sp.u, v: sp.v, radius: sp.radius,
          r: isBloodPass ? 0 : d.r * share * sp.w,
          g: isBloodPass ? 0 : d.g * share * sp.w,
          b: isBloodPass ? 0 : d.b * share * sp.w,
          a: d.a * share * sp.w * 0.7
        });
      }
      if (d.a > 0) {
        for (const sp of BLOOD_SPOTS) ev.hand.paintTrauma({ u: sp.u, v: sp.v, radius: sp.radius, a: d.a * share * sp.w * 0.55 });
      }
      ev.done++;
      this.samples++;
      if (ev.done >= ev.total) this.events.splice(i, 1);
    }
  }

  clearAll() {
    for (const h of Object.values(this.hands)) if (h) h.clearTrauma();
    this.resetHands();
    this.events.length = 0;
    this.accum = 0;
    this.last = null;
    this.clears++;
  }

  summary() {
    const side = (h) => h ? Object.assign(h.summary(), { integrity: +(h.integrity == null ? 1 : h.integrity).toFixed(3), destroyed: !!h.destroyed }) : null;
    return {
      hz: HAND_TELEMETRY_HZ, steps: this.steps, samples: this.samples, impacts: this.impacts,
      activeEvents: this.events.length, last: this.last, clears: this.clears,
      enabled: this.enabled, strength: this.strength, skipped: this.skipped,
      handDestroyRule: HAND_DESTROY,
      R: side(this.hands.R), L: side(this.hands.L)
    };
  }
}
