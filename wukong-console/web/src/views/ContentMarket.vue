<template>
  <div>
    <div class="page-head">
      <div>
        <h2>内容市场</h2>
        <p>授权节目/音频打包、审核上架、机构领取与节目下载；支付未接入，仅支持授权/免费内容</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('content:write')" type="primary" @click="openCreate">新建内容包</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">内容包</div><div class="stat-value">{{ packages.length }}</div><div class="stat-hint">已上架 {{ publishedCount }} · 待审核 {{ pendingCount }}</div></div>
      <div class="card stat"><div class="stat-label">节目/音频条目</div><div class="stat-value">{{ itemCount }}</div><div class="stat-hint">按内容包绑定</div></div>
      <div class="card stat"><div class="stat-label">机构领取</div><div class="stat-value">{{ activeClaims }}</div><div class="stat-hint">有效授权 · 已撤销 {{ revokedClaims }}</div></div>
      <div class="card stat"><div class="stat-label">授权方式</div><div class="stat-value" style="font-size: 20px">授权 / 免费</div><div class="stat-hint">支付与订阅待接入，不伪造订单</div></div>
    </div>

    <el-tabs v-model="tab" style="margin-top: 14px">
      <el-tab-pane label="内容包" name="packages">
        <div class="card card-pad">
          <div class="row-actions" style="margin-bottom: 12px">
            <el-input v-model="q" placeholder="搜索标题 / 授权名称" clearable style="width: 240px" @keyup.enter="load" @clear="load" />
            <el-select v-model="statusFilter" clearable placeholder="全部状态" style="width: 150px" @change="load">
              <el-option v-for="s in statusOptions" :key="s.value" :label="s.label" :value="s.value" />
            </el-select>
            <span class="muted" style="font-size: 12px">内容包里的节目会变成授权内容：未领取该内容包的机构看不到、也不能试播/下载。</span>
          </div>
          <el-table :data="filteredPackages" size="default" empty-text="还没有内容包">
            <el-table-column label="内容包" min-width="240">
              <template #default="{ row }">
                <div class="pkg-title"><b>{{ row.title }}</b><el-tag size="small" :type="statusType(row.status)" effect="plain">{{ statusLabel(row.status) }}</el-tag></div>
                <div class="muted" style="font-size: 12px">{{ row.subtitle || row.category }} · v{{ row.version }} · {{ row.itemCount }} 项</div>
                <div class="mono muted" style="font-size: 11px">{{ row.code }}</div>
              </template>
            </el-table-column>
            <el-table-column label="条目" min-width="190">
              <template #default="{ row }">
                <div v-for="i in row.items.slice(0, 3)" :key="i.id" class="pkg-item">
                  <el-tag size="small" effect="plain" :type="i.type === 'program' ? 'success' : 'warning'">{{ i.type === 'program' ? '节目' : '音频' }}</el-tag>
                  <span>{{ i.name }}</span>
                </div>
                <span v-if="row.itemCount > 3" class="muted" style="font-size: 12px">+{{ row.itemCount - 3 }} 项</span>
              </template>
            </el-table-column>
            <el-table-column label="授权" min-width="170">
              <template #default="{ row }">
                <div>{{ row.licenseName || '—' }}</div>
                <div class="muted" style="font-size: 12px">{{ licenseLabel(row.licenseType) }}<span v-if="row.licenseExpiresAt"> · 至 {{ row.licenseExpiresAt }}</span><span v-if="row.licenseExpired" class="danger-text"> · 已过期</span></div>
              </template>
            </el-table-column>
            <el-table-column label="范围" width="130">
              <template #default="{ row }"><span>{{ row.orgId ? row.orgName : '全平台' }}</span></template>
            </el-table-column>
            <el-table-column label="领取" width="80">
              <template #default="{ row }"><span>{{ row.claimCount }}</span></template>
            </el-table-column>
            <el-table-column label="操作" width="280" fixed="right">
              <template #default="{ row }">
                <template v-if="['draft','rejected'].includes(row.status)">
                  <el-button v-if="auth.can('content:write')" size="small" @click="openEdit(row)">编辑</el-button>
                  <el-button v-if="auth.can('content:write')" size="small" type="primary" @click="submitPackage(row)">提交审核</el-button>
                </template>
                <template v-else-if="row.status === 'pending'">
                  <el-button v-if="auth.can('content:review')" size="small" type="primary" @click="openReview(row)">审核</el-button>
                  <span v-else class="muted" style="font-size: 12px">等待审核</span>
                </template>
                <template v-else-if="row.status === 'published'">
                  <el-button v-if="auth.can('content:write')" size="small" @click="openClaim(row)">为机构领取</el-button>
                  <el-button v-if="auth.can('content:write')" size="small" @click="offline(row)">下架</el-button>
                </template>
                <span v-else class="muted" style="font-size: 12px">已下架</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="待审核" name="review">
        <div class="card card-pad">
          <el-table :data="pendingPackages" size="small" empty-text="暂无待审核内容包">
            <el-table-column label="内容包" min-width="220"><template #default="{ row }"><b>{{ row.title }}</b><div class="muted" style="font-size: 12px">{{ row.licenseName }} · {{ row.ownerName || row.orgName || '全平台' }}</div></template></el-table-column>
            <el-table-column label="提交时间" width="150"><template #default="{ row }">{{ fmt(row.submittedAt) }}</template></el-table-column>
            <el-table-column label="操作" width="140"><template #default="{ row }"><el-button v-if="auth.can('content:review')" size="small" type="primary" @click="openReview(row)">审核</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="机构授权" name="claims">
        <div class="card card-pad">
          <el-table :data="entitlements" size="small" empty-text="暂无机构领取">
            <el-table-column label="内容包" min-width="220"><template #default="{ row }"><b>{{ row.title }}</b><div class="muted" style="font-size: 12px">{{ row.packageCode }} · v{{ row.packageVersion }}</div></template></el-table-column>
            <el-table-column label="机构" min-width="180"><template #default="{ row }">{{ row.orgName }}</template></el-table-column>
            <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ row.status === 'active' ? '有效' : '已撤销' }}</el-tag></template></el-table-column>
            <el-table-column label="领取时间" width="150"><template #default="{ row }">{{ fmt(row.claimedAt) }}</template></el-table-column>
            <el-table-column label="授权" min-width="160"><template #default="{ row }">{{ row.licenseName }}<span v-if="row.licenseExpiresAt" class="muted" style="font-size: 12px"> · 至 {{ row.licenseExpiresAt }}</span></template></el-table-column>
            <el-table-column label="操作" width="100"><template #default="{ row }"><el-button v-if="row.status === 'active' && auth.can('content:write')" size="small" type="danger" plain @click="revoke(row)">撤销</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-drawer v-model="editorVisible" :title="form.id ? '编辑内容包' : '新建内容包'" size="860px" :close-on-click-modal="false">
      <div class="content-editor">
        <el-form label-position="top">
          <div class="grid grid-2">
            <el-form-item label="标题"><el-input v-model="form.title" maxlength="80" placeholder="例如：老兵红歌与仪式节目包" /></el-form-item>
            <el-form-item label="分类"><el-input v-model="form.category" maxlength="30" placeholder="节目 / 红歌 / 节日模板" /></el-form-item>
          </div>
          <el-form-item label="副标题"><el-input v-model="form.subtitle" maxlength="160" /></el-form-item>
          <el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="2" maxlength="2000" /></el-form-item>
          <div class="grid grid-3">
            <el-form-item label="授权类型">
              <el-select v-model="form.licenseType" style="width: 100%">
                <el-option label="授权内容" value="authorized" /><el-option label="平台自制" value="platform" />
                <el-option label="CC 授权" value="cc" /><el-option label="免费授权" value="free" />
              </el-select>
            </el-form-item>
            <el-form-item label="授权/版权名称"><el-input v-model="form.licenseName" maxlength="120" placeholder="如：红歌授权协议 2026" /></el-form-item>
            <el-form-item label="授权到期日"><el-input v-model="form.licenseExpiresAt" placeholder="YYYY-MM-DD（可空）" /></el-form-item>
          </div>
          <div class="grid grid-2">
            <el-form-item label="授权说明"><el-input v-model="form.licenseNote" maxlength="1000" placeholder="授权范围、来源、凭证位置" /></el-form-item>
            <el-form-item label="授权凭证 URL"><el-input v-model="form.licenseUrl" maxlength="500" placeholder="https://…（可空）" /></el-form-item>
          </div>
          <div class="grid grid-2">
            <el-form-item label="可见范围">
              <el-select v-model="form.orgId" clearable style="width: 100%" placeholder="全平台机构">
                <el-option v-for="o in orgs" :key="o.id" :label="o.name" :value="o.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="价格"><el-input :model-value="'免费 / 授权（支付未接入）'" disabled /></el-form-item>
          </div>
          <el-form-item label="标签（逗号分隔）"><el-input v-model="tagsText" placeholder="红歌, 军礼, 节日" /></el-form-item>

          <div class="between" style="margin-top: 8px"><div class="section-title">节目 / 音频条目</div><div class="muted" style="font-size: 12px">只允许已上架节目与已发布音频</div></div>
          <div class="row-actions" style="margin: 10px 0">
            <el-select v-model="addType" style="width: 110px"><el-option label="节目" value="program" /><el-option label="音频" value="audio" /></el-select>
            <el-select v-if="addType === 'program'" v-model="addProgram" filterable style="width: 340px" placeholder="选择节目">
              <el-option v-for="p in programOptions" :key="p.code" :label="`${p.name} · ${p.category}`" :value="p.code" />
            </el-select>
            <el-select v-else v-model="addAudio" filterable style="width: 340px" placeholder="选择音频">
              <el-option v-for="a in audioOptions" :key="a.id" :label="`${a.title} · ${a.category || '音频'}`" :value="a.id" />
            </el-select>
            <el-button @click="addItem">添加</el-button>
          </div>
          <el-table :data="form.items" size="small" empty-text="还没有条目">
            <el-table-column label="类型" width="80"><template #default="{ row }"><el-tag size="small" effect="plain" :type="row.type === 'program' ? 'success' : 'warning'">{{ row.type === 'program' ? '节目' : '音频' }}</el-tag></template></el-table-column>
            <el-table-column label="名称" min-width="220"><template #default="{ row }">{{ row.name }}</template></el-table-column>
            <el-table-column label="引用" min-width="180"><template #default="{ row }"><span class="mono muted">{{ row.code || ('#' + row.id) }}</span></template></el-table-column>
            <el-table-column label="操作" width="80"><template #default="{ $index }"><el-button text type="danger" size="small" @click="form.items.splice($index, 1)">移除</el-button></template></el-table-column>
          </el-table>
        </el-form>
        <div class="editor-footer">
          <span class="muted" style="font-size: 12px">提交审核后由具备 content:review 的运营审核；审核通过即上架，机构可在小程序/后台领取。</span>
          <div class="spacer"></div>
          <el-button @click="editorVisible = false">取消</el-button>
          <el-button :loading="saving" @click="save(false)">保存草稿</el-button>
          <el-button type="primary" :loading="saving" @click="save(true)">保存并提交审核</el-button>
        </div>
      </div>
    </el-drawer>

    <el-dialog v-model="reviewVisible" title="审核内容包" width="520px">
      <div v-if="reviewTarget" class="card card-pad" style="background: #faf8f2">
        <div class="pkg-title"><b>{{ reviewTarget.title }}</b><el-tag size="small" effect="plain">v{{ reviewTarget.version }}</el-tag></div>
        <div class="muted" style="font-size: 12px; margin-top: 6px">{{ reviewTarget.licenseName }} · {{ reviewTarget.itemCount }} 项 · {{ reviewTarget.orgId ? reviewTarget.orgName : '全平台' }}</div>
      </div>
      <el-input v-model="reviewNote" type="textarea" :rows="3" placeholder="审核意见（驳回时必填）" style="margin-top: 12px" />
      <template #footer>
        <el-button @click="reviewVisible = false">取消</el-button>
        <el-button type="danger" plain :loading="saving" @click="doReview(false)">驳回</el-button>
        <el-button type="primary" :loading="saving" @click="doReview(true)">审核通过并上架</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="claimVisible" title="为机构领取内容包" width="520px">
      <el-alert type="info" :closable="false" title="领取后该机构下的设备/用户即可看到内容包内的节目，并可下载到设备。" style="margin-bottom: 12px" />
      <el-select v-model="claimOrgId" filterable style="width: 100%" placeholder="选择机构">
        <el-option v-for="o in orgs" :key="o.id" :label="o.name" :value="o.id" />
      </el-select>
      <template #footer>
        <el-button @click="claimVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doClaim">确认领取</el-button>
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
const packages = ref([]);
const entitlements = ref([]);
const orgs = ref([]);
const programOptions = ref([]);
const audioOptions = ref([]);
const tab = ref('packages');
const q = ref('');
const statusFilter = ref('');
const editorVisible = ref(false);
const reviewVisible = ref(false);
const claimVisible = ref(false);
const reviewTarget = ref(null);
const claimTarget = ref(null);
const claimOrgId = ref(null);
const reviewNote = ref('');
const saving = ref(false);
const addType = ref('program');
const addProgram = ref('');
const addAudio = ref(null);
const tagsText = ref('');
const form = reactive(blankForm());

