// File persistence, confined to one folder inside the project. Every path is resolved and checked,
// so nothing the simulation does can read or write outside it.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(root, within) {
    this.root = path.resolve(root);
    if (within) {
      const w = path.resolve(within);
      if (this.root !== w && !this.root.startsWith(w + path.sep)) throw new Error(`data folder ${this.root} is outside the project ${w}`);
    }
    fs.mkdirSync(this.root, { recursive: true });
  }
  resolve(rel) {
    const f = path.resolve(this.root, rel);
    if (f !== this.root && !f.startsWith(this.root + path.sep)) throw new Error(`refusing a path outside the data folder: ${rel}`);
    return f;
  }
  write(rel, text) { const f = this.resolve(rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  json(rel, obj) { this.write(rel, JSON.stringify(obj)); }
  lines(rel, arr) { this.write(rel, arr.map(x => JSON.stringify(x)).join('\n') + (arr.length ? '\n' : '')); }
  readJSON(rel) { return JSON.parse(fs.readFileSync(this.resolve(rel), 'utf8')); }
  readLines(rel) { const t = fs.readFileSync(this.resolve(rel), 'utf8').trim(); return t ? t.split('\n').map(l => JSON.parse(l)) : []; }
  exists(rel) { return fs.existsSync(this.resolve(rel)); }
  list(rel) { const f = this.resolve(rel); return fs.existsSync(f) ? fs.readdirSync(f) : []; }
}

// Write a whole snapshot into <root>.next, then swap it in, so a crash mid-save never corrupts the last good state.
export function saveSnapshot(root, within, writer) {
  root = path.resolve(root);
  const next = root + '.next', prev = root + '.prev';
  fs.rmSync(next, { recursive: true, force: true });
  writer(new Store(next, within));
  fs.rmSync(prev, { recursive: true, force: true });
  if (fs.existsSync(root)) fs.renameSync(root, prev);
  fs.renameSync(next, root);
  fs.rmSync(prev, { recursive: true, force: true });
}

export const safeName = s => String(s).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 24);
export const b64 = u8 => Buffer.from(u8).toString('base64');
export const unb64 = (s, len) => { const u = new Uint8Array(len); if (s) u.set(Buffer.from(s, 'base64').subarray(0, len)); return u; };
