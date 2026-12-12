<template>
  <el-drawer
    :model-value="visible"
    :title="form.id ? `编辑节目 · ${form.name}` : '新建节目'"
    size="980px"
    :close-on-click-modal="false"
    @update:model-value="$emit('update:visible', $event)"
    @open="init"
  >
    <div class="program-editor">
      <el-alert v-if="errors.length" type="error" :closable="false" show-icon style="margin-bottom: 12px">
        <template #title>校验未通过（{{ errors.length }}）</template>
        <ul class="issue-list"><li v-for="(e, i) in errors" :key="i">{{ e }}</li></ul>
      </el-alert>
      <el-alert v-if="warnings.length" type="warning" :closable="false" show-icon style="margin-bottom: 12px">
        <template #title>可保存，但需注意（{{ warnings.length }}）</template>
        <ul class="issue-list"><li v-for="(w, i) in warnings" :key="i">{{ w }}</li></ul>
      </el-alert>

      <div class="row-actions" style="margin-bottom: 10px">
        <el-tag v-if="form.source" size="small" effect="plain" :type="form.source === 'seed' ? 'info' : 'success'">{{ form.source === 'seed' ? '系统节目' : '自定义节目' }}</el-tag>
        <el-tag v-if="form.id" size="small" effect="plain">v{{ form.version }}</el-tag>
        <span class="muted" style="font-size: 12px">步骤时间从 0:00 开始；同一时刻按列表顺序执行；预览不驱动机器人。</span>
        <div class="spacer"></div>
        <el-button v-if="form.id" size="small" @click="$emit('versions', form)">版本历史</el-button>
      </div>

      <el-form label-position="top">
        <div class="grid grid-3">
          <el-form-item label="节目名称"><el-input v-model="form.name" maxlength="60" placeholder="例如：大厅迎宾礼" /></el-form-item>
          <el-form-item label="分类"><el-input v-model="form.category" maxlength="30" placeholder="例如：迎宾接待" /></el-form-item>
          <el-form-item label="封面">
            <el-select v-model="form.cover" style="width: 100%">
              <el-option v-for="c in coverOptions" :key="c.value" :label="c.label" :value="c.value" />
            </el-select>
          </el-form-item>
        </div>
        <div class="grid grid-2">
          <el-form-item label="副标题"><el-input v-model="form.subtitle" maxlength="120" placeholder="一句话说明节目亮点" /></el-form-item>
          <el-form-item label="标签（逗号分隔）"><el-input v-model="tagsText" placeholder="迎宾, 军礼, 大厅" /></el-form-item>
        </div>
        <el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="2" maxlength="1000" placeholder="适用场景与编排意图" /></el-form-item>
        <div class="grid grid-4">
          <el-form-item label="受众">
            <el-checkbox-group v-model="form.audiences">
              <el-checkbox value="b">服务站</el-checkbox>
              <el-checkbox value="c">家庭</el-checkbox>
            </el-checkbox-group>
          </el-form-item>
          <el-form-item label="时长（秒）">
            <el-input-number v-model="durationSec" :min="1" :max="1800" :step="1" style="width: 100%" />
          </el-form-item>
          <el-form-item label="最低电量 %">
            <el-input-number v-model="form.minBattery" :min="0" :max="100" :step="5" style="width: 100%" />
          </el-form-item>
          <el-form-item label="需要空间">
            <el-switch v-model="form.needSpace" active-text="是" inactive-text="否" />
          </el-form-item>
        </div>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio-button value="draft">草稿</el-radio-button>
            <el-radio-button value="published">已上架</el-radio-button>
          </el-radio-group>
          <span class="muted" style="margin-left: 12px; font-size: 12px">系统节目只能复制后编辑；保存会生成新版本。</span>
        </el-form-item>
      </el-form>

      <div class="between" style="margin: 18px 0 8px">
        <div>
          <div class="section-title">步骤时间轴</div>
          <div class="muted" style="font-size: 12px">共 {{ form.steps.length }} 步 · 点击时间轴定位步骤</div>
        </div>
        <el-button @click="addStep">添加步骤</el-button>
      </div>

      <div v-if="sortedSteps.length" class="timeline-wrap">
        <div class="timeline-track">
          <div
            v-for="(s, i) in sortedSteps"
            :key="i"
            class="timeline-node"
            :class="`type-${s.type}`"
            :style="{ left: timelinePct(s.at) + '%' }"
            :title="`${atText(s.at)} · ${typeLabel(s.type)} · ${stepLabel(s)}`"
          >
            <span class="node-dot"></span>
            <span class="node-label">{{ atText(s.at) }}</span>
          </div>
        </div>
        <div class="timeline-axis"><span>0:00</span><span>{{ dur(durationSec * 1000) }}</span></div>
      </div>

      <div class="var-help">
        <span class="muted" style="font-size: 12px">可用变量（示例预览）</span>
        <el-tag v-for="v in varOptions" :key="v.key" size="small" effect="plain" style="margin: 0 4px 4px 0">{{ varText(v.key) }} {{ v.label }}</el-tag>
      </div>

      <el-table :data="sortedSteps" size="small" max-height="380" empty-text="还没有步骤，点击“添加步骤”开始" style="margin-top: 10px">
        <el-table-column label="#" width="44"><template #default="{ $index }">{{ $index + 1 }}</template></el-table-column>
        <el-table-column label="时间" width="120">
          <template #default="{ row }">
            <el-input-number :model-value="row.at / 1000" :min="0" :max="1800" :step="0.5" size="small" controls-position="right" style="width: 100%" @update:model-value="(v) => setAt(row, v)" />
          </template>
        </el-table-column>
        <el-table-column label="类型" width="112">
          <template #default="{ row }">
            <el-select v-model="row.type" size="small" @change="onTypeChange(row)">
              <el-option v-for="t in typeOptions" :key="t.value" :label="t.label" :value="t.value" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="内容" min-width="320">
          <template #default="{ row }">
            <div v-if="row.type === 'say'" class="step-field">
              <el-input v-model="row.text" type="textarea" :rows="2" maxlength="300" show-word-limit :placeholder="'播报文本，支持 {{name}} / {{date}} 等变量'" />
            </div>
            <div v-else-if="row.type === 'screen'" class="step-field">
              <el-input v-model="row.text" maxlength="40" show-word-limit placeholder="屏幕字幕（≤40 字）" />
            </div>
            <div v-else-if="row.type === 'audio'" class="step-field">
              <el-select v-model="row.audioId" filterable placeholder="选择音频资源" style="width: 100%" @change="(id) => onAudio(row, id)">
                <el-option v-for="a in audioOptions" :key="a.id" :label="`${a.title || a.fileName || a.name} · ${a.category || '音频'}`" :value="a.id" />
              </el-select>
              <div class="row-actions" style="margin-top: 6px">
                <span class="muted" style="font-size: 12px">音量</span>
                <el-slider v-model="row.volume" :min="0" :max="1" :step="0.05" style="flex: 1; max-width: 220px" />
              </div>
            </div>
            <div v-else-if="row.type === 'family'" class="step-field family-hint">
              开演时播放该设备最新一条<strong>未播放</strong>的家人留言；有原声优先播原声，无音频则用文字播报；没有留言则跳过并在轨迹中写明。
            </div>
            <div v-else-if="row.type === 'policy'" class="step-field">
              <el-input v-model="row.query" maxlength="80" show-word-limit placeholder="政策主题，例如：优待证申领、就业创业补贴" />
              <div class="muted" style="font-size: 12px; margin-top: 4px">从平台已发布知识库检索标题+摘要播报，并在轨迹记录来源；未命中则跳过，不编造政策。</div>
            </div>
            <div v-else-if="row.type === 'weather'" class="step-field">
              <el-input v-model="row.city" maxlength="40" placeholder="城市（可选，留空=机构所在城市）" />
              <div class="muted" style="font-size: 12px; margin-top: 4px">Open-Meteo 实时天气 · 默认按机构城市查询 · 服务失败则跳过并写明，不伪造天气。</div>
            </div>
            <div v-else class="step-field">
              <el-select
                v-model="row.name"
                filterable
                remote
                :remote-method="(q) => loadOptions(row.type, q)"
                :loading="optionLoading[row.type]"
                placeholder="搜索目录 ID / 名称"
                style="width: 100%"
                @focus="() => loadOptions(row.type)"
                @change="(id) => onStepId(row, id)"
              >
                <el-option
                  v-for="o in options[row.type]"
                  :key="o.id"
                  :label="`${o.name}${o.id && o.id !== o.name ? ' · ' + o.id : ''}${o.custom ? '（UBX）' : ''}`"
                  :value="o.id"
                />
              </el-select>
              <div class="muted" style="font-size: 12px; margin-top: 4px">
                {{ row.custom ? 'UBX / 自定义动作：需设备已安装动作包' : '来自全量目录的可执行资源' }}
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="标签" width="150">
          <template #default="{ row }"><el-input v-model="row.label" maxlength="40" size="small" placeholder="可选" /></template>
        </el-table-column>
        <el-table-column label="操作" width="66" fixed="right">
          <template #default="{ $index }"><el-button text type="danger" size="small" @click="removeStep($index)">删除</el-button></template>
        </el-table-column>
      </el-table>

      <div class="editor-footer">
        <div class="muted" style="font-size: 12px">校验通过后可保存；发布前会再次校验，含警告的节目需要二次确认。</div>
        <div class="spacer"></div>
        <el-button @click="$emit('update:visible', false)">取消</el-button>
        <el-button @click="previewVisible = true">本地预览</el-button>
        <el-button :loading="saving" @click="validateOnly">校验</el-button>
        <el-button :loading="saving" @click="save('draft')">保存草稿</el-button>
        <el-button type="primary" :loading="saving" @click="save('published')">保存并发布</el-button>
      </div>
    </div>

    <el-dialog v-model="previewVisible" title="本地预览（不驱动机器人）" width="720px">
      <el-alert type="info" :closable="false" :title="`${dur(durationSec * 1000)} · ${form.steps.length} 步 · 最低电量 ${form.minBattery}%`" style="margin-bottom: 10px" />
      <el-table :data="sortedSteps" size="small" max-height="420">
        <el-table-column label="时间" width="80"><template #default="{ row }">{{ atText(row.at) }}</template></el-table-column>
        <el-table-column label="类型" width="90"><template #default="{ row }">{{ typeLabel(row.type) }}</template></el-table-column>
        <el-table-column label="内容" min-width="260"><template #default="{ row }">{{ stepPreview(row) }}</template></el-table-column>
      </el-table>
      <template #footer><el-button type="primary" @click="previewVisible = false">关闭</el-button></template>
    </el-dialog>
  </el-drawer>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';

