const api = require('../../../utils/api');
const util = require('../../../utils/util');
const mock = require('../../../utils/people-mock');

const RELATION = {
  self: '本人', owner: '本人', mother: '母亲', father: '父亲', spouse: '伴侣',
  son: '儿子', daughter: '女儿', family: '家人', friend: '朋友', other: '其他',
};
const TYPE_LABEL = { fact: '事实', pref: '偏好', event: '事件' };
const TYPE_CLASS = { fact: 'type-fact', pref: 'type-pref', event: 'type-event' };

function isDevelop() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}

function whenText(value) {
  if (!value) return '来源时间未知';
  if (typeof value === 'number' || /^\d+$/.test(String(value))) return util.fmtDate(value);
  const text = String(value).replace('T', ' ');
  return text.length > 16 ? text.slice(0, 16) : text;
}

function relationText(value) {
  const raw = String(value || '').trim();
  return RELATION[raw] || raw || '未标注关系';
}

function normalizePerson(p, fallbackId) {
  return {
    id: String(p.id !== undefined ? p.id : (p.person_id || fallbackId)),
    name: p.name || p.display_name || p.displayName || '未命名人物',
    initial: (p.name || p.display_name || p.displayName || '人').slice(0, 1),
    relation: relationText(p.relation || p.relationship),
    firstTalkText: whenText(p.first_talk_at || p.firstTalkAt || p.first_chat_at || p.first_seen_at || p.firstSeenAt || p.created_at),
    memoryCount: Number(p.memory_count !== undefined ? p.memory_count : p.memoryCount) || 0,
    memoryEnabled: (p.memory_enabled !== undefined ? p.memory_enabled : p.memoryEnabled) !== false,
  };
}

function normalizeMemory(m) {
  const type = String(m.type || m.kind || 'fact').toLowerCase();
  return {
    id: String(m.id !== undefined ? m.id : (m.mid || m.memory_id || m.memoryId)),
    type,
    typeLabel: TYPE_LABEL[type] || '记忆',
    typeClass: TYPE_CLASS[type] || 'type-fact',
    content: m.content || m.text || '',
    sourceAtText: whenText(m.source_at || m.sourceAt || m.source_time || m.sourceTime || m.created_at || m.createdAt || m.updated_at),
  };
}

