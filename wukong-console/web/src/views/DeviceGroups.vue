<template>
  <div>
    <div class="page-head">
      <div>
        <h2>设备分组</h2>
        <p>按组织、站点、用途或演艺团建组；能力编排可直接选择设备组批量执行</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="canWrite" type="primary" @click="openCreate">新建设备组</el-button>
    </div>

    <div class="grid grid-3" style="margin-bottom: 16px">
      <div v-for="g in groups" :key="g.id" class="card card-pad" :style="{ cursor: 'pointer', borderColor: current && current.id === g.id ? 'var(--el-color-primary)' : '' }" @click="select(g)">
        <div style="display: flex; align-items: flex-start; gap: 8px">
          <div style="flex: 1">
            <b>{{ g.name }}</b>
            <div class="mono muted">{{ g.code }}</div>
          </div>
          <el-tag size="small" effect="plain">{{ typeLabel(g.type) }}</el-tag>
        </div>
        <p class="muted" style="font-size: 12.5px; margin: 10px 0; min-height: 38px">{{ g.description || '未填写说明' }}</p>
        <div style="display: flex; gap: 14px; font-size: 12.5px" class="muted">
          <span>{{ g.orgName || '未归属机构' }}</span>
          <span>{{ g.memberCount }} 台设备</span>
        </div>
      </div>
      <div v-if="!groups.length" class="card card-pad muted">暂无设备组</div>
    </div>

    <div v-if="current" class="card">
      <div class="card-pad" style="display: flex; align-items: center; gap: 12px; border-bottom: 1px solid var(--el-border-color-lighter)">
        <div>
          <b>{{ current.name }}</b>
          <span class="muted" style="margin-left: 8px">{{ typeLabel(current.type) }} · {{ current.orgName || '未归属' }}</span>
        </div>
        <div class="spacer"></div>
        <el-button v-if="canWrite" size="small" @click="openEdit(current)">编辑</el-button>
        <el-popconfirm v-if="canWrite" title="确认删除该设备组？" @confirm="removeGroup(current)">
          <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
        </el-popconfirm>
      </div>
      <div class="card-pad">
        <div v-if="canWrite" style="display: flex; gap: 8px; align-items: center; margin-bottom: 14px">
          <el-select v-model="member.deviceId" filterable placeholder="选择设备" style="width: 280px">
            <el-option v-for="d in deviceOptions" :key="d.id" :label="`${d.name} (${d.sn})`" :value="d.id" />
          </el-select>
          <el-select v-model="member.role" style="width: 120px">
            <el-option label="组长" value="leader" />
            <el-option label="成员" value="member" />
            <el-option label="备份" value="backup" />
          </el-select>
          <el-button type="primary" :loading="savingMember" @click="addMember">加入分组</el-button>
          <span class="muted" style="font-size: 12px">演艺团组可把主机器设为组长，其余为成员/备份</span>
        </div>
        <el-table :data="current.members || []" size="default" empty-text="该组暂无设备">
          <el-table-column label="设备" min-width="200">
            <template #default="{ row }"><b>{{ row.name }}</b><div class="mono muted">{{ row.sn }}</div></template>
          </el-table-column>
          <el-table-column label="组内角色" width="120">
            <template #default="{ row }"><el-tag size="small" :type="row.role === 'leader' ? 'warning' : 'info'">{{ roleLabel(row.role) }}</el-tag></template>
          </el-table-column>
          <el-table-column label="激活状态" width="120">
            <template #default="{ row }">{{ statusLabel(row.activationStatus) }}</template>
          </el-table-column>
          <el-table-column v-if="canWrite" label="操作" width="100">
            <template #default="{ row }"><el-button size="small" type="danger" plain @click="removeMember(row)">移出</el-button></template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <el-dialog v-model="visible" :title="form.id ? '编辑设备组' : '新建设备组'" width="480px">
      <el-form label-position="top">
        <el-form-item v-if="!form.id" label="编码"><el-input v-model="form.code" placeholder="留空自动生成" /></el-form-item>
        <el-form-item label="名称"><el-input v-model="form.name" placeholder="例如：大厅迎宾组 / 多机演艺团" /></el-form-item>
        <el-form-item label="类型">
          <el-select v-model="form.type" style="width: 100%">
            <el-option v-for="(label, value) in TYPE_LABELS" :key="value" :label="label" :value="value" />
          </el-select>
        </el-form-item>
        <el-form-item label="归属机构">
          <el-select v-model="form.orgId" clearable style="width: 100%">
            <el-option v-for="o in orgs" :key="o.id" :label="`${o.name}（${o.typeLabel}）`" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="说明"><el-input v-model="form.description" type="textarea" :rows="3" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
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
const TYPE_LABELS = { station: '站点组', performance: '演艺团', display: '展示组', test: '测试组', custom: '自定义' };
const groups = ref([]);
const orgs = ref([]);
const devices = ref([]);
const current = ref(null);
const visible = ref(false);
const saving = ref(false);
const savingMember = ref(false);
const form = reactive({ id: null, code: '', name: '', type: 'station', orgId: null, description: '' });
const member = reactive({ deviceId: null, role: 'member' });
const canWrite = computed(() => auth.can('devices:write'));
const deviceOptions = computed(() => devices.value.filter((d) => !current.value || !(current.value.members || []).some((m) => m.deviceId === d.id)));

