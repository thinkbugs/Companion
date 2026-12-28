<template>
  <div>
    <div class="page-head">
      <div>
        <h2>岗位智能体</h2>
        <p>版本化岗位 manifest；启动后由后台 Runtime 计划、调用工具、观察与审批。</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('jobs:write')" type="primary" @click="openCreate">新建岗位</el-button>
    </div>

    <div class="grid grid-3">
      <div v-for="j in jobs" :key="j.id" class="card card-pad">
        <div style="display:flex;align-items:flex-start;gap:10px">
          <div style="flex:1">
            <p class="card-title" style="font-size:15px">{{ j.name }}</p>
            <p class="card-desc mono">{{ j.code }} · v{{ j.current_version }}</p>
          </div>
          <el-tag size="small" :type="j.status === 'published' ? 'success' : j.status === 'offline' ? 'info' : 'warning'">{{ statusLabel(j.status) }}</el-tag>
        </div>
        <p class="muted" style="font-size:12.5px;line-height:1.7;min-height:38px;margin:10px 0">{{ j.description || '未填写说明' }}</p>
        <div class="kv" style="font-size:12.5px">
          <span class="k">角色</span><span>{{ j.role }}</span>
          <span class="k">当前版本</span><span>v{{ j.current_version }}</span>
          <span class="k">历史会话</span><span>{{ j.sessions }}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
          <el-button size="small" @click="$router.push('/jobs/'+j.id)">详情</el-button>
          <el-button v-if="auth.can('jobs:run')" size="small" type="primary" @click="openStart(j)">启动</el-button>
          <el-button v-if="auth.can('jobs:write')" size="small" @click="openEdit(j)">编辑</el-button>
          <el-button v-if="auth.can('jobs:write')" size="small" @click="publish(j)">发布</el-button>
          <el-button v-if="auth.can('jobs:write')" size="small" type="danger" plain @click="offline(j)">下线</el-button>
        </div>
      </div>
      <div v-if="!jobs.length" class="card card-pad muted">暂无岗位</div>
    </div>

    <el-dialog v-model="startVisible" title="启动岗位" width="520px">
      <el-form label-position="top">
        <el-form-item label="岗位"><el-input :model-value="`${startJob?.name || ''}（${startJob?.code || ''}）`" disabled /></el-form-item>
        <el-form-item label="设备">
          <el-select v-model="deviceId" filterable style="width:100%">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name}（${d.sn}）`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="目标"><el-input v-model="goal" placeholder="例如：接待今天来访的老兵" /></el-form-item>
        <el-form-item label="模拟设备数据（无机器人时）">
          <el-switch v-model="mock" /><span class="muted" style="margin-left:8px;font-size:12px">仅用于联调，结果会标记 mock</span>
        </el-form-item>
      </el-form>
      <template #footer><el-button @click="startVisible=false">取消</el-button><el-button type="primary" :loading="starting" @click="start">启动</el-button></template>
    </el-dialog>

    <el-dialog v-model="editVisible" :title="form.id ? '编辑岗位' : '新建岗位'" width="620px">
      <el-form label-position="top">
        <div class="grid grid-2">
          <el-form-item label="编码（唯一）"><el-input v-model="form.code" :disabled="!!form.id" placeholder="receptionist" /></el-form-item>
          <el-form-item label="名称"><el-input v-model="form.name" placeholder="前台接待员" /></el-form-item>
        </div>
        <div class="grid grid-2">
          <el-form-item label="角色">
            <el-select v-model="form.role" style="width:100%">
              <el-option label="前台接待" value="receptionist" />
              <el-option label="引导" value="guide" />
              <el-option label="巡检" value="inspector" />
              <el-option label="陪伴" value="companion" />
            </el-select>
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="form.status" style="width:100%">
              <el-option label="草稿" value="draft" /><el-option label="已发布" value="published" /><el-option label="下线" value="offline" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="说明"><el-input v-model="form.description" type="textarea" :rows="3" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="editVisible=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">保存</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const jobs = ref([]);
const devices = ref([]);
const startVisible = ref(false);
const startJob = ref(null);
const deviceId = ref(null);
const goal = ref('');
const mock = ref(false);
const starting = ref(false);
const editVisible = ref(false);
const saving = ref(false);
const form = reactive({ id: null, code: '', name: '', role: 'receptionist', status: 'draft', description: '' });

function statusLabel(s) { return s === 'published' ? '已发布' : s === 'offline' ? '已下线' : '草稿'; }

async function load() {
  try {
    const [j, d] = await Promise.all([api('/api/jobs'), api('/api/devices')]);
    jobs.value = j.jobs || [];
    devices.value = d.devices || [];
  } catch (e) { ElMessage.error(e.message); }
}
function openCreate() { Object.assign(form, { id: null, code: '', name: '', role: 'receptionist', status: 'draft', description: '' }); editVisible.value = true; }
function openEdit(j) { Object.assign(form, { id: j.id, code: j.code, name: j.name, role: j.role, status: j.status, description: j.description }); editVisible.value = true; }
async function save() {
  if (!form.code.trim() || !form.name.trim()) { ElMessage.warning('编码与名称必填'); return; }
  saving.value = true;
  try {
    if (form.id) await api('/api/jobs/' + form.id, { method: 'PATCH', body: { name: form.name, role: form.role, status: form.status, description: form.description } });
    else await api('/api/jobs', { method: 'POST', body: { code: form.code, name: form.name, role: form.role, description: form.description } });
    ElMessage.success('已保存'); editVisible.value = false; await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}
async function publish(j) { try { await api('/api/jobs/' + j.id + '/publish', { method: 'POST', body: {} }); ElMessage.success('已发布'); await load(); } catch (e) { ElMessage.error(e.message); } }
async function offline(j) { try { await api('/api/jobs/' + j.id, { method: 'DELETE' }); ElMessage.success('已下线'); await load(); } catch (e) { ElMessage.error(e.message); } }
function openStart(j) { startJob.value = j; deviceId.value = devices.value[0]?.id || null; goal.value = ''; mock.value = false; startVisible.value = true; }
async function start() {
  if (!deviceId.value) { ElMessage.warning('请选择设备'); return; }
  starting.value = true;
  try {
    const r = await api('/api/job-sessions', { method: 'POST', body: { jobCode: startJob.value.code, deviceId: deviceId.value, goal: goal.value, params: { mock: mock.value } } });
    ElMessage.success('已创建会话');
    startVisible.value = false;
    window.location.hash = '#/workbench/' + r.session.id;
  } catch (e) { ElMessage.error(e.message); } finally { starting.value = false; }
}
onMounted(load);
</script>
