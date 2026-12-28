<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <img class="brand-logo" src="/logo.png" alt="云班长" />
        <div class="brand-text">
          <h1>云班长管理中心</h1>
          <small>ALPHA MINI · 云班长</small>
        </div>
      </div>
      <nav class="nav">
        <div v-for="group in groups" :key="group.title" class="nav-group">
          <div class="nav-group-title">{{ group.title }}</div>
          <router-link
            v-for="item in group.items.filter((i) => auth.can(i.perm))"
            :key="item.to"
            :to="item.to"
            :class="{ active: isActive(item) }"
          >
            <el-icon><component :is="item.icon" /></el-icon>
            <span>{{ item.label }}</span>
            <span v-if="item.badge" class="badge">{{ item.badge }}</span>
          </router-link>
        </div>
      </nav>
      <div class="sidebar-foot">
        <div>独立控制面 · 与云班长分线运行</div>
        <div style="margin-top: 4px">v0.16.0 · Alpha Mini</div>
      </div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="page-title">{{ route.meta.title || '运营工作台' }}</div>
        <div class="topbar-spacer"></div>
        <span class="status-pill" :class="{ off: !hubOnline }">
          <span class="status-dot"></span>
          数据面 {{ hubOnline ? 'Hub 在线' : 'Hub 离线' }}
        </span>
        <el-dropdown trigger="click" @command="onCommand">
          <span class="user-chip">
            <span class="avatar">{{ initials }}</span>
            <span>
              <span style="display: block">{{ auth.user?.displayName }}</span>
              <small v-if="auth.user?.roleLabel !== auth.user?.displayName" style="color: var(--muted); font-size: 11px">{{ auth.user?.roleLabel }}</small>
            </span>
            <el-icon><ArrowDown /></el-icon>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="password">修改密码</el-dropdown-item>
              <el-dropdown-item command="logout" divided>退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>

      <main class="content">
        <div v-if="auth.user?.mustChange" class="must-change">
          当前仍在使用初始密码，请尽快修改密码后再开展运营操作。
          <el-button link type="primary" @click="passwordVisible = true">立即修改</el-button>
        </div>
        <router-view />
      </main>
    </div>

    <el-dialog v-model="passwordVisible" title="修改密码" width="420px">
      <el-form label-position="top">
        <el-form-item label="原密码">
          <el-input v-model="pwd.old" type="password" show-password />
        </el-form-item>
        <el-form-item label="新密码（至少 8 位）">
          <el-input v-model="pwd.next" type="password" show-password />
        </el-form-item>
        <el-form-item label="确认新密码">
          <el-input v-model="pwd.confirm" type="password" show-password />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="passwordVisible = false">取消</el-button>
        <el-button type="primary" :loading="pwdLoading" @click="submitPassword">确认修改</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuth } from '../stores/auth';
import { api } from '../api/client';

const route = useRoute();
const router = useRouter();
const auth = useAuth();
const hubOnline = ref(true);
const passwordVisible = ref(false);
const pwdLoading = ref(false);
const pwd = reactive({ old: '', next: '', confirm: '' });

const groups = [
  {
    title: '运营',
    items: [
      { to: '/dashboard', label: '工作台', icon: 'Odometer', perm: 'dashboard:read' },
      { to: '/devices', label: '设备与资产', icon: 'Cpu', perm: 'devices:read' },
      { to: '/device-groups', label: '设备分组', icon: 'Grid', perm: 'devices:read' },
      { to: '/app-access', label: '小程序用户', icon: 'Cellphone', perm: 'devices:read' },
      { to: '/service-journey', label: '服务旅程', icon: 'DataLine', perm: 'devices:read' },
      { to: '/conversations', label: '对话审计', icon: 'ChatDotRound', perm: 'conversations:read' },
      { to: '/crm', label: 'CRM 与抽检', icon: 'TrendCharts', perm: 'leads:read' },
      { to: '/calls', label: '通信与告警', icon: 'Phone', perm: 'calls:read' },
    ],
  },
  {
    title: '岗位智能体',
    items: [
      { to: '/jobs', label: '岗位', icon: 'MagicStick', perm: 'jobs:read' },
      { to: '/job-sessions', label: '岗位会话', icon: 'List', perm: 'jobs:read' },
      { to: '/approvals', label: '审批中心', icon: 'Checked', perm: 'approvals:read' },
      { to: '/shifts', label: '班次', icon: 'Calendar', perm: 'jobs:read' },
      { to: '/zones', label: '区域与点位', icon: 'MapLocation', perm: 'jobs:read' },
      { to: '/vision', label: '视觉服务', icon: 'View', perm: 'vision:read' },
    ],
  },
  {
    title: '配置',
    items: [
      { to: '/scenes', label: '场景模板', icon: 'Grid', perm: 'scenes:read' },
      { to: '/personas', label: '角色人设', icon: 'UserFilled', perm: 'personas:read' },
      { to: '/knowledge', label: '知识与内容', icon: 'Collection', perm: 'kb:read' },
      { to: '/skills', label: '工作技能', icon: 'MagicStick', perm: 'skills:read' },
      { to: '/orchestrations', label: '能力编排', icon: 'Connection', perm: 'orchestrations:read' },
      { to: '/performances', label: '节目库', icon: 'VideoPlay', perm: 'orchestrations:read' },
      { to: '/content-market', label: '内容市场', icon: 'Goods', perm: 'content:read' },
      { to: '/actions', label: '动作包', icon: 'Film', perm: 'actions:read' },
      { to: '/catalog', label: '全量目录', icon: 'Files', perm: 'actions:read' },
      { to: '/media', label: '媒体库', icon: 'Picture', perm: 'media:read' },
      { to: '/memories', label: '用户与记忆', icon: 'Key', perm: 'memories:read' },
    ],
  },
  {
    title: '系统',
    items: [
      { to: '/users', label: '账号与权限', icon: 'User', perm: 'users:read' },
      { to: '/orgs', label: '组织管理', icon: 'OfficeBuilding', perm: 'orgs:read' },
      { to: '/audit', label: '操作审计', icon: 'DocumentChecked', perm: 'audit:read' },
      { to: '/settings', label: '系统设置', icon: 'Setting', perm: 'settings:read' },
      { to: '/api-keys', label: 'API 与密钥', icon: 'Lock', perm: 'apikeys:read' },
      { to: '/maintenance', label: '备份与升级', icon: 'Files', perm: 'settings:read' },
    ],
  },
];

const initials = computed(() => (auth.user?.displayName || '云').slice(0, 1));

function isActive(item) {
  return route.path === item.to || route.path.startsWith(`${item.to}/`);
}

let timer = null;
async function poll() {
  try {
    const data = await api('/api/health');
    hubOnline.value = !!(data.hub && data.hub.ok);
  } catch {
    hubOnline.value = false;
  }
}

onMounted(() => { poll(); timer = setInterval(poll, 30000); });
onUnmounted(() => { if (timer) clearInterval(timer); });

function onCommand(cmd) {
  if (cmd === 'password') passwordVisible.value = true;
  if (cmd === 'logout') {
    auth.logout().then(() => router.replace({ name: 'login' }));
  }
}

async function submitPassword() {
  if (pwd.next.length < 8) { ElMessage.warning('新密码至少 8 位'); return; }
  if (pwd.next !== pwd.confirm) { ElMessage.warning('两次输入不一致'); return; }
  pwdLoading.value = true;
  try {
    await auth.changePassword(pwd.old, pwd.next);
    ElMessage.success('密码已修改，请重新登录');
    passwordVisible.value = false;
    router.replace({ name: 'login' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    pwdLoading.value = false;
  }
}
</script>
