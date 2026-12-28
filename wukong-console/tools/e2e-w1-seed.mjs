import db from '../server/db.js';
import { now } from '../server/util.js';

const SN = 'EAA000UBT00000000';
const PERSON_ID = 'person_e2e_rongyaohui';
const MEMORY_ID = 'mem_e2e_tea';
const MEMORY_TEXT = '喜欢喝茶';
const SOURCE = 'e2e_w1_seed';

const device = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', SN);
if (!device) {
  console.error(`device not found: ${SN}`);
  process.exit(1);
}
const owner = db.get(
  `SELECT u.id, u.nickname FROM app_users u
   JOIN app_device_members m ON m.user_id = u.id
   WHERE m.device_id = ? AND u.status = 'active'
   ORDER BY CASE m.relation WHEN 'owner' THEN 0 ELSE 1 END, m.id LIMIT 1`,
  device.id
) || db.get("SELECT id, nickname FROM app_users WHERE status = 'active' ORDER BY id LIMIT 1");
if (!owner) {
  console.error('no active app user for owner_app_user_id');
  process.exit(1);
}

const ts = now();
const facePerson = db.get(
  "SELECT * FROM people WHERE device_id = ? AND face_id IS NOT NULL AND name = ? ORDER BY created_at LIMIT 1",
  device.id, '戎耀会'
);
const personId = facePerson ? facePerson.id : PERSON_ID;
if (facePerson && personId !== PERSON_ID) {
  const legacy = db.get('SELECT id FROM people WHERE id = ?', PERSON_ID);
  if (legacy) {
    db.run('UPDATE memory_items SET person_id = ? WHERE person_id = ?', personId, PERSON_ID);
    db.run('UPDATE sessions SET person_id = ? WHERE person_id = ?', personId, PERSON_ID);
    db.run('DELETE FROM people WHERE id = ?', PERSON_ID);
  }
}
const existing = db.get('SELECT * FROM people WHERE id = ?', personId);
if (existing) {
  db.run(
    `UPDATE people SET name = ?, relation = ?, device_id = ?, owner_app_user_id = ?, org_id = ?,
       memory_enabled = 1, consent_at = COALESCE(consent_at, ?), updated_at = ?
     WHERE id = ?`,
    '戎耀会', '本人', device.id, owner.id, device.org_id || null, ts, ts, personId
  );
} else {
  db.run(
    `INSERT INTO people (id, name, relation, face_id, device_id, owner_app_user_id, org_id,
       memory_enabled, consent_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    personId, '戎耀会', '本人', null, device.id, owner.id, device.org_id || null, 1, ts, ts, ts
  );
}

const memory = db.get('SELECT * FROM memory_items WHERE id = ?', MEMORY_ID);
if (memory) {
  db.run(
    `UPDATE memory_items SET person_id = ?, type = 'pref', content = ?, confidence = 0.95, source_session = ?,
       valid_to = NULL, device_id = ?, updated_at = ? WHERE id = ?`,
    personId, MEMORY_TEXT, SOURCE, device.id, ts, MEMORY_ID
  );
} else {
  db.run(
    `INSERT INTO memory_items (id, person_id, type, content, confidence, source_session,
       valid_from, valid_to, device_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    MEMORY_ID, personId, 'pref', MEMORY_TEXT, 0.95, SOURCE, ts, null, device.id, ts, ts
  );
}

console.log(JSON.stringify({
  ok: true,
  sn: device.sn,
  deviceId: device.id,
  ownerAppUserId: owner.id,
  ownerNickname: owner.nickname || '',
  canonicalPersonId: personId,
  faceId: facePerson ? facePerson.face_id : '',
  person: db.get('SELECT * FROM people WHERE id = ?', personId),
  memory: db.get('SELECT * FROM memory_items WHERE id = ?', MEMORY_ID),
  source: SOURCE,
}, null, 2));
