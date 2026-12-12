<template>
  <div>
    <div class="page-head">
      <div>
        <h2>动作包</h2>
        <p>机器人内置动作与 .ubx 动作包统一编目：按类别、分组、名称管理，供编排与真机试播</p>
      </div>
      <div class="spacer"></div>
      <el-button v-if="auth.can('actions:write')" :loading="importing" @click="importBuiltin">导入内置动作</el-button>
      <el-button @click="load">刷新</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">动作总数</div><div class="stat-value">{{ stats.total }}</div><div class="stat-hint">{{ stats.groups }} 个分组 · {{ stats.categories }} 个类别</div></div>
      <div class="card stat"><div class="stat-label">机器人内置</div><div class="stat-value">{{ stats.builtin }}</div><div class="stat-hint">SDK / MCP 可直接播放</div></div>
      <div class="card stat"><div class="stat-label">UBX 动作包</div><div class="stat-value">{{ stats.ubx }}</div><div class="stat-hint">已发布 {{ stats.ubxPublished }} · 草稿 {{ stats.ubxDraft }}</div></div>
      <div class="card stat"><div class="stat-label">当前筛选</div><div class="stat-value">{{ filtered.length }}</div><div class="stat-hint">{{ selectedCategory || '全部类别' }} / {{ selectedGroup || '全部分组' }}</div></div>
    </div>

    <div class="card card-pad" style="margin-top: 14px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
      <el-input v-model="search" placeholder="搜索名称 / ID / 别名 / 标签" clearable style="width: 280px" />
      <el-select v-model="sourceFilter" style="width: 150px">
        <el-option label="全部来源" value="all" />
        <el-option label="机器人内置" value="robot_builtin" />
        <el-option label="UBX 动作包" value="ubx" />
      </el-select>
      <el-select v-model="testDeviceId" style="width: 260px" placeholder="试播设备">
        <el-option v-for="d in devices" :key="d.id" :label="`${d.name}${d.protocol === 'aicontrol' ? ' · AIControl' : ' · SDK ' + (d.sdkOnline ? '在线' : '未连接')}`" :value="d.id" />
      </el-select>
      <span class="muted" style="font-size: 12px">共 {{ filtered.length }} 个动作 · 内置动作可走 AIControl，UBX 需 Mini SDK</span>
      <div class="spacer"></div>
      <template v-if="auth.can('actions:write')">
        <input ref="fileInput" type="file" accept=".ubx" style="display: none" @change="onFile" />
        <el-button @click="fileInput.click()">上传 .ubx</el-button>
      </template>
    </div>

    <div v-if="uploadPanel" class="card card-pad" style="margin-top: 14px">
      <p class="section-title">上传动作包</p>
      <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
        <span class="muted" style="font-size: 12px">{{ picked?.name }}</span>
        <el-input v-model="uploadForm.displayName" placeholder="显示名，如 敬礼" style="width: 180px" />
        <el-input v-model="uploadForm.category" placeholder="类别，如 仪式动作" style="width: 180px" />
        <el-input v-model="uploadForm.groupName" placeholder="分组，如 军营礼仪" style="width: 180px" />
        <el-input v-model="uploadForm.tags" placeholder="标签，逗号分隔" style="width: 200px" />
        <el-button type="primary" :loading="uploading" :disabled="!picked" @click="upload">上传</el-button>
        <el-button @click="resetUpload">取消</el-button>
      </div>
    </div>

    <div class="action-layout" style="margin-top: 14px">
      <aside class="card card-pad action-side">
        <button class="group-item all" :class="{ active: !selectedCategory && !selectedGroup }" @click="clearFilter">
          <span>全部动作</span><span class="count">{{ actions.length }}</span>
        </button>
        <div v-for="cat in categoryTree" :key="cat.name" class="cat-block">
          <button class="cat-title" :class="{ active: selectedCategory === cat.name && !selectedGroup }" @click="selectCategory(cat.name)">
            <span>{{ cat.name }}</span><span class="count">{{ cat.count }}</span>
          </button>
          <button v-for="g in cat.groups" :key="g.name" class="group-item" :class="{ active: selectedCategory === cat.name && selectedGroup === g.name }" @click="selectGroup(cat.name, g.name)">
            <span>{{ g.name }}</span><span class="count">{{ g.count }}</span>
          </button>
        </div>
      </aside>

      <div class="card action-main">
        <el-table :data="filtered" size="default" empty-text="没有匹配的动作" height="640">
          <el-table-column label="动作" min-width="230">
            <template #default="{ row }">
              <div class="action-name">
                <b>{{ row.displayName }}</b>
                <el-tag v-if="row.sourceType === 'robot_builtin'" size="small" effect="plain" type="warning">内置</el-tag>
                <el-tag v-else size="small" effect="plain" type="info">UBX</el-tag>
                <el-tag v-if="row.sourceType !== 'robot_builtin'" size="small" :type="row.status === 'published' ? 'success' : 'info'">{{ row.status === 'published' ? '已发布' : '草稿' }}</el-tag>
              </div>
              <div class="mono muted" style="font-size: 12px">{{ row.sourceType === 'robot_builtin' ? row.actionId : row.name }}{{ row.aliases?.length ? ` · 别名 ${row.aliases.join('/')}` : '' }}</div>
              <div v-if="row.description" class="action-desc">{{ row.description }}</div>
            </template>
          </el-table-column>
          <el-table-column label="分类 / 分组" width="150">
            <template #default="{ row }"><div>{{ row.category || '未分类' }}</div><div class="muted" style="font-size: 12px">{{ row.groupName || '未分组' }}</div></template>
          </el-table-column>
          <el-table-column label="时长 / 帧" width="90">
            <template #default="{ row }">
              <span v-if="row.durationMs">{{ (row.durationMs / 1000).toFixed(1) }}s</span>
              <span v-else class="muted">待测</span>
              <span v-if="row.frames" class="muted" style="font-size: 12px"> · {{ row.frames }} 帧</span>
            </template>
          </el-table-column>
          <el-table-column label="标签" min-width="120">
            <template #default="{ row }"><el-tag v-for="t in row.tags" :key="t" size="small" effect="plain" style="margin:0 4px 4px 0">{{ t }}</el-tag></template>
          </el-table-column>
          <el-table-column v-if="auth.can('actions:write')" label="操作" width="190" fixed="right">
            <template #default="{ row }">
              <el-button size="small" :disabled="!canTest(row)" @click="test(row)">试播</el-button>
              <el-button size="small" @click="openEdit(row)">编辑</el-button>
              <el-dropdown v-if="row.sourceType !== 'robot_builtin'" trigger="click" @command="(cmd) => rowCommand(cmd, row)">
                <el-button size="small" style="margin-left: 8px">更多</el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="toggle">{{ row.status === 'published' ? '下架' : '发布' }}</el-dropdown-item>
                    <el-dropdown-item command="remove" divided>删除</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <el-dialog v-model="editVisible" title="编辑动作信息" width="560px">
      <el-form label-position="top">
        <el-form-item label="显示名"><el-input v-model="editForm.displayName" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="类别"><el-input v-model="editForm.category" /></el-form-item>
          <el-form-item label="分组"><el-input v-model="editForm.groupName" /></el-form-item>
        </div>
        <el-form-item label="描述"><el-input v-model="editForm.description" type="textarea" :rows="3" /></el-form-item>
        <el-form-item label="标签（逗号分隔）"><el-input v-model="editForm.tags" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resultVisible" :title="`真机试播 · ${testAction?.displayName || ''}`" width="560px">
      <div v-if="result" class="test-result">
        <div class="result-head" :class="result.ok ? 'ok' : 'bad'">
          <div class="result-badge">{{ result.ok ? '成功' : '失败' }}</div>
          <div class="result-copy">
            <h3>{{ result.ok ? '动作已下发' : '动作未执行' }}</h3>
            <p>{{ result.ok ? '机器人已接受动作指令。' : (result.error || '试播失败') }}</p>
          </div>
        </div>
        <div class="result-meta">
          <div><span>设备</span><b>{{ result.device?.name || '-' }}</b></div>
          <div><span>通道</span><b>{{ result.channel === 'mcp' ? 'AIControl MCP' : 'Mini SDK' }}</b></div>
          <div><span>耗时</span><b>{{ result.latencyMs ? result.latencyMs + ' ms' : '-' }}</b></div>
        </div>
        <el-alert
          v-if="result.fallback" :type="result.fallback.failed ? 'warning' : 'success'" :closable="false" show-icon style="margin-top: 12px"
          :title="result.fallback.failed ? '已尝试 AIControl 通道，但仍未成功' : 'Mini SDK 不可用，已自动切换到 AIControl 通道'"
          :description="result.fallback.failed ? result.fallback.error : `${result.fallback.from} → ${result.fallback.to} · ${result.fallback.reason}`"
        />
        <el-alert v-if="result.hint && !result.ok" type="info" :closable="false" show-icon style="margin-top: 12px" :title="result.hint" />
        <el-collapse style="margin-top: 12px">
          <el-collapse-item title="技术详情">
            <pre class="result-raw">{{ JSON.stringify(result.raw || result, null, 2) }}</pre>
          </el-collapse-item>
        </el-collapse>
      </div>
      <template #footer>
        <el-button @click="resultVisible = false">关闭</el-button>
        <el-button v-if="result && !result.ok" type="primary" :loading="testing" @click="retryTest">重试</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const actions = ref([]);