const statusOptions = [
  { value: 'draft', label: '草稿' }, { value: 'pending', label: '待审核' },
  { value: 'published', label: '已上架' }, { value: 'rejected', label: '已驳回' }, { value: 'offline', label: '已下架' },
];

function blankForm() {
  return {
    id: null, title: '', subtitle: '', description: '', category: '节目', cover: 'jade',
    tags: [], licenseType: 'authorized', licenseName: '', licenseUrl: '', licenseNote: '',
    licenseExpiresAt: '', orgId: null, priceCents: 0, items: [],
  };
}
const publishedCount = computed(() => packages.value.filter((p) => p.status === 'published').length);
const pendingCount = computed(() => packages.value.filter((p) => p.status === 'pending').length);
const itemCount = computed(() => packages.value.reduce((n, p) => n + (p.itemCount || 0), 0));
const activeClaims = computed(() => entitlements.value.filter((e) => e.status === 'active').length);
const revokedClaims = computed(() => entitlements.value.filter((e) => e.status === 'revoked').length);
const filteredPackages = computed(() => {
  const key = q.value.trim().toLowerCase();
  return packages.value.filter((p) => {
    if (statusFilter.value && p.status !== statusFilter.value) return false;
    if (!key) return true;
    return `${p.title} ${p.code} ${p.licenseName} ${p.category}`.toLowerCase().includes(key);
  });
});
const pendingPackages = computed(() => packages.value.filter((p) => p.status === 'pending'));

