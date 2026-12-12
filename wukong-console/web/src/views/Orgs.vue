<template>
  <div>
    <div class="page-head">
      <div>
        <h2>组织管理</h2>
        <p>总部 → 城市运营中心 → 县/区中心 → 服务站的分层组织树；账号与设备按组织归属，数据权限按子树隔离</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="canWrite" type="primary" @click="openOrg()">新建顶级机构</el-button>
    </div>

    <div class="grid grid-3" style="margin-bottom: 16px">
      <div class="card card-pad"><div class="muted">机构总数</div><div style="font-size: 26px; font-weight: 700">{{ orgs.length }}</div></div>
      <div class="card card-pad"><div class="muted">在册设备</div><div style="font-size: 26px; font-weight: 700">{{ sum('devices') }}</div></div>
      <div class="card card-pad"><div class="muted">后台账号</div><div style="font-size: 26px; font-weight: 700">{{ sum('users') }}</div></div>
    </div>

    <div class="card">
      <el-table :data="tree" row-key="id" :tree-props="{ children: 'children' }" default-expand-all size="default" empty-text="暂无机构">
        <el-table-column label="机构" min-width="280">
          <template #default="{ row }">
            <div style="display: flex; align-items: center; gap: 8px">
              <b>{{ row.name }}</b>
              <el-tag size="small" effect="plain" :type="typeTag(row.type)">{{ row.typeLabel }}</el-tag>
              <el-tag v-if="row.status === 'disabled'" size="small" type="info">停用</el-tag>
            </div>
            <div class="mono muted">{{ row.code }} · L{{ row.level }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="region" label="区域" width="140" />
        <el-table-column label="负责人" width="150">
          <template #default="{ row }"><div>{{ row.contactName || '-' }}</div><div class="muted mono" style="font-size: 12px">{{ row.contactPhone || '' }}</div></template>
        </el-table-column>
        <el-table-column label="账号" width="80"><template #default="{ row }">{{ row.users }}</template></el-table-column>
        <el-table-column label="设备" width="80"><template #default="{ row }">{{ row.devices }}</template></el-table-column>
        <el-table-column label="直属/下级" width="110"><template #default="{ row }">{{ row.directDevices }} 台 / {{ row.childCount }}</template></el-table-column>
        <el-table-column v-if="canWrite" label="操作" width="210" fixed="right">
          <template #default="{ row }">
            <div class="table-actions">
              <el-button size="small" @click="openOrg(row)">编辑</el-button>
              <el-button size="small" @click="openOrg(null, row)">建下级</el-button>
              <el-popconfirm title="确认删除该机构？" @confirm="removeOrg(row)">
                <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
              </el-popconfirm>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="visible" :title="form.id ? '编辑机构' : '新建机构'" width="520px">
      <el-form label-position="top">
        <el-form-item label="机构名称"><el-input v-model="form.name" placeholder="例如：信阳市退役军人服务中心" /></el-form-item>
        <el-form-item label="机构类型">
          <el-select v-model="form.type" style="width: 100%">
            <el-option v-for="(label, value) in typeLabels" :key="value" :label="label" :value="value" />
          </el-select>
        </el-form-item>
        <el-form-item label="上级机构">
          <el-select v-model="form.parentId" clearable style="width: 100%" placeholder="顶级机构">
            <el-option v-for="o in parentOptions" :key="o.id" :label="`${o.name}（${o.typeLabel}）`" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="编码"><el-input v-model="form.code" placeholder="留空自动生成，如 XY-SH-001" /></el-form-item>
        <el-form-item label="区域"><el-input v-model="form.region" placeholder="省 / 市 / 县区" /></el-form-item>
        <div style="display: flex; gap: 12px">
          <el-form-item label="负责人" style="flex: 1"><el-input v-model="form.contactName" /></el-form-item>
          <el-form-item label="联系电话" style="flex: 1"><el-input v-model="form.contactPhone" /></el-form-item>
        </div>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio-button value="active">启用</el-radio-button>
            <el-radio-button value="disabled">停用</el-radio-button>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const orgs = ref([]);
const tree = ref([]);
const typeLabels = ref({});
const visible = ref(false);
const saving = ref(false);
const form = reactive({
  id: null, name: '', code: '', type: 'service_station', parentId: null, region: '',
  contactName: '', contactPhone: '', status: 'active',
});
const canWrite = computed(() => auth.can('orgs:write'));
const parentOptions = computed(() => orgs.value.filter((o) => o.id !== form.id));

function sum(key) { return orgs.value.reduce((acc, o) => acc + Number(o[key] || 0), 0); }
function typeTag(t) { return t === 'headquarters' ? 'danger' : t === 'city_center' ? 'warning' : t === 'county_center' ? 'primary' : 'success'; }

async function load() {
  try {
    const data = await api('/api/orgs');
    orgs.value = data.orgs || [];
    tree.value = data.tree || [];
    typeLabels.value = data.typeLabels || {};
  } catch (e) { ElMessage.error(e.message); }
}

function openOrg(row, parent) {
  Object.assign(form, {
    id: row?.id || null, name: row?.name || '', code: row?.code || '', type: row?.type || (parent ? 'service_station' : 'service_station'),
    parentId: parent?.id || row?.parentId || null, region: row?.region || '', contactName: row?.contactName || '',
    contactPhone: row?.contactPhone || '', status: row?.status || 'active',
  });
  visible.value = true;
}

async function save() {
  if (!form.name.trim()) { ElMessage.warning('机构名称必填'); return; }
  saving.value = true;
  try {
    const body = { ...form };
    if (form.id) await api(`/api/orgs/${form.id}`, { method: 'PATCH', body });
    else await api('/api/orgs', { method: 'POST', body });
    ElMessage.success('已保存');
    visible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { saving.value = false; }
}

async function removeOrg(row) {
  try {
    await api(`/api/orgs/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

onMounted(load);
</script>
