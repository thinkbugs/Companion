<template>
  <div>
    <div class="page-head">
      <div><h2>区域与点位</h2><p>P0 只支持站内/固定标记点，不做坐标导航；区域用于移动守卫与审批边界。</p></div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('jobs:write')" type="primary" @click="openCreate">新建区域</el-button>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad">
        <p class="card-title">区域</p>
        <el-table :data="zones" size="small" @row-click="selectZone">
          <el-table-column prop="name" label="名称" />
          <el-table-column prop="kind" label="类型" width="110" />
          <el-table-column label="设备" width="120"><template #default="{ row }">{{ row.device_id || '-' }}</template></el-table-column>
          <el-table-column label="操作" width="90"><template #default="{ row }"><el-button size="small" type="danger" plain @click.stop="removeZone(row)">删除</el-button></template></el-table-column>
        </el-table>
      </div>
      <div class="card card-pad">
        <p class="card-title">点位 <span class="muted" style="font-size:12px">{{ currentZone?.name || '（先选区域）' }}</span></p>
        <div v-if="currentZone" style="display:flex;gap:8px;margin-bottom:10px">
          <el-input v-model="wpName" placeholder="点位名称，如 引导点" style="width:200px" />
          <el-input v-model="wpMarker" placeholder="标记点 tag" style="width:180px" />
          <el-button v-if="auth.can('jobs:write')" @click="addWaypoint">添加</el-button>
        </div>
        <el-table :data="waypoints" size="small">
          <el-table-column prop="name" label="名称" />
          <el-table-column prop="marker" label="标记" />
          <el-table-column prop="order_no" label="顺序" width="70" />
          <el-table-column label="操作" width="80"><template #default="{ row }"><el-button size="small" type="danger" plain @click="removeWaypoint(row)">删除</el-button></template></el-table-column>
        </el-table>
      </div>
    </div>
    <el-dialog v-model="visible" title="新建区域" width="480px">
      <el-form label-position="top">
        <el-form-item label="名称"><el-input v-model="form.name" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="类型"><el-select v-model="form.kind" style="width:100%"><el-option label="站内" value="station" /><el-option label="路线" value="route" /><el-option label="禁行" value="forbidden" /></el-select></el-form-item>
          <el-form-item label="设备"><el-select v-model="form.deviceId" clearable style="width:100%"><el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" /></el-select></el-form-item>
        </div>
      </el-form>
      <template #footer><el-button @click="visible=false">取消</el-button><el-button type="primary" @click="save">保存</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const zones = ref([]); const waypoints = ref([]); const devices = ref([]);
const currentZone = ref(null); const wpName = ref(''); const wpMarker = ref('');
const visible = ref(false);
const form = reactive({ name: '', kind: 'station', deviceId: null });
async function load() {
  try { const [z, d] = await Promise.all([api('/api/job-zones'), api('/api/devices')]); zones.value = z.zones || []; devices.value = d.devices || []; if (currentZone.value) selectZone(currentZone.value); } catch (e) { ElMessage.error(e.message); }
}
async function selectZone(row) {
  currentZone.value = row;
  try { const r = await api('/api/job-waypoints?zoneId=' + row.id); waypoints.value = r.waypoints || []; } catch (e) { ElMessage.error(e.message); }
}
function openCreate() { Object.assign(form, { name: '', kind: 'station', deviceId: devices.value[0]?.id || null }); visible.value = true; }
async function save() {
  if (!form.name.trim()) return ElMessage.warning('名称必填');
  try { await api('/api/job-zones', { method: 'POST', body: form }); visible.value = false; await load(); } catch (e) { ElMessage.error(e.message); }
}
async function removeZone(row) { try { await api('/api/job-zones/' + row.id, { method: 'DELETE' }); await load(); } catch (e) { ElMessage.error(e.message); } }
async function addWaypoint() {
  if (!wpName.value.trim()) return ElMessage.warning('点位名称必填');
  try { await api('/api/job-waypoints', { method: 'POST', body: { zoneId: currentZone.value.id, name: wpName.value, marker: wpMarker.value } }); wpName.value = ''; wpMarker.value = ''; await selectZone(currentZone.value); } catch (e) { ElMessage.error(e.message); }
}
async function removeWaypoint(row) { try { await api('/api/job-waypoints/' + row.id, { method: 'DELETE' }); await selectZone(currentZone.value); } catch (e) { ElMessage.error(e.message); } }
onMounted(load);
</script>
