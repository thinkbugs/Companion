<template>
  <div>
    <div class="page-head">
      <div><h2>班次</h2><p>P0 只做排班配置与手动触发，不自动执行。</p></div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('shifts:write')" type="primary" @click="openCreate">新建班次</el-button>
    </div>
    <div class="card card-pad">
      <el-table :data="rows" size="small">
        <el-table-column prop="name" label="名称" />
        <el-table-column label="岗位" width="140"><template #default="{ row }">{{ jobLabel(row.job_id) }}</template></el-table-column>
        <el-table-column label="设备" width="150"><template #default="{ row }">{{ deviceLabel(row.device_id) }}</template></el-table-column>
        <el-table-column prop="cron" label="Cron" width="140" />
        <el-table-column prop="timezone" label="时区" width="130" />
        <el-table-column label="启用" width="90"><template #default="{ row }"><el-switch :model-value="!!row.enabled" @change="toggle(row, $event)" /></template></el-table-column>
        <el-table-column label="操作" width="90"><template #default="{ row }"><el-button size="small" type="danger" plain @click="remove(row)">删除</el-button></template></el-table-column>
      </el-table>
    </div>
    <el-dialog v-model="visible" title="新建班次" width="520px">
      <el-form label-position="top">
        <el-form-item label="名称"><el-input v-model="form.name" /></el-form-item>
        <div class="grid grid-2">
          <el-form-item label="岗位"><el-select v-model="form.jobId" style="width:100%"><el-option v-for="j in jobs" :key="j.id" :label="j.name" :value="j.id" /></el-select></el-form-item>
          <el-form-item label="设备"><el-select v-model="form.deviceId" style="width:100%"><el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" /></el-select></el-form-item>
        </div>
        <div class="grid grid-2">
          <el-form-item label="Cron"><el-input v-model="form.cron" placeholder="0 9 * * 1-5" /></el-form-item>
          <el-form-item label="时区"><el-input v-model="form.timezone" /></el-form-item>
        </div>
        <el-form-item label="启用"><el-switch v-model="form.enabled" /></el-form-item>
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
const rows = ref([]); const jobs = ref([]); const devices = ref([]);
const visible = ref(false);
const form = reactive({ name: '', jobId: null, deviceId: null, cron: '', timezone: 'Asia/Shanghai', enabled: false });
function jobLabel(id) { return jobs.value.find((j) => j.id === id)?.name || '#' + id; }
function deviceLabel(id) { return devices.value.find((d) => d.id === id)?.name || '#' + id; }
async function load() {
  try { const [s, j, d] = await Promise.all([api('/api/job-shifts'), api('/api/jobs'), api('/api/devices')]); rows.value = s.shifts || []; jobs.value = j.jobs || []; devices.value = d.devices || []; } catch (e) { ElMessage.error(e.message); }
}
function openCreate() { Object.assign(form, { name: '', jobId: jobs.value[0]?.id || null, deviceId: devices.value[0]?.id || null, cron: '', timezone: 'Asia/Shanghai', enabled: false }); visible.value = true; }
async function save() {
  if (!form.name.trim() || !form.jobId || !form.deviceId) { ElMessage.warning('名称/岗位/设备必填'); return; }
  try { await api('/api/job-shifts', { method: 'POST', body: form }); ElMessage.success('已保存'); visible.value = false; await load(); } catch (e) { ElMessage.error(e.message); }
}
async function toggle(row, enabled) { try { await api('/api/job-shifts/' + row.id, { method: 'PATCH', body: { enabled } }); await load(); } catch (e) { ElMessage.error(e.message); } }
async function remove(row) { try { await api('/api/job-shifts/' + row.id, { method: 'DELETE' }); await load(); } catch (e) { ElMessage.error(e.message); } }
onMounted(load);
</script>