function typeLabel(t) { return TYPE_LABELS[t] || t; }
function roleLabel(r) { return r === 'leader' ? '组长' : r === 'backup' ? '备份' : '成员'; }
function statusLabel(s) { return s === 'disabled' ? '已禁用' : s === 'lost' ? '已报失' : s === 'inactive' ? '未激活' : '已激活'; }

async function load() {
  const [g, o, d] = await Promise.all([api('/api/device-groups'), api('/api/orgs'), api('/api/devices')]);
  groups.value = g.groups || [];
  orgs.value = o.orgs || [];
  devices.value = d.devices || [];
  if (current.value) {
    const found = groups.value.find((x) => x.id === current.value.id);
    if (found) await select(found);
    else current.value = null;
  }
}

async function select(g) {
  try {
    const data = await api(`/api/device-groups/${g.id}`);
    current.value = data.group;
  } catch (e) { ElMessage.error(e.message); }
}

function openCreate() {
  Object.assign(form, { id: null, code: '', name: '', type: 'station', orgId: auth.user?.orgId || null, description: '' });
  visible.value = true;
}

function openEdit(g) {
  Object.assign(form, { id: g.id, code: g.code, name: g.name, type: g.type, orgId: g.orgId, description: g.description });
  visible.value = true;
}

async function save() {
  if (!form.name.trim()) { ElMessage.warning('名称必填'); return; }
  saving.value = true;
  try {
    if (form.id) {
      await api(`/api/device-groups/${form.id}`, { method: 'PATCH', body: { name: form.name, type: form.type, description: form.description } });
    } else {
      await api('/api/device-groups', { method: 'POST', body: { ...form } });
    }
    ElMessage.success('已保存');
    visible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function removeGroup(g) {
  try {
    await api(`/api/device-groups/${g.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    if (current.value?.id === g.id) current.value = null;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function addMember() {
  if (!member.deviceId) { ElMessage.warning('请选择设备'); return; }
  savingMember.value = true;
  try {
    const data = await api(`/api/device-groups/${current.value.id}/members`, { method: 'POST', body: { deviceId: member.deviceId, role: member.role } });
    current.value = data.group;
    member.deviceId = null;
    ElMessage.success('已加入分组');
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { savingMember.value = false; }
}

async function removeMember(row) {
  try {
    const data = await api(`/api/device-groups/${current.value.id}/members/${row.deviceId}`, { method: 'DELETE' });
    current.value = data.group;
    ElMessage.success('已移出');
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(() => load().catch((e) => ElMessage.error(e.message)));
</script>
