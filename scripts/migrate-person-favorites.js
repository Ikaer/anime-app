/**
 * `user/seiyuu_favorites.json` -> `user/person_favorites.json`.
 *
 * Favourite seiyuu became favourite PEOPLE: a favourite is now starred for one
 * or more kinds (`seiyuu`, or a staff craft family such as `staffMusic`) — see
 * src/lib/reco/favPeople.ts. Every old entry was a seiyuu, so it migrates as
 * `kinds: ['seiyuu']`, keeping its id, name and `addedAt`.
 *
 * Idempotent: re-running merges into whatever `person_favorites.json` already
 * holds (a person already there gains the `seiyuu` kind) and does nothing once
 * the old file is gone.
 *
 * Usage: DATA_PATH=/path/to/data node scripts/migrate-person-favorites.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const DATA_PATH = process.env.DATA_PATH || '/app/data';
const dryRun = process.argv.includes('--dry-run');
const file = name => path.join(DATA_PATH, name);

const OLD = file('user/seiyuu_favorites.json');
const NEW = file('user/person_favorites.json');

if (!fs.existsSync(OLD)) {
  console.log(`[migrate-person-favorites] ${OLD} is absent — nothing to migrate.`);
  process.exit(0);
}

const old = JSON.parse(fs.readFileSync(OLD, 'utf-8'));
const people = fs.existsSync(NEW) ? JSON.parse(fs.readFileSync(NEW, 'utf-8')) : [];
const byId = new Map(people.map(p => [p.id, p]));

let added = 0;
let merged = 0;
for (const fav of old) {
  const existing = byId.get(fav.id);
  if (existing) {
    if (!existing.kinds.includes('seiyuu')) { existing.kinds.push('seiyuu'); merged++; }
    continue;
  }
  const person = { id: fav.id, name: fav.name, kinds: ['seiyuu'], addedAt: fav.addedAt };
  people.push(person);
  byId.set(fav.id, person);
  added++;
}

console.log(`[migrate-person-favorites] ${old.length} favourite seiyuu -> ${added} added, ${merged} merged into an existing person.`);

if (dryRun) {
  console.log('[migrate-person-favorites] --dry-run: nothing written.');
  process.exit(0);
}

fs.writeFileSync(NEW, JSON.stringify(people, null, 2) + '\n', 'utf-8');
fs.unlinkSync(OLD);
console.log(`[migrate-person-favorites] wrote ${NEW} and removed ${OLD}.`);
