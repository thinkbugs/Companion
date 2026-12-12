<template>
  <div>
    <div class="page-head">
      <div>
        <h2>运营工作台</h2>
        <p>设备健康、AI 效能、内容与告警的全局视图</p>
      </div>
      <div class="spacer"></div>
      <el-radio-group v-model="range" size="small" @change="load">
        <el-radio-button :value="24">24 小时</el-radio-button>
        <el-radio-button :value="72">3 天</el-radio-button>
        <el-radio-button :value="168">7 天</el-radio-button>
      </el-radio-group>
      <el-button size="small" :loading="loading" @click="load">刷新</el-button>
    </div>

    <el-alert
      v-if="data && !data.hub.online"
      type="warning" show-icon :closable="false" style="margin-bottom: 14px"
      title="数据面 Hub 未连接"
      :description="data.hub.error || '请确认 hub 进程已启动（npm run hub），否则设备状态与试跑不可用。'"
    />

    <div class="grid grid-4">
      <div class="card stat accent">
        <div class="stat-label"><el-icon><Cpu /></el-icon>设备在线</div>
        <div class="stat-value">{{ data?.devices.online ?? '-' }}<span style="font-size: 15px; opacity: .7"> / {{ data?.devices.total ?? '-' }}</span></div>
        <div class="stat-hint">SDK 控制在线 {{ data?.devices.sdkOnline ?? 0 }} 台 · 低电量 {{ data?.devices.lowBattery ?? 0 }} 台</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><ChatDotRound /></el-icon>{{ rangeLabel }}对话轮次</div>
        <div class="stat-value">{{ data?.metrics.turns ?? '-' }}</div>
        <div class="stat-hint">失败 {{ data?.metrics.errors ?? 0 }} 轮 · 知识命中 {{ data?.metrics.kbHits ?? 0 }} 轮</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Collection /></el-icon>知识命中率</div>
        <div class="stat-value">{{ kbRate }}<span style="font-size: 15px; opacity: .7">%</span></div>
        <div class="stat-hint">已发布 {{ data?.kb.published ?? 0 }} 篇 · 待审 {{ data?.pendingKb ?? 0 }} 篇 · 向量/混合 {{ data?.metrics.vectorTurns ?? 0 }} 轮</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Timer /></el-icon>首字 / 单轮</div>
        <div class="stat-value">{{ data?.metrics.avgTtftMs ?? '-' }}</div>
        <div class="stat-hint">ms 首字 · 单轮 {{ data?.metrics.avgTotalMs ?? '-' }} ms · 工具调用 {{ data?.metrics.toolTurns ?? 0 }} 轮 · 主备切换 {{ data?.metrics.failoverTurns ?? 0 }} 轮</div>
      </div>
    </div>

    <div class="grid grid-4" style="margin-top: 14px">
      <div class="card stat">
        <div class="stat-label"><el-icon><TrendCharts /></el-icon>CRM 线索</div>
        <div class="stat-value">{{ data?.business.leadsTotal ?? 0 }}</div>
        <div class="stat-hint">新线索 {{ data?.business.leadsNew ?? 0 }} · 高意向 {{ data?.business.leadsHigh ?? 0 }}</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Service /></el-icon>转人工工单</div>
        <div class="stat-value">{{ data?.business.handoffsPending ?? 0 }}</div>
        <div class="stat-hint">待处理工单</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Phone /></el-icon>通话</div>
        <div class="stat-value">{{ data?.business.callsTotal ?? 0 }}</div>
        <div class="stat-hint">接通 {{ data?.business.callsConnected ?? 0 }} · 累计 {{ Math.round((data?.business.callDurationSec ?? 0) / 60) }} 分钟</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><DocumentChecked /></el-icon>合规抽检</div>
        <div class="stat-value">{{ data?.business.reviewsPending ?? 0 }}</div>
        <div class="stat-hint">待判定 · 违规 {{ data?.business.reviewsViolation ?? 0 }} · 投递失败 {{ data?.business.deliveriesFailed ?? 0 }}</div>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top: 14px">
      <div class="card card-pad span-2">
        <div style="display: flex; align-items: center">
          <div>
            <p class="card-title">对话趋势</p>
            <p class="card-desc">{{ rangeLabel }}轮次、知识命中与失败分布</p>
          </div>
          <div style="flex: 1"></div>
          <el-tag size="small" effect="plain">共 {{ data?.metrics.turns ?? 0 }} 轮</el-tag>
        </div>
        <div ref="chartEl" class="trend-chart"></div>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top: 14px">
      <div class="card card-pad">
        <div style="display: flex; align-items: center; margin-bottom: 8px">
          <div>
            <p class="card-title">最近对话</p>
            <p class="card-desc">来自真实设备与运营试跑</p>
          </div>
          <div style="flex: 1"></div>
          <router-link to="/conversations" style="font-size: 12px">全部</router-link>
        </div>
        <div v-if="!data?.recentTurns.length" class="empty">
          <div class="empty-mark"><el-icon><ChatLineRound /></el-icon></div>
          <h3>还没有对话</h3>
          <p>在设备详情里发起一次“试跑”，或让机器人在线后对话，数据会实时汇总到这里。</p>
        </div>
        <div v-for="t in data?.recentTurns || []" :key="t.id" class="chat-line">
          <div class="chat-q">Q {{ t.user_text }}</div>
          <div class="chat-a">{{ t.assistant_text }}</div>
          <div class="chat-meta">
            <span>{{ t.device_name || t.sn || '未绑定设备' }}</span>
            <span>{{ fmt(t.ts) }}</span>
            <span v-if="t.kb_hit" class="good">知识命中</span>
            <span v-if="t.error" class="danger">{{ t.error }}</span>
          </div>
        </div>
      </div>

      <div class="card card-pad">
        <div style="display: flex; align-items: center; margin-bottom: 8px">
          <div>
            <p class="card-title">告警</p>
            <p class="card-desc">离线、低电量与数据面异常</p>
          </div>
          <div style="flex: 1"></div>
          <el-tag v-if="data?.openAlertCount" type="danger" size="small">{{ data.openAlertCount }} 条未处理</el-tag>
        </div>
        <div v-if="!data?.alerts.length" class="empty" style="padding: 30px 10px">
          <div class="empty-mark" style="background: var(--jade-soft)"><el-icon><CircleCheck /></el-icon></div>
          <h3>暂无未处理告警</h3>
          <p>设备离线或低电量时，Hub 会自动上报到这里。</p>
        </div>
        <div v-for="a in data?.alerts || []" :key="a.id" class="chat-line">
          <div style="display: flex; align-items: center; gap: 8px">
            <el-tag :type="a.severity === 'high' ? 'danger' : 'warning'" size="small">{{ a.severity === 'high' ? '高' : '中' }}</el-tag>
            <b style="font-size: 13px">{{ a.message }}</b>
          </div>
          <div class="chat-meta"><span>{{ a.type }}</span><span>{{ fmt(a.created_at) }}</span></div>
        </div>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div style="display: flex; align-items: center; margin-bottom: 8px">
        <div>
          <p class="card-title">设备概览</p>
          <p class="card-desc">点击设备进入台账与试跑</p>
        </div>
        <div style="flex: 1"></div>
        <router-link to="/devices" style="font-size: 12px">设备台账</router-link>
      </div>
      <el-table :data="data?.devicesBrief || []" size="small" empty-text="尚未登记设备">
        <el-table-column label="设备" min-width="200">
          <template #default="{ row }">
            <router-link :to="`/devices/${row.id}`" style="font-weight: 600">{{ row.name }}</router-link>
            <div class="mono muted">{{ row.sn }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="120">
          <template #default="{ row }">
            <span class="tag-dot" :style="{ background: row.online ? '#3e9c77' : '#a8423a' }"></span>{{ row.online ? '在线' : '离线' }}
          </template>
        </el-table-column>
        <el-table-column label="SDK" width="100">
          <template #default="{ row }">
            <span :class="row.sdkOnline ? 'good' : 'muted'">{{ row.sdkOnline ? '在线' : '未启动' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="电量" width="90">
          <template #default="{ row }">{{ row.battery === null || row.battery === undefined ? '-' : row.battery + '%' }}</template>
        </el-table-column>
        <el-table-column prop="firmware" label="固件" min-width="170" show-overflow-tooltip />
        <el-table-column label="角色 / 场景" min-width="170">
          <template #default="{ row }">
            <span v-if="row.persona">{{ row.persona.name }} <span class="muted">/ {{ row.scene?.name }}</span></span>
            <span v-else class="warn">未绑定</span>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import * as echarts from 'echarts';
import { api } from '../api/client';

const data = ref(null);
const loading = ref(false);
const range = ref(24);
const chartEl = ref(null);
let chart = null;
let timer = null;

const rangeLabel = computed(() => (range.value === 24 ? '24 小时' : range.value === 72 ? '3 天' : '7 天'));
const kbRate = computed(() => {
  const d = data.value;
  if (!d || !d.metrics.turns) return 0;
  return Math.round((d.metrics.kbHits / d.metrics.turns) * 100);
});

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function load() {
  loading.value = true;
  try {
    data.value = await api(`/api/dashboard?range=${range.value}`);
    await nextTick();
    renderChart();
  } finally {
    loading.value = false;
  }
}

function renderChart() {
  if (!chartEl.value || !data.value) return;
  if (!chart) chart = echarts.init(chartEl.value);
  const trend = data.value.trend || [];
  const labels = trend.map((b) => {
    const d = new Date(b.at);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`;
  });
  chart.setOption({
    grid: { left: 42, right: 18, top: 26, bottom: 34 },
    tooltip: { trigger: 'axis' },
    legend: { right: 0, top: 0, textStyle: { fontSize: 11, color: '#6b7a73' }, itemWidth: 12, itemHeight: 6 },
    xAxis: {
      type: 'category', data: labels,
      axisLine: { lineStyle: { color: '#e3e6df' } },
      axisLabel: { color: '#8a978f', fontSize: 10, hideOverlap: true },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value', minInterval: 1,
      splitLine: { lineStyle: { color: '#eef0ea' } },
      axisLabel: { color: '#8a978f', fontSize: 10 },
    },
    series: [
      {
        name: '轮次', type: 'line', smooth: true, symbol: 'circle', symbolSize: 4,
        data: trend.map((b) => b.turns),
        lineStyle: { color: '#2f6b57', width: 2 },
        itemStyle: { color: '#2f6b57' },
        areaStyle: { color: 'rgba(47,107,87,.10)' },
      },
      {
        name: '知识命中', type: 'line', smooth: true, symbol: 'none',
        data: trend.map((b) => b.kb),
        lineStyle: { color: '#b8843f', width: 1.5, type: 'dashed' },
        itemStyle: { color: '#b8843f' },
      },
      {
        name: '失败', type: 'bar', barWidth: 6,
        data: trend.map((b) => b.errors),
        itemStyle: { color: 'rgba(168,66,58,.55)', borderRadius: [3, 3, 0, 0] },
      },
    ],
  }, true);
}

function resize() { if (chart) chart.resize(); }

onMounted(async () => {
  await load();
  window.addEventListener('resize', resize);
  timer = setInterval(load, 30000);
});
onUnmounted(() => {
  window.removeEventListener('resize', resize);
  if (timer) clearInterval(timer);
  if (chart) { chart.dispose(); chart = null; }
});
</script>
