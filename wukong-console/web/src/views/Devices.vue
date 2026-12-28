<template>
  <div>
    <div class="page-head">
      <div>
        <h2>设备与资产</h2>
        <p>Alpha Mini 台账、在线状态与远程指令入口</p>
      </div>
      <div class="spacer"></div>
      <el-input v-model="q" placeholder="搜索名称 / SN / IP" clearable style="width: 220px" />
      <el-button :loading="loading" @click="load">刷新</el-button>
      <el-button v-if="auth.can('devices:write')" @click="discover" :loading="discovering">发现设备</el-button>
      <el-button v-if="auth.can('devices:write')" type="primary" @click="addVisible = true">登记设备</el-button>
    </div>

    <div class="grid grid-3" style="margin-bottom: 14px">
      <div class="card stat">
        <div class="stat-label">设备总数</div>
        <div class="stat-value">{{ devices.length }}</div>
        <div class="stat-hint">设备组 {{ groups }} 个 · 已激活 {{ activated }}</div>
      </div>
      <div class="card stat">
        <div class="stat-label">在线 / SDK 控制</div>
        <div class="stat-value">{{ online }}<span style="font-size: 15px; opacity: .7"> / {{ sdkOnline }}</span></div>
        <div class="stat-hint">SDK 在线才可下发语音与动作</div>
      </div>
      <div class="card stat">
        <div class="stat-label">低电量</div>
        <div class="stat-value">{{ lowBattery }}</div>
        <div class="stat-hint">≤ 25% 且未充电</div>
      </div>
    </div>

    <div class="card">
      <el-table :data="filtered" size="default" empty-text="尚未登记设备" @row-click="(row) => go(row)">
        <el-table-column label="设备" min-width="220">
          <template #default="{ row }">
            <div style="display: flex; align-items: center; gap: 10px">
              <span class="tag-dot" :style="{ background: row.online ? '#3e9c77' : '#a8423a', width: '8px', height: '8px' }"></span>
              <div>
                <b>{{ row.name }}</b>
                <el-tag v-if="row.protocol === 'aicontrol'" size="small" type="warning" style="margin-left:6px">AIControl</el-tag>
                <el-tag v-else-if="row.companionOnline" size="small" type="success" style="margin-left:6px">Companion</el-tag>
                <div class="mono muted">{{ row.sn }}<span v-if="row.mac"> · {{ row.mac }}</span></div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="归属" min-width="170">
          <template #default="{ row }">
            <div>{{ row.orgName || '未归属机构' }}</div>
            <div class="muted" style="font-size: 12px">
              {{ row.ownerType === 'user' ? `个人：${row.ownerAppName || row.ownerAppUserId}` : row.ownerType === 'org' ? '机构资产' : '未归属' }}
              <span v-if="row.advisorName"> · 顾问 {{ row.advisorName }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="激活 / 资产" width="150">
          <template #default="{ row }">
            <el-tag size="small" :type="statusTag(row.activationStatus)">{{ statusLabel(row.activationStatus) }}</el-tag>
            <div class="muted mono" style="font-size: 12px">{{ row.assetNo || '无资产编号' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="网络 / 通道" min-width="150">
          <template #default="{ row }">
            <div>{{ row.online ? '在线' : '离线' }} <span class="muted mono">{{ row.ip }}</span></div>
            <div v-if="row.protocol === 'aicontrol'" class="warn" style="font-size: 12px">AIControl 运行时</div>
            <div v-else-if="row.companionOnline" class="good" style="font-size: 12px">Companion 在线</div>
            <div v-else :class="row.sdkOnline ? 'good' : 'warn'" style="font-size: 12px">
              SDK {{ row.sdkOnline ? '在线' : '未启动' }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="电量" width="110">
          <template #default="{ row }">
            <el-progress
              v-if="row.battery !== null && row.battery !== undefined"
              :percentage="row.battery" :stroke-width="8"
              :color="row.battery <= 25 ? '#a8423a' : row.battery <= 50 ? '#b8843f' : '#3e9c77'"
              :show-text="false"
            />
            <span style="font-size: 12px">{{ row.battery === null || row.battery === undefined ? '未知' : row.battery + '%' }}{{ row.charging ? ' · 充电' : '' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="语音 / 动作" width="150">
          <template #default="{ row }">
            <el-tag v-if="row.voicePaused !== null && row.voicePaused !== undefined" size="small" :type="row.voicePaused ? 'warning' : 'success'" effect="plain">{{ row.voicePaused ? '语音暂停' : '语音就绪' }}</el-tag>
            <el-tag v-if="row.motionAllowed !== null && row.motionAllowed !== undefined" size="small" :type="row.motionAllowed ? 'success' : 'warning'" effect="plain" style="margin-left: 4px">{{ row.motionAllowed ? '动作允许' : '动作禁用' }}</el-tag>
            <span v-if="(row.voicePaused === null || row.voicePaused === undefined) && (row.motionAllowed === null || row.motionAllowed === undefined)" class="muted" style="font-size: 12px">未探测</span>
          </template>
        </el-table-column>
        <el-table-column prop="firmware" label="固件" min-width="170" show-overflow-tooltip />
        <el-table-column label="机构" width="150"><template #default="{ row }">{{ row.orgName || '-' }}</template></el-table-column>
        <el-table-column label="设备组" min-width="140">
          <template #default="{ row }">
            <el-tag v-for="g in row.groups || []" :key="g.id" size="small" effect="plain" style="margin-right: 4px">{{ g.name }}</el-tag>
            <span v-if="!(row.groups || []).length" class="muted">未分组</span>
          </template>
        </el-table-column>
        <el-table-column label="角色 / 场景" min-width="170">
          <template #default="{ row }">
            <span v-if="row.persona">{{ row.persona.name }}<span class="muted"> / {{ row.scene?.name }}</span></span>
            <el-tag v-else size="small" type="warning">未绑定</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="最近心跳" width="120">
          <template #default="{ row }">{{ fmt(row.lastSeen) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="180" fixed="right">
          <template #default="{ row }">
            <div class="table-actions" @click.stop>
              <el-button size="small" @click="go(row)">详情</el-button>
              <el-button v-if="auth.can('devices:write')" size="small" :loading="syncing === row.id" @click="sync(row)">同步</el-button>
              <el-popconfirm v-if="auth.user.role === 'super_admin'" title="确认移除该设备？将同时删除其状态与绑定关系。" @confirm="remove(row)">
                <template #reference><el-button size="small" type="danger" plain>移除</el-button></template>
              </el-popconfirm>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="addVisible" title="登记设备" width="480px">
      <el-form label-position="top">
        <el-form-item label="SN（必填）"><el-input v-model="form.sn" placeholder="EAA008UBT..." /></el-form-item>
        <el-form-item label="MAC 地址"><el-input v-model="form.mac" placeholder="AA:BB:CC:DD:EE:FF" /></el-form-item>
        <el-form-item label="资产编号"><el-input v-model="form.assetNo" placeholder="可选" /></el-form-item>
        <el-form-item label="名称"><el-input v-model="form.name" placeholder="云班长01" /></el-form-item>
        <el-form-item label="IP 地址"><el-input v-model="form.ip" placeholder="192.168.1.100" /></el-form-item>
        <el-form-item label="SDK 端口"><el-input-number v-model="form.sdkPort" :min="1" :max="65535" /></el-form-item>
        <el-form-item label="分组"><el-input v-model="form.group" placeholder="大厅 / 家庭" /></el-form-item>
        <el-form-item label="所属机构">
          <el-select v-model="form.orgId" clearable style="width: 100%">
            <el-option v-for="o in orgs" :key="o.id" :label="o.name" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="form.notes" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :loading="adding" @click="add">确认登记</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const router = useRouter();
const devices = ref([]);
const orgs = ref([]);
const loading = ref(false);
const discovering = ref(false);
const adding = ref(false);
const addVisible = ref(false);
const syncing = ref(null);
const q = ref('');
const form = reactive({ sn: '', mac: '', assetNo: '', name: '', ip: '', sdkPort: 8800, group: '', notes: '', orgId: null });

const filtered = computed(() => {
  const key = q.value.trim().toLowerCase();
  if (!key) return devices.value;
  return devices.value.filter((d) => `${d.name} ${d.sn} ${d.mac || ''} ${d.ip} ${d.protocol} ${d.assetNo || ''}`.toLowerCase().includes(key));
});
const online = computed(() => devices.value.filter((d) => d.online).length);
const sdkOnline = computed(() => devices.value.filter((d) => d.sdkOnline).length);
const lowBattery = computed(() => devices.value.filter((d) => typeof d.battery === 'number' && d.battery <= 25 && !d.charging).length);
const activated = computed(() => devices.value.filter((d) => d.activationStatus === 'active').length);
const groups = computed(() => new Set(devices.value.flatMap((d) => (d.groups || []).map((g) => g.id))).size);

function statusLabel(s) { return s === 'inactive' ? '未激活' : s === 'lost' ? '已报失' : s === 'disabled' ? '已禁用' : '已激活'; }
function statusTag(s) { return s === 'active' ? 'success' : s === 'lost' ? 'danger' : s === 'disabled' ? 'info' : 'warning'; }

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function load() {
  loading.value = true;
  try {
    const [data, o] = await Promise.all([api('/api/devices'), api('/api/orgs')]);
    devices.value = data.devices || [];
    orgs.value = o.orgs || [];
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    loading.value = false;
  }
}

async function discover() {
  discovering.value = true;
  try {
    const data = await api('/api/devices/discover', { method: 'POST', body: {} });
    const rows = (data.robots || []).map((r) => `${r.sn || r.ip}: ${r.ip} SDK端口 ${r.port || '未知'}${r.serial ? ' 序列号 ' + r.serial : ''}`);
    ElMessageBox.alert(rows.join('<br />') || '未发现设备', 'mDNS 发现结果', { dangerouslyUseHTMLString: true });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    discovering.value = false;
  }
}

async function add() {
  if (!form.sn.trim()) { ElMessage.warning('SN 必填'); return; }
  adding.value = true;
  try {
    await api('/api/devices', { method: 'POST', body: { ...form } });
    ElMessage.success('设备已登记');
    addVisible.value = false;
    Object.assign(form, { sn: '', mac: '', assetNo: '', name: '', ip: '', sdkPort: 8800, group: '', notes: '', orgId: orgs.value[0]?.id || null });
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    adding.value = false;
  }
}

async function sync(row) {
  syncing.value = row.id;
  try {
    await api(`/api/devices/${row.id}/sync`, { method: 'POST', body: {} });
    ElMessage.success('已刷新设备状态');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    syncing.value = null;
  }
}

async function remove(row) {
  try {
    await api(`/api/devices/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已移除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function go(row) { router.push(`/devices/${row.id}`); }

onMounted(load);
</script>
