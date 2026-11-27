// Tiny JSON store for "already seen" keys. Atomic writes, auto-pruning.
const fs = require('fs');
const path = require('path');
const cfg = require('../config');

const FILE = path.join(cfg.dataDir, 'seen.json');
const MAX_AGE_MS = 120 * 24 * 3600 * 1000;
let db = null;

function load() {
  if (db) return db;
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  let contents;
  try {
    contents = fs.readFileSync(FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new Error(`Unable to read seen store at ${FILE}: ${err.message}`, { cause: err });
    }
    db = { seen: {} };
    return db;
  }

  try {
    db = JSON.parse(contents);
  } catch (err) {
    throw new Error(`Invalid JSON in seen store at ${FILE}: ${err.message}`, { cause: err });
  }
  if (!db || typeof db !== 'object' || Array.isArray(db) ||
      !db.seen || typeof db.seen !== 'object' || Array.isArray(db.seen)) {
    db = null;
    throw new Error(`Invalid seen store format at ${FILE}: expected an object with a "seen" object`);
  }

  const cutoff = Date.now() - MAX_AGE_MS;
  for (const [k, v] of Object.entries(db.seen)) {
    if (!v || typeof v !== 'object' || !Number.isFinite(v.at)) {
      db = null;
      throw new Error(`Invalid seen store entry "${k}" at ${FILE}`);
    }
    if (v.at < cutoff) delete db.seen[k];
  }
  return db;
}

function save(nextDb) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(nextDb));
  fs.renameSync(tmp, FILE);
  db = nextDb;
}

module.exports = {
  has: (key) => key in load().seen,
  isEmpty: () => Object.keys(load().seen).length === 0,
  mark(key, meta = {}) {
    if (cfg.dryRun) return; // dry runs never persist anything
    const current = load();
    save({ ...current, seen: { ...current.seen, [key]: { at: Date.now(), ...meta } } });
  },
  markMany(keys, meta = {}) {
    if (cfg.dryRun) return;
    const current = load();
    const seen = { ...current.seen };
    for (const k of keys) seen[k] = { at: Date.now(), ...meta };
    save({ ...current, seen });
  },
};
