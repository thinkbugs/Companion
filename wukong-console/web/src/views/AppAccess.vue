<template>
  <div>
    <div class="page-head">
      <div>
        <h2>小程序用户</h2>
        <p>查看小程序用户、管理登录账号与密码、调整角色与机构、签发/撤销 6 位绑定码与临时访客码</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('devices:write')" type="primary" @click="openIssue">签发绑定码</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">小程序用户</div><div class="stat-value">{{ users.length }}</div><div class="stat-hint">员工 {{ staffCount }} 人</div></div>
      <div class="card stat"><div class="stat-label">已绑定用户</div><div class="stat-value">{{ boundUsers }}</div><div class="stat-hint">至少绑定一台设备</div></div>
      <div class="card stat"><div class="stat-label">有效绑定码</div><div class="stat-value">{{ activeCodes.length }}</div><div class="stat-hint">含主人 / 家人 / 访客</div></div>
      <div class="card stat"><div class="stat-label">最近登录</div><div class="stat-value" style="font-size: 20px">{{ lastLogin }}</div><div class="stat-hint">按用户最近一次登录</div></div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div class="row-actions" style="margin-bottom: 12px">
        <el-input v-model="q" placeholder="搜索昵称 / openid 尾号 / 手机号" clearable style="max-width: 320px" @keyup.enter="load" />
        <el-select v-model="deviceFilter" clearable placeholder="全部设备" style="width: 220px" @change="load">
          <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
        </el-select>
        <el-button @click="load">查询</el-button>
      </div>
      <el-table :data="users" size="default" empty-text="暂无小程序用户">
        <el-table-column label="用户" min-width="190">
          <template #default="{ row }">
            <b>{{ row.nickname }}</b>
            <el-tag v-if="row.deletionRequestedAt" size="small" type="warning" style="margin-left: 6px">注销申请</el-tag>
            <div class="muted mono" style="font-size: 12px">openid …{{ row.openidTail }}</div>
          </template>
        </el-table-column>
        <el-table-column label="登录账号" min-width="170">
          <template #default="{ row }">
            <span v-if="row.loginName" class="mono">{{ row.loginName }}</span>
            <span v-else class="muted">未设置</span>
            <div style="margin-top: 4px; display: flex; gap: 4px">
              <el-tag size="small" :type="row.hasPassword ? 'success' : 'info'" effect="plain">{{ row.hasPassword ? '密码已设' : '无密码' }}</el-tag>
              <el-tag v-if="row.mustChangePassword" size="small" type="warning">待改密</el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="会话" width="70"><template #default="{ row }">{{ row.sessionCount || 0 }}</template></el-table-column>
        <el-table-column label="角色" width="120">
          <template #default="{ row }">
            <el-select v-if="auth.can('users:write')" :model-value="row.role" size="small" @change="(v) => changeUser(row, { role: v })">
              <el-option label="用户" value="owner" />
              <el-option label="服务站员工" value="staff" />
            </el-select>
            <el-tag v-else size="small" :type="row.role === 'staff' ? 'warning' : 'info'">{{ row.roleLabel }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="机构" width="160">
          <template #default="{ row }">
            <el-select v-if="auth.can('users:write') && row.role === 'staff'" :model-value="row.orgId" size="small" clearable placeholder="未关联" @change="(v) => changeUser(row, { orgId: v })">
              <el-option v-for="o in orgs" :key="o.id" :label="o.name" :value="o.id" />
            </el-select>
            <span v-else>{{ orgName(row.orgId) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="设备" width="80"><template #default="{ row }">{{ row.deviceCount }} 台</template></el-table-column>
        <el-table-column label="状态" width="130">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'active' ? 'success' : 'danger'">{{ row.status === 'active' ? '正常' : '停用' }}</el-tag>
            <div v-if="row.statusReason" class="muted" style="font-size: 11px; margin-top: 3px" :title="row.statusReason">{{ row.statusReason }}</div>
          </template>
        </el-table-column>
        <el-table-column label="最近登录" width="140"><template #default="{ row }">{{ row.lastLogin ? fmt(row.lastLogin) : '未登录' }}</template></el-table-column>
        <el-table-column label="操作" width="210" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="openDetail(row)">详情</el-button>
            <template v-if="auth.can('users:write')">
              <el-button v-if="row.status === 'active'" size="small" @click="changeStatus(row, 'disabled')">停用</el-button>
              <el-button v-else size="small" @click="changeStatus(row, 'active')">启用</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div class="section-title" style="margin-bottom: 10px">绑定码记录</div>
      <el-table :data="codes" size="small" empty-text="暂无绑定码">
        <el-table-column label="绑定码" width="110"><template #default="{ row }"><span class="mono">{{ row.code }}</span></template></el-table-column>
        <el-table-column label="设备" min-width="150"><template #default="{ row }">{{ row.deviceName || ('#' + row.deviceId) }}</template></el-table-column>
        <el-table-column label="用途" width="90"><template #default="{ row }"><el-tag size="small" :type="row.purpose === 'activation' ? 'warning' : 'info'" effect="plain">{{ row.purpose === 'activation' ? '激活' : '邀请' }}</el-tag></template></el-table-column>
        <el-table-column label="关系" width="90"><template #default="{ row }">{{ relationLabel(row.relation) }}</template></el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'active' && row.expiresAt > Date.now() ? 'success' : row.status === 'used' ? 'info' : 'danger'">
              {{ codeStatus(row) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="签发人" width="110"><template #default="{ row }">{{ row.createdByName || '-' }}</template></el-table-column>
        <el-table-column label="有效期至" width="150"><template #default="{ row }">{{ fmt(row.expiresAt) }}</template></el-table-column>
        <el-table-column label="使用时间" width="150"><template #default="{ row }">{{ row.usedAt ? fmt(row.usedAt) : '-' }}</template></el-table-column>
        <el-table-column v-if="auth.can('devices:write')" label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 'active' && row.expiresAt > Date.now()" size="small" @click="revoke(row)">撤销</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="issueVisible" title="签发绑定码" width="520px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="form.deviceId" style="width: 100%" placeholder="选择设备">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name} · ${d.sn}`" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="关系">
          <el-radio-group v-model="form.relation">
            <el-radio-button value="owner">主人</el-radio-button>
            <el-radio-button value="family">家人</el-radio-button>
            <el-radio-button value="visitor">临时访客</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.relation === 'visitor'" label="访客有效期">
          <el-select v-model="form.ttl" style="width: 100%">
            <el-option label="30 分钟" :value="1800" />
            <el-option label="60 分钟" :value="3600" />
            <el-option label="120 分钟" :value="7200" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注（可选）">
          <el-input v-model="form.note" maxlength="40" placeholder="例如：新到访老兵 / 李师傅" />
        </el-form-item>
        <el-alert type="info" :closable="false" :title="form.relation === 'visitor' ? '访客到期自动失效，仅可播报、字幕与停止。' : '绑定码默认 10 分钟内有效，一次性使用。'" />
      </el-form>
      <template #footer>
        <el-button @click="issueVisible = false">取消</el-button>
        <el-button type="primary" :loading="issuing" @click="issue">生成绑定码</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="detailVisible" :title="detail.user ? `${detail.user.nickname} · 账号详情` : '账号详情'" size="660px">
      <div v-if="detail.user">
        <div class="row-actions" style="margin-bottom: 14px">
          <el-button v-if="auth.can('users:write')" type="primary" @click="openReset">重置密码</el-button>
          <el-button v-if="auth.can('users:write')" @click="logoutSessions">强制退出会话</el-button>
          <el-button v-if="auth.can('users:write')" :type="detail.user.status === 'active' ? 'warning' : 'success'" @click="changeStatus(detail.user, detail.user.status === 'active' ? 'disabled' : 'active')">
            {{ detail.user.status === 'active' ? '停用账号' : '启用账号' }}
          </el-button>
          <el-button v-if="detail.user.deletionRequestedAt" @click="clearDeletion">清除注销申请</el-button>
          <el-button @click="loadDetail">刷新</el-button>
        </div>
        <el-descriptions :column="2" border>
          <el-descriptions-item label="登录账号">{{ detail.user.loginName || '未设置' }}</el-descriptions-item>
          <el-descriptions-item label="密码状态">
            <el-tag size="small" :type="detail.user.hasPassword ? 'success' : 'info'">{{ detail.user.hasPassword ? '已设置' : '未设置' }}</el-tag>
            <el-tag v-if="detail.user.mustChangePassword" size="small" type="warning" style="margin-left: 6px">待改密</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="账号状态">
            <el-tag size="small" :type="detail.user.status === 'active' ? 'success' : 'danger'">{{ detail.user.status === 'active' ? '正常' : '停用' }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="登录会话">{{ detail.user.sessionCount }}</el-descriptions-item>
          <el-descriptions-item label="角色">{{ detail.user.roleLabel }}</el-descriptions-item>
          <el-descriptions-item label="机构">{{ orgName(detail.user.orgId) }}</el-descriptions-item>
          <el-descriptions-item label="设备数量">{{ detail.user.deviceCount }}</el-descriptions-item>
          <el-descriptions-item label="最近登录">{{ detail.user.lastLogin ? fmt(detail.user.lastLogin) : '未登录' }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.user.statusReason" label="停用原因" :span="2">{{ detail.user.statusReason }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.user.statusChangedBy" label="处理人" :span="2">{{ detail.user.statusChangedBy }} · {{ fmt(detail.user.statusChangedAt) }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.user.deletionRequestedAt" label="注销申请" :span="2">
            {{ fmt(detail.user.deletionRequestedAt) }}<span v-if="detail.user.deletionReason"> · {{ detail.user.deletionReason }}</span>
          </el-descriptions-item>
        </el-descriptions>

        <div class="section-title" style="margin: 18px 0 8px">登录会话</div>
        <el-table :data="detail.sessions" size="small" empty-text="暂无有效会话">
          <el-table-column label="方式" width="90"><template #default="{ row }">{{ row.authMethodLabel }}</template></el-table-column>
          <el-table-column label="设备 / IP" min-width="220">
            <template #default="{ row }">
              <div>{{ row.ua || '-' }}</div>
              <div class="muted" style="font-size: 12px">{{ row.ip || '未知 IP' }}</div>
            </template>
          </el-table-column>
          <el-table-column label="登录时间" width="150"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
        </el-table>

        <div class="section-title" style="margin: 18px 0 8px">设备关系</div>
        <el-table :data="detail.devices" size="small" empty-text="未绑定设备">
          <el-table-column prop="name" label="设备" min-width="160" />
          <el-table-column label="关系" width="90"><template #default="{ row }">{{ relationLabel(row.relation) }}</template></el-table-column>
          <el-table-column label="有效期" width="150"><template #default="{ row }">{{ row.expires_at ? fmt(row.expires_at) : '长期' }}</template></el-table-column>
          <el-table-column label="状态" width="80"><template #default="{ row }"><el-tag size="small" :type="row.online ? 'success' : 'info'">{{ row.online ? '在线' : '离线' }}</el-tag></template></el-table-column>
        </el-table>

        <div class="section-title" style="margin: 18px 0 8px">绑定码历史</div>
        <el-table :data="detail.codes" size="small" empty-text="暂无记录">
          <el-table-column prop="code" label="绑定码" width="100"><template #default="{ row }"><span class="mono">{{ row.code }}</span></template></el-table-column>
          <el-table-column prop="deviceName" label="设备" min-width="140" />
          <el-table-column label="关系" width="80"><template #default="{ row }">{{ relationLabel(row.relation) }}</template></el-table-column>
          <el-table-column label="状态" width="80"><template #default="{ row }"><el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ codeStatus(row) }}</el-tag></template></el-table-column>
          <el-table-column label="使用时间" width="140"><template #default="{ row }">{{ row.usedAt ? fmt(row.usedAt) : '-' }}</template></el-table-column>
        </el-table>

        <div class="section-title" style="margin: 18px 0 8px">最近审计</div>
        <el-table :data="detail.audit" size="small" empty-text="暂无审计记录">
          <el-table-column prop="action" label="操作" min-width="170" />
          <el-table-column prop="target" label="对象" min-width="130" />
          <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.ts) }}</template></el-table-column>
        </el-table>
      </div>
    </el-drawer>

    <el-dialog v-model="resetVisible" title="临时密码已生成" width="500px">
      <p class="muted">临时密码只显示一次。请转告用户：登录后必须先设置新密码；该用户已有会话已全部退出。</p>
      <el-descriptions :column="1" border>
        <el-descriptions-item label="登录账号"><span class="mono">{{ resetResult.loginName }}</span></el-descriptions-item>
        <el-descriptions-item label="临时密码"><span class="mono" style="font-size: 20px">{{ resetResult.tempPassword }}</span></el-descriptions-item>
        <el-descriptions-item label="已退出会话">{{ resetResult.revokedSessions }}</el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <el-button @click="copyReset">复制账号与密码</el-button>
        <el-button type="primary" @click="resetVisible = false">完成</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="codeVisible" title="绑定码已生成" width="480px">
      <div class="code-display">{{ issued.code }}</div>
      <p class="muted" style="text-align: center">{{ issued.deviceName }} · {{ relationLabel(issued.relation) }} · {{ fmt(issued.expiresAt) }} 前有效</p>
      <el-alert v-if="issued.relation === 'visitor'" type="warning" :closable="false" title="访客到期后自动移除，不可续期，请按需重新签发。" />
      <template #footer>
        <el-button @click="copyCode">复制绑定码</el-button>
        <el-button type="primary" @click="codeVisible = false">完成</el-button>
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
const users = ref([]);
const devices = ref([]);
const codes = ref([]);
const orgs = ref([]);
const q = ref('');
const deviceFilter = ref(null);
const issueVisible = ref(false);
const codeVisible = ref(false);
const issuing = ref(false);
const issued = ref({ code: '', relation: 'owner', expiresAt: 0, deviceName: '' });
const form = reactive({ deviceId: null, relation: 'owner', ttl: 3600, note: '' });
const detailVisible = ref(false);
const detail = ref({ user: null, sessions: [], devices: [], codes: [], audit: [] });
const resetVisible = ref(false);
const resetResult = ref({ loginName: '', tempPassword: '', revokedSessions: 0 });

const staffCount = computed(() => users.value.filter((u) => u.role === 'staff').length);
const boundUsers = computed(() => users.value.filter((u) => u.deviceCount > 0).length);
const activeCodes = computed(() => codes.value.filter((c) => c.status === 'active' && c.expiresAt > Date.now()));
const lastLogin = computed(() => {
  const ts = Math.max(0, ...users.value.map((u) => u.lastLogin || 0));
  return ts ? fmt(ts) : '从未';
});

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function relationLabel(r) { return { owner: '主人', family: '家人', visitor: '临时访客' }[r] || r; }
function codeStatus(row) {
  if (row.status === 'used') return '已使用';
  if (row.status === 'revoked') return '已撤销';
  if (row.expiresAt <= Date.now()) return '已过期';
  return '有效';
}
function orgName(id) {
  const o = orgs.value.find((x) => x.id === id);
  return o ? o.name : (id ? `机构 #${id}` : '未关联');
}

async function load() {
  try {
    const params = new URLSearchParams();
    if (q.value) params.set('q', q.value);
    if (deviceFilter.value) params.set('deviceId', deviceFilter.value);
    const [u, d, c] = await Promise.all([
      api('/api/app-users?' + params.toString()),
      api('/api/devices'),
      api('/api/app-codes' + (deviceFilter.value ? `?deviceId=${deviceFilter.value}` : '')),
    ]);
    users.value = u.users || [];
    devices.value = d.devices || [];
    codes.value = c.codes || [];
  } catch (e) { ElMessage.error(e.message); }
  if (auth.can('orgs:read')) {
    try {
      const o = await api('/api/orgs');
      orgs.value = o.orgs || [];
    } catch { /* ignore */ }
  }
}

function openIssue() {
  form.deviceId = devices.value[0] ? devices.value[0].id : null;
  form.relation = 'owner';
  form.ttl = 3600;
  form.note = '';
  issueVisible.value = true;
}

async function issue() {
  if (!form.deviceId) { ElMessage.warning('请选择设备'); return; }
  issuing.value = true;
  try {
    const r = await api(`/api/devices/${form.deviceId}/app-code`, {
      method: 'POST',
      body: {
        relation: form.relation,
        ttlSeconds: form.relation === 'visitor' ? form.ttl : 600,
        note: form.note,
      },
    });
    issued.value = r.code;
    issueVisible.value = false;
    codeVisible.value = true;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { issuing.value = false; }
}

async function copyCode() {
  try { await navigator.clipboard.writeText(issued.value.code); ElMessage.success('已复制'); } catch { ElMessage.warning('复制失败，请手动选择'); }
}

async function revoke(row) {
  try {
    await ElMessageBox.confirm('撤销后该绑定码立即失效。确认撤销？', '撤销绑定码', { type: 'warning' });
    await api(`/api/app-codes/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已撤销');
    await load();
  } catch { /* cancelled */ }
}

async function changeUser(row, patch) {
  try {
    const r = await api(`/api/app-users/${row.id}`, { method: 'PATCH', body: patch });
    Object.assign(row, r.user);
    if (detailVisible.value && detail.value.user && detail.value.user.id === row.id) await loadDetail();
    ElMessage.success('已更新');
  } catch (e) { ElMessage.error(e.message); }
}

async function changeStatus(row, status) {
  const isDisable = status === 'disabled';
  try {
    const res = await ElMessageBox.prompt(
      isDisable ? '请填写停用原因（会记录处理人和时间）' : '请填写启用原因（可选）',
      isDisable ? '停用账号' : '启用账号',
      { inputPlaceholder: isDisable ? '例如：本人申请 / 账号异常' : '例如：核验后恢复', inputValidator: () => true, type: isDisable ? 'warning' : 'info' }
    );
    const r = await api(`/api/app-users/${row.id}`, { method: 'PATCH', body: { status, statusReason: res.value || '' } });
    Object.assign(row, r.user);
    if (detailVisible.value && detail.value.user && detail.value.user.id === row.id) await loadDetail();
    ElMessage.success(isDisable ? '已停用并退出全部会话' : '已启用');
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

async function openDetail(row) {
  detailVisible.value = true;
  detail.value = { user: row, sessions: [], devices: [], codes: [], audit: [] };
  await loadDetail();
}

async function loadDetail() {
  const user = detail.value && detail.value.user;
  if (!user) return;
  try {
    const r = await api(`/api/app-users/${user.id}`);
    detail.value = { user: r.user, sessions: r.sessions || [], devices: r.devices || [], codes: r.codes || [], audit: r.audit || [] };
  } catch (e) { ElMessage.error(e.message); }
}

async function openReset() {
  const user = detail.value && detail.value.user;
  if (!user) return;
  try {
    await ElMessageBox.confirm(`为「${user.nickname}」生成临时密码？该用户的所有登录会话会立即退出，登录后必须修改密码。`, '重置登录密码', { type: 'warning', confirmButtonText: '生成临时密码' });
    const r = await api(`/api/app-users/${user.id}/reset-password`, { method: 'POST', body: {} });
    resetResult.value = { loginName: r.loginName, tempPassword: r.tempPassword, revokedSessions: r.revokedSessions || 0 };
    resetVisible.value = true;
    await load();
    await loadDetail();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

async function logoutSessions() {
  const user = detail.value && detail.value.user;
  if (!user) return;
  try {
    await ElMessageBox.confirm(`强制退出「${user.nickname}」的全部登录会话？账号状态不变。`, '强制退出会话', { type: 'warning' });
    const r = await api(`/api/app-users/${user.id}/logout-sessions`, { method: 'POST', body: {} });
    ElMessage.success(`已退出 ${r.removed || 0} 个会话`);
    await load();
    await loadDetail();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

async function clearDeletion() {
  const user = detail.value && detail.value.user;
  if (!user) return;
  try {
    await ElMessageBox.confirm('确认该注销申请已处理或无需处理？清除后将不再显示。', '清除注销申请', { type: 'info' });
    const r = await api(`/api/app-users/${user.id}`, { method: 'PATCH', body: { clearDeletionRequest: true } });
    Object.assign(user, r.user);
    ElMessage.success('已清除注销申请');
    await load();
    await loadDetail();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

async function copyReset() {
  const text = `登录账号：${resetResult.value.loginName}
临时密码：${resetResult.value.tempPassword}`;
  try { await navigator.clipboard.writeText(text); ElMessage.success('已复制'); }
  catch { ElMessage.warning('复制失败，请手动选择'); }
}

onMounted(load);
</script>

<style scoped>
.row-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.code-display {
  font-family: "SF Mono", Menlo, Consolas, monospace;
  font-size: 44px; font-weight: 800; letter-spacing: 10px;
  color: var(--jade); text-align: center; padding: 14px 0 6px;
}
</style>
