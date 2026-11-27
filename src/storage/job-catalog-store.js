const fs = require('fs');
const path = require('path');
const cfg = require('../config');

const FILE = cfg.catalogFile;
let db = null;

function validateCatalog(value) {
  if (!value || typeof value !== 'object' || value.version !== 1 || !Array.isArray(value.jobs)) {
    throw new Error(`Invalid job catalog at ${FILE}: expected version 1 and a jobs array`);
  }
  for (const job of value.jobs) {
    if (!job || typeof job !== 'object' || typeof job.id !== 'string' ||
        typeof job.title !== 'string' || !Array.isArray(job.sources) ||
        typeof job.lastSeenAt !== 'string' || !Number.isFinite(Date.parse(job.lastSeenAt))) {
      throw new Error(`Invalid job record in catalog at ${FILE}`);
    }
  }
  return value;
}

function load() {
  if (db) return db;
  let contents;
  try {
    contents = fs.readFileSync(FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new Error(`Unable to read job catalog at ${FILE}: ${err.message}`, { cause: err });
    }
    db = { version: 1, jobs: [] };
    return db;
  }

  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch (err) {
    throw new Error(`Invalid JSON in job catalog at ${FILE}: ${err.message}`, { cause: err });
  }
  db = validateCatalog(parsed);
  return db;
}

function save(nextDb) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(nextDb, null, 2) + '\n');
  fs.renameSync(tmp, FILE);
  db = nextDb;
}

function mergeSources(existing = [], incoming = []) {
  const byUrl = new Map();
  for (const source of [...(existing || []), ...(incoming || [])]) {
    if (source && typeof source.url === 'string' && /^https?:\/\//i.test(source.url)) {
      byUrl.set(source.url, {
        name: typeof source.name === 'string' ? source.name : 'Unknown source',
        url: source.url,
      });
    }
  }
  return [...byUrl.values()];
}

function upsert(record) {
  const current = load();
  const index = current.jobs.findIndex((job) => job.id === record.id);
  const existing = index === -1 ? null : current.jobs[index];
  const now = new Date().toISOString();
  const saved = {
    ...existing,
    ...record,
    sources: mergeSources(existing && existing.sources, record.sources),
    firstSeenAt: existing ? existing.firstSeenAt : record.firstSeenAt || now,
    lastSeenAt: now,
    updatedAt: now,
  };
  const jobs = [...current.jobs];
  if (index === -1) jobs.push(saved);
  else jobs[index] = saved;
  save({ version: 1, jobs });
  return { created: index === -1, job: saved };
}

function touchSourceListings(sourceName, items) {
  const current = load();
  const urls = new Set(items.map((item) => item.url));
  let changed = false;
  const now = new Date().toISOString();
  const jobs = current.jobs.map((job) => {
    const matches = job.sources.some((source) => source.name === sourceName && urls.has(source.url));
    if (!matches) return job;
    changed = true;
    return { ...job, lastSeenAt: now };
  });
  if (changed) save({ version: 1, jobs });
  return changed;
}

function list() {
  return [...load().jobs].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

function findById(id) {
  return load().jobs.find((job) => job.id === id) || null;
}

module.exports = { upsert, touchSourceListings, list, findById };
