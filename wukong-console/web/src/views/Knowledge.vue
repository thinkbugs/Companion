<template>
  <div>
    <div class="page-head">
      <div>
        <h2>知识与内容</h2>
        <p>资料库与话术库统一分类管理；发布后同步到机器人，支持搜索、分类查看与分页</p>
      </div>
      <div class="spacer"></div>
    </div>

    <el-tabs v-model="tab" @tab-change="onTabChange">
      <el-tab-pane label="资料库" name="docs">
        <div class="toolbar">
          <el-input v-model="docQ" clearable placeholder="搜索标题 / 正文 / 来源 / 标签" style="width: 280px" @keyup.enter="searchDocs" />
          <el-select v-model="docStatus" clearable placeholder="全部状态" style="width: 140px" @change="searchDocs">
            <el-option label="草稿" value="draft" />
            <el-option label="待审" value="pending" />
            <el-option label="已发布" value="published" />
            <el-option label="已归档" value="archived" />
          </el-select>
          <el-button @click="searchDocs">搜索</el-button>
          <div class="spacer"></div>
          <input ref="fileInput" type="file" accept=".txt,.md,.markdown" style="display: none" @change="onFile" />
          <el-button @click="openCategoryManager('kb')">分类管理</el-button>
          <el-button v-if="auth.can('kb:publish')" :loading="syncing" @click="syncRobot('kb')">同步到机器人</el-button>
          <el-button v-if="auth.can('kb:write')" @click="fileInput.click()">导入 txt/md</el-button>
          <el-button v-if="auth.can('kb:write')" type="primary" @click="openCreate">新建资料</el-button>
        </div>

        <div style="display: flex; gap: 14px; align-items: flex-start">
          <div class="card category-rail">
            <div class="category-rail-head">分类</div>
            <button class="category-item" :class="{ active: !docCategory }" @click="pickDocCategory('')">
              <span>全部资料</span><em>{{ kbTotalAll }}</em>
            </button>
            <button v-for="c in kbCategories" :key="c.id" class="category-item" :class="{ active: docCategory === c.name, disabled: c.status === 'disabled' }" @click="pickDocCategory(c.name)">
              <span><i class="cat-dot" :style="{ background: c.color || '#7a7a7a' }"></i>{{ c.name }}</span><em>{{ c.count }}</em>
            </button>
            <button class="category-item" :class="{ active: docCategory === '__none__' }" @click="pickDocCategory('__none__')">
              <span>未分类</span><em>{{ kbUncategorized }}</em>
            </button>
          </div>

          <div class="card" style="flex: 1; min-width: 0">
            <el-table :data="docs" size="default" empty-text="暂无资料">
              <el-table-column label="标题" min-width="280">
                <template #default="{ row }">
                  <b>{{ row.title }}</b>
                  <div class="muted kb-excerpt" style="font-size: 12px">{{ row.excerpt }}</div>
                  <el-tag v-if="row.category" size="small" effect="plain" style="margin-top: 4px">{{ row.category }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="sourceDept" label="来源部门" min-width="140" show-overflow-tooltip />
              <el-table-column prop="region" label="地区" width="100" />
              <el-table-column label="发布 / 过期" width="140">
                <template #default="{ row }">
                  <div>{{ row.publishDate || '-' }}</div>
                  <div :class="row.expired ? 'danger' : 'muted'" style="font-size: 12px">{{ row.expiresAt ? '至 ' + row.expiresAt : '长期' }}{{ row.expired ? ' · 已过期' : '' }}</div>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-tag size="small" :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag>
                  <el-tag v-if="row.aicontrolSynced" size="small" type="warning" style="margin-left: 4px">AIControl</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="更新时间" width="135"><template #default="{ row }">{{ fmt(row.updatedAt) }}</template></el-table-column>
              <el-table-column label="操作" width="235" fixed="right">
                <template #default="{ row }">
                  <div class="table-actions">
                    <el-button v-if="auth.can('kb:write')" size="small" @click="openEdit(row)">编辑</el-button>
                    <el-button v-if="row.status === 'draft' && auth.can('kb:submit')" size="small" @click="setStatus(row, 'pending')">提交</el-button>
                    <el-button v-if="row.status === 'pending' && auth.can('kb:publish')" size="small" type="primary" @click="setStatus(row, 'published')">发布</el-button>
                    <el-button v-if="row.status === 'published' && auth.can('kb:publish')" size="small" @click="setStatus(row, 'archived')">归档</el-button>
                    <el-popconfirm v-if="auth.can('kb:delete')" title="确认删除该资料？" @confirm="removeDoc(row)">
                      <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                    </el-popconfirm>
                  </div>
                </template>
              </el-table-column>
            </el-table>
            <div class="pager-row">
              <span class="muted">共 {{ docTotal }} 条 · 20 条/页</span>
              <el-pagination background layout="prev, pager, next" :total="docTotal" :page-size="20" :current-page="docPage" @current-change="changeDocPage" />
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="话术库" name="phrases">
        <div class="toolbar">
          <el-input v-model="phraseQ" clearable placeholder="搜索关键词 / 回复内容 / 分类" style="width: 280px" @keyup.enter="searchPhrases" />
          <el-select v-model="phraseStatus" clearable placeholder="全部状态" style="width: 130px" @change="searchPhrases">
            <el-option label="启用" value="active" />
            <el-option label="停用" value="disabled" />
          </el-select>
          <el-button @click="searchPhrases">搜索</el-button>
          <div class="spacer"></div>
          <el-button @click="openCategoryManager('phrase')">分类管理</el-button>
          <el-button v-if="auth.can('phrases:write')" :loading="syncing" @click="syncRobot('phrase')">同步到机器人</el-button>
          <el-button v-if="auth.can('phrases:write')" type="primary" @click="openPhrase()">新增话术</el-button>
        </div>

        <div style="display: flex; gap: 14px; align-items: flex-start">
          <div class="card category-rail">
            <div class="category-rail-head">分类</div>
            <button class="category-item" :class="{ active: !phraseCategory }" @click="pickPhraseCategory('')">
              <span>全部话术</span><em>{{ phraseTotalAll }}</em>
            </button>
            <button v-for="c in phraseCategories" :key="c.id" class="category-item" :class="{ active: phraseCategory === c.name, disabled: c.status === 'disabled' }" @click="pickPhraseCategory(c.name)">
              <span><i class="cat-dot" :style="{ background: c.color || '#7a7a7a' }"></i>{{ c.name }}</span><em>{{ c.count }}</em>
            </button>
            <button class="category-item" :class="{ active: phraseCategory === '__none__' }" @click="pickPhraseCategory('__none__')">
              <span>未分类</span><em>{{ phraseUncategorized }}</em>
            </button>
          </div>

          <div class="card" style="flex: 1; min-width: 0">
            <el-table :data="phrases" size="default" empty-text="暂无话术">
              <el-table-column prop="category" label="分类" width="120">
                <template #default="{ row }"><el-tag size="small" effect="plain">{{ row.category || '未分类' }}</el-tag></template>
              </el-table-column>
              <el-table-column label="关键词" min-width="180">
                <template #default="{ row }"><el-tag v-for="k in row.keywords" :key="k" size="small" effect="plain" style="margin-right: 4px">{{ k }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="reply" label="回复内容" min-width="300" show-overflow-tooltip />
              <el-table-column prop="priority" label="优先级" width="85" />
              <el-table-column label="状态" width="90">
                <template #default="{ row }"><el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ row.status === 'active' ? '启用' : '停用' }}</el-tag></template>
              </el-table-column>
              <el-table-column v-if="auth.can('phrases:write')" label="操作" width="150" fixed="right">
                <template #default="{ row }">
                  <el-button size="small" @click="openPhrase(row)">编辑</el-button>
                  <el-popconfirm title="确认删除？" @confirm="removePhrase(row)">
                    <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                  </el-popconfirm>
                </template>
              </el-table-column>
            </el-table>
            <div class="pager-row">
              <span class="muted">共 {{ phraseTotal }} 条 · 20 条/页</span>
              <el-pagination background layout="prev, pager, next" :total="phraseTotal" :page-size="20" :current-page="phrasePage" @current-change="changePhrasePage" />
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="检索测试" name="search">
        <div class="card card-pad">
          <p class="section-title">模拟一次设备检索</p>
          <div style="display: flex; gap: 10px; max-width: 720px">
            <el-input v-model="searchQ" placeholder="例如：优待证需要带什么材料" @keyup.enter="doSearch" />
            <el-button type="primary" :loading="searching" @click="doSearch">检索</el-button>
          </div>
          <div v-if="searchMode" style="margin-top: 10px">
            <el-tag size="small" effect="plain">模式 {{ searchMode }}</el-tag>
            <span v-if="searchVectorError" class="muted" style="font-size: 12px; margin-left: 8px">向量不可用：{{ searchVectorError }}</span>
          </div>
          <div v-if="searchHits.length" style="margin-top: 14px">
            <div v-for="h in searchHits" :key="h.id" class="chat-line">
              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
                <b>{{ h.title }}</b>
                <el-tag size="small" type="success" effect="plain">融合 {{ h.score }}</el-tag>
                <el-tag size="small" effect="plain">字面 {{ h.lexical ?? 0 }}</el-tag>
                <el-tag size="small" type="warning" effect="plain">向量 {{ h.vector ?? 0 }}</el-tag>
                <span class="muted" style="font-size: 12px">{{ h.source_dept }} · {{ h.publish_date }}</span>
              </div>
              <div class="chat-a muted">{{ h.excerpt }}</div>
            </div>
          </div>
          <div v-else-if="searched" class="empty" style="padding: 30px 10px">
            <div class="empty-mark"><el-icon><Search /></el-icon></div>
            <h3>没有命中</h3>
            <p>补充资料或调整关键词后再试；未命中的问题在正式对话中会如实说明并引导转人工。</p>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="docVisible" :title="docForm.id ? '编辑资料' : '新建资料'" width="720px" top="5vh">
      <el-form label-position="top">
        <el-form-item label="标题"><el-input v-model="docForm.title" /></el-form-item>
        <div class="grid grid-3">
          <el-form-item label="来源部门（必填）"><el-input v-model="docForm.sourceDept" placeholder="退役军人事务局 / 服务站" /></el-form-item>
          <el-form-item label="发布日期"><el-date-picker v-model="docForm.publishDate" type="date" value-format="YYYY-MM-DD" style="width: 100%" /></el-form-item>
          <el-form-item label="适用地区"><el-input v-model="docForm.region" placeholder="河南省信阳市" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="分类">
            <el-select v-model="docForm.category" clearable filterable allow-create style="width: 100%" placeholder="选择或输入分类">
              <el-option v-for="c in kbCategories" :key="c.id" :label="c.name" :value="c.name" />
            </el-select>
          </el-form-item>
          <el-form-item label="过期时间"><el-date-picker v-model="docForm.expiresAt" type="date" value-format="YYYY-MM-DD" style="width: 100%" /></el-form-item>
          <el-form-item label="标签"><el-input v-model="docForm.tagsText" placeholder="逗号分隔" /></el-form-item>
        </div>
        <el-form-item label="正文"><el-input v-model="docForm.body" type="textarea" :rows="12" placeholder="粘贴正式文件内容；示例资料请标注“示例”。" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="docVisible = false">取消</el-button>
        <el-button type="primary" :loading="docSaving" @click="saveDoc">保存为草稿</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="phraseVisible" :title="phraseForm.id ? '编辑话术' : '新增话术'" width="560px">
      <el-form label-position="top">
        <el-form-item label="分类">
          <el-select v-model="phraseForm.category" clearable filterable allow-create style="width: 100%">
            <el-option v-for="c in phraseCategories" :key="c.id" :label="c.name" :value="c.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="关键词（全部出现才命中，逗号分隔）"><el-input v-model="phraseForm.keywordsText" placeholder="优待证,材料" /></el-form-item>
        <el-form-item label="回复内容"><el-input v-model="phraseForm.reply" type="textarea" :rows="4" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="优先级"><el-input-number v-model="phraseForm.priority" :min="0" :max="100" /></el-form-item>
          <el-form-item label="状态">
            <el-radio-group v-model="phraseForm.status">
              <el-radio-button value="active">启用</el-radio-button>
              <el-radio-button value="disabled">停用</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="phraseVisible = false">取消</el-button>
        <el-button type="primary" @click="savePhrase">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="catVisible" :title="catScope === 'kb' ? '资料分类管理' : '话术分类管理'" width="620px">
      <div style="display: flex; gap: 8px; margin-bottom: 14px">
        <el-input v-model="catForm.name" placeholder="新分类名称" style="flex: 1" />
        <el-color-picker v-model="catForm.color" />
        <el-button type="primary" :loading="catSaving" @click="createCategory">添加</el-button>
      </div>
      <el-table :data="catScope === 'kb' ? kbCategories : phraseCategories" size="small" empty-text="暂无分类">
        <el-table-column label="分类" min-width="180">
          <template #default="{ row }"><i class="cat-dot" :style="{ background: row.color || '#7a7a7a' }"></i>{{ row.name }} <span class="muted">({{ row.count }})</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90"><template #default="{ row }">{{ row.status === 'disabled' ? '停用' : '启用' }}</template></el-table-column>
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <el-button size="small" @click="renameCategory(row)">改名</el-button>
            <el-popconfirm title="确认删除该分类？分类下不能有内容。" @confirm="removeCategory(row)">
              <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
            </el-popconfirm>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const PAGE_SIZE = 20;
const tab = ref('docs');
const docs = ref([]);
const phrases = ref([]);
const docTotal = ref(0);
const phraseTotal = ref(0);
const docPage = ref(1);
const phrasePage = ref(1);
const docQ = ref('');
const phraseQ = ref('');
const docStatus = ref('');
const phraseStatus = ref('');
const docCategory = ref('');
const phraseCategory = ref('');
const kbCategories = ref([]);
const phraseCategories = ref([]);
const kbUncategorized = ref(0);
const phraseUncategorized = ref(0);
const kbTotalAll = ref(0);
const phraseTotalAll = ref(0);
const fileInput = ref(null);
const docVisible = ref(false);
const docSaving = ref(false);
const phraseVisible = ref(false);
const syncing = ref(false);
const catVisible = ref(false);
const catScope = ref('kb');
const catSaving = ref(false);
const catForm = reactive({ name: '', color: '#2f7d62' });
const searchQ = ref('');
const searchHits = ref([]);
const searching = ref(false);
const searched = ref(false);
const searchMode = ref('');
const searchVectorError = ref('');

const docForm = reactive({ id: null, title: '', body: '', sourceDept: '', publishDate: '', region: '', expiresAt: '', category: '', tagsText: '' });
const phraseForm = reactive({ id: null, category: '', keywordsText: '', reply: '', priority: 0, status: 'active' });

function statusLabel(s) { return { draft: '草稿', pending: '待审', published: '已发布', archived: '已归档' }[s] || s; }
function statusType(s) { return { draft: 'info', pending: 'warning', published: 'success', archived: 'info' }[s] || 'info'; }
function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function loadCategories(scope) {
  const data = await api(`/api/content-categories?scope=${scope}`);
  if (scope === 'kb') {
    kbCategories.value = data.categories || [];
    kbUncategorized.value = data.uncategorized || 0;
    kbTotalAll.value = data.total || 0;
  } else {
    phraseCategories.value = data.categories || [];
    phraseUncategorized.value = data.uncategorized || 0;
    phraseTotalAll.value = data.total || 0;
  }
}

async function loadDocs() {
  const params = new URLSearchParams({ page: String(docPage.value), pageSize: String(PAGE_SIZE) });
  if (docQ.value.trim()) params.set('q', docQ.value.trim());
  if (docStatus.value) params.set('status', docStatus.value);
  if (docCategory.value) params.set('category', docCategory.value);
  const data = await api(`/api/kb?${params}`);
  docs.value = data.docs || [];
  docTotal.value = data.total || 0;
  await loadCategories('kb');
}

async function loadPhrases() {
  const params = new URLSearchParams({ page: String(phrasePage.value), pageSize: String(PAGE_SIZE) });
  if (phraseQ.value.trim()) params.set('q', phraseQ.value.trim());
  if (phraseStatus.value) params.set('status', phraseStatus.value);
  if (phraseCategory.value) params.set('category', phraseCategory.value);
  const data = await api(`/api/phrases?${params}`);
  phrases.value = data.phrases || [];
  phraseTotal.value = data.total || 0;
  await loadCategories('phrase');
}

function searchDocs() { docPage.value = 1; loadDocs().catch((e) => ElMessage.error(e.message)); }
function searchPhrases() { phrasePage.value = 1; loadPhrases().catch((e) => ElMessage.error(e.message)); }
function pickDocCategory(c) { docCategory.value = c; searchDocs(); }
function pickPhraseCategory(c) { phraseCategory.value = c; searchPhrases(); }
function changeDocPage(p) { docPage.value = p; loadDocs().catch((e) => ElMessage.error(e.message)); }
function changePhrasePage(p) { phrasePage.value = p; loadPhrases().catch((e) => ElMessage.error(e.message)); }

function onTabChange(name) {
  if (name === 'docs') searchDocs();
  if (name === 'phrases') searchPhrases();
}

function openCreate() {
  Object.assign(docForm, { id: null, title: '', body: '', sourceDept: '', publishDate: '', region: '', expiresAt: '', category: docCategory.value === '__none__' ? '' : docCategory.value, tagsText: '' });
  docVisible.value = true;
}

async function openEdit(row) {
  const data = await api(`/api/kb/${row.id}`);
  const d = data.doc;
  Object.assign(docForm, {
    id: d.id, title: d.title, body: d.body, sourceDept: d.sourceDept, publishDate: d.publishDate || '',
    region: d.region || '', expiresAt: d.expiresAt || '', category: d.category || '', tagsText: (d.tags || []).join(','),
  });
  docVisible.value = true;
}

async function saveDoc() {
  if (!docForm.title.trim() || !docForm.body.trim() || !docForm.sourceDept.trim()) { ElMessage.warning('标题、正文、来源部门必填'); return; }
  docSaving.value = true;
  try {
    const body = {
      title: docForm.title, body: docForm.body, sourceDept: docForm.sourceDept,
      publishDate: docForm.publishDate, region: docForm.region, expiresAt: docForm.expiresAt,
      category: docForm.category, tags: docForm.tagsText.split(',').map((x) => x.trim()).filter(Boolean),
    };
    if (docForm.id) await api(`/api/kb/${docForm.id}`, { method: 'PATCH', body });
    else await api('/api/kb', { method: 'POST', body });
    ElMessage.success('已保存为草稿');
    docVisible.value = false;
    await loadDocs();
  } catch (e) { ElMessage.error(e.message); } finally { docSaving.value = false; }
}

async function setStatus(row, status) {
  try {
    if (status === 'published') await ElMessageBox.confirm('发布后该资料会进入设备检索范围，确认来源部门、地区与有效期无误？', '发布确认', { type: 'warning' });
    const r = await api(`/api/kb/${row.id}/status`, { method: 'POST', body: { status } });
    if (status === 'published' && r.aicontrol && !r.aicontrol.ok) ElMessage.warning(`已发布，但 AIControl 同步失败：${r.aicontrol.error || ''}`);
    else ElMessage.success('状态已更新');
    await loadDocs();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message || '操作失败'); }
}