const devices = ref([]);
const search = ref('');
const sourceFilter = ref('all');
const selectedCategory = ref('');
const selectedGroup = ref('');
const testDeviceId = ref(null);
const importing = ref(false);
const uploading = ref(false);
const saving = ref(false);
const uploadPanel = ref(false);
const picked = ref(null);
const fileInput = ref(null);
const editVisible = ref(false);
const resultVisible = ref(false);
const result = ref(null);
const testAction = ref(null);
const testing = ref(false);
const editing = ref(null);
const uploadForm = reactive({ displayName: '', category: '', groupName: '', tags: '' });
const editForm = reactive({ displayName: '', category: '', groupName: '', description: '', tags: '' });

const categoryOrder = ['基础姿态', '问候礼仪', '情绪表达', '才艺运动', '情感陪伴', '生日祝福', '仪式动作', '军体拳', '维护诊断', '调试与模板'];

const stats = computed(() => {
  const builtin = actions.value.filter((a) => a.sourceType === 'robot_builtin');
  const ubx = actions.value.filter((a) => a.sourceType !== 'robot_builtin');
  return {
    total: actions.value.length,
    builtin: builtin.length,
    ubx: ubx.length,
    ubxPublished: ubx.filter((a) => a.status === 'published').length,
    ubxDraft: ubx.filter((a) => a.status !== 'published').length,
    categories: new Set(actions.value.map((a) => a.category || '未分类')).size,
    groups: new Set(actions.value.map((a) => `${a.category || '未分类'}/${a.groupName || '未分组'}`)).size,
  };
});