function statusLabel(s) { return (statusOptions.find((x) => x.value === s) || {}).label || s; }
function statusType(s) { return s === 'published' ? 'success' : s === 'pending' ? 'warning' : s === 'rejected' ? 'danger' : 'info'; }
function licenseLabel(t) { return { authorized: '授权内容', platform: '平台自制', cc: 'CC 授权', free: '免费授权' }[t] || t; }
function fmt(ts) { if (!ts) return '—'; const d = new Date(ts); return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }

async function load() {
  try {
    const [p, e, o, perf, audio] = await Promise.all([
      api('/api/content-packages'), api('/api/content-entitlements'), api('/api/orgs'),
      api('/api/performances'), api('/api/audio-assets'),
    ]);
    packages.value = p.packages || [];
    entitlements.value = e.entitlements || [];
    orgs.value = o.orgs || [];
    programOptions.value = (perf.programs || []).filter((x) => x.status === 'published');
    audioOptions.value = (audio.assets || []).filter((x) => x.status === 'published');
  } catch (err) { ElMessage.error(err.message); }
}

function openCreate() {
  Object.assign(form, blankForm());
  form.items = [];
  tagsText.value = '';
  addType.value = 'program';
  addProgram.value = '';
  addAudio.value = null;
  editorVisible.value = true;
}

