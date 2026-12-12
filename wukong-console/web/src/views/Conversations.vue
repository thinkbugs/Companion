<template>
  <div>
    <div class="page-head">
      <div>
        <h2>对话审计</h2>
        <p>真实设备轮次与运营试跑的完整记录；含知识来源、时延与错误</p>
      </div>
      <div class="spacer"></div>
      <el-select v-model="deviceId" clearable placeholder="全部设备" style="width: 200px" @change="load">
        <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
      </el-select>
      <el-input v-model="q" clearable placeholder="搜索问答内容" style="width: 220px" @keyup.enter="load" />
      <el-button @click="load">筛选</el-button>
      <el-button @click="exportTurns">导出 NDJSON</el-button>
      <el-popconfirm v-if="auth.can('conversations:delete')" :title="deviceId ? '确认清空该设备的对话？' : '确认清空全部对话？仅超级管理员可清空全部。'" @confirm="clearTurns">
        <template #reference><el-button type="danger" plain>清空</el-button></template>
      </el-popconfirm>
    </div>

    <div class="card">
      <el-table :data="turns" size="default" empty-text="暂无对话记录">
        <el-table-column type="expand">
          <template #default="{ row }">
            <div style="padding: 4px 18px 14px">
              <p class="section-title" style="margin-bottom: 6px">完整回复</p>
              <div class="chat-a">{{ row.assistant_text || '（空）' }}</div>
              <div class="chat-meta" style="margin-top: 10px">
                <span>ASR {{ row.asr_ms || 0 }}ms</span>
                <span>首字 {{ row.ttft_ms || 0 }}ms</span>
                <span>总耗时 {{ row.total_ms || 0 }}ms</span>
                <span>模型 {{ row.model || '-' }}</span>
                <span v-if="row.error" class="danger">错误：{{ row.error }}</span>
              </div>
              <div v-if="row.kb_sources?.length" style="margin-top: 10px">
                <p class="section-title" style="margin-bottom: 6px">知识来源</p>
                <el-tag v-for="s in row.kb_sources" :key="s.title" size="small" effect="plain" style="margin: 0 6px 6px 0">{{ s.title }} · {{ s.score }}</el-tag>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="140">
          <template #default="{ row }">{{ fmt(row.ts) }}</template>
        </el-table-column>
        <el-table-column label="设备" width="170">
          <template #default="{ row }"><span>{{ row.device_name || row.sn || '未绑定' }}</span><el-tag v-if="row.protocol === 'aicontrol'" size="small" type="warning" style="margin-left:4px">AIControl</el-tag></template>
        </el-table-column>
        <el-table-column prop="user_text" label="问题" min-width="220" show-overflow-tooltip />
        <el-table-column prop="assistant_text" label="回复" min-width="320" show-overflow-tooltip />
        <el-table-column label="知识" width="80">
          <template #default="{ row }"><el-tag v-if="row.kb_hit" size="small" type="success">命中</el-tag><span v-else class="muted">-</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }"><span :class="row.error ? 'danger' : 'good'">{{ row.error ? '异常' : '正常' }}</span></template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const turns = ref([]);
const devices = ref([]);
const deviceId = ref(null);
const q = ref('');

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function load() {
  const params = new URLSearchParams({ limit: '200' });
  if (deviceId.value) params.set('deviceId', deviceId.value);
  if (q.value.trim()) params.set('q', q.value.trim());
  try {
    const data = await api(`/api/turns?${params.toString()}`);
    turns.value = data.turns || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function exportTurns() {
  const params = deviceId.value ? `?deviceId=${deviceId.value}` : '';
  window.open(`/api/turns/export${params}`, '_blank');
}

async function clearTurns() {
  try {
    const params = deviceId.value ? `?deviceId=${deviceId.value}` : '';
    await api(`/api/turns${params}`, { method: 'DELETE' });
    ElMessage.success('已清空');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(async () => {
  try {
    const d = await api('/api/devices');
    devices.value = d.devices || [];
  } catch { /* ignore */ }
  load();
});
</script>