const props = defineProps({
  visible: { type: Boolean, default: false },
  program: { type: Object, default: null },
});
const emit = defineEmits(['update:visible', 'saved', 'versions']);

const typeOptions = [
  { value: 'say', label: '播报' },
  { value: 'screen', label: '字幕' },
  { value: 'action', label: '动作' },
  { value: 'behavior', label: '行为' },
  { value: 'expression', label: '表情' },
  { value: 'audio', label: '音频' },
  { value: 'family', label: '家人留言' },
  { value: 'policy', label: '政策播报' },
  { value: 'weather', label: '天气播报' },
];
const coverOptions = [
  { value: 'jade', label: '墨绿 · 玉石' },
  { value: 'ink', label: '墨色 · 军旅' },
  { value: 'copper', label: '铜金 · 节日' },
  { value: 'sand', label: '沙色 · 温暖' },
];
const varOptions = [
  { key: 'name', label: '称呼（设备主人昵称）' },
  { key: 'date', label: '日期' },
  { key: 'greeting', label: '问候' },
  { key: 'weekday', label: '星期' },
  { key: 'festival', label: '节日（固定公历）' },
  { key: 'org', label: '机构' },
  { key: 'device', label: '设备名' },
  { key: 'viewer', label: '操作人' },
  { key: 'title', label: '纪念日标题' },
  { key: 'years', label: '周年' },
];
const sampleVars = {
  name: '老班长', date: '12月11日', greeting: '下午好', weekday: '星期五', festival: '',
  org: '退役军人服务站', device: '示例机器人', viewer: '家属', title: '入伍纪念', years: '5 周年',
};
const form = reactive(blankForm());
const tagsText = ref('');
const durationSec = ref(30);
const errors = ref([]);
const warnings = ref([]);
const saving = ref(false);
const previewVisible = ref(false);
const audioOptions = ref([]);
const options = reactive({ action: [], behavior: [], expression: [] });
const optionLoading = reactive({ action: false, behavior: false, expression: false });

