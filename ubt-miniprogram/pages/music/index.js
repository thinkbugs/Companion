const api = require('../../utils/api');
const util = require('../../utils/util');

function audioName(fileName) {
  return String(fileName || '').replace(/\.[^.]+$/, '');
}

function durationText(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (!total) return '';
  return clockText(ms);
}

function clockText(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${util.pad(s)}`;
}

function streamExp(url) {
  const m = String(url || '').match(/[?&]exp=(\d+)/);
  return m ? Number(m[1]) : 0;
}

function normalizeMusic(item, index) {
  return {
    id: `m_${item.id}`,
    rawId: item.id,
    kind: 'music',
    title: item.title || '未命名歌曲',
    artist: item.artist || '云班长曲库',
    album: item.album || '',
    category: item.category || '其他',
    tags: Array.isArray(item.tags) ? item.tags : [],
    language: item.language || '',
    mood: item.mood || '',
    bpm: Number(item.bpm) || 0,
    durationMs: Number(item.durationMs) || 0,
    duration: durationText(item.durationMs),
    fileUrl: item.fileUrl || '',
    streamUrl: item.streamUrl || '',
    robotName: item.robotName || audioName(item.fileName),
    tone: index % 3,
    synced: null,
  };
}

function normalizeAudio(item, index) {
  return {
    id: `a_${item.id}`,
    rawId: item.id,
    kind: 'audio',
    title: item.title || '未命名音频',
    artist: item.source || '音频素材',
    album: '',
    category: item.category || '其他',
    tags: Array.isArray(item.tags) ? item.tags : [],
    language: '',
    mood: '',
    bpm: 0,
    durationMs: Number(item.durationMs) || 0,
    duration: durationText(item.durationMs),
    fileUrl: item.audioUrl || '',
    streamUrl: item.streamUrl || '',
    robotName: audioName(item.fileName),
    tone: (index + 1) % 3,
    synced: null,
  };
}

Page({
  data: {
    loading: true,
    error: '',
    tab: 'music',
    q: '',
    categories: [],
    activeCategory: '',
    music: [],
    audio: [],
    visible: [],
    stats: { songs: 0, audio: 0, syncedText: '—' },
    syncKnown: false,
    syncNote: '',
    playback: null,
    playbackError: '',
    playbackLoading: true,
    stopping: false,
    stopError: '',
    robotPlayLoading: '',
    robotPlayingFile: '',
    robotPlayingTitle: '',
    robotStopLoading: false,
    previewId: '',
    previewLoading: '',
    previewError: '',
    previewCanRetry: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    this.startPlaybackPoll(true);
  },
  onHide() { this.stopPlaybackPoll(); this.stopPreview(); },
  onUnload() {
    this.stopPlaybackPoll();
    this.stopPreview();
    if (this.previewAudio) {
      try { this.previewAudio.destroy(); } catch (e) { /* ignore */ }
      this.previewAudio = null;
    }
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.media();
      const music = (res.music || []).map(normalizeMusic);
      const audio = (res.audio || []).map(normalizeAudio);
      this._categories = res.categories || {};
      const cats = (this._categories[this.data.tab]) || [];
      this.setData({
        loading: false,
        music,
        audio,
        categories: cats,
        stats: { songs: music.length, audio: audio.length, syncedText: '—' },
      });
      this.applyFilter();
      this.loadRobotSync();
    } catch (e) {
      this.setData({ loading: false, error: e.message || '音乐库加载失败' });
    }
  },
  async resolveDeviceId() {
    if (this._deviceId) return this._deviceId;
    let id = getApp().globalData.deviceId || 0;
    if (!id) {
      const list = await api.devices();
      const first = (list.devices || [])[0];
      id = first ? first.id : 0;
    }
    this._deviceId = id;
    return id;
  },
  async loadRobotSync() {
    try {
      const deviceId = await this.resolveDeviceId();
      if (!deviceId) {
        this.setData({ syncKnown: false, syncNote: '绑定机器人后可显示可播状态' });
        return;
      }
      const res = await api.command(deviceId, 'music-list', {}, 8000);
      const result = res.result || {};
      const names = Array.isArray(result.music) ? result.music : [];
      const set = {};
      names.forEach((n) => { set[String(n)] = true; });
      const mark = (list) => list.map((item) => Object.assign({}, item, { synced: !!set[item.robotName] }));
      const music = mark(this.data.music);
      const audio = mark(this.data.audio);
      const all = music.concat(audio);
      this.setData({
        music,
        audio,
        syncKnown: true,
        syncNote: '',
        stats: Object.assign({}, this.data.stats, {
          syncedText: String(all.filter((x) => x.synced).length),
        }),
      });
      this.applyFilter();
    } catch (e) {
      this.setData({ syncKnown: false, syncNote: '机器人同步状态暂不可用' });
    }
  },
  startPlaybackPoll(immediate) {
    this.stopPlaybackPoll();
    this.playbackTimer = setInterval(() => this.refreshPlayback(), 2000);
    if (immediate) this.refreshPlayback();
  },
  stopPlaybackPoll() {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  },
  titleForFile(file) {
    const key = String(file || '');
    const found = this.data.music.concat(this.data.audio).find((x) => x.robotName === key);
    return found ? found.title : '';
  },
  playbackView(res) {
    const position = Math.max(0, Number(res.positionMs) || 0);
    const duration = Math.max(0, Number(res.durationMs) || 0);
    return {
      playing: true,
      title: res.title || this.titleForFile(res.file) || '正在播放',
      file: res.file || '',
      positionMs: position,
      durationMs: duration,
      positionText: clockText(position),
      durationText: duration ? clockText(duration) : '--:--',
      percent: duration ? Math.min(100, Math.round((position / duration) * 100)) : 0,
      ducked: !!res.ducked,
    };
  },
  async refreshPlayback() {
    if (this._pollBusy) return;
    this._pollBusy = true;
    try {
      const deviceId = await this.resolveDeviceId();
      if (!deviceId) {
        this.setData({ playback: null, playbackError: '未绑定机器人', playbackLoading: false });
        return;
      }
      const res = await api.deviceMusic(deviceId);
      const playing = !!(res && res.playing);
      this.setData({
        playback: playing ? this.playbackView(res) : null,
        playbackError: '',
        playbackLoading: false,
        stopError: '',
        robotPlayingFile: playing ? this.data.robotPlayingFile : '',
        robotPlayingTitle: playing ? this.data.robotPlayingTitle : '',
      });
      if (!this.playbackTimer) {
        this.playbackTimer = setInterval(() => this.refreshPlayback(), 2000);
      }
    } catch (e) {
      if ([401, 404, 503].indexOf(Number(e.status)) >= 0) {
        this.stopPlaybackPoll();
      }
      this.setData({
        playbackLoading: false,
        playbackError: this.playbackErrorText(e),
      });
    } finally {
      this._pollBusy = false;
    }
  },
  playbackErrorText(e) {
    const status = Number(e && e.status);
    if ([401, 404, 503].indexOf(status) >= 0) return '音乐状态接口未就绪，实时进度暂不可用';
    if ([0, 502].indexOf(status) >= 0) return '机器人离线或不可达，请检查后重试';
    return (e && e.message) || '读取播放状态失败';
  },
  retryPlayback() {
    this.setData({ playbackError: '', playbackLoading: true });
    this.refreshPlayback();
  },
  confirmStopPlayback() {
    if (!this.data.playback || this.data.stopping) return;
    wx.showModal({
      title: '停止音乐',
      content: `停止机器人当前播放的《${this.data.playback.title}》？`,
      confirmText: '停止',
      confirmColor: '#a8423a',
      success: (r) => { if (r.confirm) this.doStopPlayback(); },
    });
  },
  async doStopPlayback() {
    this.setData({ stopping: true, stopError: '' });
    let deviceId = 0;
    try {
      deviceId = await this.resolveDeviceId();
      await api.stopDeviceMusic(deviceId);
      this.setData({
        stopping: false, playback: null, playbackError: '',
        robotPlayingFile: '', robotPlayingTitle: '',
      });
      wx.showToast({ title: '已停止', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 600);
    } catch (e) {
      try {
        if (deviceId) await api.command(deviceId, 'music-stop', {}, 10000);
        this.setData({
          stopping: false, playback: null, playbackError: '', stopError: '',
          robotPlayingFile: '', robotPlayingTitle: '',
        });
        wx.showToast({ title: '已停止', icon: 'success' });
      } catch (fallbackError) {
        const message = this.playbackErrorText(e);
        this.setData({ stopping: false, stopError: message });
        wx.showToast({ title: message, icon: 'none' });
      }
    }
  },
  async playOnRobot(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || this.data.robotPlayLoading) return;
    if (!item.synced) {
      wx.showToast({ title: '该曲目尚未同步到机器人', icon: 'none' });
      return;
    }
    if (this.data.robotPlayingFile === item.robotName) {
      this.stopRobotPlayback();
      return;
    }
    this.setData({ robotPlayLoading: item.id });
    try {
      const deviceId = await this.resolveDeviceId();
      await api.command(deviceId, 'music-play', { name: item.robotName }, 15000);
      this.setData({
        robotPlayLoading: '',
        robotPlayingFile: item.robotName,
        robotPlayingTitle: item.title,
        playbackError: '',
      });
      wx.showToast({ title: '已让机器人播放', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 1000);
    } catch (err) {
      this.setData({ robotPlayLoading: '' });
      wx.showToast({ title: '机器人播放失败', icon: 'none' });
    }
  },
  async stopRobotPlayback() {
    if (this.data.robotStopLoading) return;
    this.setData({ robotStopLoading: true });
    try {
      const deviceId = await this.resolveDeviceId();
      await api.command(deviceId, 'music-stop', {}, 10000);
      this.setData({
        robotStopLoading: false, robotPlayingFile: '', robotPlayingTitle: '',
        playback: null, stopError: '',
      });
      wx.showToast({ title: '已停止', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 600);
    } catch (e) {
      this.setData({ robotStopLoading: false });
      wx.showToast({ title: '停止失败，请稍后重试', icon: 'none' });
    }
  },
  ensurePreviewAudio() {
    if (this.previewAudio) return this.previewAudio;
    const audio = wx.createInnerAudioContext({ useWebAudioImplement: false });
    audio.obeyMuteSwitch = false;
    audio.onCanplay(() => {
      if (this._previewPending) {
        this.clearPreviewTimer();
        this.setData({
          previewLoading: '',
          previewId: this._previewPending,
          previewError: '',
          previewCanRetry: false,
        });
      }
    });
    audio.onPlay(() => {
      this.clearPreviewTimer();
      this.setData({
        previewLoading: '',
        previewId: this._previewPending || this.data.previewId,
        previewError: '',
        previewCanRetry: false,
      });
    });
    audio.onTimeUpdate(() => {
      if (this._previewPending && this.data.previewLoading) {
        this.clearPreviewTimer();
        this.setData({ previewLoading: '', previewId: this._previewPending });
      }
    });
    audio.onEnded(() => this.stopPreview());
    audio.onError(() => {
      this.clearPreviewTimer();
      if (!this._previewRetryOnce && this._lastPreviewItem) {
        this._previewRetryOnce = true;
        this.setData({ previewError: '', previewLoading: this._lastPreviewItem.id, previewId: '' });
        this.refreshPreviewItem(this._lastPreviewItem)
          .then((next) => this.startPreviewItem(next, true))
          .catch(() => {
            this.setData({
              previewError: '手机试听失败：刷新签名链接后仍不可播，请稍后重试',
              previewCanRetry: true,
              previewLoading: '',
              previewId: '',
            });
          });
        return;
      }
      this.setData({
        previewError: '手机试听失败：签名流不可播或网络异常，可重试',
        previewCanRetry: true,
        previewId: '',
        previewLoading: '',
      });
      wx.showToast({ title: '试听失败', icon: 'none' });
    });
    this.previewAudio = audio;
    return audio;
  },
  clearPreviewTimer() {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
  },
  async refreshPreviewItem(item) {
    const res = await api.media();
    const source = item.kind === 'music' ? (res.music || []) : (res.audio || []);
    const index = source.findIndex((x) => String(x.id) === String(item.rawId));
    if (index < 0) throw new Error('曲目已下架或不可用');
    const next = item.kind === 'music' ? normalizeMusic(source[index], index) : normalizeAudio(source[index], index);
    if (!next.streamUrl) throw new Error('签名试听暂不可用');
    const key = item.kind === 'music' ? 'music' : 'audio';
    const list = this.data[key].map((x) => (x.id === item.id
      ? Object.assign({}, x, { streamUrl: next.streamUrl, fileUrl: next.fileUrl })
      : x));
    this.setData({ [key]: list });
    this.applyFilter();
    this._lastPreviewItem = next;
    return next;
  },
  async togglePreview(e) {
    let item = e.currentTarget.dataset.item;
    if (!item) return;
    if (this.data.previewId === item.id) {
      this.stopPreview();
      return;
    }
    this.stopPreview();
    this._previewRetryOnce = false;
    const exp = streamExp(item.streamUrl);
    if (this._forcePreviewRefresh || !item.streamUrl
      || !exp || exp < Date.now() + 60000) {
      try {
        item = await this.refreshPreviewItem(item);
        wx.showToast({ title: '链接已刷新，正在播放', icon: 'none' });
      } catch (err) {
        this.setData({
          previewError: err.message || '签名试听暂时不可用',
          previewCanRetry: true,
          previewLoading: '',
          previewId: '',
        });
        return;
      }
    }
    this._forcePreviewRefresh = false;
    await this.startPreviewItem(item, false);
  },
  startPreviewItem(item, refreshed) {
    const audio = this.ensurePreviewAudio();
    this._previewPending = item.id;
    this._lastPreviewItem = item;
    this.setData({ previewError: '', previewCanRetry: false, previewLoading: item.id, previewId: '' });
    audio.src = /^https?:\/\//.test(item.streamUrl) ? item.streamUrl : api.getBase() + item.streamUrl;
    audio.play();
    if (refreshed) wx.showToast({ title: '链接已刷新，正在播放', icon: 'none' });
    this.clearPreviewTimer();
    this.previewTimer = setTimeout(() => {
      if (this.data.previewLoading === item.id && !this.data.previewId) {
        if (!this._previewRetryOnce) {
          this._previewRetryOnce = true;
          this.setData({ previewLoading: item.id, previewError: '' });
          this.refreshPreviewItem(item)
            .then((next) => this.startPreviewItem(next, true))
            .catch(() => {});
          return;
        }
        this.setData({
          previewLoading: '',
          previewError: '试听加载超时：刷新签名链接后仍未开始播放，可重试',
          previewCanRetry: true,
        });
        try { audio.stop(); } catch (e) { /* ignore */ }
      }
    }, 10000);
    return Promise.resolve();
  },
  retryPreview() {
    if (this._lastPreviewItem) {
      this._previewRetryOnce = false;
      this._forcePreviewRefresh = true;
      this.togglePreview({ currentTarget: { dataset: { item: this._lastPreviewItem } } });
    }
  },
  stopPreview() {
    this.clearPreviewTimer();
    this._previewPending = '';
    if (this.previewAudio) {
      try { this.previewAudio.stop(); } catch (e) { /* ignore */ }
    }
    this.setData({ previewId: '', previewLoading: '' });
  },
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab === 'audio' ? 'audio' : 'music';
    if (tab === this.data.tab) return;
    const cats = (this._categories && this._categories[tab]) || [];
    this.setData({ tab, activeCategory: '', categories: cats }, () => this.applyFilter());
  },
  pickCategory(e) {
    const category = e.currentTarget.dataset.category || '';
    this.setData({ activeCategory: category }, () => this.applyFilter());
  },
  onSearch(e) { this.setData({ q: e.detail.value }, () => this.applyFilter()); },
  applyFilter() {
    const source = this.data.tab === 'music' ? this.data.music : this.data.audio;
    const q = String(this.data.q || '').trim().toLowerCase();
    const category = this.data.activeCategory;
    const visible = source.filter((item) => {
      if (category && item.category !== category) return false;
      if (!q) return true;
      return [item.title, item.artist, item.album, item.category, item.language, ...(item.tags || [])]
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
    this.setData({ visible });
  },
  retry() { this.load(); },
});
