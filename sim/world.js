import { RNG } from './rng.js';

export const B = {
  AIR: 0, GRASS: 1, DIRT: 2, STONE: 3, WATER: 4, SAND: 5, LOG: 6, LEAVES: 7,
  BUSH: 9, BUSH_EMPTY: 10, PLANK: 11, BRICK: 12,
};
export const WALKABLE = new Set([B.GRASS, B.DIRT, B.STONE, B.SAND, B.PLANK, B.BRICK]);

export class World {
  constructor(sx, sy, sz, waterLevel = 5) {
    this.sx = sx; this.sy = sy; this.sz = sz; this.waterLevel = waterLevel;
    this.data = new Uint8Array(sx * sy * sz);
    this.gnd = new Int16Array(sx * sz).fill(-1);   // cached ground height per column
    this.nodes = [];                                // renewable resources (trees, bushes)
    this.spawn = { x: sx >> 1, z: sz >> 1 };
  }
  idx(x, y, z) { return (y * this.sz + z) * this.sx + x; }
  inb(x, z) { return x >= 0 && z >= 0 && x < this.sx && z < this.sz; }
  get(x, y, z) {
    if (x < 0 || z < 0 || x >= this.sx || z >= this.sz || y < 0 || y >= this.sy) return 0;
    return this.data[this.idx(x, y, z)];
  }
  set(x, y, z, b) { this.data[this.idx(x, y, z)] = b; this.calc(x, z); }
  calc(x, z) {
    let g = -1;
    for (let y = this.sy - 1; y >= 0; y--) {
      const b = this.data[this.idx(x, y, z)];
      if (WALKABLE.has(b) || b === B.WATER) { g = y; break; }
    }
    this.gnd[z * this.sx + x] = g;
  }
  calcAll() { for (let z = 0; z < this.sz; z++) for (let x = 0; x < this.sx; x++) this.calc(x, z); }
  ground(x, z) { return this.gnd[z * this.sx + x]; }
  groundBlock(x, z) { const g = this.ground(x, z); return g < 0 ? 0 : this.get(x, g, z); }
  walkable(x, z) {
    if (!this.inb(x, z)) return false;
    const g = this.ground(x, z);
    if (g < 0 || !WALKABLE.has(this.get(x, g, z))) return false;
    return this.get(x, g + 1, z) === 0 && this.get(x, g + 2, z) === 0;
  }
  canStep(ax, az, bx, bz) {
    return this.walkable(bx, bz) && Math.abs(this.ground(ax, az) - this.ground(bx, bz)) <= 1;
  }
  // `known` (optional): a per-column Uint8Array of places the asker has actually seen.
  nearestNode(type, x, z, tick, known) {
    let best = null, bd = 1e9;
    for (const n of this.nodes) {
      if (n.type !== type) continue;
      if (known && !known[n.z * this.sx + n.x]) continue;
      if (type === 'berries' && n.amount <= 0) continue;
      if (type === 'tree' && n.readyAt > tick) continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = n; }
    }
    return best ? { x: best.x, z: best.z, d: bd, node: best } : null;
  }
  nearestColumn(block, x, z, known) {
    let best = null, bd = 1e9;
    for (let cz = 0; cz < this.sz; cz++) for (let cx = 0; cx < this.sx; cx++) {
      if (known && !known[cz * this.sx + cx]) continue;
      if (this.groundBlock(cx, cz) !== block) continue;
      const d = Math.hypot(cx - x, cz - z);
      if (d < bd) { bd = d; best = { x: cx, z: cz, d }; }
    }
    return best;
  }
  // BFS to the nearest cell satisfying goal(x,z). Returns [[x,z],...] (excluding start) or null.
  findPath(sx, sz, goal, maxSteps = 200) {
    if (goal(sx, sz)) return [];
    const prev = new Int32Array(this.sx * this.sz).fill(-2);
    const q = [sz * this.sx + sx]; prev[q[0]] = -1;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let h = 0; h < q.length; h++) {
      const c = q[h], cx = c % this.sx, cz = (c / this.sx) | 0;
      for (const [dx, dz] of dirs) {
        const nx = cx + dx, nz = cz + dz;
        if (!this.inb(nx, nz)) continue;
        const ni = nz * this.sx + nx;
        if (prev[ni] !== -2 || !this.canStep(cx, cz, nx, nz)) continue;
        prev[ni] = c;
        if (goal(nx, nz)) {
          const path = []; let k = ni;
          while (k !== -1) { path.push([k % this.sx, (k / this.sx) | 0]); k = prev[k]; }
          path.pop(); path.reverse();
          return path.length <= maxSteps ? path : null;
        }
        q.push(ni);
      }
    }
    return null;
  }
  toBase64() { return Buffer.from(this.data).toString('base64'); }
  fromBase64(s) { this.data.set(Buffer.from(s, 'base64')); this.calcAll(); }
}