function blankForm() {
  return {
    id: null, code: '', name: '', subtitle: '', description: '', category: '自定义',
    audiences: ['b'], tags: [], cover: 'jade', minBattery: 20, needSpace: true,
    status: 'draft', source: 'custom', version: 0,
    steps: [{ at: 0, type: 'say', text: '', label: '' }],
  };
}

const sortedSteps = computed(() => [...form.steps].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0)));

function init() {
  const p = props.program;
  if (p) {
    Object.assign(form, {
      id: p.id, code: p.code, name: p.name || '', subtitle: p.subtitle || '', description: p.description || '',
      category: p.category || '自定义', audiences: [...(p.audiences || ['b'])], tags: [...(p.tags || [])],
      cover: p.cover || 'jade', minBattery: Number(p.minBattery) || 0, needSpace: p.needSpace !== 0,
      status: p.status || 'draft', source: p.source || 'custom', version: p.version || 1,
      steps: (p.steps || []).map((s) => ({ ...s, volume: s.volume === undefined ? 0.7 : s.volume, label: s.label || '' })),
    });
    if (!form.steps.length) form.steps.push({ at: 0, type: 'say', text: '', label: '' });
    durationSec.value = Math.max(1, Math.round((Number(p.durationMs) || 30000) / 1000));
  } else {
    Object.assign(form, blankForm());
    durationSec.value = 30;
  }
  tagsText.value = (form.tags || []).join(', ');
  errors.value = [];
  warnings.value = [];
  for (const kind of Object.keys(options)) options[kind] = [];
  loadAudio();
  for (const s of form.steps) {
    if (['action', 'behavior', 'expression'].includes(s.type) && !options[s.type].length) loadOptions(s.type);
  }
}

