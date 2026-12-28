<template>
  <div>
    <div class="page-head">
      <div><h2>审批中心</h2><p>高风险工具调用需人工确认；超时默认拒绝。</p></div>
      <div class="spacer"></div>
      <el-select v-model="status" clearable placeholder="全部状态" style="width:150px" @change="load">
        <el-option label="待审批" value="pending" /><el-option label="已同意" value="approved" /><el-option label="已拒绝" value="rejected" /><el-option label="已过期" value="expired" />
      </el-select>
      <el-button @click="load">刷新</el-button>
    </div>
    <div class="card card-pad">
      <el-table :data="rows" size="small">
        <el-table-column prop="title" label="事项" />
        <el-table-column prop="detail" label="详情" />
        <el-table-column prop="risk_level" label="风险" width="80" />
        <el-table-column prop="status" label="状态" width="100" />
        <el-table-column label="请求时间" width="160"><template #default="{ row }">{{ fmt(row.requested_at) }}</template></el-table-column>
        <el-table-column label="操作" width="200">
          <template #default="{ row }">
            <el-button size="small" @click="openSession(row)">查看会话</el-button>
            <template v-if="row.status === 'pending' && auth.can('approvals:write')">
              <el-button size="small" type="success" @click="decide(row, 'approved')">同意</el-button>
              <el-button size="small" type="danger" plain @click="decide(row, 'rejected')">拒绝</el-button>
            </template>
          </template>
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
const rows = ref([]);
const status = ref('pending');
function fmt(ts) { return ts ? new Date(Number(ts)).toLocaleString() : '-'; }
async function load() {
  try { const q = status.value ? '?status=' + status.value : ''; const r = await api('/api/job-approvals' + q); rows.value = r.approvals || []; } catch (e) { ElMessage.error(e.message); }
}
async function decide(row, decision) {
  try { await api('/api/job-approvals/' + row.id + '/decide', { method: 'POST', body: { decision } }); ElMessage.success(decision === 'approved' ? '已同意' : '已拒绝'); await load(); } catch (e) { ElMessage.error(e.message); }
}
function openSession(row) { window.location.hash = '#/workbench/' + row.session_id; }
onMounted(load);
</script>
