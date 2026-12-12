<template>
  <div>
    <div class="page-head">
      <div>
        <h2>开放 API 与密钥</h2>
        <p>为其他设备/系统签发独立 API Key：限定权限、设备范围、有效期；支持多个密钥并存与随时撤销</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('apikeys:write')" type="primary" @click="openCreate">新建 API Key</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">活跃密钥</div><div class="stat-value">{{ keys.filter(k => k.status === 'active').length }}</div><div class="stat-hint">共 {{ keys.length }} 个密钥</div></div>
      <div class="card stat"><div class="stat-label">累计调用</div><div class="stat-value">{{ totalUsage }}</div><div class="stat-hint">按密钥记录最近 30 天</div></div>
      <div class="card stat"><div class="stat-label">最近使用</div><div class="stat-value" style="font-size: 20px">{{ lastUsed }}</div><div class="stat-hint">最近一次开放 API 调用</div></div>
      <div class="card stat"><div class="stat-label">接入地址</div><div class="stat-value" style="font-size: 18px">/openapi/v1</div><div class="stat-hint">Bearer Token 鉴权</div></div>
    </div>

    <div class="card" style="margin-top: 14px">
      <el-table :data="keys" size="default" empty-text="暂无 API Key">
        <el-table-column label="密钥" min-width="200">
          <template #default="{ row }">
            <b>{{ row.name }}</b>
            <div class="mono muted" style="font-size: 12px">{{ row.prefix }}…</div>
          </template>
        </el-table-column>
        <el-table-column label="权限范围" min-width="210">
          <template #default="{ row }">
            <el-tag v-for="s in row.scopes.slice(0, 3)" :key="s" size="small" effect="plain" style="margin: 0 4px 4px 0">{{ scopeLabel(s) }}</el-tag>
            <span v-if="row.scopes.length > 3" class="muted" style="font-size: 12px">+{{ row.scopes.length - 3 }}</span>
          </template>
        </el-table-column>
        <el-table-column label="设备范围" width="160">
          <template #default="{ row }">
            <span v-if="!row.deviceIds?.length">全部设备</span>
            <span v-else>{{ deviceScopeText(row.deviceIds) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="{ row }"><el-tag size="small" :type="row.status === 'active' ? 'success' : row.status === 'revoked' ? 'danger' : 'info'">{{ statusLabel(row.status) }}</el-tag></template>
        </el-table-column>
        <el-table-column label="最近使用" width="130">
          <template #default="{ row }"><div>{{ row.lastUsedAt ? fmt(row.lastUsedAt) : '未使用' }}</div><div class="muted" style="font-size: 12px">调用 {{ row.usageCount || 0 }} 次</div></template>
        </el-table-column>
        <el-table-column label="有效期" width="110"><template #default="{ row }">{{ row.expiresAt ? fmtDate(row.expiresAt) : '永久' }}</template></el-table-column>
        <el-table-column v-if="auth.can('apikeys:write')" label="操作" width="190" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="openEdit(row)">编辑</el-button>
            <el-button size="small" @click="openUsage(row)">记录</el-button>
            <el-dropdown trigger="click" style="margin-left: 8px" @command="(cmd) => rowCommand(cmd, row)">
              <el-button size="small">更多</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="row.status === 'active'" command="disable">禁用</el-dropdown-item>
                  <el-dropdown-item v-if="row.status === 'disabled'" command="enable">启用</el-dropdown-item>
                  <el-dropdown-item v-if="row.status === 'active'" command="rotate" divided>轮换密钥</el-dropdown-item>
                  <el-dropdown-item v-if="row.status !== 'revoked'" command="revoke" divided>撤销密钥</el-dropdown-item>
                  <el-dropdown-item command="delete" divided>删除</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">设备接入说明</p>
      <div class="api-doc">
        <div><span class="mono">GET</span> <b>/openapi/v1/me</b><span>验证密钥与查看权限</span></div>
        <div><span class="mono">GET</span> <b>/openapi/v1/devices</b><span>获取授权设备与在线状态</span></div>
        <div><span class="mono">POST</span> <b>/openapi/v1/devices/:id/command</b><span>播报 / 动作 / 状态</span></div>
        <div><span class="mono">POST</span> <b>/openapi/v1/events</b><span>上报感知、语音、设备事件，自动匹配能力编排</span></div>
        <div><span class="mono">GET</span> <b>/openapi/v1/orchestrations</b><span>读取已发布能力编排</span></div>
        <div><span class="mono">POST</span> <b>/openapi/v1/orchestrations/:code/trigger</b><span>触发能力编排</span></div>
        <div><span class="mono">POST</span> <b>/openapi/v1/devices/:id/turns</b><span>发起 AI 对话轮次</span></div>
      </div>
      <pre class="api-code">curl -H "Authorization: Bearer wck_xxx" http://{{ host }}/openapi/v1/me</pre>
    </div>

    <el-dialog v-model="formVisible" :title="form.id ? '编辑 API Key' : '新建 API Key'" width="620px">
      <el-form label-position="top">
        <el-form-item label="名称"><el-input v-model="form.name" placeholder="如：大厅二号机、门禁终端" /></el-form-item>
        <el-form-item label="权限范围">
          <el-checkbox-group v-model="form.scopes">
            <el-checkbox v-for="s in scopeOptions" :key="s.value" :value="s.value">{{ s.label }}<span class="muted" style="font-size: 12px"> · {{ s.value }}</span></el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <el-form-item label="设备范围">
          <el-radio-group v-model="form.scopeMode">
            <el-radio-button value="all">全部设备</el-radio-button>
            <el-radio-button value="devices">指定设备</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.scopeMode === 'devices'" label="授权设备">
          <el-select v-model="form.deviceIds" multiple filterable style="width: 100%" placeholder="选择设备">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.sn}${d.protocol === 'aicontrol' ? ' · AIControl' : ''}`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="!form.id" label="有效期">
          <el-select v-model="form.expiresInDays" style="width: 100%">
            <el-option label="永久有效" :value="0" /><el-option label="30 天" :value="30" /><el-option label="90 天" :value="90" /><el-option label="365 天" :value="365" />
          </el-select>
        </el-form-item>
        <el-form-item v-else label="有效期至">
          <el-date-picker v-model="form.expiresAt" type="date" value-format="x" placeholder="留空表示永久" style="width: 100%" />
        </el-form-item>
        <el-form-item v-if="form.id" label="状态">
          <el-radio-group v-model="form.status">
            <el-radio-button value="active">启用</el-radio-button>
            <el-radio-button value="disabled">禁用</el-radio-button>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">{{ form.id ? '保存' : '创建并生成密钥' }}</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="secretVisible" title="API Key 已生成" width="720px" :close-on-click-modal="false">
      <el-alert type="warning" :closable="false" show-icon title="密钥只显示一次，请立即复制保存；后台不再保存明文。" />
      <div class="secret-box">
        <div class="mono">{{ secret }}</div>
        <el-button size="small" @click="copySecret">复制</el-button>
      </div>
      <p class="section-title" style="margin-top: 16px">接入示例</p>
      <pre class="api-code">curl -H "Authorization: Bearer {{ secret }}" http://{{ host }}/openapi/v1/me</pre>
      <pre class="api-code">curl -X POST http://{{ host }}/openapi/v1/events \
  -H "Authorization: Bearer {{ secret }}" \
  -H "Content-Type: application/json" \
  -d '{"deviceId":1,"event":{"type":"asr_keyword","text":"他让我转到安全账户"}}'</pre>
      <div style="display: flex; gap: 10px; align-items: center">
        <el-button size="small" :loading="testing" @click="testSecret">测试连接</el-button>
        <el-tag v-if="testResult" size="small" :type="testResult.ok ? 'success' : 'danger'">{{ testResult.text }}</el-tag>
      </div>
      <template #footer><el-button type="primary" @click="secretVisible = false">我已保存</el-button></template>
    </el-dialog>

    <el-drawer v-model="usageVisible" :title="`调用记录 · ${usageKey?.name || ''}`" size="720px">
      <div class="muted" style="margin-bottom: 10px">最近 100 条调用，保留 30 天。</div>
      <el-table :data="usageRows" size="small" empty-text="暂无调用">
        <el-table-column label="时间" width="150"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
        <el-table-column prop="method" label="方法" width="70" />
        <el-table-column prop="path" label="路径" min-width="220" show-overflow-tooltip />
        <el-table-column label="状态" width="80"><template #default="{ row }"><el-tag size="small" :type="row.status < 400 ? 'success' : 'danger'">{{ row.status }}</el-tag></template></el-table-column>
        <el-table-column label="耗时" width="80"><template #default="{ row }">{{ row.latencyMs }}ms</template></el-table-column>
        <el-table-column prop="ip" label="IP" width="120" show-overflow-tooltip />
      </el-table>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const keys = ref([]);
const scopeOptions = ref([]);
const devices = ref([]);
const formVisible = ref(false);
const secretVisible = ref(false);
const usageVisible = ref(false);
const saving = ref(false);
const testing = ref(false);
const secret = ref('');
const testResult = ref(null);
const usageKey = ref(null);
const usageRows = ref([]);
const host = window.location.host;

const form = reactive({ id: null, name: '', scopes: [], scopeMode: 'all', deviceIds: [], expiresInDays: 0, expiresAt: null, status: 'active' });

const totalUsage = computed(() => keys.value.reduce((n, k) => n + (k.usageCount || 0), 0));
const lastUsed = computed(() => {
  const ts = Math.max(0, ...keys.value.map((k) => k.lastUsedAt || 0));
  return ts ? fmt(ts) : '从未';
});

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function fmtDate(ts) {
  if (!ts) return '永久';
  return new Date(ts).toISOString().slice(0, 10);
}
function scopeLabel(value) { return scopeOptions.value.find((s) => s.value === value)?.label || value; }
function statusLabel(s) { return { active: '启用', disabled: '禁用', revoked: '已撤销' }[s] || s; }
function deviceScopeText(ids) {
  const names = ids.map((id) => devices.value.find((d) => d.id === id)?.name).filter(Boolean);
  return names.length <= 2 ? (names.join('、') || `${ids.length} 台`) : `${names.slice(0, 2).join('、')} 等 ${ids.length} 台`;
}

async function load() {
  try {
    const [k, d] = await Promise.all([api('/api/api-keys'), api('/api/devices')]);
    keys.value = k.keys || [];
    scopeOptions.value = k.scopes || [];
    devices.value = d.devices || [];
  } catch (e) { ElMessage.error(e.message); }
}

function openCreate() {
  Object.assign(form, { id: null, name: '', scopes: scopeOptions.value.map((s) => s.value), scopeMode: 'all', deviceIds: [], expiresInDays: 0, expiresAt: null, status: 'active' });
  formVisible.value = true;
}

function openEdit(row) {
  Object.assign(form, { id: row.id, name: row.name, scopes: [...row.scopes], scopeMode: row.deviceIds?.length ? 'devices' : 'all', deviceIds: [...(row.deviceIds || [])], expiresAt: row.expiresAt || null, status: row.status });
  formVisible.value = true;
}

async function save() {
  if (!form.name) { ElMessage.warning('名称必填'); return; }
  if (!form.scopes.length) { ElMessage.warning('至少选择一个权限'); return; }
  if (form.scopeMode === 'devices' && !form.deviceIds.length) { ElMessage.warning('指定设备范围时至少选择一台设备'); return; }
  saving.value = true;
  try {
    const payload = {
      name: form.name, scopes: form.scopes, orgId: null,
      deviceIds: form.scopeMode === 'devices' ? form.deviceIds : [],
      status: form.status,
    };
    if (form.id) {
      payload.expiresAt = form.expiresAt ? Number(form.expiresAt) : null;
      await api(`/api/api-keys/${form.id}`, { method: 'PATCH', body: payload });
      ElMessage.success('已保存');
      formVisible.value = false;
    } else {
      payload.expiresAt = form.expiresInDays ? Date.now() + form.expiresInDays * 24 * 3600 * 1000 : null;
      const r = await api('/api/api-keys', { method: 'POST', body: payload });
      formVisible.value = false;
      secret.value = r.secret;
      testResult.value = null;
      secretVisible.value = true;
    }
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function copySecret() {
  try { await navigator.clipboard.writeText(secret.value); ElMessage.success('已复制'); } catch { ElMessage.warning('复制失败，请手动选择'); }
}

async function testSecret() {
  testing.value = true;
  testResult.value = null;
  try {
    const r = await fetch('/openapi/v1/me', { headers: { Authorization: `Bearer ${secret.value}` } });
    const data = await r.json();
    testResult.value = { ok: r.ok, text: r.ok ? `连接成功 · ${data.key?.name || ''} · ${(data.key?.scopes || []).length} 项权限` : (data.error || `HTTP ${r.status}`) };
  } catch (e) {
    testResult.value = { ok: false, text: e.message };
  } finally { testing.value = false; }
}

async function rowCommand(cmd, row) {
  if (cmd === 'disable' || cmd === 'enable') {
    await api(`/api/api-keys/${row.id}`, { method: 'PATCH', body: { status: cmd === 'disable' ? 'disabled' : 'active' } });
    ElMessage.success(cmd === 'disable' ? '已禁用' : '已启用');
    await load();
    return;
  }
  if (cmd === 'rotate') {
    try {
      await ElMessageBox.confirm('轮换会生成新密钥并立即撤销旧密钥，旧密钥会立刻失效。确认？', '轮换 API Key', { type: 'warning' });
      const r = await api(`/api/api-keys/${row.id}/rotate`, { method: 'POST', body: {} });
      secret.value = r.secret;
      secretVisible.value = true;
      ElMessage.success('已轮换，请保存新密钥');
      await load();
    } catch { /* cancelled */ }
    return;
  }
  if (cmd === 'revoke') {
    try {
      await ElMessageBox.confirm('撤销后该密钥立即失效，且不能恢复。确认撤销？', '撤销 API Key', { type: 'warning' });
      await api(`/api/api-keys/${row.id}/revoke`, { method: 'POST', body: {} });
      ElMessage.success('密钥已撤销');
      await load();
    } catch { /* cancelled */ }
    return;
  }
  if (cmd === 'delete') {
    try {
      await ElMessageBox.confirm('删除后调用记录也会一并清理。确认删除？', '删除 API Key', { type: 'warning' });
      await api(`/api/api-keys/${row.id}`, { method: 'DELETE' });
      ElMessage.success('已删除');
      await load();
    } catch { /* cancelled */ }
  }
}

async function openUsage(row) {
  usageKey.value = row;
  try {
    const r = await api(`/api/api-keys/${row.id}/usage`);
    usageRows.value = r.usage || [];
    usageVisible.value = true;
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(load);
</script>

<style scoped>
.api-doc { display: grid; gap: 8px; margin-bottom: 12px; }
.api-doc div { display: grid; grid-template-columns: 56px 320px minmax(0, 1fr); gap: 10px; align-items: center; font-size: 13px; }
.api-doc span { font-size: 12px; color: #7b847f; }
.api-doc b { font-family: ui-monospace, monospace; font-size: 12px; }
.api-code { background: #f7f6f1; border-radius: 8px; padding: 12px 14px; font-size: 12px; line-height: 1.7; white-space: pre-wrap; word-break: break-all; margin: 8px 0; }
.secret-box { display: flex; align-items: center; gap: 10px; background: #f7f6f1; border-radius: 8px; padding: 12px 14px; margin-top: 14px; }
.secret-box .mono { flex: 1; word-break: break-all; font-size: 13px; }
</style>
