<template>
  <div>
    <div class="page-head">
      <div>
        <h2>节目库</h2>
        <p>单机节目 + 定时排期 + 多机同演；覆盖迎宾、政策、招聘、讲解、反诈、陪伴等场景</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('orchestrations:write')" type="primary" @click="openNewProgram">新建节目</el-button>
      <el-button v-if="auth.can('orchestrations:write')" @click="openSchedule">新增排期</el-button>
      <el-button v-if="auth.can('orchestrations:write')" @click="openGroup">多机同演</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">节目</div><div class="stat-value">{{ programs.length }}</div><div class="stat-hint">已上架 {{ published }} · 分类 {{ categories.length }}</div></div>
      <div class="card stat"><div class="stat-label">排期</div><div class="stat-value">{{ schedules.length }}</div><div class="stat-hint">启用 {{ enabledSchedules }}</div></div>
      <div class="card stat"><div class="stat-label">当前设备</div><div class="stat-value" style="font-size: 18px">{{ device ? device.name : '未选择' }}</div><div class="stat-hint">{{ device ? (device.online ? '在线' : '离线') + ' · ' + (device.battery === null ? '电量未知' : device.battery + '%') : '选择设备后显示可演状态' }}</div></div>
      <div class="card stat"><div class="stat-label">演出记录</div><div class="stat-value">{{ runs.length }}</div><div class="stat-hint">最近 30 次</div></div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div class="row-actions" style="margin-bottom: 12px">
        <el-select v-model="deviceId" clearable placeholder="选择设备" style="width: 220px" @change="load">
          <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.sn}`" :value="d.id" />
        </el-select>
        <el-select v-model="category" clearable placeholder="全部分类" style="width: 180px">
          <el-option v-for="c in categories" :key="c" :label="c" :value="c" />
        </el-select>
        <span class="muted" style="font-size: 12px">预览不执行动作；试播/排期会真实驱动机器人，低电量会被拒绝。</span>
      </div>
      <el-table :data="filteredPrograms" size="default" empty-text="暂无节目" max-height="520">
        <el-table-column label="节目" min-width="220">
          <template #default="{ row }">
            <div style="display: flex; gap: 10px; align-items: center">
              <div class="cover-badge" :class="'cover-' + (row.cover || 'jade')">{{ glyph(row.category) }}</div>
              <div>
                <b>{{ row.name }}</b>
                <div class="muted" style="font-size: 12px">{{ row.subtitle }}<span v-if="row.source === 'custom'"> · 自定义 v{{ row.version }}</span></div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="分类" width="110"><template #default="{ row }">{{ row.category }}</template></el-table-column>
        <el-table-column label="受众" width="120"><template #default="{ row }">{{ audienceText(row.audiences) }}</template></el-table-column>
        <el-table-column label="时长" width="80"><template #default="{ row }">{{ dur(row.durationMs) }}</template></el-table-column>
        <el-table-column label="门槛" width="130">
          <template #default="{ row }">
            <div>电量 ≥{{ row.minBattery }}%</div>
            <div class="muted" style="font-size: 12px">{{ row.needSpace ? '需要空间' : '纯语音' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="步骤" width="70"><template #default="{ row }">{{ row.stepCount }}</template></el-table-column>
        <el-table-column label="可演" width="140">
          <template #default="{ row }">
            <el-tag v-if="row.eligibility" size="small" :type="row.eligibility.eligible ? 'success' : 'danger'">{{ row.eligibility.eligible ? '可开演' : row.eligibility.reason }}</el-tag>
            <span v-else class="muted" style="font-size: 12px">选择设备</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="{ row }"><el-tag size="small" :type="row.status === 'published' ? 'success' : 'info'">{{ row.status === 'published' ? '已上架' : '草稿' }}</el-tag></template>
        </el-table-column>
        <el-table-column label="操作" width="250" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="openSteps(row)">流程</el-button>
            <el-button size="small" @click="run(row, true)">预览</el-button>
            <el-button size="small" :disabled="!deviceId" @click="run(row, false)">试播</el-button>
            <el-dropdown trigger="click" @command="(cmd) => programCommand(cmd, row)">
              <el-button size="small" style="margin-left: 8px">更多</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="edit">{{ row.source === 'seed' ? '复制并编辑' : '编辑节目' }}</el-dropdown-item>
                  <el-dropdown-item command="duplicate">复制为自定义</el-dropdown-item>
                  <el-dropdown-item command="versions">版本历史</el-dropdown-item>
                  <el-dropdown-item command="toggle" divided>{{ row.status === 'published' ? '下架' : '上架' }}</el-dropdown-item>
                  <el-dropdown-item v-if="row.source === 'custom'" command="delete" divided>删除节目</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div class="between" style="margin-bottom: 10px">
        <div class="section-title">定时节目单</div>
        <div class="muted" style="font-size: 12px">到点自动开演；不满足电量/在线时记录为“未开演”，不伪造成功</div>
      </div>
      <el-table :data="schedules" size="small" empty-text="暂无排期">
        <el-table-column label="时间" width="80"><template #default="{ row }"><b>{{ row.timeOfDay }}</b></template></el-table-column>
        <el-table-column label="节目" width="170"><template #default="{ row }">{{ row.programName }}</template></el-table-column>
        <el-table-column label="设备" min-width="150"><template #default="{ row }">{{ row.deviceName }}</template></el-table-column>
        <el-table-column label="星期" min-width="150"><template #default="{ row }">{{ weekdayText(row.weekdays) }}</template></el-table-column>
        <el-table-column label="启用" width="80"><template #default="{ row }"><el-switch :model-value="row.enabled" @change="(v) => toggleSchedule(row, v)" /></template></el-table-column>
        <el-table-column label="最近" width="150"><template #default="{ row }">{{ row.lastRunAt ? fmt(row.lastRunAt) + ' · ' + (row.lastStatus || '-') : '未执行' }}</template></el-table-column>
        <el-table-column v-if="auth.can('orchestrations:write')" label="操作" width="190" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="runSchedule(row)">立即开演</el-button>
            <el-button size="small" @click="removeSchedule(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div class="section-title" style="margin-bottom: 10px">最近演出</div>
      <el-table :data="runs" size="small" empty-text="暂无演出">
        <el-table-column label="节目" width="160"><template #default="{ row }">{{ codeName(row.programCode) }}</template></el-table-column>
        <el-table-column label="状态" width="100"><template #default="{ row }"><el-tag size="small" :type="runType(row.status)">{{ runLabel(row.status) }}</el-tag></template></el-table-column>
        <el-table-column label="进度" width="80"><template #default="{ row }">{{ row.progress }}%</template></el-table-column>
        <el-table-column label="当前" min-width="150"><template #default="{ row }">{{ row.currentLabel || '-' }}</template></el-table-column>
        <el-table-column label="来源" width="100"><template #default="{ row }">{{ sourceLabel(row.triggerSource) }}</template></el-table-column>
        <el-table-column label="开始" width="140"><template #default="{ row }">{{ fmt(row.startedAt) }}</template></el-table-column>
        <el-table-column label="操作人" width="110"><template #default="{ row }">{{ row.actorName || '系统' }}</template></el-table-column>
        <el-table-column label="错误" min-width="160" show-overflow-tooltip><template #default="{ row }">{{ row.error || '-' }}</template></el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="scheduleVisible" title="新增节目排期" width="560px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="scheduleForm.deviceId" style="width: 100%" placeholder="选择设备">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.sn}`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="节目">
          <el-select v-model="scheduleForm.programCode" filterable style="width: 100%" placeholder="选择节目">
            <el-option v-for="p in programs.filter((x) => x.status === 'published')" :key="p.code" :label="`${p.name} · ${dur(p.durationMs)} · ≥${p.minBattery}%`" :value="p.code" />
          </el-select>
        </el-form-item>
        <el-form-item label="时间（HH:MM）"><el-input v-model="scheduleForm.timeOfDay" placeholder="10:00" /></el-form-item>
        <el-form-item label="星期">
          <el-checkbox-group v-model="scheduleForm.weekdays">
            <el-checkbox v-for="w in weekOptions" :key="w.value" :value="w.value">{{ w.label }}</el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <el-form-item label="名称（可选）"><el-input v-model="scheduleForm.name" placeholder="例如：每天上午迎宾" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="scheduleVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveSchedule">保存排期</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="groupVisible" title="多机同演" width="620px">
      <el-alert type="info" :closable="false" title="同一节目按统一时间轴在多台设备开演；不满足条件的设备会被跳过并如实列出。" style="margin-bottom: 12px" />
      <el-form label-position="top">
        <el-form-item label="节目">
          <el-select v-model="groupForm.programCode" filterable style="width: 100%" placeholder="选择节目">
            <el-option v-for="p in programs.filter((x) => x.status === 'published')" :key="p.code" :label="`${p.name} · ${dur(p.durationMs)} · ≥${p.minBattery}%`" :value="p.code" />
          </el-select>
        </el-form-item>
        <el-form-item label="设备（最多 8 台）">
          <el-select v-model="groupForm.deviceIds" multiple filterable style="width: 100%" placeholder="选择设备">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.sn}`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="同步提前量">
          <el-select v-model="groupForm.leadMs" style="width: 100%">
            <el-option label="1.5 秒" :value="1500" /><el-option label="3 秒" :value="3000" /><el-option label="5 秒" :value="5000" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="groupVisible = false">取消</el-button>
        <el-button type="primary" :loading="groupRunning" @click="runGroup">同演</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="groupResultVisible" :title="groupResult ? `多机同演 · ${codeName(groupResult.programCode)}` : '多机同演'" width="720px">
      <div class="between" style="margin-bottom: 8px">
        <el-tag :type="groupResult && groupResult.status === 'success' ? 'success' : groupResult && groupResult.status === 'partial' ? 'warning' : 'info'">
          {{ groupResult ? groupResult.status : '-' }}
        </el-tag>
        <el-button size="small" @click="refreshGroup">刷新状态</el-button>
      </div>
      <el-table :data="groupResult ? groupResult.runs : []" size="small">
        <el-table-column label="设备" width="80"><template #default="{ row }">#{{ row.deviceId }}</template></el-table-column>
        <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="runType(row.status)">{{ runLabel(row.status) }}</el-tag></template></el-table-column>
        <el-table-column label="进度" width="70"><template #default="{ row }">{{ row.progress }}%</template></el-table-column>
        <el-table-column label="当前" min-width="150"><template #default="{ row }">{{ row.currentLabel || '-' }}</template></el-table-column>
        <el-table-column label="错误" min-width="160"><template #default="{ row }">{{ row.error || '-' }}</template></el-table-column>
      </el-table>
      <template #footer><el-button type="primary" @click="groupResultVisible = false">关闭</el-button></template>
    </el-dialog>

    <el-drawer v-model="stepsVisible" :title="`节目流程 · ${current ? current.name : ''}`" size="620px">
      <el-alert type="info" :closable="false" :title="`约 ${current ? dur(current.durationMs) : '-'}；开演门槛：电量 ≥${current ? current.minBattery : '-'}%`" style="margin-bottom: 12px" />
      <el-table :data="current ? current.steps : []" size="small">
        <el-table-column label="时间" width="80"><template #default="{ row }">{{ atText(row.at) }}</template></el-table-column>
        <el-table-column label="类型" width="90"><template #default="{ row }">{{ row.type }}</template></el-table-column>
        <el-table-column label="内容" min-width="220"><template #default="{ row }">{{ row.label || row.text || row.name || '-' }}</template></el-table-column>
      </el-table>
    </el-drawer>

    <el-dialog v-model="resultVisible" :title="`${resultTitle} · ${result && result.programName}`" width="680px">
      <el-alert v-if="result && result.run.error" type="warning" :closable="false" :title="result.run.error" style="margin-bottom: 10px" />
      <el-table :data="result ? result.run.trace : []" size="small" max-height="420">
        <el-table-column label="时间" width="80"><template #default="{ row }">{{ atText(row.at) }}</template></el-table-column>
        <el-table-column label="步骤" min-width="180"><template #default="{ row }">{{ row.label }}</template></el-table-column>
        <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="row.status === 'error' ? 'danger' : row.status === 'skipped' || row.status === 'preview' ? 'info' : 'success'">{{ row.status }}</el-tag></template></el-table-column>
        <el-table-column label="详情" min-width="180" show-overflow-tooltip><template #default="{ row }">{{ row.detail || '-' }}</template></el-table-column>
      </el-table>
      <template #footer><el-button type="primary" @click="resultVisible = false">关闭</el-button></template>
    </el-dialog>

    <ProgramEditor
      v-model:visible="editorVisible"
      :program="editorProgram"
      @saved="onProgramSaved"
      @versions="openVersions"
    />

    <el-drawer v-model="versionsVisible" :title="`版本历史 · ${versionProgram ? versionProgram.name : ''}`" size="520px">
      <el-alert v-if="versionProgram && versionProgram.source === 'seed'" type="info" :closable="false" title="系统节目没有编辑版本；复制为自定义节目后可保存版本。" style="margin-bottom: 12px" />
      <el-table v-loading="versionsLoading" :data="versions" size="small" empty-text="暂无版本">
        <el-table-column label="版本" width="70"><template #default="{ row }"><b>v{{ row.version }}</b></template></el-table-column>
        <el-table-column label="状态" width="80"><template #default="{ row }"><el-tag size="small" :type="row.status === 'published' ? 'success' : 'info'">{{ row.status === 'published' ? '已上架' : '草稿' }}</el-tag></template></el-table-column>
        <el-table-column label="步骤" width="60"><template #default="{ row }">{{ row.stepCount }}</template></el-table-column>
        <el-table-column label="说明" min-width="120"><template #default="{ row }">{{ row.note || '-' }}</template></el-table-column>
        <el-table-column label="时间" width="120"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button v-if="versionProgram && versionProgram.source === 'custom'" size="small" :loading="rolling" @click="rollbackVersion(row)">回滚</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';
import ProgramEditor from '../components/ProgramEditor.vue';

const auth = useAuth();
const programs = ref([]);
const devices = ref([]);
const schedules = ref([]);
const runs = ref([]);
const deviceId = ref(null);
const category = ref('');
const stepsVisible = ref(false);
const current = ref(null);
const resultVisible = ref(false);
const result = ref(null);
const resultTitle = ref('预览');
const scheduleVisible = ref(false);
const saving = ref(false);
const groupVisible = ref(false);
const groupRunning = ref(false);
const groupResultVisible = ref(false);
const groupResult = ref(null);
const weekOptions = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' }, { value: 7, label: '周日' },
];
const scheduleForm = reactive({ deviceId: null, programCode: '', timeOfDay: '10:00', weekdays: [1, 2, 3, 4, 5], name: '' });
const groupForm = reactive({ programCode: '', deviceIds: [], leadMs: 3000 });
const editorVisible = ref(false);
const editorProgram = ref(null);
const versionsVisible = ref(false);
const versionProgram = ref(null);
const versions = ref([]);
const versionsLoading = ref(false);
const rolling = ref(false);

const published = computed(() => programs.value.filter((p) => p.status === 'published').length);
const categories = computed(() => [...new Set(programs.value.map((p) => p.category))]);
const enabledSchedules = computed(() => schedules.value.filter((s) => s.enabled).length);
const device = computed(() => devices.value.find((d) => d.id === deviceId.value) || null);
const filteredPrograms = computed(() => (category.value ? programs.value.filter((p) => p.category === category.value) : programs.value));

function glyph(cat) { return { 迎宾接待: '礼', 分流引导: '分', 政策服务: '策', 招聘就业: '聘', 军体拳: '拳', 仪式活动: '仪', 讲解导览: '讲', 安全反诈: '防', 等候服务: '候', 满意度: '评', 活动暖场: '暖', 日常陪伴: '伴', 节日祝福: '福', 生日纪念: '生', 音乐律动: '律', 健康提醒: '健', 学习助老: '学', 亲子互动: '亲', 睡前陪伴: '眠', 合影互动: '影' }[cat] || '演'; }
function audienceText(a) { const list = a || []; if (list.includes('b') && list.includes('c')) return '服务站 · 家庭'; return list.includes('b') ? '服务站' : '家庭'; }
function dur(ms) { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function atText(ms) { const s = Math.round((ms || 0) / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
function fmt(ts) { if (!ts) return '-'; const d = new Date(ts); return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
function codeName(code) { return (programs.value.find((p) => p.code === code) || {}).name || code; }
function weekdayText(days) { return (days || []).map((d) => (weekOptions.find((w) => w.value === d) || {}).label || d).join('、'); }
function runLabel(s) { return { preview: '预览', running: '演出中', success: '完成', partial: '部分完成', error: '失败', cancelled: '已停止', blocked: '未开演', scheduled: '待开演' }[s] || s; }
function runType(s) { return s === 'error' || s === 'blocked' ? 'danger' : s === 'partial' ? 'warning' : s === 'success' ? 'success' : 'info'; }
function sourceLabel(s) { return { schedule: '定时', schedule_manual: '排期手动', group: '多机', manual: '手动', preview: '预览' }[s] || s || '手动'; }

async function load() {
  try {
    const [p, d] = await Promise.all([
      api('/api/performances' + (deviceId.value ? `?deviceId=${deviceId.value}` : '')),
      api('/api/devices'),
    ]);
    programs.value = p.programs || [];
    devices.value = d.devices || [];
    const [s, r] = await Promise.all([
      api('/api/performance-schedules' + (deviceId.value ? `?deviceId=${deviceId.value}` : '')),
      deviceId.value ? api('/api/performance-runs?deviceId=' + deviceId.value) : Promise.resolve({ runs: [] }),
    ]);
    schedules.value = s.schedules || [];
    runs.value = r.runs || [];
  } catch (e) { ElMessage.error(e.message); }
}

function openSteps(row) { current.value = row; stepsVisible.value = true; }

async function run(row, preview) {
  if (!deviceId.value) { ElMessage.warning('请先选择设备'); return; }
  try {
    const r = await api(`/api/performances/${row.code}/run`, { method: 'POST', body: { deviceId: deviceId.value, preview: !!preview } });
    resultTitle.value = preview ? '预览' : '试播';
    result.value = { programName: row.name, run: r.run };
    resultVisible.value = true;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function toggle(row) {
  try {
    await api('/api/performances/' + row.id, { method: 'PATCH', body: { status: row.status === 'published' ? 'draft' : 'published' } });
    ElMessage.success(row.status === 'published' ? '已下架' : '已上架');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function openNewProgram() {
  editorProgram.value = null;
  editorVisible.value = true;
}

async function openProgramEditor(row) {
  try {
    let target = row;
    if (row.source === 'seed') {
      const r = await api(`/api/performances/programs/${row.id}/duplicate`, { method: 'POST', body: {} });
      target = r.program;
      ElMessage.success('已复制为自定义节目，保存后不影响系统节目');
      await load();
    } else {
      const r = await api(`/api/performances/programs/${row.id}`);
      target = r.program;
    }
    editorProgram.value = target;
    editorVisible.value = true;
  } catch (e) { ElMessage.error(e.message); }
}

async function duplicateProgram(row) {
  try {
    const r = await api(`/api/performances/programs/${row.id}/duplicate`, { method: 'POST', body: {} });
    ElMessage.success('已复制为自定义节目');
    await load();
    editorProgram.value = r.program;
    editorVisible.value = true;
  } catch (e) { ElMessage.error(e.message); }
}

async function removeProgram(row) {
  try {
    await ElMessageBox.confirm(`删除节目「${row.name}」及其版本记录？该操作不可撤销。`, '删除节目', { type: 'warning' });
    await api(`/api/performances/programs/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

