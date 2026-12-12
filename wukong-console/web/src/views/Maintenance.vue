<template>
  <div>
    <div class="page-head">
      <div>
        <h2>备份与升级</h2>
        <p>SQLite 在线备份、下载与恢复；恢复在控制面重启时生效</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="canWrite" type="primary" :loading="creating" @click="createBackup">立即备份</el-button>
    </div>

    <div class="grid grid-4" style="margin-bottom: 14px">
      <div class="card stat"><div class="stat-label">应用版本</div><div class="stat-value" style="font-size: 22px">{{ version.appVersion || '-' }}</div><div class="stat-hint">Node {{ version.node || '-' }}</div></div>
      <div class="card stat"><div class="stat-label">数据库版本</div><div class="stat-value" style="font-size: 22px">v{{ version.schemaVersion ?? '-' }}</div><div class="stat-hint">升级前先备份</div></div>
      <div class="card stat"><div class="stat-label">备份数量</div><div class="stat-value">{{ backups.length }}</div><div class="stat-hint">data/backups</div></div>
      <div class="card stat"><div class="stat-label">运行时长</div><div class="stat-value" style="font-size: 22px">{{ Math.round((version.uptimeSec || 0) / 60) }}<span style="font-size: 14px; opacity: .7"> 分</span></div><div class="stat-hint">进程 uptime</div></div>
    </div>

    <el-alert
      type="warning" :closable="false" show-icon style="margin-bottom: 14px"
      title="恢复流程"
      description="点击恢复后系统会生成待恢复标记并提示重启；重启控制面时自动校验备份、备份当前库并应用恢复。恢复期间不要写入数据。"
    />

    <div class="card">
      <el-table :data="backups" size="default" empty-text="暂无备份">
        <el-table-column label="备份" min-width="230">
          <template #default="{ row }">
            <b>{{ row.name }}</b>
            <div class="mono muted">{{ row.sha256 ? row.sha256.slice(0, 16) + '…' : '无清单' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="大小" width="110"><template #default="{ row }">{{ size(row.bytes) }}</template></el-table-column>
        <el-table-column prop="createdBy" label="创建人" width="130" />
        <el-table-column label="时间" width="150"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
        <el-table-column label="数据量" min-width="220">
          <template #default="{ row }">
            <span v-if="row.counts" class="muted" style="font-size: 12px">
              设备 {{ row.counts.devices }} · 线索 {{ row.counts.leads }} · 对话 {{ row.counts.turns }} · 知识 {{ row.counts.kb_docs }}
            </span>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column v-if="canWrite" label="操作" width="190" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="download(row)">下载</el-button>
            <el-button size="small" type="danger" plain @click="restore(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const version = ref({});
const backups = ref([]);
const creating = ref(false);
const canWrite = ref(auth.user?.role === 'super_admin');

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function size(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function load() {
  try {
    const [v, b] = await Promise.all([api('/api/version'), api('/api/backups')]);
    version.value = v;
    backups.value = b.backups || [];
  } catch (e) { ElMessage.error(e.message); }
}

async function createBackup() {
  creating.value = true;
  try {
    const r = await api('/api/backups', { method: 'POST', body: {} });
    ElMessage.success(`已创建 ${r.backup.name}`);
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { creating.value = false; }
}

function download(row) {
  window.open(`/api/backups/${encodeURIComponent(row.name)}`, '_blank');
}

async function restore(row) {
  try {
    const res = await ElMessageBox.prompt(
      `将恢复到 ${row.name}。请输入 RESTORE 确认；恢复将在控制面重启时生效。`,
      '恢复备份', { inputPlaceholder: 'RESTORE', inputPattern: /^RESTORE$/, inputErrorMessage: '请输入 RESTORE' }
    );
    await api('/api/backups/restore', { method: 'POST', body: { name: row.name, confirm: res.value } });
    ElMessageBox.alert('已生成恢复标记。请停止并重启控制面，启动时会自动校验并应用恢复。', '恢复待生效', { type: 'warning' });
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '恢复失败');
  }
}

onMounted(load);
</script>
