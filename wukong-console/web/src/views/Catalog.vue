<template>
  <div>
    <div class="page-head">
      <div>
        <h2>全量目录</h2>
        <p>Companion 原生动作/表情/行为可直接执行；AIControl 参考数据仅作 500 / 568 / 604 目录对照</p>
      </div>
      <div class="spacer"></div>
      <el-button v-if="auth.can('actions:write')" :loading="syncing" @click="sync">同步设备目录</el-button>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent">
        <div class="stat-label">参考行数</div>
        <div class="stat-value">{{ currentDiff.referenceRows || reference || 0 }}</div>
        <div class="stat-hint">去重 {{ currentDiff.referenceUnique || 0 }} · 重复 {{ currentDiff.duplicateReferenceRows || 0 }} 行</div>
      </div>
      <div class="card stat">
        <div class="stat-label">设备原生</div>
        <div class="stat-value">{{ counts.companion || 0 }}</div>
        <div class="stat-hint">Companion 实际返回</div>
      </div>
      <div class="card stat">
        <div class="stat-label">真实 ID 缺口</div>
        <div class="stat-value">{{ currentDiff.uniqueGapVsReference ?? 0 }}</div>
        <div class="stat-hint">去重后缺失 · 仅参考 {{ counts.referenceOnly || 0 }} 条</div>
      </div>
      <div class="card stat">
        <div class="stat-label">可执行</div>
        <div class="stat-value">{{ counts.executable || 0 }}</div>
        <div class="stat-hint">Companion 本地通道</div>
      </div>
    </div>

    <el-alert
      v-if="currentDiff.referenceNote"
      :title="currentDiff.referenceNote"
      type="info"
      :closable="false"
      show-icon
      style="margin-top: 14px"
    />
    <el-alert
      v-if="channelNote"
      :title="channelNote"
      type="warning"
      :closable="false"
      show-icon
      style="margin-top: 14px"
    />

    <div class="card card-pad" style="margin-top: 14px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
      <el-radio-group v-model="kind" @change="onKind">
        <el-radio-button label="action">动作</el-radio-button>
        <el-radio-button label="behavior">行为</el-radio-button>
        <el-radio-button label="expression">表情</el-radio-button>
      </el-radio-group>
      <el-input v-model="q" placeholder="搜索 ID / 名称" clearable style="width: 240px" @keyup.enter="search" @clear="search" />
      <el-select v-model="source" style="width: 150px" @change="search">
        <el-option label="全部来源" value="all" />
        <el-option label="AIControl 参考" value="aicontrol" />
        <el-option label="设备原生" value="companion" />
        <el-option label="后台动作包" value="backend" />
      </el-select>
      <el-select v-model="executable" style="width: 150px" @change="search">
        <el-option label="全部可执行性" value="all" />
        <el-option label="仅可执行" value="1" />
        <el-option label="仅不可执行" value="0" />
      </el-select>
      <el-checkbox v-model="onlyDanger" @change="search">仅危险</el-checkbox>
      <el-button @click="search">查询</el-button>
      <div class="spacer"></div>
      <span class="muted" style="font-size: 12px">共 {{ total }} 条 · 第 {{ page }} 页</span>
    </div>

    <div class="card" style="margin-top: 14px">
      <el-table v-loading="loading" :data="items" size="default" empty-text="没有匹配的目录条目" height="640">
        <el-table-column label="ID" width="210">
          <template #default="{ row }"><span class="mono">{{ row.external_id }}</span></template>
        </el-table-column>
        <el-table-column label="名称" min-width="220">
          <template #default="{ row }">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
              <b>{{ row.name || row.external_id }}</b>
              <el-tag v-if="row.danger" size="small" type="danger" effect="plain">危险</el-tag>
              <el-tag v-if="isReferenceOnly(row)" size="small" type="info" effect="plain">仅参考</el-tag>
            </div>
            <div v-if="row.meta && row.meta.category" class="muted" style="font-size: 12px">
              {{ row.meta.category }}<span v-if="row.meta.groupName"> / {{ row.meta.groupName }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="220">
          <template #default="{ row }">
            <el-tag
              v-for="s in row.sources"
              :key="s"
              size="small"
              :type="s === 'companion' ? 'success' : s === 'backend' ? 'warning' : 'info'"
              effect="plain"
              style="margin: 0 4px 4px 0"
            >{{ sourceLabel(s) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="可执行" width="130">
          <template #default="{ row }">
            <el-tag :type="row.executable ? 'success' : 'info'" size="small" effect="plain">
              {{ row.executable ? '可执行' : '不可执行' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="通道" width="150">
          <template #default="{ row }">
            <span v-if="row.channels && row.channels.length" class="mono">{{ row.channels.join(' / ') }}</span>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="220">
          <template #default="{ row }">
            <span v-if="isReferenceOnly(row)" class="muted">AIControl 目录有记录，Companion 未返回此 ID，当前不可直接下发</span>
            <span v-else-if="row.backend && row.backend.sourceType" class="muted">
              后台 {{ row.backend.sourceType === 'robot_builtin' ? '内置' : 'UBX' }}<span v-if="row.backend.status"> · {{ row.backend.status === 'published' ? '已发布' : '草稿' }}</span>
            </span>
            <span v-else class="muted">设备原生可执行</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="copyId(row.external_id)">复制 ID</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div style="display: flex; justify-content: flex-end; padding: 12px 16px 4px">
        <el-pagination
          v-model:current-page="page"
          :page-size="pageSize"
          :total="total"
          layout="prev, pager, next, jumper, total"
          @current-change="load"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const kind = ref('action');
const q = ref('');
const source = ref('all');
const executable = ref('all');
const onlyDanger = ref(false);
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(50);
const reference = ref(0);
const counts = reactive({});
const channelNote = ref('');
const diff = ref({ kinds: {} });
const loading = ref(false);
const syncing = ref(false);

const currentDiff = computed(() => (diff.value.kinds && diff.value.kinds[kind.value]) || {});

function sourceLabel(s) {
  if (s === 'aicontrol') return 'AIControl';
  if (s === 'companion') return '设备原生';
  if (s === 'backend') return '后台';
  return s;
}

function isReferenceOnly(row) {
  return Array.isArray(row.sources) && row.sources.length === 1 && row.sources[0] === 'aicontrol';
}

async function load() {
  loading.value = true;
  try {
    const params = new URLSearchParams({ kind: kind.value, page: String(page.value), pageSize: String(pageSize.value) });
    if (q.value.trim()) params.set('q', q.value.trim());
    if (source.value !== 'all') params.set('source', source.value);
    if (executable.value !== 'all') params.set('executable', executable.value);
    if (onlyDanger.value) params.set('danger', '1');
    const [list, d] = await Promise.all([
      api(`/api/catalog?${params.toString()}`),
      api('/api/catalog/diff'),
    ]);
    items.value = list.items || [];
    total.value = list.total || 0;
    reference.value = list.reference || 0;
    channelNote.value = list.channelNote || '';
    Object.assign(counts, list.counts || {});
    diff.value = d;
  } catch (e) {
    ElMessage.error(e.message || '目录加载失败');
  } finally {
    loading.value = false;
  }
}

function search() {
  page.value = 1;
  load();
}

function onKind() {
  page.value = 1;
  search();
}

async function sync() {
  syncing.value = true;
  try {
    const r = await api('/api/catalog/sync', { method: 'POST', body: {} });
    ElMessage.success(`已同步 ${r.counts?.action || 0} 动作 / ${r.counts?.behavior || 0} 行为 / ${r.counts?.expression || 0} 表情`);
    await load();
  } catch (e) {
    ElMessage.error(e.message || '同步失败');
  } finally {
    syncing.value = false;
  }
}

async function copyId(id) {
  try {
    await navigator.clipboard.writeText(id);
    ElMessage.success(`已复制 ${id}`);
  } catch {
    ElMessage.info(id);
  }
}

onMounted(load);
</script>