function typeLabel(type) { return (typeOptions.find((t) => t.value === type) || {}).label || type; }
function dur(ms) { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function atText(ms) { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function timelinePct(at) { return Math.max(0, Math.min(100, ((Number(at) || 0) / Math.max(1000, durationSec.value * 1000)) * 100)); }
function stepLabel(s) { return s.label || s.text || s.name || s.title || typeLabel(s.type); }
function varText(key) { return `{{${key}}}`; }
function renderVars(text) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (m, key) => (sampleVars[key] !== undefined ? sampleVars[key] : m));
}
function stepPreview(s) {
  if (s.type === 'say' || s.type === 'screen') return renderVars(s.text) || '(空文本)';
  if (s.type === 'family') return s.label || '最新一条未播家人留言（没有则跳过）';
  if (s.type === 'policy') return `政策播报：${s.query || '(未填写主题)'}`;
  if (s.type === 'weather') return `天气播报：${s.city || '机构所在城市'}`;
  if (s.type === 'audio') { const a = audioOptions.value.find((x) => x.id === s.audioId); return a ? (a.title || a.fileName || a.name) : (s.file || '(未选择音频)'); }
  return s.name || '(未选择资源)';
}
function setAt(step, v) { step.at = Math.max(0, Math.min(1800000, Math.round((Number(v) || 0) * 1000))); }

function addStep() {
  const last = sortedSteps.value.length ? sortedSteps.value[sortedSteps.value.length - 1].at : 0;
  form.steps.push({ at: Math.min(1800000, last + 3000), type: 'say', text: '', label: '' });
}
function removeStep(index) {
  if (form.steps.length <= 1) { ElMessage.warning('至少保留一个步骤'); return; }
  form.steps.splice(index, 1);
}
function onTypeChange(step) {
  step.text = '';
  step.name = '';
  step.audioId = null;
  step.volume = 0.7;
  step.query = '';
  step.city = '';
  step.label = '';
  if (['action', 'behavior', 'expression'].includes(step.type) && !options[step.type].length) loadOptions(step.type);
}
function onStepId(step, id) {
  const item = (options[step.type] || []).find((o) => o.id === id);
  if (item) {
    step.custom = !!item.custom;
    if (!step.label) step.label = item.name;
  }
}
function onAudio(step, id) {
  const a = audioOptions.value.find((x) => x.id === id);
  if (a) {
    step.file = a.fileName || a.file_name || a.file || '';
    step.title = a.title || a.name || '';
    if (!step.volume) step.volume = 0.7;
  }
}

