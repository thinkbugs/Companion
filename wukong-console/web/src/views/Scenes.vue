<template>
  <div>
    <div class="page-head">
      <div>
        <h2>场景模板</h2>
        <p>可部署场景包：功能边界、默认人设、工作技能、能力编排、推荐设备组与验收清单</p>
      </div>
      <div class="spacer"></div>
      <el-select v-model="category" clearable placeholder="全部分类" style="width: 160px" @change="load">
        <el-option v-for="c in categories" :key="c.value" :label="c.label" :value="c.value" />
      </el-select>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('scenes:write')" @click="importPresets" :loading="importing">导入场景预设</el-button>
      <el-button v-if="auth.can('scenes:write')" type="primary" @click="openCreate">新建场景包</el-button>
    </div>

    <div class="grid grid-3">
      <div v-for="s in scenes" :key="s.id" class="card card-pad">
        <div style="display: flex; align-items: flex-start; gap: 10px">
          <div style="flex: 1">
            <p class="card-title" style="font-size: 15px">{{ s.name }}</p>
            <p class="card-desc mono">{{ s.code }} · v{{ s.version }}</p>
          </div>
          <div style="text-align: right">
            <el-tag size="small" effect="plain">{{ s.categoryLabel }}</el-tag>
            <div style="margin-top: 4px"><el-tag size="small" :type="s.status === 'draft' ? 'warning' : s.status === 'disabled' ? 'info' : 'success'">{{ statusLabel(s.status) }}</el-tag></div>
          </div>
        </div>
        <p class="muted" style="font-size: 12.5px; line-height: 1.7; min-height: 42px; margin: 10px 0">{{ s.description || '未填写说明' }}</p>

        <div class="kv" style="font-size: 12.5px">
          <span class="k">默认人设</span><span>{{ s.package.personaName || '未配置' }}</span>
          <span class="k">工作技能</span><span>{{ (s.package.skills || []).map((x) => x.name).join('、') || '—' }}</span>
          <span class="k">能力编排</span><span>{{ (s.package.orchestrations || []).map((x) => x.name).join('、') || '—' }}</span>
          <span class="k">推荐设备组</span><span>{{ groupTypeLabel(s.package.deviceGroupType) || '—' }}</span>
          <span class="k">验收清单</span><span>{{ (s.package.checklist || []).length }} 项{{ s.package.highRisk ? ' · 高风险场景' : '' }}</span>
        </div>

        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px">
          <el-button v-if="auth.can('scenes:write')" size="small" @click="openEdit(s)">编辑</el-button>
          <el-button v-if="auth.can('scenes:write')" size="small" type="primary" plain @click="publish(s)">发布</el-button>
          <el-button v-if="auth.can('scenes:write')" size="small" @click="clone(s)">克隆</el-button>
          <el-button v-if="auth.can('bindings:write')" size="small" type="success" plain @click="openApply(s)">部署到设备</el-button>
          <el-popconfirm title="确认删除该场景包？" @confirm="remove(s)">
            <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
          </el-popconfirm>
        </div>
      </div>
      <div v-if="!scenes.length" class="card card-pad muted">暂无场景包</div>
    </div>

    <el-dialog v-model="visible" :title="form.id ? '编辑场景包' : '新建场景包'" width="720px">
      <el-form label-position="top">
        <div class="grid grid-2">
          <el-form-item label="场景编码（唯一）"><el-input v-model="form.code" :disabled="!!form.id" placeholder="station_hall_v2" /></el-form-item>
          <el-form-item label="名称"><el-input v-model="form.name" placeholder="服务站大厅 · 标准包" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="分类">
            <el-select v-model="form.category" style="width: 100%">
              <el-option v-for="c in categories" :key="c.value" :label="c.label" :value="c.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="默认人设">
            <el-select v-model="form.package.personaId" clearable filterable style="width: 100%">
              <el-option v-for="p in personas" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="推荐设备组类型">
            <el-select v-model="form.package.deviceGroupType" clearable style="width: 100%">
              <el-option v-for="(label, value) in GROUP_TYPES" :key="value" :label="label" :value="value" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="说明"><el-input v-model="form.description" type="textarea" :rows="2" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="工作技能">
            <el-select v-model="form.package.skillCodes" multiple filterable style="width: 100%">
              <el-option v-for="s in skills" :key="s.code" :label="`${s.name}（${s.code}）`" :value="s.code" />
            </el-select>
          </el-form-item>
          <el-form-item label="能力编排">
            <el-select v-model="form.package.orchestrationCodes" multiple filterable style="width: 100%">
              <el-option v-for="o in orchestrations" :key="o.code" :label="`${o.name}（${o.code}）`" :value="o.code" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="功能边界">
          <el-checkbox v-model="form.flags.knowledge">政策知识检索</el-checkbox>
          <el-checkbox v-model="form.flags.action">动作与表情</el-checkbox>
          <el-checkbox v-model="form.flags.proactive_vision">主动视觉迎宾</el-checkbox>
          <el-checkbox v-model="form.flags.voice_call">语音通话</el-checkbox>
          <el-checkbox v-model="form.package.highRisk">高风险场景（需复核）</el-checkbox>
        </el-form-item>
        <div class="grid grid-2">
          <el-form-item label="主动视觉冷却（分钟）"><el-input-number v-model="form.vision.cooldownMin" :min="1" :max="120" /></el-form-item>
          <el-form-item label="标签（逗号分隔）"><el-input v-model="form.tagsText" placeholder="大厅, 迎宾, 标准" /></el-form-item>
        </div>
        <el-form-item label="验收清单（每行一项）">
          <el-input v-model="form.checklistText" type="textarea" :rows="4" placeholder="迎宾话术可正常播报&#10;优待证知识命中正确&#10;低电量时动作降级并提示" />
        </el-form-item>
        <el-form-item label="验收备注"><el-input v-model="form.package.acceptanceNotes" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="applyVisible" title="部署场景包到设备" width="460px">
      <el-form label-position="top">
        <el-form-item label="目标设备">
          <el-select v-model="applyDeviceId" filterable style="width: 100%">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name}（${d.sn}）`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-alert :closable="false" type="info" show-icon title="将使用场景包中的默认人设创建新发布版本，并推送 Hub 快照。" />
      </el-form>
      <template #footer>
        <el-button @click="applyVisible = false">取消</el-button>
        <el-button type="primary" :loading="applying" @click="applyScene">确认部署</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const GROUP_TYPES = { station: '站点组', performance: '演艺团', display: '展示组', test: '测试组', custom: '自定义' };
const scenes = ref([]);
const categories = ref([]);
const personas = ref([]);
const skills = ref([]);
const orchestrations = ref([]);
const devices = ref([]);
const category = ref('');
const visible = ref(false);
const saving = ref(false);
const importing = ref(false);
const applyVisible = ref(false);
const applying = ref(false);
const applyDeviceId = ref(null);
const applySceneRow = ref(null);
const form = reactive({
  id: null, code: '', name: '', description: '', category: 'service', tagsText: '', checklistText: '',
  flags: { knowledge: true, action: true, proactive_vision: false, voice_call: false },
  vision: { cooldownMin: 10, nightOff: true },
  package: { personaId: null, skillCodes: [], orchestrationCodes: [], deviceGroupType: '', checklist: [], highRisk: false, acceptanceNotes: '' },
});

function statusLabel(s) { return s === 'draft' ? '草稿' : s === 'disabled' ? '停用' : '已发布'; }
function groupTypeLabel(t) { return GROUP_TYPES[t] || ''; }

async function load() {
  try {
    const query = category.value ? `?category=${encodeURIComponent(category.value)}` : '';
    const [s, p, k, o, d] = await Promise.all([
      api(`/api/scenes${query}`), api('/api/personas'), api('/api/skills'), api('/api/orchestrations'), api('/api/devices'),
    ]);
    scenes.value = s.scenes || [];
    categories.value = s.categories || [];
    personas.value = p.personas || [];
    skills.value = k.skills || [];
    orchestrations.value = o.orchestrations || [];
    devices.value = d.devices || [];
  } catch (e) { ElMessage.error(e.message); }
}

function resetForm(row) {
  Object.assign(form, {
    id: row?.id || null, code: row?.code || '', name: row?.name || '', description: row?.description || '',
    category: row?.category || 'service',
    tagsText: (row?.tags || []).join(', '),
    checklistText: (row?.package?.checklist || []).join('\n'),
    flags: { knowledge: false, action: false, proactive_vision: false, voice_call: false, ...(row?.feature_flags || {}) },
    vision: { cooldownMin: 10, nightOff: true, ...(row?.vision || {}) },
    package: {
      personaId: row?.package?.personaId || null,
      skillCodes: [...(row?.package?.skillCodes || [])],
      orchestrationCodes: [...(row?.package?.orchestrationCodes || [])],
      deviceGroupType: row?.package?.deviceGroupType || '',
      checklist: [...(row?.package?.checklist || [])],
      highRisk: !!row?.package?.highRisk,
      acceptanceNotes: row?.package?.acceptanceNotes || '',
    },
  });
}

function openCreate() { resetForm(null); visible.value = true; }
function openEdit(s) { resetForm(s); visible.value = true; }

async function save() {
  if (!form.code.trim() || !form.name.trim()) { ElMessage.warning('编码与名称必填'); return; }
  const body = {
    code: form.code.trim(), name: form.name.trim(), description: form.description, category: form.category,
    tags: form.tagsText.split(/[,，]/).map((x) => x.trim()).filter(Boolean),
    featureFlags: form.flags, vision: form.vision,
    package: {
      ...form.package,
      checklist: form.checklistText.split('\n').map((x) => x.trim()).filter(Boolean),
    },
  };
  saving.value = true;
  try {
    if (form.id) await api(`/api/scenes/${form.id}`, { method: 'PATCH', body });
    else await api('/api/scenes', { method: 'POST', body });
    ElMessage.success('已保存');
    visible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function importPresets() {
  importing.value = true;
  try {
    const r = await api('/api/scenes/import-presets', { method: 'POST', body: {} });
    ElMessage.success(`预设已导入：新增 ${r.created}，更新 ${r.updated}`);
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { importing.value = false; }
}

async function publish(s) {  try {
    await api(`/api/scenes/${s.id}/publish`, { method: 'POST', body: {} });
    ElMessage.success(`已发布 v${(s.version || 1) + 1}`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function clone(s) {
  try {
    await api(`/api/scenes/${s.id}/clone`, { method: 'POST', body: {} });
    ElMessage.success('已克隆为草稿');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function openApply(s) {
  applySceneRow.value = s;
  applyDeviceId.value = devices.value[0]?.id || null;
  applyVisible.value = true;
}

async function applyScene() {
  if (!applyDeviceId.value) { ElMessage.warning('请选择设备'); return; }
  applying.value = true;
  try {
    await api(`/api/scenes/${applySceneRow.value.id}/apply`, { method: 'POST', body: { deviceId: applyDeviceId.value } });
    ElMessage.success('场景包已部署');
    applyVisible.value = false;
  } catch (e) { ElMessage.error(e.message); } finally { applying.value = false; }
}

async function remove(s) {
  try {
    await api(`/api/scenes/${s.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(() => load());
</script>
