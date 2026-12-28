<template>
  <div v-if="session">
    <div class="page-head">
      <div>
        <h2>岗位工作台 <span class="mono muted" style="font-size:13px">{{ session.id.slice(0, 8) }}</span></h2>
        <p>{{ session.goal }} · 设备 #{{ session.device_id }} · 状态 <b>{{ session.status }}</b></p>
      </div>
      <div class="spacer"></div>
      <el-button @click="$router.push('/job-sessions')">会话列表</el-button>
      <el-button v-if="canRun && session.status === 'paused'" type="primary" @click="act('resume')">恢复</el-button>
      <el-button v-if="canRun && ['running','waiting_approval'].includes(session.status)" @click="act('pause')">暂停</el-button>
      <el-button v-if="canRun && !['completed','failed','aborted'].includes(session.status)" type="danger" plain @click="act('cancel')">取消</el-button>
    </div>

    <div v-if="pendingApproval" class="card card-pad" style="margin-bottom:16px;border-left:4px solid #e6a23c">
      <p class="card-title">待审批：{{ pendingApproval.title }}</p>
      <p class="muted" style="font-size:13px">{{ pendingApproval.detail }}</p>
      <div style="margin-top:10px;display:flex;gap:8px">
        <el-button type="success" @click="decide('approved')">同意</el-button>
        <el-button type="danger" plain @click="decide('rejected')">拒绝</el-button>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card card-pad">
        <p class="card-title">步骤</p>
        <el-table :data="session.steps || []" size="small">
          <el-table-column prop="seq" label="#" width="45" />
          <el-table-column prop="title" label="步骤" />
          <el-table-column prop="status" label="状态" width="95" />
          <el-table-column prop="retry_count" label="重试" width="60" />
          <el-table-column prop="error" label="错误" />
        </el-table>
        <p class="card-title" style="margin-top:16px">工具调用</p>
        <el-table :data="(session.toolCalls || []).slice(0, 20)" size="small">
          <el-table-column prop="tool" label="工具" width="120" />
          <el-table-column prop="status" label="状态" width="90" />
          <el-table-column prop="latency_ms" label="耗时" width="80" />
          <el-table-column label="结果" width="260"><template #default="{ row }"><span class="muted mono" style="font-size:11px">{{ short(row.result_json) }}</span></template></el-table-column>
        </el-table>
      </div>
      <div class="card card-pad">
        <p class="card-title">实时事件 <span class="muted" style="font-size:12px">（2s 轮询）</span></p>
        <div class="event-list">
          <div v-for="e in events" :key="e.id" class="event-row">
            <span class="mono muted">{{ e.seq }}</span>
            <el-tag size="small" effect="plain">{{ e.type }}</el-tag>
            <span style="font-size:12px">{{ eventText(e) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const route = useRoute();
const session = ref(null);
const events = ref([]);
const timer = ref(null);
const canRun = computed(() => auth.can('jobs:run'));
const pendingApproval = computed(() => (session.value?.approvals || []).find((a) => a.status === 'pending'));
function short(s) { return String(s || '').slice(0, 160); }
function eventText(e) {
  const p = e.payload || {};
  if (e.type === 'step') return `${p.title || ''} · ${p.status || ''}${p.error ? ' · ' + p.error : ''}`;
  if (e.type === 'tool') return `${p.tool || ''} · ${p.ok === false ? '失败' : '完成'}${p.error ? ' · ' + p.error : ''}`;
  if (e.type === 'approval') return `${p.title || ''} · ${p.status || ''}`;
  if (e.type === 'error') return p.error || '';
  return p.status || '';
}
async function load() {
  try {
    const [s, ev] = await Promise.all([api('/api/job-sessions/' + route.params.id), api('/api/job-sessions/' + route.params.id + '/events?since=0')]);
    session.value = s.session; events.value = ev.events || [];
  } catch (e) { ElMessage.error(e.message); }
}
async function poll() {
  try {
    const since = events.value.length ? events.value[events.value.length - 1].seq : 0;
    const [s, ev] = await Promise.all([api('/api/job-sessions/' + route.params.id), api(`/api/job-sessions/${route.params.id}/events?since=${since}`)]);
    session.value = s.session;
    if (ev.events?.length) events.value = events.value.concat(ev.events);
  } catch { /* keep polling */ }
}
async function act(action) {
  try { const r = await api(`/api/job-sessions/${route.params.id}/${action}`, { method: 'POST', body: {} }); session.value = r.session; ElMessage.success('已' + ({ pause: '暂停', resume: '恢复', cancel: '取消' }[action] || action)); } catch (e) { ElMessage.error(e.message); }
}
async function decide(decision) {
  try {
    await api('/api/job-approvals/' + pendingApproval.value.id + '/decide', { method: 'POST', body: { decision } });
    ElMessage.success(decision === 'approved' ? '已同意' : '已拒绝');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}
onMounted(async () => { await load(); timer.value = setInterval(poll, 2000); });
onBeforeUnmount(() => clearInterval(timer.value));
</script>

<style scoped>
.event-list { max-height: 520px; overflow: auto; }
.event-row { display: flex; gap: 8px; align-items: flex-start; padding: 6px 0; border-bottom: 1px solid var(--border-soft, #eee); }
</style>