const categoryTree = computed(() => {
  const cats = new Map();
  for (const a of actions.value) {
    const c = a.category || '未分类';
    const g = a.groupName || '未分组';
    if (!cats.has(c)) cats.set(c, { name: c, count: 0, groups: new Map() });
    const cat = cats.get(c);
    cat.count += 1;
    if (!cat.groups.has(g)) cat.groups.set(g, { name: g, count: 0 });
    cat.groups.get(g).count += 1;
  }
  return [...cats.values()]
    .sort((a, b) => {
      const ia = categoryOrder.indexOf(a.name);
      const ib = categoryOrder.indexOf(b.name);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .map((c) => ({ ...c, groups: [...c.groups.values()] }));
});

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return actions.value.filter((a) => {
    if (sourceFilter.value !== 'all' && a.sourceType !== sourceFilter.value) return false;
    if (selectedCategory.value && (a.category || '未分类') !== selectedCategory.value) return false;
    if (selectedGroup.value && (a.groupName || '未分组') !== selectedGroup.value) return false;
    if (!q) return true;
    const text = [a.displayName, a.name, a.actionId, a.description, a.category, a.groupName, ...(a.aliases || []), ...(a.tags || [])].join(' ').toLowerCase();
    return text.includes(q);
  });
});

const selectedDevice = computed(() => devices.value.find((d) => d.id === testDeviceId.value));