function openEdit(row) {
  Object.assign(form, {
    id: row.id, title: row.title, subtitle: row.subtitle || '', description: row.description || '',
    category: row.category || '节目', cover: row.cover || 'jade', tags: [...(row.tags || [])],
    licenseType: row.licenseType || 'authorized', licenseName: row.licenseName || '',
    licenseUrl: row.licenseUrl || '', licenseNote: row.licenseNote || '',
    licenseExpiresAt: row.licenseExpiresAt || '', orgId: row.orgId || null, priceCents: 0,
    items: (row.items || []).map((i) => ({ type: i.type, code: i.refCode, id: i.refId, name: i.name })),
  });
  tagsText.value = (row.tags || []).join(', ');
  editorVisible.value = true;
}

function addItem() {
  if (addType.value === 'program') {
    const p = programOptions.value.find((x) => x.code === addProgram.value);
    if (!p) { ElMessage.warning('请选择节目'); return; }
    if (form.items.some((i) => i.type === 'program' && i.code === p.code)) { ElMessage.info('已添加'); return; }
    form.items.push({ type: 'program', code: p.code, id: 0, name: p.name });
    addProgram.value = '';
  } else {
    const a = audioOptions.value.find((x) => x.id === addAudio.value);
    if (!a) { ElMessage.warning('请选择音频'); return; }
    if (form.items.some((i) => i.type === 'audio' && i.id === a.id)) { ElMessage.info('已添加'); return; }
    form.items.push({ type: 'audio', code: '', id: a.id, name: a.title });
    addAudio.value = null;
  }
}