async function loadAudio() {
  try {
    const r = await api('/api/audio-assets');
    audioOptions.value = r.assets || [];
  } catch { /* media:read may be denied for some roles */ }
}

async function loadOptions(kind, q = '') {
  if (!['action', 'behavior', 'expression'].includes(kind)) return;
  const key = String(q || '').trim();
  optionLoading[kind] = true;
  try {
    const jobs = [api(`/api/catalog?kind=${kind}&executable=1&q=${encodeURIComponent(key)}&pageSize=50`)];
    if (kind === 'action') jobs.push(api('/api/actions'));
    const [cat, packs] = await Promise.all(jobs);
    const map = new Map();
    for (const x of cat.items || []) map.set(x.external_id, { id: x.external_id, name: x.name || x.external_id, custom: false });
    for (const p of (packs && packs.actions) || []) {
      if (!p || (p.status && p.status !== 'published')) continue;
      const id = p.sourceType === 'robot_builtin' ? (p.actionId || p.name) : p.name;
      if (!id) continue;
      if (key && !(`${p.displayName || ''} ${id}`.toLowerCase().includes(key.toLowerCase()))) continue;
      const custom = p.sourceType !== 'robot_builtin';
      if (!map.has(id)) map.set(id, { id, name: p.displayName || id, custom });
    }
    options[kind] = [...map.values()].slice(0, 80);
  } catch (e) {
    ElMessage.error(`目录加载失败：${e.message}`);
  } finally {
    optionLoading[kind] = false;
  }
}

function buildPayload(status) {
  return {
    name: form.name, subtitle: form.subtitle, description: form.description,
    category: form.category, audiences: [...form.audiences], tags: tagsText.value.split(/[,，]/).map((x) => x.trim()).filter(Boolean),
    cover: form.cover, durationMs: Math.round((Number(durationSec.value) || 1) * 1000),
    minBattery: Number(form.minBattery) || 0, needSpace: !!form.needSpace, status,
    steps: form.steps.map((s) => {
      const out = { at: Number(s.at) || 0, type: s.type };
      if (s.type === 'say' || s.type === 'screen') out.text = s.text || '';
      if (['action', 'behavior', 'expression'].includes(s.type)) { out.name = s.name || ''; if (s.type === 'action' && s.custom !== undefined) out.custom = !!s.custom; }
      if (s.type === 'audio') { if (s.audioId) out.audioId = s.audioId; else out.file = s.file || ''; out.volume = s.volume === undefined ? 0.7 : s.volume; }
      if (s.type === 'policy') out.query = s.query || '';
      if (s.type === 'weather') out.city = s.city || '';
      if (s.label) out.label = s.label;
      return out;
    }),
  };
}

function applyErrors(e) {
  errors.value = (e.data && e.data.errors) || [];
  warnings.value = (e.data && e.data.warnings) || [];
  if (!errors.value.length) errors.value = [e.message || '保存失败'];
}

async function validateOnly() {
  if (!form.id) { ElMessage.info('新节目会在保存时校验'); return; }
  saving.value = true;
  try {
    const r = await api(`/api/performances/programs/${form.id}/validate`, { method: 'POST', body: buildPayload(form.status) });
    errors.value = r.errors || [];
    warnings.value = r.warnings || [];
    if (!errors.value.length) ElMessage.success(warnings.value.length ? `校验通过（${warnings.value.length} 条警告）` : '校验通过');
  } catch (e) { applyErrors(e); }
  finally { saving.value = false; }
}

