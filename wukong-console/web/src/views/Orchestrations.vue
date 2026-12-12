<template>
  <div>
    <div class="page-head">
      <div>
        <h2>能力编排</h2>
        <p>把触发器、条件、状态分支、多模态动作、技能、转人工与告警串成可运行的场景能力</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('orchestrations:write')" @click="importPresets">导入能力包</el-button>
      <el-button v-if="auth.can('orchestrations:write')" type="primary" @click="openCreate">新建编排</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">能力编排</div><div class="stat-value">{{ orchestrations.length }}</div><div class="stat-hint">{{ publishedCount }} 个已发布 · {{ categories }} 个类别</div></div>
      <div class="card stat"><div class="stat-label">运行次数</div><div class="stat-value">{{ totalRuns }}</div><div class="stat-hint">最近 100 条运行记录</div></div>
      <div class="card stat"><div class="stat-label">成功率</div><div class="stat-value">{{ successRate }}%</div><div class="stat-hint">成功 / 部分成功 / 失败</div></div>
      <div class="card stat"><div class="stat-label">最高优先级</div><div class="stat-value">{{ topPriority }}</div><div class="stat-hint">防诈等高危场景可抢占资源</div></div>
    </div>

    <el-tabs v-model="tab" style="margin-top: 14px">
      <el-tab-pane label="能力包" name="packs">
        <div class="card">
          <el-table :data="orchestrations" size="default" empty-text="暂无能力编排">
            <el-table-column label="编排" min-width="260">
              <template #default="{ row }">
                <div class="orch-name"><b>{{ row.name }}</b><el-tag size="small" effect="plain" :type="row.type === 'timeline' ? 'warning' : 'info'">{{ row.type === 'timeline' ? '时间轴' : '状态流' }}</el-tag></div>
                <div class="muted" style="font-size: 12px">{{ row.code }} · {{ row.sourceDoc || '自建' }}</div>
                <div class="orch-desc">{{ row.description }}</div>
              </template>
            </el-table-column>
            <el-table-column label="类别" width="110"><template #default="{ row }"><el-tag size="small" effect="plain">{{ row.category }}</el-tag></template></el-table-column>
            <el-table-column label="触发" width="130"><template #default="{ row }">{{ triggerLabel(row.triggerType) }}</template></el-table-column>
            <el-table-column label="优先级 / 冷却" width="130">
              <template #default="{ row }"><div>{{ row.priority }}</div><div class="muted" style="font-size: 12px">{{ row.cooldownSec ? row.cooldownSec + 's' : '无冷却' }}</div></template>
            </el-table-column>
            <el-table-column label="版本 / 状态" width="110">
              <template #default="{ row }"><div>v{{ row.version }}</div><el-tag size="small" :type="row.status === 'published' ? 'success' : row.status === 'disabled' ? 'info' : 'warning'">{{ statusLabel(row.status) }}</el-tag></template>
            </el-table-column>
            <el-table-column label="运行" width="110"><template #default="{ row }">{{ row.runCount || 0 }} 次<div class="muted" style="font-size: 12px">{{ row.lastRunAt ? fmt(row.lastRunAt) : '未运行' }}</div></template></el-table-column>
            <el-table-column v-if="auth.can('orchestrations:write')" label="操作" width="190" fixed="right">
              <template #default="{ row }">
                <el-button size="small" @click="openEdit(row)">编辑</el-button>
                <el-button size="small" @click="openTest(row)">试跑</el-button>
                <el-dropdown trigger="click" style="margin-left: 8px" @command="(cmd) => rowCommand(cmd, row)">
                  <el-button size="small">更多</el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-if="row.status !== 'published'" command="publish">发布</el-dropdown-item>
                      <el-dropdown-item v-else command="disable">停用</el-dropdown-item>
                      <el-dropdown-item command="remove" divided>删除</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="运行记录" name="runs">
        <div class="card">
          <el-table :data="runs" size="default" empty-text="暂无运行记录">
            <el-table-column label="时间" width="150"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column label="编排" min-width="200"><template #default="{ row }">{{ row.name || row.code }}</template></el-table-column>
            <el-table-column prop="device" label="设备" width="150" />
            <el-table-column label="触发" width="120"><template #default="{ row }">{{ triggerLabel(row.triggerType) }}</template></el-table-column>
            <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="runTag(row.status)">{{ row.status }}</el-tag></template></el-table-column>
            <el-table-column label="耗时" width="90"><template #default="{ row }">{{ row.latencyMs }}ms</template></el-table-column>
            <el-table-column prop="error" label="错误" min-width="200" show-overflow-tooltip />
            <el-table-column label="操作" width="100"><template #default="{ row }"><el-button size="small" @click="openTrace(row)">查看轨迹</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-drawer v-model="visible" :title="form.id ? `编辑编排 · ${form.name}` : '新建能力编排'" size="1080px" destroy-on-close>
      <el-tabs v-model="editTab">
        <el-tab-pane label="基本信息" name="basic">
          <div class="grid grid-3">
            <el-form-item label="名称"><el-input v-model="form.name" placeholder="如：主动感知·大厅破冰" /></el-form-item>
            <el-form-item label="编码"><el-input v-model="form.code" placeholder="proactive-presence" :disabled="!!form.id" /></el-form-item>
            <el-form-item label="类别"><el-input v-model="form.category" placeholder="主动感知 / 情感陪伴 / 安全守护…" /></el-form-item>
            <el-form-item label="类型">
              <el-select v-model="form.type" style="width: 100%">
                <el-option label="状态流（触发→条件→动作）" value="flow" />
                <el-option label="时间轴（多机/编舞）" value="timeline" />
              </el-select>
            </el-form-item>
            <el-form-item label="优先级"><el-input-number v-model="form.priority" :min="0" :max="100" style="width: 100%" /></el-form-item>
            <el-form-item label="冷却秒数"><el-input-number v-model="form.cooldownSec" :min="0" :max="86400" style="width: 100%" /></el-form-item>
          </div>
          <el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="3" /></el-form-item>
          <div class="grid grid-3">
            <el-form-item label="绑定角色（可选）">
              <el-select v-model="form.personaId" clearable style="width: 100%">
                <el-option v-for="p in personas" :key="p.id" :label="p.name" :value="p.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="所属场景（可选）">
              <el-select v-model="form.sceneId" clearable style="width: 100%">
                <el-option v-for="s in scenes" :key="s.id" :label="s.name" :value="s.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="标签">
              <el-select v-model="form.tags" multiple filterable allow-create default-first-option style="width: 100%" />
            </el-form-item>
          </div>
          <div class="grid grid-2">
            <el-form-item label="默认执行目标">
              <el-radio-group v-model="form.targetType">
                <el-radio-button value="device">单机</el-radio-button>
                <el-radio-button value="group">设备组</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="form.targetType === 'group'" label="默认设备组">
              <el-select v-model="form.targetConfig.groupId" style="width: 100%">
                <el-option v-for="g in groups" :key="g.id" :label="`${g.name}（${g.memberCount} 台）`" :value="g.id" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="来源文档"><el-input v-model="form.sourceDoc" placeholder="可选，记录需求来源" /></el-form-item>
        </el-tab-pane>

        <el-tab-pane label="触发器与条件" name="trigger">
          <div class="grid grid-2">
            <el-form-item label="触发类型">
              <el-select v-model="form.triggerType" style="width: 100%" @change="onTriggerChange">
                <el-option label="手动 / 试跑" value="manual" />
                <el-option label="ASR 关键词" value="asr_keyword" />
                <el-option label="人脸/停留感知" value="face_presence" />
                <el-option label="唤醒词" value="wake" />
                <el-option label="设备事件" value="device_event" />
                <el-option label="定时计划" value="schedule" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="form.triggerType === 'wake'" label="唤醒词"><el-input v-model="form.triggerConfig.wakeWord" /></el-form-item>
            <el-form-item v-if="form.triggerType === 'device_event'" label="事件名"><el-input v-model="form.triggerConfig.event" placeholder="fall / call / noise…" /></el-form-item>
          </div>
          <el-form-item v-if="form.triggerType === 'asr_keyword'" label="关键词">
            <el-select v-model="form.triggerConfig.keywords" multiple filterable allow-create default-first-option style="width: 100%" placeholder="安全账户、公检法、睡不着…" />
          </el-form-item>
          <div v-if="form.triggerType === 'face_presence'" class="grid grid-3">
            <el-form-item label="最低置信度"><el-input-number v-model="form.triggerConfig.minConfidence" :min="0" :max="1" :step="0.05" style="width: 100%" /></el-form-item>
            <el-form-item label="最短停留 ms"><el-input-number v-model="form.triggerConfig.dwellMs" :min="0" :max="60000" :step="100" style="width: 100%" /></el-form-item>
            <el-form-item label="最少人数"><el-input-number v-model="form.triggerConfig.personCountMin" :min="1" :max="20" style="width: 100%" /></el-form-item>
          </div>
          <div class="grid grid-3">
            <el-form-item label="生效开始时间"><el-input v-model="form.conditions.timeStart" placeholder="07:00" /></el-form-item>
            <el-form-item label="生效结束时间"><el-input v-model="form.conditions.timeEnd" placeholder="22:00" /></el-form-item>
            <el-form-item label="最低电量（可选）"><el-input-number v-model="form.conditions.minBattery" :min="0" :max="100" style="width: 100%" /></el-form-item>
          </div>
          <el-form-item label="设备必须在线"><el-switch v-model="form.conditions.requireOnline" /></el-form-item>
          <el-alert type="info" :closable="false" show-icon title="运行顺序：已发布编排按优先级从高到低匹配；命中后执行一条，冷却期内不会重复触发；手动试跑不受冷却限制。" />
        </el-tab-pane>

        <el-tab-pane label="编排流" name="flow">
          <template v-if="form.type === 'flow'">
            <p class="section-desc">按顺序执行；条件节点可以嵌套“成立/否则”分支。播报、动作会真机执行，屏幕/灯光当前记录为端侧待接入。</p>
            <FlowEditor :nodes="form.steps" :actions="actions" :expressions="expressions" :audios="audios" @change="markDirty" />
          </template>
          <template v-else>
            <div class="grid grid-3">
              <el-form-item label="BPM"><el-input-number v-model="form.timeline.bpm" :min="0" :max="240" style="width: 100%" /></el-form-item>
              <el-form-item label="总时长 ms"><el-input-number v-model="form.timeline.durationMs" :min="1000" :max="600000" :step="1000" style="width: 100%" /></el-form-item>
              <el-form-item label="轨道">
                <el-select v-model="form.timeline.tracks" multiple filterable allow-create default-first-option style="width: 100%" />
              </el-form-item>
            </div>
            <div class="timeline-strip">
              <span v-for="(cue, i) in form.timeline.cues" :key="i" class="cue-dot" :style="{ left: Math.min(100, (cue.t / Math.max(1, form.timeline.durationMs)) * 100) + '%' }" :title="`${cue.t}ms ${cue.group}`" />
            </div>
            <div class="toolbar" style="margin: 10px 0">
              <el-button size="small" @click="addCue">添加时间点</el-button>
              <span class="muted" style="font-size: 12px">多机绝对时间同步需端侧 NTP/本地倒计时；当前试跑为单机顺序预览。</span>
            </div>
            <el-table :data="form.timeline.cues" size="small">
              <el-table-column label="时间 ms" width="120"><template #default="{ row }"><el-input-number v-model="row.t" :min="0" :max="600000" :step="100" size="small" /></template></el-table-column>
              <el-table-column label="设备组" width="130"><template #default="{ row }"><el-input v-model="row.group" size="small" /></template></el-table-column>
              <el-table-column label="类型" width="110">
                <template #default="{ row }">
                  <el-select v-model="row.type" size="small" style="width: 100%">
                    <el-option label="播报" value="say" /><el-option label="动作" value="action" /><el-option label="屏幕" value="screen" /><el-option label="音频" value="audio" />
                  </el-select>
                </template>
              </el-table-column>
              <el-table-column label="内容" min-width="260">
                <template #default="{ row }">
                  <el-select v-if="row.type === 'action'" v-model="row.actionId" filterable size="small" style="width: 100%">
                    <el-option v-for="a in actions" :key="a.id" :label="`${a.displayName} · ${a.actionId || a.name}`" :value="a.actionId || a.name" />
                  </el-select>
                  <el-input v-else v-model="row.text" size="small" />
                </template>
              </el-table-column>
              <el-table-column label="操作" width="70"><template #default="{ $index }"><el-button size="small" text type="danger" @click="form.timeline.cues.splice($index, 1)">删除</el-button></template></el-table-column>
            </el-table>
          </template>
        </el-tab-pane>

        <el-tab-pane label="约束与提示" name="guardrails">
          <el-form-item label="安全/业务约束（会随编排保存）">
            <el-input v-model="form.guardrails" type="textarea" :rows="5" placeholder="如：不承诺政策结果；高危词必须转人工；不做医疗诊断…" />
          </el-form-item>
          <el-form-item label="补充提示（可选）">
            <el-input v-model="form.prompt" type="textarea" :rows="5" placeholder="给模型或运营人员的补充说明" />
          </el-form-item>
        </el-tab-pane>

        <el-tab-pane label="试跑" name="test">
          <div class="grid grid-3">
            <el-form-item label="执行目标">
              <el-radio-group v-model="testTarget">
                <el-radio-button value="device">单机</el-radio-button>
                <el-radio-button value="group">设备组</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="testTarget === 'device'" label="设备">
              <el-select v-model="testDeviceId" style="width: 100%">
                <el-option v-for="d in devices" :key="d.id" :label="`${d.name}${d.protocol === 'aicontrol' ? ' · AIControl' : ' · Mini'}`" :value="d.id" />
              </el-select>
            </el-form-item>
            <el-form-item v-else label="设备组">
              <el-select v-model="testGroupId" style="width: 100%">
                <el-option v-for="g in groups" :key="g.id" :label="`${g.name}（${g.memberCount} 台 · ${g.type}）`" :value="g.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="模式">
              <el-radio-group v-model="dryRun">
                <el-radio-button :value="true">只推演</el-radio-button>
                <el-radio-button :value="false">真机执行</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item label="触发输入 JSON">
              <el-input v-model="testEventText" type="textarea" :rows="2" class="mono" />
            </el-form-item>
          </div>
          <el-button type="primary" :loading="running" :disabled="!form.id" @click="runTest">开始试跑</el-button>
          <el-button :loading="running" :disabled="!form.id" @click="runTrigger">按触发器匹配</el-button>
          <span v-if="!form.id" class="muted" style="margin-left: 10px; font-size: 12px">先保存编排再试跑</span>
          <div v-if="testResult" style="margin-top: 14px">
            <div class="result-head" :class="testResult.status === 'success' ? 'ok' : 'bad'">
              <b>{{ testResult.status === 'success' ? '运行成功' : testResult.status === 'partial' ? '部分成功' : '运行失败' }}</b>
              <span v-if="testResult.results" class="muted"> · {{ testResult.success }}/{{ testResult.total }} 台成功</span>
              <span v-else class="muted"> · {{ testResult.latencyMs }}ms</span>
            </div>
            <template v-if="testResult.results">
              <div v-for="r in testResult.results" :key="r.deviceId" style="margin-top: 12px">
                <div style="font-size: 13px; margin-bottom: 4px">
                  <b>{{ r.name }}</b> <span class="mono muted">{{ r.sn }}</span>
                  <el-tag size="small" :type="r.ok ? 'success' : 'danger'" style="margin-left: 6px">{{ r.status }}</el-tag>
                </div>
                <div v-for="(t, i) in flatten(r.trace)" :key="i" class="trace-row" :style="{ paddingLeft: 12 + t.depth * 18 + 'px' }">
                  <el-tag size="small" :type="t.status === 'ok' ? 'success' : t.status === 'skipped' ? 'info' : 'danger'">{{ t.status }}</el-tag>
                  <span class="mono" style="font-size: 12px">{{ t.type }}</span>
                  <span class="trace-detail">{{ t.detail }}</span>
                </div>
              </div>
            </template>
            <template v-else>
              <div v-for="(t, i) in flatten(testResult.trace)" :key="i" class="trace-row" :style="{ paddingLeft: 12 + t.depth * 18 + 'px' }">
                <el-tag size="small" :type="t.status === 'ok' ? 'success' : t.status === 'skipped' ? 'info' : 'danger'">{{ t.status }}</el-tag>
                <span class="mono" style="font-size: 12px">{{ t.type }}</span>
                <span class="trace-detail">{{ t.detail }}</span>
              </div>
            </template>
          </div>
        </el-tab-pane>
      </el-tabs>

      <div class="drawer-actions">
        <span class="muted" style="font-size: 12px">{{ form.status === 'published' ? `已发布 v${form.version}` : '草稿' }} · 修改后需重新发布才会参与自动触发</span>
        <div class="spacer"></div>
        <el-button @click="visible = false">取消</el-button>
        <el-button :loading="saving" @click="save(false)">保存草稿</el-button>
        <el-button type="primary" :loading="saving" @click="save(true)">保存并发布</el-button>
      </div>
    </el-drawer>

    <el-dialog v-model="traceVisible" title="运行轨迹" width="820px">
      <div v-if="traceRun">
        <div class="muted" style="margin-bottom: 10px">{{ traceRun.name }} · {{ traceRun.device }} · {{ fmt(traceRun.createdAt) }} · {{ traceRun.status }} · {{ traceRun.latencyMs }}ms</div>
        <div v-for="(t, i) in flatten(traceRun.trace)" :key="i" class="trace-row" :style="{ paddingLeft: 12 + t.depth * 18 + 'px' }">
          <el-tag size="small" :type="t.status === 'ok' ? 'success' : t.status === 'skipped' ? 'info' : 'danger'">{{ t.status }}</el-tag>
          <span class="mono" style="font-size: 12px">{{ t.type }}</span>
          <span class="trace-detail">{{ t.detail }}</span>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';