function buildPayload() {
  return {
    title: form.title, subtitle: form.subtitle, description: form.description, category: form.category,
    cover: form.cover, tags: tagsText.value.split(/[,，]/).map((x) => x.trim()).filter(Boolean),
    licenseType: form.licenseType, licenseName: form.licenseName, licenseUrl: form.licenseUrl,
    licenseNote: form.licenseNote, licenseExpiresAt: form.licenseExpiresAt, orgId: form.orgId || null, priceCents: 0,
    items: form.items.map((i) => (i.type === 'program' ? { type: 'program', code: i.code } : { type: 'audio', id: i.id })),
  };
}

async function save(submit) {
  if (!form.title.trim()) { ElMessage.warning('请填写标题'); return; }
  if (!form.licenseName.trim()) { ElMessage.warning('请填写授权/版权名称'); return; }
  if (!form.items.length) { ElMessage.warning('至少添加一个节目或音频'); return; }
  saving.value = true;
  try {
    const payload = buildPayload();
    const r = form.id
      ? await api('/api/content-packages/' + form.id, { method: 'PUT', body: payload })
      : await api('/api/content-packages', { method: 'POST', body: payload });
    const id = r.package.id;
    if (submit) {
      const s = await api('/api/content-packages/' + id + '/submit', { method: 'POST', body: {} });
      ElMessage.success(`已提交审核（v${s.package.version}）`);
    } else {
      ElMessage.success('已保存草稿');
    }
    editorVisible.value = false;
    await load();
  } catch (e) {
    const errs = e.data && e.data.errors;
    ElMessage.error(errs && errs.length ? errs.join('；') : (e.message || '保存失败'));
  } finally { saving.value = false; }
}

async function submitPackage(row) {
  try {
    await api('/api/content-packages/' + row.id + '/submit', { method: 'POST', body: {} });
    ElMessage.success('已提交审核');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function openReview(row) { reviewTarget.value = row; reviewNote.value = ''; reviewVisible.value = true; }

async function doReview(approve) {
  if (!reviewTarget.value) return;
  if (!approve && !reviewNote.value.trim()) { ElMessage.warning('驳回请填写原因'); return; }
  saving.value = true;
  try {
    await api('/api/content-packages/' + reviewTarget.value.id + '/review', {
      method: 'POST', body: { approve, note: reviewNote.value.trim() },
    });
    ElMessage.success(approve ? '审核通过，已上架' : '已驳回');
    reviewVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function offline(row) {
  try {
    await ElMessageBox.confirm(`下架「${row.title}」？已领取机构将立即失去节目访问。`, '下架内容包', { type: 'warning' });
    await api('/api/content-packages/' + row.id + '/offline', { method: 'POST', body: {} });
    ElMessage.success('已下架');
    await load();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

function openClaim(row) { claimTarget.value = row; claimOrgId.value = null; claimVisible.value = true; }

async function doClaim() {
  if (!claimTarget.value || !claimOrgId.value) { ElMessage.warning('请选择机构'); return; }
  saving.value = true;
  try {
    await api('/api/content-packages/' + claimTarget.value.id + '/claim', { method: 'POST', body: { orgId: claimOrgId.value } });
    ElMessage.success('已为机构领取');
    claimVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function revoke(row) {
  try {
    await ElMessageBox.confirm(`撤销「${row.orgName}」对「${row.title}」的授权？`, '撤销授权', { type: 'warning' });
    await api('/api/content-entitlements/' + row.id + '/revoke', { method: 'POST', body: {} });
    ElMessage.success('已撤销');
    await load();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message); }
}

onMounted(load);
</script>

<style scoped>
.row-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.pkg-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pkg-item { display: flex; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 4px; }
.content-editor { padding: 0 4px 16px; }
.editor-footer { display: flex; align-items: center; gap: 8px; margin-top: 16px; padding-top: 12px; border-top: 1px solid #ece8df; flex-wrap: wrap; }
.danger-text { color: #a8423a; }
</style>
