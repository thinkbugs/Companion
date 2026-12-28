<template>
  <div v-if="job">
    <div class="page-head">
      <div>
        <h2>{{ job.name }} <span class="muted mono" style="font-size:13px">{{ job.code }} · v{{ job.current_version }}</span></h2>
        <p>{{ job.description || '未填写说明' }}</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="$router.push('/jobs')">返回</el-button>
      <el-button v-if="auth.can('jobs:run')" type="primary" @click="openStart">启动岗位</el-button>
    </div>

    <div class="grid grid-2">
      <div class="card card-pad">
        <p class="card-title">当前版本 manifest</p>
        <div class="kv" style="font-size:12.5px">
          <span class="k">角色</span><span>{{ job.role }}</span>
          <span class="k">状态</span><span>{{ job.status }}</span>
          <span class="k">工具</span><span>{{ (currentVersion?.tools || []).join('、') || '—' }}</span>
          <span class="k">守卫</span><span class="mono">{{ JSON.stringify(currentVersion?.guards || {}) }}</span>
        </div>
        <p class="card-title" style="margin-top:16px">步骤</p>
        <el-table :data="steps" size="small">
          <el-table-column prop="seq" label="#" width="50" />
          <el-table-column prop="title" label="步骤" />
          <el-table-column prop="tool" label="工具" width="130" />
          <el-table-column prop="kind" label="类型" width="90" />
        </el-table>
      </div>
      <div class="card card-pad">
        <p class="card-title">版本历史</p>
        <el-table :data="versions" size="small">
          <el-table-column prop="version" label="版本" width="70" />
          <el-table-column prop="changelog" label="变更" />
          <el-table-column prop="created_at" label="时间" width="160">
            <template #default="{ row }">{{ fmt(row.created_at) }}</template>
          </el-table-column>
          <el-table-column label="" width="90">
            <template #default="{ row }"><el-button size="small" @click="rollback(row)">回滚</el-button></template>
          </el-table-column>
        </el-table>
        <p class="card-title" style="margin-top:16px">最近会话</p>
        <el-table :data="job.sessions || []" size="small" @row-click="openSession">
          <el-table-column prop="id" label="会话" width="120"><template #default="{ row }"><span class="mono">{{ row.id.slice(0, 8) }}</span></template></el-table-column>
          <el-table-column prop="status" label="状态" width="120" />
          <el-table-column label="开始" width="160"><template #default="{ row }">{{ fmt(row.started_at) }}</template></el-table-column>
        </el-table>
      </div>
    </div>

    <el-dialog v-model="startVisible" title="启动岗位" width="480px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="deviceId" filterable style="width:100%">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name}（${d.sn}）`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="目标"><el-input v-model="goal" /></el-form-item>
        <el-form-item label="模拟设备数据"><el-switch v-model="mock" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="startVisible=false">取消</el-button><el-button type="primary" @click="start">启动</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const route = useRoute();
const job = ref(null);
const versions = ref([]);
const devices = ref([]);
const startVisible = ref(false);
const deviceId = ref(null);
const goal = ref('');
const mock = ref(false);
const currentVersion = computed(() => job.value?.currentVersion);
const steps = computed(() => (currentVersion.value?.manifest?.steps || []).map((s) => ({ seq: s.seq, title: s.title, tool: s.tool, kind: s.kind })));
function fmt(ts) { return ts ? new Date(Number(ts)).toLocaleString() : '-'; }
async function load() {
  try {
    const [j, d] = await Promise.all([api('/api/jobs/' + route.params.id), api('/api/devices')]);
    job.value = j.job; versions.value = j.versions || []; devices.value = d.devices || [];
  } catch (e) { ElMessage.error(e.message); }
}
function openStart() { deviceId.value = devices.value[0]?.id || null; startVisible.value = true; }
async function start() {
  if (!deviceId.value) return ElMessage.warning('请选择设备');
  try {
    const r = await api('/api/job-sessions', { method: 'POST', body: { jobCode: job.value.code, deviceId: deviceId.value, goal: goal.value, params: { mock: mock.value } } });
    window.location.hash = '#/workbench/' + r.session.id;
  } catch (e) { ElMessage.error(e.message); }
}
function openSession(row) { window.location.hash = '#/workbench/' + row.id; }
async function rollback(v) {
  try { await api('/api/jobs/' + job.value.id + '/rollback', { method: 'POST', body: { version: v.version } }); ElMessage.success('已回滚'); load(); } catch (e) { ElMessage.error(e.message); }
}
onMounted(load);
</script>
