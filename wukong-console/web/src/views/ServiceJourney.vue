<template>
  <div>
    <div class="page-head">
      <div>
        <h2>服务旅程</h2>
        <p>访客 → 绑定 → 取号 → 叫号 → 办结 → 评价 → 转人工/节目；按机构与设备看转化与满意度</p>
      </div>
      <div class="spacer"></div>
      <el-select v-model="days" style="width: 120px" @change="load">
        <el-option label="近 7 天" :value="7" />
        <el-option label="近 30 天" :value="30" />
      </el-select>
      <el-select v-model="deviceId" clearable placeholder="全部设备" style="width: 220px" @change="load">
        <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
      </el-select>
      <el-button @click="load">刷新</el-button>
    </div>

    <div class="grid grid-4" v-if="journey">
      <div class="card stat accent"><div class="stat-label">访客</div><div class="stat-value">{{ journey.funnel.visitors }}</div><div class="stat-hint">有服务动作的账号</div></div>
      <div class="card stat"><div class="stat-label">取号 / 办结</div><div class="stat-value" style="font-size:20px">{{ journey.funnel.tickets }} / {{ journey.funnel.completed }}</div><div class="stat-hint">叫号 {{ journey.funnel.called }}</div></div>
      <div class="card stat"><div class="stat-label">满意度</div><div class="stat-value">{{ journey.reviews.avg }}</div><div class="stat-hint">{{ journey.reviews.count }} 条评价</div></div>
      <div class="card stat"><div class="stat-label">转人工 / 节目</div><div class="stat-value" style="font-size:20px">{{ journey.funnel.handoffs }} / {{ journey.funnel.shows }}</div><div class="stat-hint">服务闭环与互动</div></div>
    </div>

    <div class="card card-pad" style="margin-top:14px" v-if="journey">
      <div class="section-title" style="margin-bottom:12px">转化漏斗</div>
      <div class="funnel">
        <div v-for="step in funnelSteps" :key="step.key" class="funnel-step">
          <div class="funnel-label">{{ step.label }}</div>
          <div class="funnel-bar-wrap"><div class="funnel-bar" :style="{ width: step.pct + '%' }"></div></div>
          <div class="funnel-value">{{ step.value }}</div>
        </div>
      </div>
      <div class="row gap-20 mt-12">
        <el-tag type="info">取号→叫号 {{ journey.conversion.ticketToCall }}%</el-tag>
        <el-tag type="info">叫号→办结 {{ journey.conversion.callToDone }}%</el-tag>
        <el-tag type="info">办结→评价 {{ journey.conversion.doneToReview }}%</el-tag>
        <el-tag type="success">绑定用户 {{ journey.boundUsers }}</el-tag>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top:14px">
      <div class="card card-pad" v-if="journey">
        <div class="section-title" style="margin-bottom:10px">每日服务量</div>
        <el-table :data="journey.daily" size="small" max-height="300">
          <el-table-column prop="date" label="日期" width="90" />
          <el-table-column prop="tickets" label="取号" width="70" />
          <el-table-column prop="completed" label="办结" width="70" />
          <el-table-column prop="reviews" label="评价" width="70" />
        </el-table>
      </div>
      <div class="card card-pad" v-if="journey">
        <div class="section-title" style="margin-bottom:10px">评分分布</div>
        <div v-for="n in [5,4,3,2,1]" :key="n" class="rating-row">
          <span class="rating-label">{{ n }} 分</span>
          <div class="rating-bar-wrap"><div class="rating-bar" :style="{ width: ratingPct(n) + '%' }"></div></div>
          <span class="rating-count">{{ journey.reviews.distribution[n] || 0 }}</span>
        </div>
        <div class="muted" style="font-size:12px;margin-top:10px">平均 {{ journey.reviews.avg }} 分 · 共 {{ journey.reviews.count }} 条</div>
      </div>
    </div>

    <div class="card card-pad" style="margin-top:14px" v-if="journey">
      <div class="section-title" style="margin-bottom:10px">最近旅程事件</div>
      <el-table :data="journey.recent" size="small" max-height="360" empty-text="暂无事件">
        <el-table-column label="时间" width="150"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
        <el-table-column label="事件" width="150"><template #default="{ row }"><el-tag size="small" effect="plain">{{ eventLabel(row.type) }}</el-tag></template></el-table-column>
        <el-table-column label="用户" width="100"><template #default="{ row }">{{ row.appUserId ? '#' + row.appUserId : '系统' }}</template></el-table-column>
        <el-table-column label="设备" width="90"><template #default="{ row }">{{ row.deviceId ? '#' + row.deviceId : '-' }}</template></el-table-column>
        <el-table-column label="详情" min-width="220" show-overflow-tooltip><template #default="{ row }">{{ JSON.stringify(row.payload) }}</template></el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';