Page({
  data: {
    id: '',
    loading: true,
    error: '',
    demo: false,
    canToggle: true,
    person: null,
    memories: [],
    visible: [],
    filter: 'all',
    counts: { all: 0, fact: 0, pref: 0, event: 0 },
    toggling: false,
    exporting: false,
    editing: false,
    editingMemory: null,
    editText: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const id = options && options.id ? decodeURIComponent(options.id) : '';
    if (!id) { this.setData({ loading: false, error: '缺少人物标识' }); return; }
    this.setData({ id });
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: '' });
    const id = this.data.id;
    let demo = false;
    let canToggle = true;
    let person = null;
    try {
      const res = await api.people();
      const list = Array.isArray(res) ? res : (res.people || res.data || []);
      canToggle = !res || res.memoryEnabledToggle !== false;
      const found = list.find((p) => String(p.id !== undefined ? p.id : (p.person_id || p.personId)) === id);
      if (!found) throw { status: 404, message: '人物不存在或已删除' };
      person = normalizePerson(found, id);
    } catch (e) {
      if (isDevelop() && [0, 401, 404, 503].indexOf(Number(e.status)) >= 0) {
        person = mock.get(id);
        demo = !!person;
        canToggle = true;
      }
      if (!person) {
        this.setData({
          loading: false,
          error: e.status === 401 ? '人物档案功能正在接入，请稍后再试' : (e.message || '人物档案加载失败'),
        });
        return;
      }
    }
    let memories = [];
    try {
      const res = await api.personMemory(id);
      const list = Array.isArray(res) ? res : (res.memories || res.data || []);
      memories = list.map(normalizeMemory);
    } catch (e) {
      if (demo) {
        memories = mock.listMemories(id).map(normalizeMemory);
      } else {
        this.setData({ loading: false, error: e.status === 401 ? '记忆接口未就绪，请稍后再试' : (e.message || '记忆加载失败') });
        return;
      }
    }
    this.setPerson(person, memories, demo, canToggle);
  },
  setPerson(person, memories, demo, canToggle) {
    const nextPerson = Object.assign({}, person, { memoryCount: memories.length });
    const counts = {
      all: memories.length,
      fact: memories.filter((m) => m.type === 'fact').length,
      pref: memories.filter((m) => m.type === 'pref').length,
      event: memories.filter((m) => m.type === 'event').length,
    };
    this.setData({
      loading: false,
      error: '',
      demo,
      canToggle: canToggle === undefined ? this.data.canToggle : canToggle !== false,
      person: nextPerson,
      memories,
      counts,
      visible: this.filterMemories(memories, this.data.filter),
    });
    wx.setNavigationBarTitle({ title: nextPerson.name || '人物档案' });
  },
  filterMemories(memories, filter) {
    return filter === 'all' ? memories : memories.filter((m) => m.type === filter);
  },
  pickFilter(e) {
    const filter = e.currentTarget.dataset.type || 'all';
    this.setData({ filter, visible: this.filterMemories(this.data.memories, filter) });
  },
  retry() { this.load(); },
  async toggleMemoryEnabled(e) {
    if (!this.data.canToggle) {
      wx.showToast({ title: '当前版本记忆默认开启', icon: 'none' });
      return;
    }
    const enabled = !!e.detail.value;
    const person = Object.assign({}, this.data.person, { memoryEnabled: enabled });
    this.setData({ person, toggling: true });
    try {
      if (this.data.demo) {
        mock.toggle(this.data.id, enabled);
      } else {
        await api.togglePersonMemory(this.data.id, enabled);
      }
      wx.showToast({ title: enabled ? '已开启记忆授权' : '已关闭记忆授权', icon: 'none' });
    } catch (err) {
      this.setData({ person: Object.assign({}, this.data.person, { memoryEnabled: !enabled }) });
      util.toastError(err);
    } finally {
      this.setData({ toggling: false });
    }
  },
  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const memory = this.data.memories.find((m) => m.id === id);
    if (!memory) return;
    this.setData({ editing: true, editingMemory: memory, editText: memory.content });
  },
  closeEdit() { this.setData({ editing: false, editingMemory: null, editText: '' }); },
  onEditText(e) { this.setData({ editText: e.detail.value }); },
  noop() {},
  async saveEdit() {
    const memory = this.data.editingMemory;
    const content = String(this.data.editText || '').trim();
    if (!memory) return;
    if (content.length < 2) { wx.showToast({ title: '记忆内容至少 2 个字', icon: 'none' }); return; }
    try {
      if (this.data.demo) {
        mock.update(this.data.id, memory.id, content);
      } else {
        await api.updatePersonMemory(this.data.id, memory.id, content);
      }
      const memories = this.data.memories.map((m) => (m.id === memory.id ? Object.assign({}, m, { content }) : m));
      this.setPerson(Object.assign({}, this.data.person, { memoryCount: memories.length }), memories, this.data.demo);
      this.setData({ editing: false, editingMemory: null, editText: '' });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    }
  },
  deleteMemory(e) {
    const id = e.currentTarget.dataset.id;
    const memory = this.data.memories.find((m) => m.id === id);
    if (!memory) return;
    wx.showModal({
      title: '删除这条记忆',
      content: '删除后云班长不会再使用这条信息，操作会写入审计。',
      confirmText: '删除',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          if (this.data.demo) {
            mock.remove(this.data.id, id);
          } else {
            await api.deletePersonMemory(this.data.id, id);
          }
          const memories = this.data.memories.filter((m) => m.id !== id);
          this.setPerson(Object.assign({}, this.data.person, { memoryCount: memories.length }), memories, this.data.demo);
          wx.showToast({ title: '已删除', icon: 'success' });
        } catch (err) {
          util.toastError(err);
        }
      },
    });
  },
  async exportJson() {
    if (this.data.exporting) return;
    this.setData({ exporting: true });
    try {
      let payload;
      if (this.data.demo) {
        payload = mock.exportPayload(this.data.id);
      } else {
        const res = await api.exportPersonMemory(this.data.id);
        payload = (res && (res.export || res.data)) || res;
      }
      const json = JSON.stringify(payload, null, 2);
      const safeId = String(this.data.id).replace(/[^\w-]/g, '');
      const filePath = `${wx.env.USER_DATA_PATH}/people-memory-${safeId}.json`;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({
          filePath, data: json, encoding: 'utf8',
          success: resolve,
          fail: reject,
        });
      });
      if (typeof wx.shareFileMessage === 'function') {
        wx.shareFileMessage({
          filePath,
          fileName: `人物记忆-${this.data.person.name}.json`,
          fail: () => this.copyExport(json),
        });
      } else {
        this.copyExport(json);
      }
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ exporting: false });
    }
  },
  copyExport(json) {
    wx.setClipboardData({
      data: json,
      success: () => wx.showModal({
        title: '已导出 JSON',
        content: '当前环境不支持直接发送文件，内容已复制到剪贴板。',
        showCancel: false,
      }),
    });
  },
});
