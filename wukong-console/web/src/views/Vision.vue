<template>
  <div>
    <div class="page-head">
      <div><h2>视觉服务</h2><p>边缘 YOLOv8n 服务；后台只通过 endpoint 调用，不可用时返回失败，不伪造检测。</p></div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad">
        <p class="card-title">服务配置</p>
        <el-alert v-if="errorMsg" type="error" :title="errorMsg" :closable="false" show-icon style="margin-bottom: 12px" />
        <el-form label-position="top">
          <el-form-item label="Endpoint"><el-input v-model="endpoint" placeholder="http://192.168.1.102:8099" /></el-form-item>
          <el-form-item label="置信度阈值（conf）">
            <el-input-number v-model="conf" :min="0.05" :max="0.95" :step="0.05" :precision="2" />
          </el-form-item>
          <el-form-item label="默认检测类别（labels，逗号分隔，留空=不过滤）">
            <el-input v-model="labelsText" placeholder="person,cup（留空=全部类别）" clearable />
            <div class="muted" style="font-size: 12px; margin-top: 4px">保存后作为 job-vision see/find/detect 的默认标签过滤；显式 labels 仍可覆盖。</div>
          </el-form-item>
          <el-form-item label="水平视场角 HFOV（度）">
            <el-input-number v-model="hfovDeg" :min="1" :max="180" :step="1" :precision="1" />
          </el-form-item>
          <el-form-item label="相机分辨率（宽 × 高）">
            <div style="display: flex; gap: 8px">
              <el-input-number v-model="cameraWidth" :min="160" :max="8192" :step="16" />
              <el-input-number v-model="cameraHeight" :min="120" :max="8192" :step="16" />
            </div>
          </el-form-item>
          <el-form-item label="焦距 focalLengthPx（0=使用 HFOV 线性映射）">
            <el-input-number v-model="focalLengthPx" :min="0" :max="20000" :step="10" :precision="2" />
          </el-form-item>
          <el-button type="primary" :loading="saving" @click="save">保存设置</el-button>
        </el-form>
        <div style="margin-top: 14px; border-top: 1px solid var(--line); padding-top: 12px">
          <p class="card-title" style="font-size: 13px">当前生效设置</p>
          <div class="muted" style="font-size: 12px; line-height: 1.9">
            <div>Endpoint：<span class="mono">{{ settings?.endpoint || '未配置' }}</span></div>
            <div>conf：{{ settings?.conf ?? 0.35 }}</div>
            <div>labels：
              <template v-if="settings?.labels?.length">
                <el-tag v-for="l in settings.labels" :key="l" size="small" effect="plain" style="margin-right: 4px">{{ l }}</el-tag>
              </template>
              <span v-else>全部类别（不过滤）</span>
            </div>
            <div>服务状态：{{ health?.ok ? '在线' : '不可用' }} · 类别数 {{ health?.classes?.length ?? 0 }} · {{ health?.model || '-' }} / {{ health?.device || '-' }}</div>
            <div v-if="health?.classes?.length">模型类别：{{ health.classes.slice(0, 12).join('、') }}{{ health.classes.length > 12 ? ` 等 ${health.classes.length} 个` : '' }}</div>
            <div>HFOV：{{ settings?.hfovDeg ?? 60 }}° · 分辨率 {{ settings?.cameraWidth ?? 640 }}×{{ settings?.cameraHeight ?? 480 }} · 焦距 {{ settings?.focalLengthPx ?? 0 }}px（0=HFOV 线性）</div>
            <div>当前激活模型：<span class="mono">{{ settings?.activeModelName || models.find((m) => m.status === 'active')?.name || '默认 YOLOv8n' }}</span></div>
            <div v-if="health?.modelError" class="danger">模型错误：{{ health.modelError }}</div>
          </div>
        </div>
        <el-alert :type="health?.ok ? 'success' : 'warning'" :closable="false" show-icon style="margin-top: 14px"
          :title="health?.ok ? '视觉服务在线' : '视觉服务不可用'"
          :description="health?.ok ? `${health.model || ''} · ${health.device || ''}` : (health?.error || '未配置或不可达')" />
      </div>
      <div class="card card-pad">
        <p class="card-title">模型注册表</p>
        <el-table :data="models" size="small">
          <el-table-column prop="name" label="名称" />
          <el-table-column prop="version" label="版本" width="70" />
          <el-table-column prop="status" label="状态" width="86" />
          <el-table-column label="类别数" width="76">
            <template #default="{ row }">{{ row.classesCount ?? row.classes?.length ?? 0 }}</template>
          </el-table-column>
          <el-table-column label="模型路径" min-width="170">
            <template #default="{ row }"><span class="mono" style="font-size: 11px">{{ row.model_path || '-' }}</span></template>
          </el-table-column>
          <el-table-column label="操作" width="86">
            <template #default="{ row }">
              <el-button size="small" type="primary" :loading="activatingId === row.id" :disabled="row.status === 'active'" @click="activate(row)">激活</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="muted" style="font-size: 12px; margin-top: 6px">激活会调用视觉服务热切换模型并回读状态；失败自动保留旧模型。</div>
        <p class="card-title" style="margin-top: 16px">调试检测</p>
        <input type="file" accept="image/*" @change="pick" />
        <div style="margin-top: 10px; display: flex; gap: 8px">
          <el-select v-model="label" clearable filterable placeholder="仅检测类别" style="width: 180px">
            <el-option v-for="l in labelOptions" :key="l" :label="l" :value="l" />
          </el-select>
          <el-button type="primary" :disabled="!imageBase64" @click="detect">检测</el-button>
        </div>
        <pre v-if="result" class="mono" style="font-size: 11px; max-height: 240px; overflow: auto; margin-top: 10px">{{ result }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';

const endpoint = ref('');
const conf = ref(0.35);
const labelsText = ref('');
const hfovDeg = ref(60);
const cameraWidth = ref(640);
const cameraHeight = ref(480);
const focalLengthPx = ref(0);
const activatingId = ref(null);
const settings = ref(null);
const health = ref(null);
const models = ref([]);
const imageBase64 = ref('');
const label = ref('');
const result = ref('');
const saving = ref(false);
const errorMsg = ref('');

const labelOptions = computed(() => {
  const arr = [];
  const add = (x) => {
    const s = String(x || '').trim();
    if (s && !arr.includes(s)) arr.push(s);
  };
  (settings.value?.labels || []).forEach(add);
  (health.value?.classes || []).forEach(add);
  ['person', 'bottle', 'cup', 'chair', 'cell phone'].forEach(add);
  return arr;
});

function parseLabels(text) {
  return [...new Set(String(text || '').split(/[,，\n]/).map((s) => s.trim()).filter(Boolean))];
}

async function load() {
  errorMsg.value = '';
  try {
    const [s, m] = await Promise.all([api('/api/vision/settings'), api('/api/vision/models')]);
    settings.value = s.settings || {};
    endpoint.value = settings.value.endpoint || '';
    conf.value = Number.isFinite(Number(settings.value.conf)) ? Number(settings.value.conf) : 0.35;
    labelsText.value = Array.isArray(settings.value.labels) ? settings.value.labels.join(', ') : '';
    hfovDeg.value = Number.isFinite(Number(settings.value.hfovDeg)) ? Number(settings.value.hfovDeg) : 60;
    cameraWidth.value = Number.isFinite(Number(settings.value.cameraWidth)) ? Number(settings.value.cameraWidth) : 640;
    cameraHeight.value = Number.isFinite(Number(settings.value.cameraHeight)) ? Number(settings.value.cameraHeight) : 480;
    focalLengthPx.value = Number.isFinite(Number(settings.value.focalLengthPx)) ? Number(settings.value.focalLengthPx) : 0;
    health.value = s.health || null;
    models.value = m.models || [];
    settings.value = Object.assign({}, settings.value, { activeModelName: m.activeModel?.name || settings.value.activeModelName || '' });
  } catch (e) {
    errorMsg.value = e.message || '加载视觉配置失败';
    ElMessage.error(errorMsg.value);
  }
}

async function save() {
  saving.value = true;
  errorMsg.value = '';
  try {
    const labels = parseLabels(labelsText.value);
    await api('/api/vision/settings', {
      method: 'POST',
      body: {
        endpoint: endpoint.value, conf: Number(conf.value), labels,
        hfovDeg: Number(hfovDeg.value), cameraWidth: Number(cameraWidth.value),
        cameraHeight: Number(cameraHeight.value), focalLengthPx: Number(focalLengthPx.value),
      },
    });
    await load();
    ElMessage.success('已保存并回读刷新');
  } catch (e) {
    errorMsg.value = e.message || '保存视觉配置失败';
    ElMessage.error(errorMsg.value);
  } finally {
    saving.value = false;
  }
}

async function activate(row) {
  activatingId.value = row.id;
  errorMsg.value = '';
  try {
    await api(`/api/vision/models/${row.id}/activate`, { method: 'POST' });
    await load();
    ElMessage.success(`已激活模型：${row.name}`);
  } catch (e) {
    errorMsg.value = e.message || '模型切换失败（已保留旧模型）';
    ElMessage.error(errorMsg.value);
    await load();
  } finally {
    activatingId.value = null;
  }
}

function pick(ev) {
  const f = ev.target.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => { imageBase64.value = String(reader.result || ''); };
  reader.readAsDataURL(f);
}

async function detect() {
  try {
    const r = await api('/api/vision/detect', { method: 'POST', body: { imageBase64: imageBase64.value.replace(/^data:[^,]+,/, ''), labels: label.value ? [label.value] : undefined, conf: conf.value } });
    result.value = JSON.stringify(r, null, 2);
  } catch (e) {
    result.value = e.message;
    ElMessage.error('视觉不可用：' + e.message);
  }
}

onMounted(load);
</script>