function canTest(row) {
  if (!selectedDevice.value) return false;
  if (selectedDevice.value.protocol === 'aicontrol' && row.sourceType !== 'robot_builtin') return false;
  return true;
}

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function load() {
  try {
    const [a, d] = await Promise.all([api('/api/actions'), api('/api/devices')]);
    actions.value = a.actions || [];
    devices.value = d.devices || [];
    if (!testDeviceId.value && devices.value.length) testDeviceId.value = devices.value[0].id;
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function importBuiltin() {
  importing.value = true;
  try {
    const r = await api('/api/actions/import-builtin', { method: 'POST', body: {} });
    ElMessage.success(`内置动作已同步：新增 ${r.inserted}，更新 ${r.updated}`);
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    importing.value = false;
  }
}

function onFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  if (!/\.ubx$/i.test(file.name)) { ElMessage.warning('请选择 .ubx 文件'); ev.target.value = ''; return; }
  picked.value = file;
  uploadForm.displayName = file.name.replace(/\.ubx$/i, '');
  uploadForm.category = selectedCategory.value || '';
  uploadForm.groupName = selectedGroup.value || '';
  uploadPanel.value = true;
}

async function upload() {
  if (!picked.value) return;
  uploading.value = true;
  try {
    const bytes = await picked.value.arrayBuffer();
    await api('/api/actions', {
      method: 'POST',
      body: bytes,
      rawBody: true,
      headers: {
        'x-filename': encodeURIComponent(picked.value.name),
        'x-display-name': encodeURIComponent(uploadForm.displayName || picked.value.name),
        'x-category': encodeURIComponent(uploadForm.category || '未分类'),
        'x-group': encodeURIComponent(uploadForm.groupName || '未分组'),
        'x-tags': encodeURIComponent(uploadForm.tags || ''),
        'Content-Type': 'application/octet-stream',
      },
    });
    ElMessage.success('已上传，SHA-256 已记录');
    resetUpload();
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    uploading.value = false;
  }
}

function resetUpload() {
  picked.value = null;
  uploadPanel.value = false;
  Object.assign(uploadForm, { displayName: '', category: '', groupName: '', tags: '' });
  if (fileInput.value) fileInput.value.value = '';
}

function clearFilter() {
  selectedCategory.value = '';
  selectedGroup.value = '';
}

function selectCategory(name) {
  selectedCategory.value = name;
  selectedGroup.value = '';
}

function selectGroup(category, group) {
  selectedCategory.value = category;
  selectedGroup.value = group;
}

function openEdit(row) {
  editing.value = row;
  Object.assign(editForm, {
    displayName: row.displayName, category: row.category, groupName: row.groupName,
    description: row.description, tags: (row.tags || []).join(','),
  });
  editVisible.value = true;
}

async function saveEdit() {
  if (!editing.value) return;
  saving.value = true;
  try {
    await api(`/api/actions/${editing.value.id}`, {
      method: 'PATCH',
      body: {
        displayName: editForm.displayName, category: editForm.category, groupName: editForm.groupName,
        description: editForm.description, tags: editForm.tags.split(',').map((x) => x.trim()).filter(Boolean),
      },
    });
    ElMessage.success('已保存');
    editVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function toggle(row) {
  try {
    await api(`/api/actions/${row.id}`, { method: 'PATCH', body: { status: row.status === 'published' ? 'draft' : 'published' } });
    ElMessage.success('状态已更新并同步数据面');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function test(row) {
  testAction.value = row;
  result.value = null;
  resultVisible.value = true;
  testing.value = true;
  try {
    const r = await api(`/api/actions/${row.id}/test`, { method: 'POST', body: { deviceId: testDeviceId.value } });
    result.value = { ...r, ok: true, raw: r };
  } catch (e) {
    const d = e.data && typeof e.data === 'object' ? e.data : {};
    result.value = {
      ok: false, code: d.code || 'action_failed', error: d.error || e.message,
      hint: d.hint || '', device: d.device || null, channel: d.channel || 'sdk',
      fallback: d.fallback || null, raw: d.error ? d : { error: e.message },
    };
  } finally {
    testing.value = false;
  }
}

async function retryTest() {
  if (testAction.value) await test(testAction.value);
}

async function rowCommand(cmd, row) {
  if (cmd === 'toggle') { await toggle(row); return; }
  if (cmd === 'remove') {
    try {
      await ElMessageBox.confirm(`确认删除动作包「${row.displayName}」？`, '删除动作包', { type: 'warning' });
      await remove(row);
    } catch { /* cancelled */ }
  }
}

async function remove(row) {
  try {
    await api(`/api/actions/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(load);
</script>

<style scoped>
.action-layout { display: grid; grid-template-columns: 230px minmax(0, 1fr); gap: 14px; align-items: start; }
.action-side { position: sticky; top: 14px; max-height: 680px; overflow: auto; padding: 10px; }
.action-main { min-width: 0; }
.cat-block { margin-top: 10px; }
.cat-title { width: 100%; display: flex; justify-content: space-between; align-items: center; border: 0; background: transparent; color: inherit; font-size: 13px; font-weight: 600; padding: 7px 8px; border-radius: 6px; cursor: pointer; }
.cat-title:hover, .group-item:hover { background: rgba(62, 156, 119, .08); }
.cat-title.active { background: rgba(62, 156, 119, .14); color: #2f7d5e; }
.group-item { width: 100%; display: flex; justify-content: space-between; align-items: center; border: 0; background: transparent; color: inherit; font-size: 12px; padding: 6px 8px 6px 18px; border-radius: 6px; cursor: pointer; }
.group-item.all { padding-left: 8px; font-size: 13px; font-weight: 600; }
.group-item.active { background: rgba(62, 156, 119, .14); color: #2f7d5e; }
.count { font-size: 11px; color: #8a938e; }
.action-name { display: flex; align-items: center; gap: 6px; }
.action-desc { margin-top: 3px; font-size: 12px; color: #7b847f; line-height: 1.45; }
.test-result .result-head { display: flex; align-items: flex-start; gap: 14px; padding: 16px; border-radius: 12px; }
.result-head.ok { background: #eef7f1; }
.result-head.bad { background: #fbf0ee; }
.result-badge { flex: 0 0 auto; width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 13px; font-weight: 700; background: #3e9c77; }
.result-head.bad .result-badge { background: #c05248; }
.result-copy h3 { margin: 2px 0 4px; font-size: 16px; }
.result-copy p { margin: 0; color: #5f6863; font-size: 13px; line-height: 1.55; }
.result-meta { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 14px; }
.result-meta div { background: #f7f6f1; border-radius: 8px; padding: 10px 12px; }
.result-meta span { display: block; font-size: 12px; color: #8a938e; margin-bottom: 4px; }
.result-meta b { font-size: 13px; font-weight: 600; }
.result-raw { margin: 0; white-space: pre-wrap; word-break: break-all; font-size: 12px; line-height: 1.55; background: #f7f6f1; padding: 12px; border-radius: 8px; max-height: 260px; overflow: auto; }
</style>
