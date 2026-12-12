<template>
  <div>
    <div class="page-head">
      <div>
        <h2>账号与权限</h2>
        <p>固定岗位角色 + 数据范围：总部看全局，城市运营看本城市子树，服务站看本站子树，顾问只看本机构</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="rolesVisible = true">查看角色权限</el-button>
      <el-button v-if="auth.can('users:write')" type="primary" @click="openCreate">新建账号</el-button>
    </div>

    <div class="card">
      <el-table :data="users" size="default" empty-text="暂无账号">
        <el-table-column label="账号" min-width="190">
          <template #default="{ row }">
            <b>{{ row.display_name }}</b>
            <div class="mono muted">{{ row.username }}</div>
          </template>
        </el-table-column>
        <el-table-column label="角色" width="130">
          <template #default="{ row }"><el-tag size="small" effect="plain">{{ row.roleLabel }}</el-tag></template>
        </el-table-column>
        <el-table-column label="数据范围" width="130">
          <template #default="{ row }"><el-tag size="small" :type="scopeTag(row.dataScope)" effect="plain">{{ scopeLabel(row.dataScope) }}</el-tag></template>
        </el-table-column>
        <el-table-column label="机构" width="160">
          <template #default="{ row }">{{ row.orgName || orgName(row.org_id) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ row.status === 'active' ? '启用' : '停用' }}</el-tag>
            <el-tag v-if="row.must_change" size="small" type="warning" style="margin-left: 4px">待改密</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="最近登录" width="150">
          <template #default="{ row }">{{ fmt(row.last_login) }}</template>
        </el-table-column>
        <el-table-column label="创建时间" width="150">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
        <el-table-column v-if="auth.can('users:write')" label="操作" width="260" fixed="right">
          <template #default="{ row }">
            <div class="table-actions">
              <el-button size="small" @click="openEdit(row)">编辑</el-button>
              <el-button size="small" @click="resetPassword(row)">重置密码</el-button>
              <el-popconfirm v-if="row.id !== auth.user.id" title="确认删除该账号？" @confirm="remove(row)">
                <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
              </el-popconfirm>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="visible" :title="form.id ? '编辑账号' : '新建账号'" width="460px">
      <el-form label-position="top">
        <el-form-item label="用户名"><el-input v-model="form.username" :disabled="!!form.id" placeholder="字母数字下划线" /></el-form-item>
        <el-form-item label="显示名"><el-input v-model="form.displayName" /></el-form-item>
        <el-form-item label="角色">
          <el-select v-model="form.role" style="width: 100%">
            <el-option v-for="(def, code) in assignableRoles" :key="code" :label="`${def.label}（${scopeLabel(def.scope)}）`" :value="code" />
          </el-select>
        </el-form-item>
        <el-form-item label="所属机构">
          <el-select v-model="form.orgId" clearable style="width: 100%">
            <el-option v-for="o in orgs" :key="o.id" :label="o.name" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="form.id" label="状态">
          <el-radio-group v-model="form.status">
            <el-radio-button value="active">启用</el-radio-button>
            <el-radio-button value="disabled">停用</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="!form.id" label="初始密码（至少 8 位）"><el-input v-model="form.password" type="password" show-password /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="rolesVisible" title="岗位角色与数据范围" width="860px">
      <el-table :data="roleRows" size="small" style="margin-bottom: 12px">
        <el-table-column label="岗位" width="160"><template #default="{ row }"><b>{{ row.label }}</b><div class="mono muted">{{ row.code }}</div></template></el-table-column>
        <el-table-column label="数据范围" width="130"><template #default="{ row }">{{ scopeLabel(row.scope) }}</template></el-table-column>
        <el-table-column label="权限点" min-width="420"><template #default="{ row }"><el-tag v-for="p in row.permissions" :key="p" size="small" effect="plain" style="margin: 0 4px 4px 0">{{ p }}</el-tag></template></el-table-column>
      </el-table>
      <el-alert :closable="false" type="info" show-icon title="数据范围说明" description="全局=全部机构；本机构及下级=按组织树自动展开；本机构=仅当前机构。所有列表、详情、指令、线索、对话、告警都按该范围过滤。" />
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
const orgs = ref([]);
const visible = ref(false);
const rolesVisible = ref(false);
const saving = ref(false);
const form = reactive({ id: null, username: '', displayName: '', role: 'ops_admin', password: '', status: 'active', orgId: null });
const roleRows = computed(() => Object.entries(auth.roles).map(([code, def]) => ({ code, ...def, permissions: def.permissions || [] })));
const assignableRoles = computed(() => {
  const roles = auth.roles || {};
  if (auth.user?.role === 'super_admin') return roles;
  return Object.fromEntries(Object.entries(roles).filter(([code]) => code !== 'super_admin'));
});
function scopeLabel(scope) {
  return scope === 'global' ? '全局' : scope === 'subtree' ? '本机构及下级' : scope === 'org' ? '本机构' : '按本人';
}
function scopeTag(scope) {
  return scope === 'global' ? 'danger' : scope === 'subtree' ? 'warning' : 'info';
}

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function load() {
  try {
    const [u, o] = await Promise.all([api('/api/users'), api('/api/orgs')]);
    users.value = u.users || [];
    orgs.value = o.orgs || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function orgName(id) {
  return (orgs.value.find((o) => o.id === id) || {}).name || '-';
}

function openCreate() {
  Object.assign(form, { id: null, username: '', displayName: '', role: 'ops_admin', password: '', status: 'active', orgId: orgs.value[0]?.id || null });
  visible.value = true;
}

function openEdit(row) {
  Object.assign(form, { id: row.id, username: row.username, displayName: row.display_name, role: row.role, password: '', status: row.status, orgId: row.org_id });
  visible.value = true;
}

async function save() {
  if (!form.displayName.trim()) { ElMessage.warning('显示名必填'); return; }
  saving.value = true;
  try {
    if (form.id) {
      await api(`/api/users/${form.id}`, { method: 'PATCH', body: { displayName: form.displayName, role: form.role, status: form.status, orgId: form.orgId } });
    } else {
      if (!form.username.trim() || form.password.length < 8) { ElMessage.warning('用户名必填，密码至少 8 位'); saving.value = false; return; }
      await api('/api/users', { method: 'POST', body: { username: form.username.trim(), displayName: form.displayName, role: form.role, password: form.password, orgId: form.orgId } });
    }
    ElMessage.success('已保存');
    visible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function resetPassword(row) {
  try {
    const { value } = await ElMessageBox.prompt(`为「${row.display_name}」设置新密码（至少 8 位）`, '重置密码', {
      inputType: 'password', inputPattern: /^.{8,}$/, inputErrorMessage: '至少 8 位',
    });
    await api(`/api/users/${row.id}/password`, { method: 'POST', body: { password: value } });
    ElMessage.success('已重置，该账号需重新登录');
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败');
  }
}

async function remove(row) {
  try {
    await api(`/api/users/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(load);
</script>