async function openVersions(program) {
  versionProgram.value = program;
  versions.value = [];
  versionsVisible.value = true;
  versionsLoading.value = true;
  try {
    const r = await api(`/api/performances/programs/${program.id}/versions`);
    versions.value = r.versions || [];
  } catch (e) { ElMessage.error(e.message); }
  finally { versionsLoading.value = false; }
}

async function rollbackVersion(v) {
  if (!versionProgram.value) return;
  try {
    await ElMessageBox.confirm(`回滚到 v${v.version}？回滚会生成一个新版本，并置为草稿，避免直接上架。`, '回滚版本', { type: 'warning' });
    rolling.value = true;
    const r = await api(`/api/performances/programs/${versionProgram.value.id}/rollback`, { method: 'POST', body: { versionId: v.id } });
    ElMessage.success(`已回滚为草稿 v${r.program.version}`);
    versionProgram.value = r.program;
    if (editorVisible.value && editorProgram.value && editorProgram.value.id === r.program.id) editorProgram.value = r.program;
    await load();
    await openVersions(r.program);
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
  finally { rolling.value = false; }
}

function programCommand(cmd, row) {
  if (cmd === 'edit') return openProgramEditor(row);
  if (cmd === 'duplicate') return duplicateProgram(row);
  if (cmd === 'versions') return openVersions(row);
  if (cmd === 'toggle') return toggle(row);
  if (cmd === 'delete') return removeProgram(row);
  return undefined;
}

function onProgramSaved(program) {
  // 保持编辑器内部状态（含校验警告），只刷新列表；避免父级回写触发编辑器重新初始化
  void program;
  load();
}

function openSchedule() {
  scheduleForm.deviceId = deviceId.value || (devices.value[0] ? devices.value[0].id : null);
  scheduleForm.programCode = programs.value.find((p) => p.status === 'published') ? programs.value.find((p) => p.status === 'published').code : '';
  scheduleForm.timeOfDay = '10:00';
  scheduleForm.weekdays = [1, 2, 3, 4, 5];
  scheduleForm.name = '';
  scheduleVisible.value = true;
}

async function saveSchedule() {
  if (!scheduleForm.deviceId || !scheduleForm.programCode) { ElMessage.warning('请选择设备与节目'); return; }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduleForm.timeOfDay)) { ElMessage.warning('时间格式应为 HH:MM'); return; }
  saving.value = true;
  try {
    await api('/api/performance-schedules', { method: 'POST', body: { ...scheduleForm } });
    ElMessage.success('排期已保存');
    scheduleVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function toggleSchedule(row, enabled) {
  try {
    await api('/api/performance-schedules/' + row.id, { method: 'PATCH', body: { enabled } });
    row.enabled = enabled;
    ElMessage.success(enabled ? '已启用' : '已停用');
  } catch (e) { ElMessage.error(e.message); }
}

async function runSchedule(row) {
  try {
    const r = await api(`/api/performance-schedules/${row.id}/run`, { method: 'POST' });
    if (r.blocked) ElMessage.warning(r.reason || '设备当前不满足开演条件');
    else ElMessage.success('已开演');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function removeSchedule(row) {
  try {
    await ElMessageBox.confirm('删除后该排期不再自动开演。确认删除？', '删除排期', { type: 'warning' });
    await api('/api/performance-schedules/' + row.id, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch { /* cancelled */ }
}

function openGroup() {
  groupForm.programCode = programs.value.find((p) => p.status === 'published') ? programs.value.find((p) => p.status === 'published').code : '';
  groupForm.deviceIds = deviceId.value ? [deviceId.value] : [];
  groupForm.leadMs = 3000;
  groupVisible.value = true;
}

async function runGroup() {
  if (!groupForm.programCode || !groupForm.deviceIds.length) { ElMessage.warning('请选择节目与设备'); return; }
  groupRunning.value = true;
  try {
    const r = await api('/api/performance-groups/run', { method: 'POST', body: { ...groupForm } });
    groupResult.value = r.group;
    groupResultVisible.value = true;
    if (r.skipped && r.skipped.length) ElMessage.warning(`已跳过 ${r.skipped.length} 台设备`);
    groupVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { groupRunning.value = false; }
}

async function refreshGroup() {
  if (!groupResult.value) return;
  try {
    const r = await api('/api/performance-groups/' + groupResult.value.groupKey);
    groupResult.value = r.group;
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(load);
</script>

<style scoped>
.row-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.cover-badge { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; color: #fff; font-weight: 800; font-family: serif; }
.cover-jade { background: linear-gradient(150deg, #2f6b57, #12241f); }
.cover-copper { background: linear-gradient(150deg, #c69350, #7a5322); }
.cover-ink { background: linear-gradient(150deg, #2c4a40, #101f1a); }
.cover-sand { background: linear-gradient(150deg, #d9c9a6, #a8732f); }
</style>
