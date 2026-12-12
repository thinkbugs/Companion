<template>
  <div>
    <div class="page-head">
      <div>
        <h2>CRM 与合规抽检</h2>
        <p>线索从对话/转人工进入；抽检答案并标记违规，全部留痕</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="loadAll">刷新</el-button>
    </div>

    <el-tabs v-model="tab">
      <el-tab-pane label="线索池" name="leads">
        <div class="grid grid-4" style="margin-bottom: 14px">
          <div class="card stat"><div class="stat-label">线索总数</div><div class="stat-value">{{ leadStats.total }}</div><div class="stat-hint">新线索 {{ leadStats.newLeads }} 条</div></div>
          <div class="card stat"><div class="stat-label">高意向</div><div class="stat-value">{{ leadStats.highIntent }}</div><div class="stat-hint">意向等级 3</div></div>
          <div class="card stat"><div class="stat-label">已转人工</div><div class="stat-value">{{ leadStats.handoff }}</div><div class="stat-hint">来自转人工流程</div></div>
          <div class="card stat"><div class="stat-label">待处理工单</div><div class="stat-value">{{ business.handoffsPending ?? '-' }}</div><div class="stat-hint">技能与编排产生的工单</div></div>
        </div>
        <div class="toolbar">
          <el-select v-model="leadFilter.status" clearable placeholder="全部状态" style="width: 140px" @change="loadLeads">
            <el-option v-for="s in leadStatuses" :key="s.value" :label="s.label" :value="s.value" />
          </el-select>
          <el-select v-model="leadFilter.intent" clearable placeholder="全部意向" style="width: 140px" @change="loadLeads">
            <el-option label="高意向" :value="3" />
            <el-option label="中意向" :value="2" />
            <el-option label="低意向" :value="1" />
          </el-select>
          <el-input v-model="leadFilter.q" clearable placeholder="姓名 / 电话 / 主题" style="width: 220px" @keyup.enter="loadLeads" />
          <el-button @click="loadLeads">筛选</el-button>
          <div class="spacer"></div>
          <el-button v-if="auth.can('leads:write')" type="primary" @click="openLead()">新增线索</el-button>
        </div>
        <div class="card">
          <el-table :data="leads" size="default" empty-text="暂无线索">
            <el-table-column label="线索" width="160">
              <template #default="{ row }">
                <b>{{ row.name || row.personKey || '未称呼' }}</b>
                <div class="mono muted">{{ row.ticket }}</div>
              </template>
            </el-table-column>
            <el-table-column prop="topic" label="意向主题" min-width="180" show-overflow-tooltip />
            <el-table-column label="意向" width="80">
              <template #default="{ row }"><el-tag size="small" :type="row.intent === 3 ? 'danger' : row.intent === 2 ? 'warning' : 'info'">{{ intentLabel(row.intent) }}</el-tag></template>
            </el-table-column>
            <el-table-column label="电话" width="120">
              <template #default="{ row }"><span v-if="row.phone">{{ row.phone }}</span><span v-else class="muted">未授权</span></template>
            </el-table-column>
            <el-table-column label="来源" width="80">
              <template #default="{ row }">{{ sourceLabel(row.source) }}</template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }"><el-tag size="small" :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag></template>
            </el-table-column>
            <el-table-column prop="owner" label="负责人" width="90" />
            <el-table-column label="时间" width="120"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column v-if="auth.can('leads:write')" label="操作" width="140" fixed="right">
              <template #default="{ row }">
                <el-button size="small" @click="openLead(row)">编辑</el-button>
                <el-popconfirm title="确认删除该线索？" @confirm="removeLead(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="合规抽检" name="reviews">
        <div class="grid grid-4" style="margin-bottom: 14px">
          <div class="card stat"><div class="stat-label">抽检总数</div><div class="stat-value">{{ reviewStats.total }}</div><div class="stat-hint">已判定 {{ (reviewStats.ok || 0) + (reviewStats.violation || 0) }} 条</div></div>
          <div class="card stat"><div class="stat-label">待判定</div><div class="stat-value">{{ reviewStats.pending }}</div><div class="stat-hint">从真实对话抽样</div></div>
          <div class="card stat"><div class="stat-label">违规</div><div class="stat-value">{{ reviewStats.violation }}</div><div class="stat-hint">需填写原因</div></div>
          <div class="card stat"><div class="stat-label">违规率</div><div class="stat-value">{{ reviewStats.violationRate }}<span style="font-size: 15px; opacity: .7">%</span></div><div class="stat-hint">已判定范围内</div></div>
        </div>
        <div class="toolbar">
          <el-select v-model="reviewFilter" clearable placeholder="全部状态" style="width: 140px" @change="loadReviews">
            <el-option label="待判定" value="pending" />
            <el-option label="合规" value="ok" />
            <el-option label="违规" value="violation" />
          </el-select>
          <el-button @click="loadReviews">筛选</el-button>
          <div class="spacer"></div>
          <el-button v-if="auth.can('reviews:write')" type="primary" :loading="sampling" @click="sampleReviews">抽检最近对话</el-button>
        </div>
        <div class="card">
          <el-table :data="reviews" size="default" empty-text="暂无抽检记录">
            <el-table-column label="问题 / 回复" min-width="360">
              <template #default="{ row }">
                <div class="chat-q">Q {{ row.question }}</div>
                <div class="chat-a">{{ row.answer }}</div>
              </template>
            </el-table-column>
            <el-table-column prop="deviceName" label="设备" width="150" />
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag size="small" :type="row.status === 'violation' ? 'danger' : row.status === 'ok' ? 'success' : 'warning'">
                  {{ row.status === 'violation' ? '违规' : row.status === 'ok' ? '合规' : '待判定' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="reason" label="原因" min-width="160" show-overflow-tooltip />
            <el-table-column prop="reviewer" label="抽检人" width="110" />
            <el-table-column label="时间" width="130"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column v-if="auth.can('reviews:write')" label="操作" width="170" fixed="right">
              <template #default="{ row }">
                <template v-if="row.status === 'pending'">
                  <el-button size="small" type="success" plain @click="judge(row, 'ok')">合规</el-button>
                  <el-button size="small" type="danger" plain @click="judge(row, 'violation')">违规</el-button>
                </template>
                <span v-else class="muted">已判定</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="leadVisible" :title="leadForm.id ? '编辑线索' : '新增线索'" width="560px">
      <el-form label-position="top">
        <div class="grid grid-2">
          <el-form-item label="设备">
            <el-select v-model="leadForm.deviceId" clearable style="width: 100%">
              <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="负责人"><el-input v-model="leadForm.owner" placeholder="服务站同事" /></el-form-item>
        </div>
        <div class="grid grid-2">
          <el-form-item label="称呼"><el-input v-model="leadForm.name" /></el-form-item>
          <el-form-item label="当事人标识"><el-input v-model="leadForm.personKey" :disabled="!!leadForm.id" /></el-form-item>
        </div>
        <el-form-item label="意向主题"><el-input v-model="leadForm.topic" placeholder="创业贷款 / 优待证 / 就业培训" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="意向等级">
            <el-select v-model="leadForm.intent" style="width: 100%">
              <el-option label="高" :value="3" /><el-option label="中" :value="2" /><el-option label="低" :value="1" />
            </el-select>
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="leadForm.status" style="width: 100%">
              <el-option v-for="s in leadStatuses" :key="s.value" :label="s.label" :value="s.value" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="电话">
          <div style="display: flex; gap: 10px; align-items: center; width: 100%">
            <el-input v-model="leadForm.phone" :disabled="!leadForm.consented" placeholder="需本人明确同意后记录" />
            <el-switch v-model="leadForm.consented" active-text="已授权" />
          </div>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="leadForm.notes" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="leadVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveLead">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const tab = ref('leads');
const leads = ref([]);
const reviews = ref([]);
const devices = ref([]);
const leadStats = reactive({ total: 0, newLeads: 0, highIntent: 0, handoff: 0 });
const reviewStats = reactive({ total: 0, pending: 0, ok: 0, violation: 0, violationRate: 0 });
const business = reactive({ handoffsPending: 0 });
const leadFilter = reactive({ status: '', intent: null, q: '' });
const reviewFilter = ref('');
const leadVisible = ref(false);
const saving = ref(false);
const sampling = ref(false);
const leadForm = reactive({ id: null, deviceId: null, personKey: '', name: '', phone: '', topic: '', intent: 2, status: 'new', owner: '', notes: '', consented: false });

const leadStatuses = [
  { value: 'new', label: '新线索' },
  { value: 'contacted', label: '已联系' },
  { value: 'qualified', label: '已确认' },
  { value: 'handoff', label: '已转人工' },
  { value: 'closed', label: '已关闭' },
];

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function intentLabel(v) { return v === 3 ? '高' : v === 2 ? '中' : '低'; }
function statusLabel(s) { return (leadStatuses.find((x) => x.value === s) || {}).label || s; }
function statusType(s) { return s === 'handoff' ? 'danger' : s === 'qualified' ? 'success' : s === 'closed' ? 'info' : 'warning'; }
function sourceLabel(s) { return { device: '设备', handoff: '转人工', manual: '后台' }[s] || s; }

async function loadLeads() {
  const params = new URLSearchParams();
  if (leadFilter.status) params.set('status', leadFilter.status);
  if (leadFilter.intent) params.set('intent', leadFilter.intent);
  if (leadFilter.q.trim()) params.set('q', leadFilter.q.trim());
  try {
    const [l, s] = await Promise.all([api(`/api/leads?${params.toString()}`), api('/api/leads/stats')]);
    leads.value = l.leads || [];
    Object.assign(leadStats, s);
  } catch (e) { ElMessage.error(e.message); }
}

async function loadReviews() {
  try {
    const params = reviewFilter.value ? `?status=${reviewFilter.value}` : '';
    const [r, s] = await Promise.all([api(`/api/reviews${params}`), api('/api/reviews/stats')]);
    reviews.value = r.reviews || [];
    Object.assign(reviewStats, s);
  } catch (e) { ElMessage.error(e.message); }
}

async function loadAll() {
  try {
    const d = await api('/api/devices');
    devices.value = d.devices || [];
    const dash = await api('/api/dashboard?range=24');
    Object.assign(business, dash.business || {});
  } catch { /* ignore */ }
  await Promise.all([loadLeads(), loadReviews()]);
}

function openLead(row) {
  Object.assign(leadForm, row ? {
    id: row.id, deviceId: row.deviceId, personKey: row.personKey || '', name: row.name || '',
    phone: row.phone || '', topic: row.topic || '', intent: row.intent || 2, status: row.status || 'new',
    owner: row.owner || '', notes: row.notes || '', consented: !!row.consented,
  } : {
    id: null, deviceId: devices.value[0]?.id || null, personKey: '', name: '', phone: '', topic: '',
    intent: 2, status: 'new', owner: '', notes: '', consented: false,
  });
  leadVisible.value = true;
}

async function saveLead() {
  if (!leadForm.topic.trim() && !leadForm.name.trim()) { ElMessage.warning('主题或称呼至少填一项'); return; }
  saving.value = true;
  try {
    const body = { ...leadForm, phone: leadForm.consented ? leadForm.phone : '' };
    if (leadForm.id) await api(`/api/leads/${leadForm.id}`, { method: 'PATCH', body });
    else await api('/api/leads', { method: 'POST', body });
    ElMessage.success('已保存');
    leadVisible.value = false;
    await loadLeads();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function removeLead(row) {
  try {
    await api(`/api/leads/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadLeads();
  } catch (e) { ElMessage.error(e.message); }
}

async function sampleReviews() {
  sampling.value = true;
  try {
    const r = await api('/api/reviews/sample', { method: 'POST', body: { limit: 10 } });
    ElMessage.success(`已抽样 ${r.sampled} 条`);
    await loadReviews();
  } catch (e) { ElMessage.error(e.message); } finally { sampling.value = false; }
}

async function judge(row, status) {
  try {
    let reason = '';
    if (status === 'violation') {
      const res = await ElMessageBox.prompt('请填写违规原因（必填）', '判定违规', {
        inputPlaceholder: '例如：越权承诺、无来源回答、泄露隐私',
        inputPattern: /^.{2,200}$/, inputErrorMessage: '请填写 2-200 字原因',
      });
      reason = res.value;
    }
    await api(`/api/reviews/${row.id}`, { method: 'PATCH', body: { status, reason } });
    ElMessage.success('已记录判定');
    await loadReviews();
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败');
  }
}

onMounted(loadAll);
</script>
