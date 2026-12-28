const api = require('../../utils/api');
const util = require('../../utils/util');
const mock = require('../../utils/people-mock');

const RELATION = {
  self: '本人', owner: '本人', mother: '母亲', father: '父亲', spouse: '伴侣',
  son: '儿子', daughter: '女儿', family: '家人', friend: '朋友', other: '其他',
};

function isDevelop() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}

function whenText(value) {
  if (!value) return '暂无记录';
  if (typeof value === 'number' || /^\d+$/.test(String(value))) return util.fmtDate(value);
  const text = String(value).replace('T', ' ');
  return text.length > 16 ? text.slice(0, 16) : text;
}

function relationText(value) {
  const raw = String(value || '').trim();
  return RELATION[raw] || raw || '未标注关系';
}

function normalizePerson(p) {
  const count = p.memory_count !== undefined ? p.memory_count
    : p.memoryCount !== undefined ? p.memoryCount : (Array.isArray(p.memories) ? p.memories.length : 0);
  const enabled = p.memory_enabled !== undefined ? p.memory_enabled : p.memoryEnabled;
  const firstTalk = whenText(p.first_talk_at || p.firstTalkAt || p.first_chat_at || p.first_seen_at || p.firstSeenAt);
  const lastSeen = whenText(p.last_seen_at || p.lastSeenAt || p.updated_at || p.updatedAt);
  const timeText = firstTalk !== '暂无记录'
    ? `首次对话 ${firstTalk}`
    : (lastSeen !== '暂无记录' ? `最近识别 ${lastSeen}` : '暂无对话记录');
  const id = String(p.id !== undefined ? p.id : (p.person_id || p.personId));
  return {
    id,
    name: p.name || p.display_name || p.displayName || '未命名人物',
    initial: (p.name || p.display_name || p.displayName || '人').slice(0, 1),
    relation: relationText(p.relation || p.relationship),
    firstTalkText: firstTalk,
    timeText,
    memoryCount: Number(count) || 0,
    memoryEnabled: enabled !== false,
  };
}

Page({
  data: {
    loading: true,
    error: '',
    demo: false,
    canToggle: true,
    people: [],
    stats: { people: 0, memories: 0, enabled: 0 },
    togglingId: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.people();
      const list = Array.isArray(res) ? res : (res.people || res.data || []);
      const canToggle = !res || res.memoryEnabledToggle !== false;
      this.apply(list.map(normalizePerson), false, canToggle);
    } catch (e) {
      if (isDevelop() && [0, 401, 404, 503].indexOf(Number(e.status)) >= 0) {
        this.apply(mock.list().map(normalizePerson), true, true);
      } else {
        this.setData({
          loading: false,
          error: e.status === 401 ? '人物档案接口未就绪，请稍后再试' : (e.message || '人物档案加载失败'),
        });
      }
    }
  },
  apply(people, demo, canToggle) {
    const memories = people.reduce((sum, p) => sum + p.memoryCount, 0);
    this.setData({
      loading: false,
      error: '',
      demo,
      canToggle: canToggle !== false,
      people,
      stats: {
        people: people.length,
        memories,
        enabled: people.filter((p) => p.memoryEnabled).length,
      },
    });
  },
  retry() { this.load(); },
  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/people/detail/index?id=' + encodeURIComponent(id) });
  },
  noop() {},
  async togglePerson(e) {
    if (!this.data.canToggle) {
      wx.showToast({ title: '当前版本记忆默认开启', icon: 'none' });
      return;
    }
    const id = String(e.currentTarget.dataset.id || '');
    const enabled = !!e.detail.value;
    const people = this.data.people.map((p) => (p.id === id ? Object.assign({}, p, { memoryEnabled: enabled }) : p));
    this.setData({ people, togglingId: id });
    try {
      if (this.data.demo) {
        mock.toggle(id, enabled);
      } else {
        await api.togglePersonMemory(id, enabled);
      }
      const stats = Object.assign({}, this.data.stats, {
        enabled: people.filter((p) => p.memoryEnabled).length,
      });
      this.setData({ stats });
      wx.showToast({ title: enabled ? '已开启记忆' : '已关闭记忆', icon: 'none' });
    } catch (err) {
      this.setData({
        people: this.data.people.map((p) => (p.id === id ? Object.assign({}, p, { memoryEnabled: !enabled }) : p)),
        togglingId: '',
      });
      util.toastError(err);
      return;
    }
    this.setData({ togglingId: '' });
  },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
});