async function removeDoc(row) {
  try {
    await api(`/api/kb/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadDocs();
  } catch (e) { ElMessage.error(e.message); }
}

function onFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    openCreate();
    docForm.title = file.name.replace(/\.(txt|md|markdown)$/i, '');
    docForm.body = String(reader.result || '');
    ElMessage.success('已载入文本，请补充来源部门等合规字段');
  };
  reader.readAsText(file, 'utf-8');
  ev.target.value = '';
}

async function syncRobot(type) {
  syncing.value = true;
  try {
    const r = await api(type === 'kb' ? '/api/kb/sync-robot' : '/api/phrases/sync-robot', { method: 'POST', body: {} });
    ElMessage.success(`已同步到 ${r.devices || 0} 台设备`);
  } catch (e) { ElMessage.error(e.message); } finally { syncing.value = false; }
}

function openPhrase(row) {
  Object.assign(phraseForm, row
    ? { id: row.id, category: row.category || '', keywordsText: (row.keywords || []).join(','), reply: row.reply, priority: row.priority || 0, status: row.status }
    : { id: null, category: phraseCategory.value === '__none__' ? '' : phraseCategory.value, keywordsText: '', reply: '', priority: 0, status: 'active' });
  phraseVisible.value = true;
}

async function savePhrase() {
  if (!phraseForm.reply.trim()) { ElMessage.warning('回复内容必填'); return; }
  const body = {
    category: phraseForm.category,
    keywords: phraseForm.keywordsText.split(',').map((x) => x.trim()).filter(Boolean),
    reply: phraseForm.reply, priority: phraseForm.priority, status: phraseForm.status,
  };
  try {
    if (phraseForm.id) await api(`/api/phrases/${phraseForm.id}`, { method: 'PATCH', body });
    else await api('/api/phrases', { method: 'POST', body });
    ElMessage.success('已保存');
    phraseVisible.value = false;
    await loadPhrases();
  } catch (e) { ElMessage.error(e.message); }
}

async function removePhrase(row) {
  try {
    await api(`/api/phrases/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadPhrases();
  } catch (e) { ElMessage.error(e.message); }
}

function openCategoryManager(scope) {
  catScope.value = scope;
  Object.assign(catForm, { name: '', color: '#2f7d62' });
  catVisible.value = true;
}

async function createCategory() {
  if (!catForm.name.trim()) { ElMessage.warning('分类名称必填'); return; }
  catSaving.value = true;
  try {
    await api('/api/content-categories', { method: 'POST', body: { scope: catScope.value, name: catForm.name.trim(), color: catForm.color } });
    catForm.name = '';
    ElMessage.success('分类已添加');
    await loadCategories(catScope.value);
  } catch (e) { ElMessage.error(e.message); } finally { catSaving.value = false; }
}

async function renameCategory(row) {
  try {
    const { value } = await ElMessageBox.prompt('输入新的分类名称', '重命名分类', { inputValue: row.name, inputPattern: /^.{1,30}$/, inputErrorMessage: '1-30 个字' });
    await api(`/api/content-categories/${row.id}`, { method: 'PATCH', body: { name: value.trim() } });
    ElMessage.success('已改名，内容分类同步更新');
    await loadCategories(catScope.value);
    if (catScope.value === 'kb') await loadDocs(); else await loadPhrases();
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message || '操作失败'); }
}