import FlowEditor from '../components/FlowEditor.vue';

const auth = useAuth();
const tab = ref('packs');
const editTab = ref('basic');
const orchestrations = ref([]);
const runs = ref([]);
const devices = ref([]);
const groups = ref([]);
const testTarget = ref('device');
const testGroupId = ref(null);
const personas = ref([]);
const scenes = ref([]);
const actions = ref([]);
const expressions = ref([]);
const audios = ref([]);
const visible = ref(false);
const saving = ref(false);
const running = ref(false);
const testDeviceId = ref(null);
const dryRun = ref(true);
const testEventText = ref('{"type":"manual","text":"","familiar":false,"personCount":1,"dwellMs":2000}');
const testResult = ref(null);
const traceVisible = ref(false);
const traceRun = ref(null);

function blankForm() {
  return {
    id: null, code: '', name: '', category: '主动感知', type: 'flow', description: '', sourceDoc: '',
    triggerType: 'manual', triggerConfig: {}, conditions: { timeStart: '00:00', timeEnd: '23:59', minBattery: 0, requireOnline: false, cooldownSec: 0 },
    steps: [], timeline: { bpm: 0, durationMs: 30000, tracks: [], cues: [] }, guardrails: '', prompt: '',
    personaId: null, sceneId: null, targetType: 'device', targetConfig: {}, priority: 50, cooldownSec: 0, tags: [], status: 'draft', version: 0,
  };
}
const form = reactive(blankForm());

