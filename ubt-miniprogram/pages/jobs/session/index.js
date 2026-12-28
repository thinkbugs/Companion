const api = require('../../../utils/api');
const util = require('../../../utils/util');
const jutil = require('../../../utils/jobs-util');
const mock = require('../../../utils/jobs-mock');
const role = require('../../../utils/role');

const ACTIVE = ['created', 'planning', 'running', 'waiting_approval', 'paused'];

function isActive(status) { return ACTIVE.indexOf(status) >= 0; }

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    id: '',
    loading: true,
    error: '',
    demo: false,
    session: null,
    device: null,
    status: '',
    statusText: '',
    tone: '',
    elapsedText: '—',
    steps: [],
    tools: [],
    timeline: [],
    artifacts: [],
    progressPct: 0,
    doneCount: 0,
    frameOn: false,
    framePath: '',
    frameError: '',
    frameUpdatedText: '',
    frameAttempts: 0,
    busy: '',
    pendingApproval: null,
    readOnly: false,
    pollError: '',
    artifactError: '',
    exportOpen: false,
    exportText: '',
    exportPreview: '',
    exportFilename: '',
    exportSize: 0,
    exportSavedPath: '',
    exportCopied: false,
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
    this.setData({ id: (options && options.id) || '' });
    this.lastSeq = 0;
    this.frameSlot = 0;
    this.rawApprovals = [];
    this.load();
  },
  onShow() {
    if (!role.isStaffNow()) return;
    if (this.data.session) {
      if (!this.data.readOnly) this.startPolling();
      this.refreshSessionQuiet();
      this.fetchEvents();
    }
    if (this.data.frameOn && this.data.device) this.startFrames();
  },
  onHide() {
    this.stopPolling();
    this.stopFrames();
  },
  onUnload() {
    this.stopPolling();
    this.stopFrames();
    this.stopAudio();
  },
  isDemoId(id) { return jutil.isDevelop() && String(id).indexOf('demo_') === 0; },
  async load() {
    if (!role.isStaffNow()) return;
    const id = this.data.id;
    if (!id) { this.setData({ loading: false, error: '缺少会话编号' }); return; }
    this.setData({ loading: true, error: '' });

    let session = null;
    let demo = false;
    if (this.isDemoId(id)) {
      const rec = mock.session(id);
      session = rec ? Object.assign(jutil.normalizeSession(rec), { elapsedMs: rec.elapsedMs }) : null;
      demo = !!session;
      this.rawApprovals = [];
    } else {
      try {
        const res = await api.jobSession(id);
        const rawSession = jutil.objOf(res, 'session') || {};
        this.rawApprovals = Array.isArray(rawSession.approvals) ? rawSession.approvals : [];
        session = jutil.normalizeSession(rawSession);
      } catch (e) {
        if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
          const rec = mock.session(id);
          session = rec ? Object.assign(jutil.normalizeSession(rec), { elapsedMs: rec.elapsedMs }) : null;
          demo = !!session;
        }
        if (!session) {
          this.setData({ loading: false, error: (e && e.message) || '会话加载失败' });
          return;
        }
      }
    }
    if (!session) { this.setData({ loading: false, error: '会话不存在或已过期' }); return; }
    if (session.approval) {
      const ap = jutil.normalizeApproval(session.approval);
      if (ap && ap.status === 'pending') this.pendingApproval = ap;
    }

    let device = null;
    const devices = (getApp().globalData.devices || []);
    device = devices.find((d) => Number(d.id) === Number(session.deviceId)) || null;
    if (!device && session.deviceId) {
      try {
        const res = await api.devices();
        const list = res.devices || [];
        getApp().setDevices(list);
        device = list.find((d) => Number(d.id) === Number(session.deviceId)) || null;
      } catch (e) { /* 设备信息可缺失 */ }
    }

    this.setData({ demo, device });
    if (!demo && (session.jobName === '岗位会话' || !session.jobCode)) {
      try {
        const res = await api.jobs();
        const job = jutil.listOf(res, 'jobs').map(jutil.normalizeJob)
          .find((j) => Number(j.id) === Number(session.jobId));
        if (job) {
          session.jobName = job.name;
          session.jobCode = job.code;
        }
      } catch (e) { /* 名称缺失不影响工作台 */ }
    }
    this.applySession(session);
    if (session.steps && session.steps.length) {
      this.setData({ steps: session.steps });
      this.recomputeProgress(session.steps, session);
    }

    let artifacts = [];
    let artifactError = '';
    if (!demo) {
      try {
        const res = await api.jobArtifacts(id);
        artifacts = jutil.listOf(res, 'artifacts').map((a) => this.normalizeArtifact(a));
      } catch (e) {
        artifactError = (e && (e.message || e.error)) || '证据加载失败';
      }
    }
    this.setData({ artifacts, artifactError, loading: false });
    this.downloadArtifactImages();

    this.lastSeq = 0;
    await this.fetchEvents();
    if (!this.data.readOnly) this.startPolling();
  },
  parseArtifactMeta(a) {
    let meta = a.meta;
    if (!meta && a.meta_json) {
      if (typeof a.meta_json === 'object') meta = a.meta_json;
      else {
        try { meta = JSON.parse(a.meta_json); } catch (e) { meta = {}; }
      }
    }
    return meta && typeof meta === 'object' ? meta : {};
  },
  normalizeArtifact(a) {
    const item = a || {};
    const meta = this.parseArtifactMeta(item);
    const kind = item.kind || 'file';
    const createdAt = item.createdAt || item.created_at || 0;
    const w = Number(meta.w || meta.width) || 0;
    const h = Number(meta.h || meta.height) || 0;
    return {
      id: String(item.id || ''),
      kind,
      url: item.url || item.mediaUrl || item.media_url || '',
      name: item.name || item.title || ({ image: '现场图片', transcript: '访客回答转写', audio: '录音', video: '视频', json: '结构化记录' }[kind] || '证据'),
      createdAt,
      createdAtText: jutil.timeText(createdAt),
      meta,
      transcript: typeof meta.transcript === 'string' ? meta.transcript : '',
      timedOut: meta.timedOut === true || meta.timedOut === 'true',
      question: meta.question || '',
      confidence: meta.confidence === undefined ? null : meta.confidence,
      frameId: meta.frameId || '',
      resolution: w && h ? (w + '×' + h) : '',
      detectionCount: Array.isArray(meta.detections) ? meta.detections.length : 0,
      localPath: '',
      imageLoading: kind === 'image',
      imageError: '',
    };
  },
  updateArtifact(id, patch) {
    const list = (this.data.artifacts || []).map((a) => (a.id === id ? Object.assign({}, a, patch) : a));
    this.setData({ artifacts: list });
  },
  downloadArtifactImages() {
    (this.data.artifacts || []).forEach((a) => {
      if (a.kind === 'image' && !a.localPath && !a.imageError) this.fetchArtifactImage(a.id);
    });
  },
  async fetchArtifactImage(id) {
    this.updateArtifact(id, { imageLoading: true, imageError: '' });
    try {
      const localPath = await api.downloadJobArtifact(id);
      this.updateArtifact(id, { localPath, imageLoading: false, imageError: '' });
    } catch (e) {
      this.updateArtifact(id, { imageLoading: false, imageError: (e && (e.message || e.error)) || '图片加载失败' });
    }
  },
  retryArtifactImage(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    this.fetchArtifactImage(id);
  },
  retryArtifacts() {
    if (this.data.demo) return;
    this.setData({ artifactError: '' });
    api.jobArtifacts(this.data.id).then((res) => {
      const artifacts = jutil.listOf(res, 'artifacts').map((a) => this.normalizeArtifact(a));
      this.setData({ artifacts, artifactError: '' });
      this.downloadArtifactImages();
    }).catch((e) => {
      this.setData({ artifactError: (e && (e.message || e.error)) || '证据加载失败' });
    });
  },
  buildReport() {
    const s = this.data.session || {};
    const steps = (this.data.steps || []).map((st) => ({
      seq: st.seq, kind: st.kind, kindText: st.kindText || jutil.stepKindText(st.kind),
      title: st.title, status: st.status, error: st.error || '',
    }));
    const rawApprovals = (this.rawApprovals || []).map((a) => jutil.normalizeApproval(a)).filter(Boolean);
    if (!rawApprovals.length && (this.data.pendingApproval || s.approval)) {
      const pending = jutil.normalizeApproval(this.data.pendingApproval || s.approval);
      if (pending) rawApprovals.push(pending);
    }
    const approvals = rawApprovals.map((a) => ({
      id: a.id, sessionId: a.sessionId, title: a.title, detail: a.detail,
      status: a.status, riskLevel: a.riskLevel, requestedAt: a.requestedAt,
      expiresAt: a.expiresAt, decidedAt: a.decidedAt, decidedBy: a.decidedBy, decisionNote: a.decisionNote,
    }));
    const artifacts = (this.data.artifacts || []).map((a) => ({
      id: a.id, kind: a.kind, createdAt: a.createdAt, meta: a.meta || {},
    }));
    const startedAt = Number(s.startedAt) || 0;
    const endedAt = Number(s.endedAt) || 0;
    return {
      exportedAt: new Date().toISOString(),
      summary: {
        id: s.id || this.data.id,
        jobName: s.jobName || '',
        jobCode: s.jobCode || '',
        deviceId: s.deviceId || 0,
        deviceName: s.deviceName || (this.data.device && this.data.device.name) || '',
        status: s.status || this.data.status || '',
        statusText: jutil.statusText(s.status || this.data.status || ''),
        goal: s.goal || '',
        params: s.params || {},
        startedAt,
        endedAt,
        durationMs: startedAt ? Math.max(0, (endedAt || Date.now()) - startedAt) : 0,
        error: s.error || (this.data.session && this.data.session.error) || '',
      },
      steps,
      approvals,
      artifacts,
    };
  },
  openExport() {
    const report = this.buildReport();
    const text = JSON.stringify(report, null, 2);
    const sid = String(report.summary.id || 'session').slice(0, 8);
    const preview = text.length > 2400 ? (text.slice(0, 2400) + '\n…（完整内容共 ' + text.length + ' 字符）') : text;
    this.setData({
      exportOpen: true,
      exportText: text,
      exportPreview: preview,
      exportFilename: 'job-report-' + sid + '.json',
      exportSize: text.length,
      exportSavedPath: '',
      exportCopied: false,
    });
  },
  closeExport() { this.setData({ exportOpen: false }); },
  copyExport() {
    if (!this.data.exportText) this.openExport();
    const text = this.data.exportText;
    wx.setClipboardData({
      data: text,
      success: () => { this.setData({ exportCopied: true }); wx.showToast({ title: '已复制 JSON', icon: 'success' }); },
      fail: (err) => util.toastError({ message: (err && err.errMsg) || '复制失败' }),
    });
  },
  saveExport() {
    if (!this.data.exportText) this.openExport();
    const text = this.data.exportText;
    if (!text) return;
    const filePath = wx.env.USER_DATA_PATH + '/' + this.data.exportFilename;
    wx.getFileSystemManager().writeFile({
      filePath,
      data: text,
      encoding: 'utf8',
      success: () => {
        this.setData({ exportSavedPath: filePath });
        wx.showToast({ title: '已保存到本地', icon: 'success' });
      },
      fail: (err) => util.toastError({ message: (err && err.errMsg) || '保存失败' }),
    });
  },
  applySession(session) {
    const status = session.status || this.data.status || 'created';
    this.setData({
      session,
      status,
      statusText: jutil.statusText(status),
      tone: jutil.statusTone(status),
      elapsedText: this.elapsedText(session),
      readOnly: !isActive(status),
    });
    this.recomputeProgress(this.data.steps, session);
    if (!isActive(status)) this.stopPolling();
  },
  elapsedText(session) {
    if (!session) return '—';
    if (session.elapsedMs) return jutil.durationText(session.elapsedMs);
    const start = Number(session.startedAt) || 0;
    if (!start) return '—';
    const end = Number(session.endedAt) || (this.data.status === 'paused' ? 0 : Date.now());
    if (!end) return '—';
    return jutil.durationText(Math.max(0, end - start));
  },
  recomputeProgress(steps, session) {
    const list = steps || this.data.steps;
    const done = list.filter((s) => s.status === 'done').length;
    const total = Math.max(list.length, (session && session.stepCount) || 0);
    this.setData({
      steps: list,
      doneCount: done,
      progressPct: total ? Math.min(100, Math.round((done / total) * 100)) : 0,
    });
  },
  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(() => this.fetchEvents(), 2000);
  },
  stopPolling() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  },
  async fetchEvents() {
    if (this.eventsBusy) return;
    this.eventsBusy = true;
    try {
      let events = [];
      if (this.data.demo) {
        events = mock.eventsSince(this.data.id, this.lastSeq);
      } else {
        const res = await api.jobEvents(this.data.id, this.lastSeq);
        events = jutil.listOf(res, 'events').map(jutil.normalizeEvent);
      }
      if (events.length) this.absorbEvents(events);
      if (this.data.pollError) this.setData({ pollError: '' });
      if (this.data.session) {
        this.setData({ elapsedText: this.elapsedText(this.data.session) });
      }
      if (this.data.demo) {
        const rec = mock.session(this.data.id);
        if (rec) this.applySession(Object.assign({}, jutil.normalizeSession(rec), { elapsedMs: rec.elapsedMs }));
      }
    } catch (e) {
      const msg = (e && (e.message || e.error)) || '网络不可达';
      this.setData({ pollError: this.data.pollError === msg ? msg : msg });
    } finally {
      this.eventsBusy = false;
    }
  },
  absorbEvents(events) {
    const steps = (this.data.steps || []).slice();
    const tools = (this.data.tools || []).slice();
    const timeline = (this.data.timeline || []).slice();
    let status = this.data.status;
    let errorText = '';
    events.forEach((raw) => {
      const e = raw.payload !== undefined ? raw : jutil.normalizeEvent(raw);
      if (e.seq > this.lastSeq) this.lastSeq = e.seq;
      const p = e.payload || {};
      if (e.type === 'status' && p.status) {
        status = p.status;
      } else if (e.type === 'error') {
        const isToolError = !!(p.tool || p.toolCallId);
        if (isToolError) {
          tools.push({
            key: 't' + e.seq,
            tool: p.tool || 'tool',
            argsText: '',
            status: 'failed',
            riskText: '',
            latencyText: '',
            error: p.error || p.message || '工具调用失败',
          });
        } else {
          status = 'failed';
          errorText = p.error || p.message || '会话执行失败';
        }
      } else if (e.type === 'step') {
        const step = p.step || p;
        const seq = Number(step.seq) || 0;
        const idx = steps.findIndex((s) => s.seq === seq);
        const base = idx >= 0 ? steps[idx] : {};
        const kind = step.kind || base.kind || 'act';
        const merged = {
          seq,
          kind,
          kindText: jutil.stepKindText(kind),
          title: step.title || base.title || ('步骤 ' + seq),
          status: step.status || base.status || 'running',
          error: step.error || base.error || '',
        };
        if (idx >= 0) steps[idx] = Object.assign({}, base, merged);
        else steps.push(merged);
      } else if (e.type === 'tool') {
        tools.push({
          key: 't' + e.seq,
          tool: p.tool || p.name || 'tool',
          argsText: this.argsText(p.args),
          status: p.status || 'done',
          riskText: p.riskLevel && p.riskLevel !== 'low' ? jutil.riskText(p.riskLevel) : '',
          latencyText: p.latencyMs ? p.latencyMs + 'ms' : '',
          error: p.error || '',
        });
      } else if (e.type === 'approval') {
        const ap = jutil.normalizeApproval(p.approval || p);
        if (ap && ap.id) {
          if (ap.status === 'pending') {
            this.pendingApproval = ap;
            status = 'waiting_approval';
          } else if (this.pendingApproval && this.pendingApproval.id === ap.id) {
            this.pendingApproval = null;
          }
        }
      }
      timeline.push({
        key: 'e' + e.seq,
        type: e.type,
        typeText: jutil.EVENT_TYPE[e.type] || e.type || '事件',
        text: this.summarize(e),
        timeText: util.fmtTime(e.createdAt),
      });
    });
    steps.sort((a, b) => a.seq - b.seq);
    const dedup = [];
    const seen = {};
    tools.forEach((t) => { if (!seen[t.key]) { seen[t.key] = 1; dedup.push(t); } });
    this.setData({
      tools: dedup.slice(-14),
      timeline: timeline.slice(-30),
      pendingApproval: this.pendingApproval || null,
      session: errorText && this.data.session
        ? Object.assign({}, this.data.session, { error: errorText })
        : this.data.session,
    });
    this.recomputeProgress(steps, this.data.session);
    if (status && status !== this.data.status) {
      const fake = Object.assign({}, this.data.session || {}, { status });
      this.setData({
        status,
        statusText: jutil.statusText(status),
        tone: jutil.statusTone(status),
        readOnly: !isActive(status),
      });
      if (!isActive(status)) {
        this.stopPolling();
        this.refreshSessionQuiet();
      } else if (!this.pollTimer) {
        this.startPolling();
      }
      this.recomputeProgress(this.data.steps, fake);
    }
  },
  argsText(args) {
    if (!args || typeof args !== 'object') return '';
    const keys = Object.keys(args).slice(0, 3);
    return keys.map((k) => k + ':' + (typeof args[k] === 'object' ? '…' : args[k])).join(' ');
  },
  summarize(e) {
    const p = e.payload || {};
    if (e.type === 'status') return p.title || jutil.statusText(p.status);
    if (e.type === 'step') { const s = p.step || p; return (jutil.stepKindText(s.kind) || '步骤') + ' · ' + (s.title || '') + ' · ' + (s.status || ''); }
    if (e.type === 'tool') return (p.tool || '工具') + ' · ' + (p.status || '') + (p.latencyMs ? ' · ' + p.latencyMs + 'ms' : '');
    if (e.type === 'observation') return (p.kind || '观察') + (p.summary ? ' · ' + p.summary : '');
    if (e.type === 'approval') { const a = p.approval || p; return '审批 · ' + (a.title || '') + ' · ' + (a.status || ''); }
    if (e.type === 'artifact') return '证据 · ' + (p.kind || '');
    if (e.type === 'error') return p.message || p.error || '错误';
    return e.type || '';
  },
  async refreshSessionQuiet() {
    if (this.data.demo) return;
    try {
      const res = await api.jobSession(this.data.id);
      const s = jutil.normalizeSession(jutil.objOf(res, 'session'));
      if (s) this.applySession(s);
    } catch (e) { /* ignore */ }
  },
  toggleFrame() {
    if (this.data.frameOn) { this.stopFrames(); this.setData({ frameOn: false }); return; }
    if (this.data.demo) { wx.showToast({ title: '演示会话不提供画面', icon: 'none' }); return; }
    if (!this.data.device) { wx.showToast({ title: '设备未绑定', icon: 'none' }); return; }
    this.frameAttempts = 0;
    this.setData({ frameOn: true, frameError: '', frameAttempts: 0 });
    this.startFrames();
  },
  startFrames() {
    this.stopFrames();
    if (!this.data.frameOn || this.data.demo) return;
    this.captureFrame();
    this.frameTimer = setInterval(() => this.captureFrame(), 2500);
  },
  stopFrames() {
    if (this.frameTimer) { clearInterval(this.frameTimer); this.frameTimer = null; }
    this.frameBusy = false;
  },
  async captureFrame() {
    const d = this.data.device;
    if (!d || !this.data.frameOn || this.frameBusy) return;
    this.frameBusy = true;
    this.frameAttempts = (this.frameAttempts || 0) + 1;
    try {
      const buf = await api.visionSnapshot(d.id);
      const slot = this.frameSlot ? 0 : 1;
      this.frameSlot = slot;
      const file = `${wx.env.USER_DATA_PATH}/job-frame-${slot}.jpg`;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({ filePath: file, data: buf, success: resolve, fail: reject });
      });
      this.setData({ framePath: file, frameError: '', frameUpdatedText: '刚刚', frameAttempts: this.frameAttempts });
    } catch (e) {
      const message = (e && e.message) || '画面暂不可用';
      this.setData({
        frameError: this.data.framePath ? ('画面更新失败，显示上一帧（' + message + '）') : message,
        frameAttempts: this.frameAttempts,
      });
    } finally {
      this.frameBusy = false;
    }
  },
  refreshFrame() { if (!this.data.frameOn) return; this.setData({ frameError: '' }); this.captureFrame(); },
  async sessionAction(name) {
    if (this.data.busy) return;
    const labels = { pause: '正在暂停', resume: '正在恢复', cancel: '正在停止' };
    this.setData({ busy: labels[name] || '处理中' });
    try {
      let s;
      if (this.data.demo) {
        const rec = mock.action(this.data.id, name);
        s = Object.assign(jutil.normalizeSession(rec), { elapsedMs: rec.elapsedMs });
      } else {
        const res = await api.jobSessionAction(this.data.id, name);
        s = jutil.normalizeSession(jutil.objOf(res, 'session'));
        if (!s) { await this.refreshSessionQuiet(); }
      }
      if (s) this.applySession(s);
      else { this.lastSeq = 0; await this.fetchEvents(); }
      wx.showToast({ title: name === 'pause' ? '已暂停' : name === 'resume' ? '已恢复' : '已停止', icon: 'success' });
      if (name === 'resume') this.startPolling();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  pause() { this.sessionAction('pause'); },
  resume() { this.sessionAction('resume'); },
  stop() {
    wx.showModal({
      title: '停止岗位',
      content: '停止后本次会话结束，已完成的步骤会保留在记录中。',
      confirmText: '停止',
      confirmColor: '#a8423a',
      success: (r) => { if (r.confirm) this.sessionAction('cancel'); },
    });
  },
  emergency() {
    wx.showModal({
      title: '急停',
      content: '立即停止机器人动作并结束本次岗位会话？',
      confirmText: '急停',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ busy: '正在急停' });
        try {
          if (this.data.device && !this.data.demo) {
            try {
              await api.openDeviceCommand(this.data.device.id, { type: 'stop' }, 15000);
            } catch (e) {
              await api.remoteStop(this.data.device.id);
            }
          }
          if (isActive(this.data.status)) {
            if (this.data.demo) mock.action(this.data.id, 'cancel');
            else await api.jobSessionAction(this.data.id, 'cancel');
          }
          wx.showToast({ title: '已急停', icon: 'success' });
          this.setData({ status: 'aborted', statusText: jutil.statusText('aborted'), tone: 'danger', readOnly: true });
          this.stopPolling();
          this.refreshSessionQuiet();
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ busy: '' });
        }
      },
    });
  },
  takeover() {
    wx.showModal({
      title: '人工接管',
      content: '暂停岗位并通知服务站人工接管？机器人会停在当前步骤等待人工处理。',
      confirmText: '请求接管',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ busy: '正在请求接管' });
        try {
          if (isActive(this.data.status)) {
            if (this.data.demo) mock.action(this.data.id, 'pause');
            else await api.jobSessionAction(this.data.id, 'pause');
          }
          if (this.data.device && !this.data.demo) {
            await api.requestHandoff(this.data.device.id, 'job_takeover', '岗位会话 ' + this.data.id + ' 请求人工接管').catch(() => null);
          }
          wx.showToast({ title: '已请求人工接管', icon: 'none' });
          await this.refreshSessionQuiet();
          this.lastSeq = 0;
          await this.fetchEvents();
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ busy: '' });
        }
      },
    });
  },
  async decide(e) {
    const decision = e.currentTarget.dataset.decision;
    const ap = this.data.pendingApproval;
    if (!ap || !decision) return;
    this.setData({ busy: '正在提交审批' });
    try {
      if (this.data.demo) mock.decide(ap.id, decision, '');
      else await api.decideApproval(ap.id, decision, '');
      this.pendingApproval = null;
      this.setData({ pendingApproval: null });
      wx.showToast({ title: decision === 'approved' ? '已同意' : '已拒绝', icon: 'success' });
      this.lastSeq = 0;
      await this.fetchEvents();
      await this.refreshSessionQuiet();
      if (!this.data.readOnly) this.startPolling();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  goApprovals() { wx.navigateTo({ url: '/pages/jobs/approvals/index' }); },
  playAudio(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) { wx.showToast({ title: '证据链接不可用', icon: 'none' }); return; }
    this.stopAudio();
    this.stopAudioCtx = wx.createInnerAudioContext ? wx.createInnerAudioContext() : null;
    if (!this.stopAudioCtx) return;
    this.stopAudioCtx.src = url;
    this.stopAudioCtx.onError(() => wx.showToast({ title: '录音无法播放（可能需要登录鉴权）', icon: 'none' }));
    this.stopAudioCtx.play();
  },
  stopAudio() {
    if (this.stopAudioCtx) {
      try { this.stopAudioCtx.stop(); } catch (e) { /* ignore */ }
      try { this.stopAudioCtx.destroy(); } catch (e) { /* ignore */ }
      this.stopAudioCtx = null;
    }
  },
  previewArtifact(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : '';
    const list = (this.data.artifacts || []).filter((a) => a.kind === 'image' && a.localPath);
    const hit = list.find((a) => a.id === id);
    if (!hit) { wx.showToast({ title: '图片尚未加载完成', icon: 'none' }); return; }
    wx.previewImage({ current: hit.localPath, urls: list.map((a) => a.localPath) });
  },
});
