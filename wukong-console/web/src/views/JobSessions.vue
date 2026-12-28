<template>
  <div>
    <div class="page-head">
      <div><h2>岗位会话</h2><p>所有岗位执行实例：状态、步骤、工具与失败原因。</p></div>
      <div class="spacer"></div>
      <el-select v-model="status" clearable placeholder="全部状态" style="width:160px" @change="load">
        <el-option v-for="s in STATUS" :key="s" :label="s" :value="s" />
      </el-select>
      <el-select v-model="deviceId" clearable placeholder="全部设备" style="width:200px" @change="load">
        <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
      </el-select>
      <el-button @click="load">刷新</el-button>
    </div>
    <div class="card card-pad">
      <el-table :data="sessions" size="small" @row-click="open">
        <el-table-column label="会话" width="130"><template #default="{ row }"><span class="mono">{{ row.id.slice(0, 8) }}</span></template></el-table-column>
        <el-table-column prop="goal" label="目标" />
        <el-table-column prop="status" label="状态" width="130" />
        <el-table-column label="步骤" width="100"><template #default="{ row }">{{ (row.steps || []).filter((s) => s.status === 'done').length }}/{{ (row.steps || []).length }}</template></el-table-column>
        <el-table-column label="开始" width="160"><template #default="{ row }">{{ fmt(row.started_at) }}</template></el-table-column>
        <el-table-column label="错误" width="220"><template #default="{ row }"><span class="muted">{{ row.error || '-' }}</span></template></el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';

const STATUS = ['created', 'running', 'waiting_approval', 'paused', 'completed', 'failed', 'aborted'];
const sessions = ref([]);
const devices = ref([]);
const status = ref('');
const deviceId = ref(null);
function fmt(ts) { return ts ? new Date(Number(ts)).toLocaleString() : '-'; }
async function load() {
  try {
    const q = new URLSearchParams();
    if (status.value) q.set('status', status.value);
    if (deviceId.value) q.set('deviceId', deviceId.value);
    const [s, d] = await Promise.all([api('/api/job-sessions?' + q.toString()), api('/api/devices')]);
    sessions.value = s.sessions || []; devices.value = d.devices || [];
  } catch (e) { ElMessage.error(e.message); }
}
function open(row) { window.location.hash = '#/workbench/' + row.id; }
onMounted(load);
</script>
