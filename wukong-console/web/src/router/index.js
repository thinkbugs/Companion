import { createRouter, createWebHashHistory } from 'vue-router';
import { useAuth } from '../stores/auth';
import Layout from '../components/Layout.vue';

const routes = [
  { path: '/login', name: 'login', component: () => import('../views/Login.vue'), meta: { public: true, title: '登录' } },
  {
    path: '/',
    component: Layout,
    redirect: '/dashboard',
    children: [
      { path: 'dashboard', name: 'dashboard', component: () => import('../views/Dashboard.vue'), meta: { title: '运营工作台', perm: 'dashboard:read' } },
      { path: 'jobs', name: 'jobs', component: () => import('../views/Jobs.vue'), meta: { title: '岗位智能体', perm: 'jobs:read' } },
      { path: 'jobs/:id', name: 'job-detail', component: () => import('../views/JobDetail.vue'), meta: { title: '岗位详情', perm: 'jobs:read' } },
      { path: 'job-sessions', name: 'job-sessions', component: () => import('../views/JobSessions.vue'), meta: { title: '岗位会话', perm: 'jobs:read' } },
      { path: 'workbench/:id', name: 'workbench', component: () => import('../views/Workbench.vue'), meta: { title: '岗位工作台', perm: 'jobs:read' } },
      { path: 'approvals', name: 'approvals', component: () => import('../views/Approvals.vue'), meta: { title: '审批中心', perm: 'approvals:read' } },
      { path: 'shifts', name: 'shifts', component: () => import('../views/Shifts.vue'), meta: { title: '班次', perm: 'jobs:read' } },
      { path: 'zones', name: 'zones', component: () => import('../views/Zones.vue'), meta: { title: '区域与点位', perm: 'jobs:read' } },
      { path: 'vision', name: 'vision', component: () => import('../views/Vision.vue'), meta: { title: '视觉服务', perm: 'vision:read' } },
      { path: 'devices', name: 'devices', component: () => import('../views/Devices.vue'), meta: { title: '设备与资产', perm: 'devices:read' } },
      { path: 'devices/:id', name: 'device-detail', component: () => import('../views/DeviceDetail.vue'), meta: { title: '设备详情', perm: 'devices:read' } },
      { path: 'device-groups', name: 'device-groups', component: () => import('../views/DeviceGroups.vue'), meta: { title: '设备分组', perm: 'devices:read' } },
      { path: 'app-access', name: 'app-access', component: () => import('../views/AppAccess.vue'), meta: { title: '小程序用户', perm: 'devices:read' } },
      { path: 'service-journey', name: 'service-journey', component: () => import('../views/ServiceJourney.vue'), meta: { title: '服务旅程', perm: 'devices:read' } },
      { path: 'scenes', name: 'scenes', component: () => import('../views/Scenes.vue'), meta: { title: '场景模板', perm: 'scenes:read' } },
      { path: 'personas', name: 'personas', component: () => import('../views/Personas.vue'), meta: { title: '角色人设', perm: 'personas:read' } },
      { path: 'knowledge', name: 'knowledge', component: () => import('../views/Knowledge.vue'), meta: { title: '知识与内容', perm: 'kb:read' } },
      { path: 'skills', name: 'skills', component: () => import('../views/Skills.vue'), meta: { title: '工作技能', perm: 'skills:read' } },
      { path: 'orchestrations', name: 'orchestrations', component: () => import('../views/Orchestrations.vue'), meta: { title: '能力编排', perm: 'orchestrations:read' } },
      { path: 'performances', name: 'performances', component: () => import('../views/Performances.vue'), meta: { title: '节目库', perm: 'orchestrations:read' } },
      { path: 'content-market', name: 'content-market', component: () => import('../views/ContentMarket.vue'), meta: { title: '内容市场', perm: 'content:read' } },
      { path: 'actions', name: 'actions', component: () => import('../views/Actions.vue'), meta: { title: '动作包', perm: 'actions:read' } },
      { path: 'catalog', name: 'catalog', component: () => import('../views/Catalog.vue'), meta: { title: '全量目录', perm: 'actions:read' } },
      { path: 'media', name: 'media', component: () => import('../views/MediaLibrary.vue'), meta: { title: '媒体库', perm: 'media:read' } },
      { path: 'conversations', name: 'conversations', component: () => import('../views/Conversations.vue'), meta: { title: '对话审计', perm: 'conversations:read' } },
      { path: 'crm', name: 'crm', component: () => import('../views/Crm.vue'), meta: { title: 'CRM 与抽检', perm: 'leads:read' } },
      { path: 'calls', name: 'calls', component: () => import('../views/Calls.vue'), meta: { title: '通信与告警', perm: 'calls:read' } },
      { path: 'memories', name: 'memories', component: () => import('../views/Memories.vue'), meta: { title: '用户与记忆', perm: 'memories:read' } },
      { path: 'users', name: 'users', component: () => import('../views/Users.vue'), meta: { title: '账号与权限', perm: 'users:read' } },
      { path: 'orgs', name: 'orgs', component: () => import('../views/Orgs.vue'), meta: { title: '组织管理', perm: 'orgs:read' } },
      { path: 'maintenance', name: 'maintenance', component: () => import('../views/Maintenance.vue'), meta: { title: '备份与升级', perm: 'settings:read' } },
      { path: 'audit', name: 'audit', component: () => import('../views/Audit.vue'), meta: { title: '操作审计', perm: 'audit:read' } },
      { path: 'settings', name: 'settings', component: () => import('../views/Settings.vue'), meta: { title: '系统设置', perm: 'settings:read' } },
      { path: 'api-keys', name: 'api-keys', component: () => import('../views/ApiKeys.vue'), meta: { title: 'API 与密钥', perm: 'apikeys:read' } },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

let reloadingForChunk = false;
router.onError((error) => {
  const message = String((error && error.message) || error || '');
  if (!reloadingForChunk && /dynamically imported module|Loading chunk|Importing a module script failed/i.test(message)) {
    reloadingForChunk = true;
    window.location.reload();
  }
});

router.beforeEach(async (to) => {
  const auth = useAuth();
  if (!auth.loaded) await auth.load();
  if (to.meta.public) {
    if (auth.user) return { name: 'dashboard' };
    return true;
  }
  if (!auth.user) return { name: 'login', query: { next: to.fullPath } };
  if (to.meta.perm && !auth.can(to.meta.perm)) {
    return { name: 'dashboard', query: { denied: to.meta.title } };
  }
  return true;
});

export default router;
