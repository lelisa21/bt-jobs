const fs = require('fs');
const path = require('path');
const cfg = require('../config');

const FILE = path.join(cfg.dataDir, 'publish-log.jsonl');

function append(entry) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const row = {
    at: new Date().toISOString(),
    ...entry,
  };
  fs.appendFileSync(FILE, JSON.stringify(row) + '\n');
  return row;
}

function recent(limit = 100) {
  if (!fs.existsSync(FILE)) return [];
  const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).reverse().map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

module.exports = { append, recent, file: FILE };
