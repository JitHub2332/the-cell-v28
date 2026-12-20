// cellCollision.js — padded-cell room collision shared by the player and the NPC.
//
// The room is not a plain box: the door wall has a 0.90 m opening and a recessed
// closed door (z = 2.44 m). Each wall cushion is an axis-aligned collider in XZ.
// The player is kept out with a circle (radius 0.24 m) that slides along walls.
// The NPC gets fixed Rapier cuboids with the same faces, so it cannot leave the cell.
//
// Measured from padded_cell_quest.glb (metres):
//   inner wall cushions: x = -2.21 .. +2.21, z = -2.48 .. +1.96
//   door recess: x = 0.50 .. 1.40, z = 1.96 .. 2.44 (closed door face at 2.44)

export const PLAYER_RADIUS = 0.24;

// Wall / cushion collider rectangles (XZ). Values are the solid side of each face.
export const CELL_WALLS = Object.freeze([
  { id: 'west',       label: 'west wall cushion',        xMin: -3.00, xMax: -2.21, zMin: -3.00, zMax: 3.00 },
  { id: 'east',       label: 'east wall cushion',        xMin:  2.21, xMax:  3.00, zMin: -3.00, zMax: 3.00 },
  { id: 'back',       label: 'back wall cushion',        xMin: -3.00, xMax:  3.00, zMin: -3.00, zMax: -2.48 },
  { id: 'frontLeft',  label: 'door wall cushion (left)', xMin: -3.00, xMax:  0.50, zMin:  1.96, zMax: 3.00 },
  { id: 'frontRight', label: 'door wall cushion (right)', xMin: 1.40, xMax:  3.00, zMin:  1.96, zMax: 3.00 },
  { id: 'door',       label: 'closed padded door',        xMin:  0.50, xMax:  1.40, zMin:  2.44, zMax: 3.00 },
  { id: 'doorOuter',  label: 'outside door seal',         xMin: -3.00, xMax:  3.00, zMin:  2.44, zMax: 3.00 }
]);

export const CELL_ROOM = Object.freeze({
  xMin: -2.21, xMax: 2.21, zMin: -2.48, zMax: 1.96,
  door: { xMin: 0.50, xMax: 1.40, zFace: 2.44, zWall: 1.96 },
  height: 3.06,
  source: 'padded_cell_quest.glb'
});

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Push a 2D circle (x, z, radius) out of all wall rectangles. This gives natural
// sliding because only the overlap is removed; the tangent part of a step is kept.
export function resolveCircle(x, z, radius = PLAYER_RADIUS, walls = CELL_WALLS) {
  const r = Math.max(0.02, +radius || PLAYER_RADIUS);
  let px = +x || 0, pz = +z || 0;
  const contacts = [];
  for (let iter = 0; iter < 5; iter++) {
    let moved = false;
    for (const w of walls) {
      const cx = clamp(px, w.xMin, w.xMax);
      const cz = clamp(pz, w.zMin, w.zMax);
      const dx = px - cx, dz = pz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r - 1e-10) continue;
      let nx, nz, push;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        nx = dx / d; nz = dz / d; push = r - d;
      } else {
        // The centre is inside this rectangle: exit through the nearest face.
        const dl = px - w.xMin, dr = w.xMax - px, db = pz - w.zMin, df = w.zMax - pz;
        const m = Math.min(dl, dr, db, df);
        if (m === dl) { nx = -1; nz = 0; push = dl + r; }
        else if (m === dr) { nx = 1; nz = 0; push = dr + r; }
        else if (m === db) { nx = 0; nz = -1; push = db + r; }
        else { nx = 0; nz = 1; push = df + r; }
      }
      px += nx * push; pz += nz * push;
      moved = true;
      contacts.push({ id: w.id, label: w.label, nx, nz, push });
    }
    if (!moved) break;
  }
  return { x: px, z: pz, contact: contacts.length > 0, contacts };
}

// Move a player from (x, z) by (dx, dz) and slide along the cushions.
export function movePlayerXZ(x, z, dx, dz, radius = PLAYER_RADIUS, walls = CELL_WALLS) {
  const res = resolveCircle((+x || 0) + (+dx || 0), (+z || 0) + (+dz || 0), radius, walls);
  res.from = { x: +x || 0, z: +z || 0 };
  res.moved = { x: (+x || 0) - res.x, z: (+z || 0) - res.z };
  return res;
}

// Fixed Rapier wall colliders so the NPC ragdoll cannot pass through the cushions
// or the closed door. Cushions are soft: zero restitution and high friction.
export function createCushionColliders(RAPIER, world, walls = CELL_WALLS) {
  const out = [];
  for (const w of walls) {
    const hx = (w.xMax - w.xMin) / 2, hz = (w.zMax - w.zMin) / 2, hy = 1.65;
    const cx = (w.xMin + w.xMax) / 2, cz = (w.zMin + w.zMax) / 2;
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, hy, cz));
    const col = world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setFriction(0.95)
        .setRestitution(0.0)
        .setCollisionGroups((0x0001 << 16) | 0xFFFF),
      rb
    );
    out.push({ id: w.id, label: w.label, body: rb, collider: col });
  }
  return out;
}

export function cellSummary(playerPos = null) {
  return {
    radius: PLAYER_RADIUS,
    room: CELL_ROOM,
    walls: CELL_WALLS.map((w) => ({ ...w })),
    player: playerPos ? { x: +(+playerPos.x || 0).toFixed(4), z: +(+playerPos.z || 0).toFixed(4) } : null
  };
}
