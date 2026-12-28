import db from '../server/db.js';

const PERSON_ID = 'person_e2e_rongyaohui';
const MEMORY_ID = 'mem_e2e_tea';
const SOURCE = 'e2e_w1_seed';

const person = db.get('SELECT * FROM people WHERE id = ?', PERSON_ID);
const before = db.get('SELECT COUNT(*) AS c FROM memory_items WHERE id = ?', MEMORY_ID);
const seedRemoved = db.run('DELETE FROM memory_items WHERE id = ? AND source_session = ?', MEMORY_ID, SOURCE);
const legacyMemories = db.run('DELETE FROM memory_items WHERE person_id = ?', PERSON_ID);
db.run('DELETE FROM sessions WHERE person_id = ?', PERSON_ID);
let personRemoved = false;
if (person && person.name === '戎耀会') {
  db.run('DELETE FROM people WHERE id = ?', PERSON_ID);
  personRemoved = true;
}
console.log(JSON.stringify({
  ok: true,
  seedMemoryBefore: Number(before.c) || 0,
  memoriesRemoved: Number(seedRemoved.changes) + Number(legacyMemories.changes),
  personRemoved,
  personKept: !!person && !personRemoved,
  personId: PERSON_ID,
  source: SOURCE,
}, null, 2));
