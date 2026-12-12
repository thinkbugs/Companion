<template>
  <div>
    <div class="page-head">
      <div>
        <h2>工作技能</h2>
        <p>按真实服务场景分类的技能库：迎宾分流、政策服务、就业创业、健康关怀、安全防护、活动运营、内部协同与设备演示</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="tab === 'skills' && auth.can('skills:write')" @click="importSkillPresets" :loading="importing">导入工作技能预设</el-button>
      <el-button v-if="tab === 'skills' && auth.can('skills:write')" type="primary" @click="openSkill()">新建技能</el-button>
      <el-button v-if="tab === 'workflows' && auth.can('workflows:write')" type="primary" @click="openWorkflow()">新建编排</el-button>
    </div>

    <div class="card card-pad" style="margin-bottom: 14px; display: flex; align-items: center; gap: 12px">
      <div>
        <b>这里的技能是“原子能力”</b>
        <p class="muted" style="margin: 4px 0 0; font-size: 13px">主动感知、情绪疗愈、防诈阻断、顾问 SOP、多机演艺等复杂场景，请在「能力编排」中组合触发器、条件、状态分支与多模态节点。</p>
      </div>
      <div class="spacer"></div>
      <router-link to="/orchestrations"><el-button type="primary" plain>前往能力编排</el-button></router-link>
    </div>

    <el-tabs v-model="tab">
      <el-tab-pane label="技能" name="skills">
        <div class="toolbar" style="margin-bottom: 12px">
          <el-input v-model="skillQ" clearable placeholder="搜索技能名称 / 编码 / 说明 / 标签" style="width: 300px" />
          <el-select v-model="skillCategory" clearable placeholder="全部分类" style="width: 160px">
            <el-option v-for="c in skillCategories" :key="c.name" :label="`${c.name}（${c.count}）`" :value="c.name" />
          </el-select>
          <span class="muted" style="font-size: 12px">共 {{ filteredSkills.length }} 个技能 · {{ skillCategories.length }} 个分类</span>
        </div>
        <div class="card">
          <el-table :data="filteredSkills" size="default" empty-text="暂无技能">
            <el-table-column label="技能" min-width="230">
              <template #default="{ row }">
                <b>{{ row.name }}</b>
                <div class="mono muted">{{ row.code }}</div>
              </template>
            </el-table-column>
            <el-table-column label="分类 / 分组" width="170">
              <template #default="{ row }">
                <el-tag size="small" effect="plain">{{ row.category }}</el-tag>
                <div class="muted" style="font-size: 12px; margin-top: 4px">{{ row.groupName || '未分组' }}</div>
              </template>
            </el-table-column>
            <el-table-column label="风险" width="80">
              <template #default="{ row }"><el-tag size="small" :type="row.riskLevel === 'high' ? 'danger' : row.riskLevel === 'medium' ? 'warning' : 'success'" effect="plain">{{ riskLabel(row.riskLevel) }}</el-tag></template>
            </el-table-column>
            <el-table-column prop="description" label="真实用途" min-width="260" show-overflow-tooltip />
            <el-table-column label="标签" min-width="140">
              <template #default="{ row }"><el-tag v-for="t in row.tags || []" :key="t" size="small" effect="plain" style="margin-right: 4px">{{ t }}</el-tag><span v-if="!(row.tags || []).length" class="muted">—</span></template>
            </el-table-column>
            <el-table-column label="模型可见 / 启用" width="125">
              <template #default="{ row }">
                <el-tag size="small" :type="row.expose ? 'success' : 'info'" style="margin-right: 4px">{{ row.expose ? '可见' : '隐藏' }}</el-tag>
                <el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '启用' : '停用' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="auth.can('skills:write')" label="操作" width="230" fixed="right">
              <template #default="{ row }">
                <el-button size="small" :disabled="!auth.can('hub:test')" @click="openSkillTest(row)">测试</el-button>
                <el-button size="small" @click="openSkill(row)">编辑</el-button>
                <el-popconfirm title="确认删除？" @confirm="removeSkill(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div class="card card-pad" style="margin-top: 14px">
          <p class="section-title">最近技能执行</p>
          <el-table :data="runs" size="small" empty-text="暂无执行记录">
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.ts) }}</template></el-table-column>
            <el-table-column prop="skill_code" label="技能" width="150" />
            <el-table-column label="状态" width="90">
              <template #default="{ row }"><span :class="row.status === 'ok' ? 'good' : 'danger'">{{ row.status }}</span></template>
            </el-table-column>
            <el-table-column label="耗时" width="90"><template #default="{ row }">{{ row.latency_ms }}ms</template></el-table-column>
            <el-table-column prop="error" label="错误" min-width="200" show-overflow-tooltip />
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="编排" name="workflows">
        <div class="card">
          <el-table :data="workflows" size="default" empty-text="暂无编排">
            <el-table-column label="编排" min-width="200">
              <template #default="{ row }">
                <b>{{ row.name }}</b>
                <div class="mono muted">{{ row.code }}</div>
              </template>
            </el-table-column>
            <el-table-column label="触发关键词" min-width="180">
              <template #default="{ row }"><el-tag v-for="k in row.keywords" :key="k" size="small" effect="plain" style="margin-right: 4px">{{ k }}</el-tag></template>
            </el-table-column>
            <el-table-column label="步骤" min-width="260">
              <template #default="{ row }">
                <span v-for="(s, i) in row.steps" :key="i" class="mono" style="margin-right: 8px">
                  {{ i + 1 }}. {{ s.type === 'skill' ? s.code : '回复' }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="启用" width="90">
              <template #default="{ row }"><el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '启用' : '停用' }}</el-tag></template>
            </el-table-column>
            <el-table-column v-if="auth.can('workflows:write')" label="操作" width="230" fixed="right">
              <template #default="{ row }">
                <el-button size="small" :disabled="!auth.can('hub:test')" @click="openWorkflowTest(row)">测试</el-button>
                <el-button size="small" @click="openWorkflow(row)">编辑</el-button>
                <el-popconfirm title="确认删除？" @confirm="removeWorkflow(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="转人工工单" name="handoffs">
        <div class="card">
          <el-table :data="handoffs" size="default" empty-text="暂无工单">
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column prop="deviceName" label="设备" width="150" />
            <el-table-column prop="personKey" label="当事人" width="120" />
            <el-table-column prop="reason" label="原因" min-width="200" />
            <el-table-column prop="summary" label="上下文" min-width="280" show-overflow-tooltip />
            <el-table-column label="状态" width="100">
              <template #default="{ row }"><el-tag size="small" :type="row.status === 'pending' ? 'warning' : 'success'">{{ row.status === 'pending' ? '待处理' : '已处理' }}</el-tag></template>
            </el-table-column>
            <el-table-column v-if="auth.can('handoffs:write')" label="操作" width="100">
              <template #default="{ row }">
                <el-button v-if="row.status === 'pending'" size="small" type="primary" @click="resolveHandoff(row)">标记处理</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="skillVisible" :title="skillForm.id ? '编辑技能' : '新建技能'" width="720px" top="5vh">
      <el-form label-position="top">
        <div class="grid grid-3">
          <el-form-item label="编码"><el-input v-model="skillForm.code" :disabled="!!skillForm.id" placeholder="service_hours" /></el-form-item>
          <el-form-item label="名称"><el-input v-model="skillForm.name" placeholder="服务站工作时间" /></el-form-item>
          <el-form-item label="类型">
            <el-select v-model="skillForm.type" style="width: 100%" @change="onTypeChange">
              <el-option label="内置技能" value="builtin" />
              <el-option label="HTTP 技能" value="http" />
              <el-option label="动作技能" value="action" />
            </el-select>
          </el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="分类"><el-select v-model="skillForm.category" filterable allow-create style="width: 100%"><el-option v-for="c in skillCategories" :key="c.name" :label="c.name" :value="c.name" /></el-select></el-form-item>
          <el-form-item label="分组"><el-input v-model="skillForm.groupName" placeholder="到访接待 / 政策查询" /></el-form-item>
          <el-form-item label="风险级别">
            <el-select v-model="skillForm.riskLevel" style="width: 100%">
              <el-option label="低" value="low" /><el-option label="中" value="medium" /><el-option label="高" value="high" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="标签（逗号分隔）"><el-input v-model="skillForm.tagsText" /></el-form-item>
        <el-form-item label="说明（会作为工具描述给模型）"><el-input v-model="skillForm.description" type="textarea" :rows="2" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="模型可调用"><el-switch v-model="skillForm.expose" /></el-form-item>
          <el-form-item label="启用"><el-switch v-model="skillForm.enabled" /></el-form-item>
        </div>

        <div v-if="skillForm.type === 'http'" class="card card-pad" style="margin-bottom: 14px">
          <p class="section-title">HTTP 配置</p>
          <div class="grid grid-2">
            <el-form-item label="URL（主机需在允许列表）"><el-input v-model="skillForm.http.url" placeholder="https://example.com/api" /></el-form-item>
            <el-form-item label="方法">
              <el-select v-model="skillForm.http.method" style="width: 100%">
                <el-option v-for="m in ['POST', 'GET', 'PUT']" :key="m" :label="m" :value="m" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="请求体模板（留空则发送 input/deviceSn JSON）">
            <el-input v-model="skillForm.http.bodyTemplate" type="textarea" :rows="2" placeholder='{"q":"{{input}}"}' />
          </el-form-item>
        </div>

        <div v-if="skillForm.type === 'builtin' && skillForm.code === 'service_hours'" class="card card-pad" style="margin-bottom: 14px">
          <p class="section-title">内置配置</p>
          <el-form-item label="答复文本"><el-input v-model="skillForm.builtin.text" type="textarea" :rows="3" /></el-form-item>
          <el-form-item label="地址"><el-input v-model="skillForm.builtin.address" /></el-form-item>
        </div>

        <div v-if="skillForm.type === 'action'" class="card card-pad" style="margin-bottom: 14px">
          <p class="section-title">动作配置</p>
          <div class="grid grid-2">
            <el-form-item label="动作（来自动作库）">
              <el-select v-model="actionPick" filterable clearable placeholder="选择内置动作或已发布的 UBX 动作" style="width: 100%" @change="onActionPick">
                <el-option-group v-for="g in actionGroups" :key="g.name" :label="g.name">
                  <el-option v-for="a in g.items" :key="a.id" :label="`${a.displayName} · ${a.sourceType === 'robot_builtin' ? '内置' : 'UBX'}`" :value="a.id" :disabled="a.status !== 'published'" />
                </el-option-group>
              </el-select>
            </el-form-item>
            <el-form-item label="调用方式">
              <el-tag effect="plain" type="info">{{ skillForm.action.custom ? 'UBX 自定义动作' : '机器人内置动作' }}</el-tag>
              <div class="mono muted" style="font-size: 12px; margin-top: 6px">{{ skillForm.action.name || '未选择动作' }}</div>
            </el-form-item>
          </div>
        </div>

        <el-form-item label="参数定义（JSON Schema，技术配置）">
          <el-input v-model="skillForm.inputSchemaText" type="textarea" :rows="4" class="mono" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="skillVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveSkill">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="testVisible" :title="`测试技能：${testSkill?.name || ''}`" width="560px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="testForm.deviceId" style="width: 100%">
            <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-for="p in testProps" :key="p.key" :label="p.key">
          <el-input v-if="p.type === 'string'" v-model="testForm.args[p.key]" />
          <el-input-number v-else-if="p.type === 'number'" v-model="testForm.args[p.key]" style="width: 100%" />
          <el-switch v-else-if="p.type === 'boolean'" v-model="testForm.args[p.key]" />
          <el-input v-else v-model="testForm.args[p.key]" placeholder="JSON 值" />
        </el-form-item>
      </el-form>
      <pre v-if="testResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 12px; border-radius: 8px; max-height: 300px; overflow: auto">{{ JSON.stringify(testResult, null, 2) }}</pre>
      <template #footer>
        <el-button @click="testVisible = false">关闭</el-button>
        <el-button type="primary" :loading="testing" @click="runSkillTest">执行</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="workflowVisible" :title="workflowForm.id ? '编辑编排' : '新建编排'" width="760px" top="5vh">
      <el-form label-position="top">
        <div class="grid grid-3">
          <el-form-item label="编码"><el-input v-model="workflowForm.code" :disabled="!!workflowForm.id" placeholder="handoff_flow" /></el-form-item>
          <el-form-item label="名称"><el-input v-model="workflowForm.name" /></el-form-item>
          <el-form-item label="分类"><el-input v-model="workflowForm.category" placeholder="转人工 / 办事引导" /></el-form-item>
        </div>
        <div class="grid grid-2">
          <el-form-item label="标签（逗号分隔）"><el-input v-model="workflowForm.tagsText" /></el-form-item>
          <el-form-item label="启用"><el-switch v-model="workflowForm.enabled" /></el-form-item>
        </div>
        <el-form-item label="触发关键词（全部出现才命中，逗号分隔）">
          <el-input v-model="workflowForm.keywordsText" placeholder="转人工,人工" />
        </el-form-item>
        <div class="section-title">步骤</div>
        <div v-for="(step, idx) in workflowForm.steps" :key="idx" class="card card-pad" style="margin-bottom: 10px">
          <div style="display: flex; gap: 10px; align-items: center; margin-bottom: 8px">
            <el-select v-model="step.type" style="width: 140px">
              <el-option label="调用技能" value="skill" />
              <el-option label="固定回复" value="reply" />
            </el-select>
            <span class="muted">第 {{ idx + 1 }} 步</span>
            <div style="flex: 1"></div>
            <el-button size="small" @click="moveStep(idx, -1)" :disabled="idx === 0">上移</el-button>
            <el-button size="small" @click="moveStep(idx, 1)" :disabled="idx === workflowForm.steps.length - 1">下移</el-button>
            <el-button size="small" type="danger" plain @click="workflowForm.steps.splice(idx, 1)">删除</el-button>
          </div>
          <template v-if="step.type === 'skill'">
            <div class="grid grid-2">
              <el-form-item label="技能">
                <el-select v-model="step.code" style="width: 100%">
                  <el-option v-for="s in skills" :key="s.code" :label="`${s.name}（${s.code}）`" :value="s.code" />
                </el-select>
              </el-form-item>
              <el-form-item label="参数（JSON，可留空）">
                <el-input v-model="step.argsText" class="mono" placeholder='{"reason":"用户要求转人工"}' />
              </el-form-item>
            </div>
          </template>
          <template v-else>
            <el-form-item :label="'回复模板（可用 {{input}}、{{steps.0.text}}）'">
              <el-input v-model="step.template" type="textarea" :rows="2" />
            </el-form-item>
          </template>
        </div>
        <el-button size="small" @click="workflowForm.steps.push({ type: 'skill', code: skills[0]?.code || '', argsText: '', template: '' })">添加步骤</el-button>
      </el-form>
      <template #footer>
        <el-button @click="workflowVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveWorkflow">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="wfTestVisible" :title="`测试编排：${wfTestItem?.name || ''}`" width="560px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="wfTestForm.deviceId" style="width: 100%">
            <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="模拟用户输入"><el-input v-model="wfTestForm.text" placeholder="我要转人工" /></el-form-item>
      </el-form>
      <div v-if="wfTestResult" class="chat-line">
        <div class="chat-q">Q {{ wfTestForm.text }}</div>
        <div class="chat-a">{{ wfTestResult.reply }}</div>
        <div class="chat-meta"><span>编排 {{ wfTestResult.workflow }}</span><span>步骤 {{ (wfTestResult.toolRuns || []).length }}</span></div>
      </div>
      <template #footer>
        <el-button @click="wfTestVisible = false">关闭</el-button>
        <el-button type="primary" :loading="wfTesting" @click="runWorkflowTest">执行</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const tab = ref('skills');
const skills = ref([]);
const workflows = ref([]);
const runs = ref([]);
const handoffs = ref([]);
const devices = ref([]);
const skillVisible = ref(false);
const saving = ref(false);
const testVisible = ref(false);
const testing = ref(false);
const testSkill = ref(null);
const testResult = ref(null);
const workflowVisible = ref(false);
const wfTestVisible = ref(false);
const wfTesting = ref(false);
const wfTestItem = ref(null);
const wfTestResult = ref(null);
const actions = ref([]);
const actionPick = ref(null);
const skillQ = ref('');
const skillCategory = ref('');
const skillCategories = ref([]);
const importing = ref(false);

const skillForm = reactive({
  id: null, code: '', name: '', type: 'builtin', description: '', expose: true, enabled: true,
  category: '未分类', groupName: '', riskLevel: 'low', tagsText: '',
  inputSchemaText: '{"type":"object","properties":{}}',
  http: { url: '', method: 'POST', bodyTemplate: '' },
  builtin: { text: '', address: '' },
  action: { name: '', custom: false },
  configRaw: {},
});
const testForm = reactive({ deviceId: null, args: {} });
const workflowForm = reactive({ id: null, code: '', name: '', category: '未分类', tagsText: '', keywordsText: '', enabled: true, steps: [] });
const wfTestForm = reactive({ deviceId: null, text: '' });

const testProps = computed(() => {
  const schema = testSkill.value?.inputSchema || {};
  return Object.entries(schema.properties || {}).map(([key, def]) => ({ key, type: def.type || 'string' }));
});

const filteredSkills = computed(() => {
  const key = skillQ.value.trim().toLowerCase();
  return skills.value.filter((s) => {
    if (skillCategory.value && s.category !== skillCategory.value) return false;
    if (!key) return true;
    return `${s.name} ${s.code} ${s.description} ${s.groupName} ${(s.tags || []).join(' ')}`.toLowerCase().includes(key);
  });
});

const actionGroups = computed(() => {
  const map = new Map();
  for (const a of actions.value) {
    const key = `${a.category || '未分类'} / ${a.groupName || '未分组'}`;
    if (!map.has(key)) map.set(key, { name: key, items: [] });
    map.get(key).items.push(a);
  }
  return [...map.values()];
});

function onActionPick(id) {
  const a = actions.value.find((x) => x.id === id);
  if (!a) { skillForm.action.name = ''; skillForm.action.custom = false; return; }
  skillForm.action.name = a.sourceType === 'robot_builtin' ? a.actionId : a.name;
  skillForm.action.custom = a.sourceType !== 'robot_builtin';
}

function typeLabel(t) { return { builtin: '内置', http: 'HTTP', action: '动作' }[t] || t; }
function riskLabel(r) { return { high: '高', medium: '中', low: '低' }[r] || r; }
function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function load() {
  try {
    const [s, w, r, h, d, a] = await Promise.all([
      api('/api/skills'), api('/api/workflows'), api('/api/skill-runs'), api('/api/handoffs'), api('/api/devices'), api('/api/actions'),
    ]);
    skills.value = s.skills || [];
    skillCategories.value = s.categories || [];
    workflows.value = w.workflows || [];
    runs.value = (r.runs || []).slice(0, 20);
    handoffs.value = h.handoffs || [];
    devices.value = d.devices || [];
    actions.value = a.actions || [];
    testForm.deviceId = testForm.deviceId || devices.value[0]?.id || null;
    wfTestForm.deviceId = wfTestForm.deviceId || devices.value[0]?.id || null;
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function importSkillPresets() {
  importing.value = true;
  try {
    const r = await api('/api/skills/import-presets', { method: 'POST', body: {} });
    ElMessage.success(`预设已导入：新增 ${r.created}，更新 ${r.updated}`);
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { importing.value = false; }
}

function openSkill(row) {
  const base = row || { type: 'builtin', expose: true, enabled: true, inputSchema: { type: 'object', properties: {} }, config: {} };
  Object.assign(skillForm, {
    id: row?.id || null, code: row?.code || '', name: row?.name || '', type: row?.type || 'builtin',
    description: row?.description || '', expose: row?.expose !== false, enabled: row?.enabled !== false,
    category: row?.category || '未分类', groupName: row?.groupName || '', riskLevel: row?.riskLevel || 'low',
    tagsText: (row?.tags || []).join(','),
    inputSchemaText: JSON.stringify(row?.inputSchema || { type: 'object', properties: {} }, null, 2),
    http: { url: base.config?.url || '', method: base.config?.method || 'POST', bodyTemplate: base.config?.bodyTemplate || '' },
    builtin: { text: base.config?.text || '', address: base.config?.address || '' },
    action: { name: base.config?.name || '', custom: !!base.config?.custom },
    configRaw: base.config || {},
  });
  const current = actions.value.find((a) => base.config?.custom ? a.name === base.config?.name : a.actionId === base.config?.name);
  actionPick.value = current ? current.id : null;
  skillVisible.value = true;
}

function onTypeChange() {}

async function saveSkill() {
  let schema;
  try { schema = JSON.parse(skillForm.inputSchemaText || '{}'); } catch { ElMessage.warning('参数定义不是合法 JSON'); return; }
  let config = {};
  if (skillForm.type === 'http') config = { ...skillForm.http };
  if (skillForm.type === 'builtin') {
    config = { ...(skillForm.configRaw || {}) };
    if (skillForm.code === 'service_hours') {
      config.text = skillForm.builtin.text;
      config.address = skillForm.builtin.address;
    }
  }
  if (skillForm.type === 'action') config = { ...skillForm.action };
  const body = {
    code: skillForm.code, name: skillForm.name, type: skillForm.type, description: skillForm.description,
    category: skillForm.category, groupName: skillForm.groupName, riskLevel: skillForm.riskLevel,
    tags: skillForm.tagsText.split(',').map((x) => x.trim()).filter(Boolean),
    inputSchema: schema, config, expose: skillForm.expose, enabled: skillForm.enabled,
  };
  saving.value = true;
  try {
    if (skillForm.id) await api(`/api/skills/${skillForm.id}`, { method: 'PATCH', body });
    else await api('/api/skills', { method: 'POST', body });
    ElMessage.success('已保存并同步数据面');
    skillVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function removeSkill(row) {
  try {
    await api(`/api/skills/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function openSkillTest(row) {
  testSkill.value = row;
  testResult.value = null;
  testForm.args = {};
  for (const p of Object.entries(row.inputSchema?.properties || {})) testForm.args[p[0]] = '';
  testVisible.value = true;
}

async function runSkillTest() {
  testing.value = true;
  testResult.value = null;
  try {
    testResult.value = await api(`/api/skills/${testSkill.value.id}/test`, { method: 'POST', body: { deviceId: testForm.deviceId, args: testForm.args } });
  } catch (e) {
    testResult.value = { error: e.message, data: e.data };
  } finally {
    testing.value = false;
  }
}

function openWorkflow(row) {
  Object.assign(workflowForm, {
    id: row?.id || null, code: row?.code || '', name: row?.name || '', category: row?.category || '未分类',
    tagsText: (row?.tags || []).join(','),
    keywordsText: (row?.keywords || []).join(','), enabled: row?.enabled !== false,
    steps: (row?.steps || []).map((s) => ({
      type: s.type, code: s.code || '', template: s.template || '',
      argsText: s.args ? JSON.stringify(s.args) : '',
    })),
  });
  workflowVisible.value = true;
}

function moveStep(idx, delta) {
  const steps = workflowForm.steps;
  const j = idx + delta;
  if (j < 0 || j >= steps.length) return;
  const [item] = steps.splice(idx, 1);
  steps.splice(j, 0, item);
}

async function saveWorkflow() {
  const steps = [];
  for (const s of workflowForm.steps) {
    if (s.type === 'skill') {
      let args = {};
      try { args = s.argsText ? JSON.parse(s.argsText) : {}; } catch { ElMessage.warning(`第 ${steps.length + 1} 步参数不是合法 JSON`); return; }
      steps.push({ type: 'skill', code: s.code, args });
    } else {
      steps.push({ type: 'reply', template: s.template });
    }
  }
  const body = {
    code: workflowForm.code, name: workflowForm.name, category: workflowForm.category,
    tags: workflowForm.tagsText.split(',').map((x) => x.trim()).filter(Boolean),
    keywords: workflowForm.keywordsText.split(',').map((x) => x.trim()).filter(Boolean),
    steps, enabled: workflowForm.enabled,
  };
  saving.value = true;
  try {
    if (workflowForm.id) await api(`/api/workflows/${workflowForm.id}`, { method: 'PATCH', body });
    else await api('/api/workflows', { method: 'POST', body });
    ElMessage.success('已保存并同步数据面');
    workflowVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function removeWorkflow(row) {
  try {
    await api(`/api/workflows/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function openWorkflowTest(row) {
  wfTestItem.value = row;
  wfTestForm.text = (row.keywords || [])[0] || '';
  wfTestResult.value = null;
  wfTestVisible.value = true;
}

async function runWorkflowTest() {
  wfTesting.value = true;
  wfTestResult.value = null;
  try {
    wfTestResult.value = await api(`/api/workflows/${wfTestItem.value.id}/test`, { method: 'POST', body: { deviceId: wfTestForm.deviceId, text: wfTestForm.text } });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    wfTesting.value = false;
  }
}

async function resolveHandoff(row) {
  try {
    await api(`/api/handoffs/${row.id}`, { method: 'PATCH', body: { status: 'resolved' } });
    ElMessage.success('已标记处理');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(load);
</script>