const journey = ref(null);
const devices = ref([]);
const days = ref(7);
const deviceId = ref(null);
const eventNames = {
  'app.bind': '绑定设备', 'app.turn': '对话', 'ticket.create': '取号', 'ticket.call': '叫号',
  'ticket.serve': '开始办理', 'ticket.done': '办结', 'ticket.miss': '过号', 'ticket.cancel': '取消',
  'review.create': '评价', 'handoff.create': '转人工', 'perf.start': '节目开演',
};
const eventLabel = (t) => eventNames[t] || t;

const funnelSteps = computed(() => {
  if (!journey.value) return [];
  const f = journey.value.funnel;
  const max = Math.max(1, f.visitors, f.tickets, f.called, f.completed, f.reviewed);
  return [
    { key: 'visitors', label: '访客', value: f.visitors, pct: Math.round(f.visitors / max * 100) },
    { key: 'tickets', label: '取号', value: f.tickets, pct: Math.round(f.tickets / max * 100) },
    { key: 'called', label: '叫号', value: f.called, pct: Math.round(f.called / max * 100) },
    { key: 'completed', label: '办结', value: f.completed, pct: Math.round(f.completed / max * 100) },
    { key: 'reviewed', label: '评价', value: f.reviewed, pct: Math.round(f.reviewed / max * 100) },
  ];
});

function ratingPct(n) {
  if (!journey.value || !journey.value.reviews.count) return 0;
  return Math.round((journey.value.reviews.distribution[n] || 0) / journey.value.reviews.count * 100);
}
function fmt(ts) { if (!ts) return '-'; const d = new Date(ts); return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }

async function load() {
  try {
    const params = new URLSearchParams({ days: days.value });
    if (deviceId.value) params.set('deviceId', deviceId.value);
    const r = await api('/api/service-journey?' + params.toString());
    journey.value = r;
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(async () => {
  try { const d = await api('/api/devices'); devices.value = d.devices || []; } catch { /* ignore */ }
  await load();
});
</script>

<style scoped>
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.gap-20 { gap: 20px; }
.mt-12 { margin-top: 12px; }
.funnel-step { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.funnel-label { width: 70px; font-size: 13px; color: var(--muted); }
.funnel-bar-wrap { flex: 1; height: 18px; background: #eef1ec; border-radius: 9px; overflow: hidden; }
.funnel-bar { height: 100%; border-radius: 9px; background: linear-gradient(90deg, #2f6b57, #a8732f); transition: width .3s; }
.funnel-value { width: 40px; text-align: right; font-weight: 700; color: var(--jade); }
.rating-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.rating-label { width: 40px; font-size: 13px; color: var(--muted); }
.rating-bar-wrap { flex: 1; height: 14px; background: #f1f2ee; border-radius: 7px; overflow: hidden; }
.rating-bar { height: 100%; border-radius: 7px; background: #d9a441; }
.rating-count { width: 30px; text-align: right; font-size: 13px; color: var(--muted); }
</style>