async function removeCategory(row) {
  try {
    await api(`/api/content-categories/${row.id}`, { method: 'DELETE' });
    ElMessage.success('分类已删除');
    await loadCategories(catScope.value);
  } catch (e) { ElMessage.error(e.message); }
}

async function doSearch() {
  if (!searchQ.value.trim()) return;
  searching.value = true;
  searched.value = true;
  try {
    const data = await api('/api/kb/search', { method: 'POST', body: { q: searchQ.value.trim(), topK: 5 } });
    searchHits.value = data.hits || [];
    searchMode.value = data.mode || '';
    searchVectorError.value = data.vector && data.vector.ok === false ? (data.vector.error || '不可用') : '';
  } catch (e) { ElMessage.error(e.message); } finally { searching.value = false; }
}

onMounted(() => {
  Promise.all([loadDocs(), loadPhrases()]).catch((e) => ElMessage.error(e.message));
});
</script>

<style scoped>
.category-rail {
  width: 190px;
  flex: 0 0 190px;
  padding: 10px;
  position: sticky;
  top: 12px;
  max-height: calc(100vh - 210px);
  overflow: auto;
}
.category-rail-head {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 4px 8px 8px;
}
.category-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--el-text-color-regular);
  cursor: pointer;
  font-size: 13px;
  text-align: left;
}
.category-item:hover { background: var(--el-fill-color-light); }
.category-item.active { background: var(--el-color-primary-light-9); color: var(--el-color-primary); font-weight: 600; }
.category-item.disabled { opacity: .55; }
.category-item em { font-style: normal; font-size: 12px; color: var(--el-text-color-secondary); }
.cat-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 6px;
}
.pager-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 8px 4px;
}
</style>