const publishedCount = computed(() => orchestrations.value.filter((o) => o.status === 'published').length);
const categories = computed(() => new Set(orchestrations.value.map((o) => o.category)).size);
const totalRuns = computed(() => orchestrations.value.reduce((n, o) => n + (o.runCount || 0), 0));
const successRate = computed(() => {
  if (!runs.value.length) return 0;
  return Math.round((runs.value.filter((r) => r.status === 'success').length / runs.value.length) * 100);
});
const topPriority = computed(() => Math.max(0, ...orchestrations.value.map((o) => o.priority || 0)));

function triggerLabel(t) {
  return { manual: '手动', asr_keyword: 'ASR 关键词', face_presence: '人脸/停留', wake: '唤醒词', device_event: '设备事件', schedule: '定时' }[t] || t;
}
function statusLabel(s) { return { published: '已发布', draft: '草稿', disabled: '停用' }[s] || s; }
function runTag(s) { return { success: 'success', partial: 'warning', error: 'danger' }[s] || 'info'; }
function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function flatten(trace, depth = 0, out = []) {
  for (const item of trace || []) {
    out.push({ ...item, depth });
    if (item.nested) flatten(item.nested, depth + 1, out);
  }
  return out;
}
function markDirty() { /* visual dirty marker can be added later */ }