async function save(status) {
  if (!form.name.trim()) { errors.value = ['节目名称不能为空']; return; }
  if (!form.audiences.length) { errors.value = ['至少选择一个受众']; return; }
  const wantsPublish = status === 'published';
  if (wantsPublish && form.id) {
    try {
      const probe = await api(`/api/performances/programs/${form.id}/validate`, { method: 'POST', body: buildPayload('draft') });
      errors.value = probe.errors || [];
      warnings.value = probe.warnings || [];
      if (errors.value.length) return;
      if (warnings.value.length) {
        try {
          await ElMessageBox.confirm(
            `存在 ${warnings.value.length} 条警告，发布后开演可能失败或体验不完整。仍要发布？`,
            '发布前确认', { type: 'warning', confirmButtonText: '仍要发布', cancelButtonText: '返回修改' }
          );
        } catch { return; }
      }
    } catch (e) { applyErrors(e); return; }
  }
  saving.value = true;
  const wasNew = !form.id;
  try {
    const payload = buildPayload(wantsPublish && form.id ? 'published' : 'draft');
    let r = form.id
      ? await api(`/api/performances/programs/${form.id}`, { method: 'PUT', body: payload })
      : await api('/api/performances/programs', { method: 'POST', body: payload });
    const assign = (program) => {
      form.id = program.id;
      form.code = program.code;
      form.version = program.version;
      form.source = program.source;
      form.status = program.status;
      form.steps = (program.steps || []).map((s) => ({ ...s, volume: s.volume === undefined ? 0.7 : s.volume, label: s.label || '' }));
      durationSec.value = Math.max(1, Math.round((program.durationMs || 1000) / 1000));
    };
    assign(r.program);
    errors.value = [];
    warnings.value = r.warnings || [];
    emit('saved', r.program);
    if (wantsPublish && wasNew) {
      if (warnings.value.length === 0) {
        r = await api(`/api/performances/programs/${form.id}`, { method: 'PUT', body: buildPayload('published') });
        assign(r.program);
        warnings.value = r.warnings || [];
        emit('saved', r.program);
        ElMessage.success('已发布');
      } else {
        ElMessage.warning(`新节目已保存为草稿；${warnings.value.length} 条警告处理后请再发布`);
      }
    } else if (wantsPublish && warnings.value.length === 0) {
      ElMessage.success('已发布');
    } else if (wantsPublish) {
      ElMessage.warning('已发布，但仍有警告；开演失败会在演出记录中如实体现');
    } else {
      ElMessage.success(`已保存 v${form.version}`);
    }
  } catch (e) { applyErrors(e); }
  finally { saving.value = false; }
}

watch(() => [props.visible, props.program], ([visible]) => {
  if (visible) init();
});
</script>

<style scoped>
.program-editor { padding: 0 4px 16px; }
.issue-list { margin: 6px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.6; }
.row-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.step-field { width: 100%; }
.timeline-wrap { position: relative; padding: 18px 4px 0; }
.timeline-track { position: relative; height: 26px; border-radius: 8px; background: linear-gradient(90deg, rgba(47,107,87,.12), rgba(198,147,80,.12)); border: 1px solid rgba(47,107,87,.16); }
.timeline-node { position: absolute; top: -4px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 3px; }
.node-dot { width: 10px; height: 10px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
.node-label { font-size: 10px; color: #5c6b63; white-space: nowrap; }
.type-say .node-dot { background: #2f6b57; }
.type-screen .node-dot { background: #7a8b83; }
.type-action .node-dot { background: #c69350; }
.type-behavior .node-dot { background: #2c4a40; }
.type-expression .node-dot { background: #d9c9a6; }
.type-audio .node-dot { background: #4a7aa8; }
.type-family .node-dot { background: #b56576; }
.type-policy .node-dot { background: #6a7f4f; }
.type-weather .node-dot { background: #4a7aa8; }
.timeline-axis { display: flex; justify-content: space-between; font-size: 10px; color: #8a958f; margin-top: 4px; }
.var-help { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.family-hint { padding: 8px 10px; border-radius: 8px; background: #fbf7ef; color: #7b6a55; font-size: 12px; line-height: 1.6; }
.editor-footer { display: flex; align-items: center; gap: 8px; margin-top: 16px; padding-top: 12px; border-top: 1px solid #ece8df; flex-wrap: wrap; }
:deep(.el-drawer__body) { padding-top: 8px; }
</style>