export function generateWorld(cfg) {
  const rng = new RNG(cfg.seed);
  const { sx, sy, sz, waterLevel } = cfg;
  const w = new World(sx, sy, sz, waterLevel);
  const makeNoise = () => {
    const n = 14, g = Array.from({ length: n * n }, () => rng.next());
    const lerp = (a, b, t) => a + (b - a) * t;
    return (x, z) => {
      const gx = Math.floor(x), gz = Math.floor(z), fx = x - gx, fz = z - gz;
      const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
      const a = g[gz * n + gx], b = g[gz * n + gx + 1], c = g[(gz + 1) * n + gx], d = g[(gz + 1) * n + gx + 1];
      return lerp(lerp(a, b, u), lerp(c, d, u), v);
    };
  };
  const n1 = makeNoise(), n2 = makeNoise();
  const cx = sx / 2, cz = sz / 2;
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const d = Math.hypot(x - cx, z - cz) / (sx / 2);
    let h = Math.round(3 + 11 * (0.65 * n1(x / 12, z / 12) + 0.35 * n2(x / 6, z / 6)) - 5 * d * d);
    h = Math.max(1, Math.min(sy - 8, h));
    const hill = h >= 10;
    for (let y = 0; y <= h; y++) {
      let b = B.STONE;
      if (y === h) b = hill ? B.STONE : (h <= 6 ? B.SAND : B.GRASS);
      else if (y >= h - 2 && !hill) b = B.DIRT;
      w.data[w.idx(x, y, z)] = b;
    }
    for (let y = h + 1; y <= waterLevel; y++) w.data[w.idx(x, y, z)] = B.WATER;
  }
  w.calcAll();
  let nid = 1;
  const nearNode = (x, z, r) => w.nodes.some(n => Math.abs(n.x - x) <= r && Math.abs(n.z - z) <= r);
  for (let i = 0; i < 300 && w.nodes.filter(n => n.type === 'tree').length < 42; i++) {
    const x = 2 + rng.int(sx - 4), z = 2 + rng.int(sz - 4), g = w.ground(x, z);
    if (w.groundBlock(x, z) !== B.GRASS || g < 6 || g > 9 || nearNode(x, z, 3)) continue;
    for (let k = 1; k <= 3; k++) w.data[w.idx(x, g + k, z)] = B.LOG;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) w.data[w.idx(x + dx, g + 4, z + dz)] = B.LEAVES;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) w.data[w.idx(x + dx, g + 5, z + dz)] = B.LEAVES;
    w.nodes.push({ id: nid++, type: 'tree', x, z, amount: 1, readyAt: 0 });
  }
  for (let i = 0; i < 600 && w.nodes.filter(n => n.type === 'berries').length < 34; i++) {
    const x = 1 + rng.int(sx - 2), z = 1 + rng.int(sz - 2), g = w.ground(x, z);
    if (w.groundBlock(x, z) !== B.GRASS || g < 6 || g > 9 || nearNode(x, z, 1) || !w.walkable(x, z)) continue;
    w.data[w.idx(x, g + 1, z)] = B.BUSH;
    w.nodes.push({ id: nid++, type: 'berries', x, z, amount: 3, readyAt: 0 });
  }
  w.calcAll();
  // spawn: a grass cell near the middle with water and food close by
  let spawn = null, bs = 1e9;
  for (let z = 4; z < sz - 4; z++) for (let x = 4; x < sx - 4; x++) {
    if (!w.walkable(x, z) || w.groundBlock(x, z) !== B.GRASS) continue;
    const wt = w.nearestColumn(B.WATER, x, z), br = w.nearestNode('berries', x, z, 0);
    if (!wt || !br || wt.d > 12 || br.d > 12) continue;
    const score = wt.d * 2 + br.d + Math.hypot(x - cx, z - cz) * 0.5;
    if (score < bs) { bs = score; spawn = { x, z }; }
  }
  if (spawn) w.spawn = spawn;
  return w;
}