async function load() {
  try {
    const [o, r, d, p, s, a, e, au, gr] = await Promise.all([
      api('/api/orchestrations'), api('/api/orchestration-runs'), api('/api/devices'),
      api('/api/personas'), api('/api/scenes'), api('/api/actions'), api('/api/expressions'), api('/api/audio-assets'),
      api('/api/device-groups'),
    ]);
    orchestrations.value = o.orchestrations || [];
    runs.value = r.runs || [];
    devices.value = d.devices || [];
    groups.value = gr.groups || [];
    personas.value = p.personas || [];
    scenes.value = s.scenes || [];
    actions.value = a.actions || [];
    expressions.value = e.expressions || [];
    audios.value = au.assets || [];
    testDeviceId.value = testDeviceId.value || devices.value[0]?.id || null;
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function importPresets() {
  try {
    const r = await api('/api/orchestrations/import-presets', { method: 'POST', body: {} });
    ElMessage.success(`已导入 ${r.inserted} 个能力包，跳过 ${r.skipped} 个已存在`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function fillForm(o) {
  Object.assign(form, blankForm(), JSON.parse(JSON.stringify(o || {})));
  form.triggerConfig = form.triggerConfig || {};
  form.targetType = form.targetType || 'device';
  form.targetConfig = form.targetConfig || {};
  form.conditions = Object.assign({ timeStart: '00:00', timeEnd: '23:59', minBattery: 0, requireOnline: false, cooldownSec: 0 }, form.conditions || {});
  form.cooldownSec = Number(form.conditions.cooldownSec || form.cooldownSec || 0);
  form.timeline = Object.assign({ bpm: 0, durationMs: 30000, tracks: [], cues: [] }, form.timeline || {});
  form.tags = form.tags || [];
  testResult.value = null;
}

function openCreate() {
  fillForm(null);
  form.code = `custom_${Date.now().toString(36)}`;
  form.name = '新能力编排';
  form.steps = [];
  testEventText.value = '{"type":"manual","text":"","familiar":false,"personCount":1,"dwellMs":2000}';
  editTab.value = 'basic';
  visible.value = true;
}

function openEdit(row) {
  fillForm(row);
  editTab.value = 'basic';
  visible.value = true;
}

function openTest(row) {
  fillForm(row);
  editTab.value = 'test';
  visible.value = true;
}

function onTriggerChange() { form.triggerConfig = form.triggerConfig || {}; }

function addCue() {
  form.timeline.cues.push({ t: 0, group: '主控', type: 'say', text: '', actionId: '' });
  markDirty();
}

async function persist() {
  form.conditions.cooldownSec = form.cooldownSec;
  const body = { ...form };
  let r;
  if (form.id) r = await api(`/api/orchestrations/${form.id}`, { method: 'PATCH', body });
  else r = await api('/api/orchestrations', { method: 'POST', body });
  if (!form.id && r.id) form.id = r.id;
  return r;
}

async function save(publishAfter) {
  if (!form.name || !form.code) { ElMessage.warning('名称和编码必填'); return; }
  saving.value = true;
  try {
    await persist();
    if (publishAfter) {
      const fresh = await api('/api/orchestrations', { method: 'GET' });
      const row = (fresh.orchestrations || []).find((o) => o.id === form.id);
      if (row) await api(`/api/orchestrations/${row.id}/publish`, { method: 'POST', body: {} });
      form.status = 'published';
    } else {
      form.status = 'draft';
    }
    ElMessage.success(publishAfter ? '已保存并发布' : '已保存草稿');
    visible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function publish(row) {
  try {
    await api(`/api/orchestrations/${row.id}/publish`, { method: 'POST', body: {} });
    ElMessage.success('已发布');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function rowCommand(cmd, row) {
  if (cmd === 'publish') { await publish(row); return; }
  if (cmd === 'disable') { await disable(row); return; }
  if (cmd === 'remove') {
    try {
      await ElMessageBox.confirm(`确认删除编排「${row.name}」？`, '删除编排', { type: 'warning' });
      await remove(row);
    } catch { /* cancelled */ }
  }
}

async function disable(row) {
  try {
    await api(`/api/orchestrations/${row.id}`, { method: 'PATCH', body: { status: 'disabled' } });
    ElMessage.success('已停用');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function remove(row) {
  try {
    await api(`/api/orchestrations/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function runTest() {
  if (!form.id) { ElMessage.warning('先保存编排'); return; }
  let event = {};
  try { event = JSON.parse(testEventText.value || '{}'); } catch { ElMessage.warning('触发输入不是合法 JSON'); return; }
  running.value = true;
  testResult.value = null;
  try {
    testResult.value = await api(`/api/orchestrations/${form.id}/run`, {
      method: 'POST',
      body: {
        deviceId: testTarget.value === 'device' ? testDeviceId.value : undefined,
        groupId: testTarget.value === 'group' ? testGroupId.value : undefined,
        dryRun: dryRun.value, event,
      },
    });
    await load();
  } catch (e) {
    testResult.value = { status: 'error', latencyMs: 0, trace: [{ type: 'error', status: 'error', detail: e.message }] };
  } finally { running.value = false; }
}

async function runTrigger() {
  let event = {};
  try { event = JSON.parse(testEventText.value || '{}'); } catch { ElMessage.warning('触发输入不是合法 JSON'); return; }
  running.value = true;
  testResult.value = null;
  try {
    const r = await api('/api/orchestrations/trigger', { method: 'POST', body: { deviceId: testDeviceId.value, event } });
    if (!r.matched) {
      testResult.value = { status: 'skipped', latencyMs: 0, trace: [{ type: 'trigger', status: 'skipped', detail: '没有已发布的能力命中该事件（检查关键词/时间窗/冷却）' }] };
    } else {
      testResult.value = r.result;
      ElMessage.success(`命中 ${r.orchestration.name}（优先级 ${r.orchestration.priority}）`);
    }
    await load();
  } catch (e) {
    testResult.value = { status: 'error', latencyMs: 0, trace: [{ type: 'error', status: 'error', detail: e.message }] };
  } finally { running.value = false; }
}

function openTrace(row) {
  traceRun.value = row;
  traceVisible.value = true;
}

onMounted(load);
</script>

<style scoped>
.orch-name { display: flex; align-items: center; gap: 6px; }
.orch-desc { margin-top: 4px; font-size: 12px; color: #7b847f; line-height: 1.5; }
.section-desc { margin: 0 0 14px; color: #6f7873; font-size: 13px; line-height: 1.6; }
.timeline-strip { position: relative; height: 36px; background: #f7f6f1; border-radius: 8px; margin: 12px 0; overflow: hidden; }
.cue-dot { position: absolute; top: 8px; width: 4px; height: 20px; border-radius: 2px; background: #3e9c77; transform: translateX(-2px); }
.result-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 8px; background: #f7f6f1; }
.result-head.ok { background: #eef7f1; }
.result-head.bad { background: #fbf0ee; }
.trace-row { display: flex; align-items: flex-start; gap: 8px; padding: 6px 0; border-bottom: 1px solid #f0f1ec; font-size: 12px; }
.trace-detail { color: #5f6863; flex: 1; word-break: break-word; }
.drawer-actions { position: sticky; bottom: 0; background: #fff; border-top: 1px solid #ecebe5; padding: 12px 2px 4px; display: flex; align-items: center; gap: 8px; margin-top: 12px; }
</style>
