/*
 * Development-only demo data while the people/memory API is not deployed.
 * Pages must surface the "演示数据" banner whenever this module is used.
 */

const people = [
  {
    id: 'demo_self',
    name: '戎耀会',
    relation: '本人',
    firstTalkAt: new Date('2026-11-28T10:20:00+08:00').getTime(),
    memoryEnabled: true,
  },
  {
    id: 'demo_mother',
    name: '王秀兰',
    relation: '母亲',
    firstTalkAt: new Date('2026-12-02T16:05:00+08:00').getTime(),
    memoryEnabled: false,
  },
];

const memories = {
  demo_self: [
    { id: 'demo_m1', type: 'fact', content: '本人是退役军人，曾在陆军服役。', sourceAt: new Date('2026-11-28T10:21:00+08:00').getTime() },
    { id: 'demo_m2', type: 'pref', content: '喜欢听军旅歌曲，尤其是《驼铃》。', sourceAt: new Date('2026-12-01T09:12:00+08:00').getTime() },
    { id: 'demo_m3', type: 'event', content: '12 月 5 日咨询过优待证补办进度。', sourceAt: new Date('2026-12-05T14:30:00+08:00').getTime() },
  ],
  demo_mother: [
    { id: 'demo_m4', type: 'pref', content: '喜欢越剧，下午常听收音机。', sourceAt: new Date('2026-12-02T16:08:00+08:00').getTime() },
    { id: 'demo_m5', type: 'fact', content: '对花生过敏，饮食需要避开。', sourceAt: new Date('2026-12-03T11:20:00+08:00').getTime() },
  ],
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function list() {
  return clone(people.map((p) => Object.assign({}, p, { memoryCount: (memories[p.id] || []).length })));
}

function get(id) {
  const found = people.find((p) => p.id === id);
  return found ? clone(Object.assign({}, found, { memoryCount: (memories[id] || []).length })) : null;
}

function listMemories(id) {
  return clone(memories[id] || []);
}

function update(personId, memoryId, content) {
  const list = memories[personId] || [];
  const item = list.find((m) => m.id === memoryId);
  if (!item) throw new Error('记忆不存在');
  item.content = String(content || '').trim();
  return clone(item);
}

function remove(personId, memoryId) {
  const list = memories[personId] || [];
  const index = list.findIndex((m) => m.id === memoryId);
  if (index >= 0) list.splice(index, 1);
  return { ok: index >= 0 };
}

function toggle(personId, enabled) {
  const person = people.find((p) => p.id === personId);
  if (!person) throw new Error('人物不存在');
  person.memoryEnabled = !!enabled;
  return clone(person);
}

function exportPayload(personId) {
  const person = get(personId);
  return {
    exportedAt: new Date().toISOString(),
    person,
    memories: listMemories(personId),
    demo: true,
  };
}

module.exports = { list, get, listMemories, update, remove, toggle, exportPayload };
