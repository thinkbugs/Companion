<template>
  <div>
    <div class="page-head">
      <div>
        <h2>操作审计</h2>
        <p>追加写、不可修改；记录谁在什么时间改了什么</p>
      </div>
      <div class="spacer"></div>
      <el-input v-model="actor" placeholder="操作人 / 动作" clearable style="width: 200px" @keyup.enter="load" />
      <el-input v-model="action" placeholder="动作前缀，如 kb." clearable style="width: 180px" @keyup.enter="load" />
      <el-button @click="load">筛选</el-button>
      <el-button @click="quick('app.')">App</el-button>
      <el-button @click="quick('app.device.command')">设备命令</el-button>
      <el-button @click="quick('agent.tool')">实时工具</el-button>
      <el-button @click="quick('')">全部</el-button>
    </div>

    <div class="card">
      <el-table :data="logs" size="default" empty-text="暂无审计记录">
        <el-table-column type="expand">
          <template #default="{ row }">
            <pre class="mono" style="white-space: pre-wrap; padding: 10px 18px; margin: 0; color: #52645c">{{ JSON.stringify(row.detail, null, 2) }}</pre>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="150">
          <template #default="{ row }">{{ fmt(row.ts) }}</template>
        </el-table-column>
        <el-table-column prop="actor_name" label="操作人" width="140" />
        <el-table-column prop="action" label="动作" width="190">
          <template #default="{ row }"><span class="mono">{{ row.action }}</span></template>
        </el-table-column>
        <el-table-column prop="target" label="对象" min-width="220" show-overflow-tooltip />
        <el-table-column prop="ip" label="IP" width="130" />
        <el-table-column prop="ua" label="UA" min-width="200" show-overflow-tooltip />
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';

const logs = ref([]);
const actor = ref('');
const action = ref('');

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

async function load() {
  const params = new URLSearchParams({ limit: '200' });
  if (actor.value.trim()) params.set('actor', actor.value.trim());
  if (action.value.trim()) params.set('action', action.value.trim());
  try {
    const data = await api(`/api/audit?${params.toString()}`);
    logs.value = data.logs || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function quick(prefix) {
  action.value = prefix;
  load();
}

onMounted(load);
</script>
