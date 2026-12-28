<template>
  <div>
    <div class="page-head">
      <div>
        <h2>系统设置</h2>
        <p>数据面地址、媒体地址、模型与语音供应商；密钥只写不读</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <el-button v-if="auth.can('settings:write')" type="primary" :loading="saving" @click="save">保存设置</el-button>
    </div>

    <el-alert
      v-if="hubError" type="warning" show-icon :closable="false" style="margin-bottom: 14px"
      title="数据面 Hub 未连接" :description="hubError"
    />

    <div class="card card-pad" style="margin-bottom: 14px; display: flex; align-items: center; gap: 14px">
      <div>
        <p class="section-title" style="margin: 0">机器人运行模式</p>
        <p class="muted" style="font-size: 12px; margin: 4px 0 0">
          当前：<b>{{ runtimeMode?.controlMode === 'companion' ? 'Companion' : 'AIControl' }}</b>
          <span v-if="runtimeMode?.companion?.ok"> · Companion 在线 {{ runtimeMode.companion.data?.versionName || '' }}</span>
          <span v-else> · Companion 未连接</span>
        </p>
      </div>
      <div class="spacer"></div>
      <el-button v-if="runtimeMode?.controlMode !== 'companion'" type="danger" plain :loading="switching" @click="switchCompanion">禁用 AIControl，切换 Companion</el-button>
      <el-tag v-else type="success" effect="plain">已使用 Companion</el-tag>
    </div>

    <div class="card card-pad" id="motion-charging-card" style="margin-bottom: 14px">
      <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
        <div>
          <p class="section-title" style="margin: 0">允许充电时执行动作</p>
          <p class="card-desc" style="margin: 4px 0 0">大厅常插电接待可开启；表演/展示请关闭并拔电。默认关闭以保持现有安全限制。</p>
        </div>
        <div class="spacer"></div>
        <el-switch
          v-model="motion.allowChargingMotion"
          :disabled="!auth.can('settings:write')"
          active-text="允许"
          inactive-text="禁止"
        />
        <el-tag :type="motion.allowChargingMotion ? 'warning' : 'info'" effect="plain">
          {{ motion.allowChargingMotion ? '当前全局：允许' : '当前全局：禁止（默认）' }}
        </el-tag>
        <el-button v-if="auth.can('settings:write')" size="small" type="primary" :loading="motionSaving" @click="saveMotion">保存开关</el-button>
      </div>
      <p class="muted" style="font-size: 12px; margin: 8px 0 0">
        优先级：岗位任务级（config / params / guards）&gt; 设备级覆盖 &gt; 全局开关（默认 false）。保存后会尽力调用 Companion <code>/api/config/reload</code>，离线设备忽略并记录。
      </p>
      <div v-if="motion.devices && motion.devices.length" class="muted" style="font-size: 12px; margin-top: 6px">
        设备生效值：
        <span v-for="md in motion.devices" :key="md.id" style="margin-right: 12px">
          {{ md.name || md.sn }}：<b>{{ md.effective ? '允许' : '禁止' }}</b>
          <span v-if="md.deviceOverride !== null">（设备覆盖）</span>
          <span v-else-if="md.source === 'global'">（全局）</span>
          <span v-else>（默认）</span>
        </span>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card card-pad">
        <p class="section-title">数据面</p>
        <div class="kv">
          <span class="k">Hub 地址</span><span class="mono">{{ cfg.hubUrl }}</span>
          <span class="k">媒体地址</span><span><el-input v-model="mediaBase" :disabled="!auth.can('settings:write')" placeholder="http://192.168.1.102:8802" /></span>
          <span class="k">控制面端口</span><span class="mono">{{ cfg.port }}</span>
        </div>
        <p class="card-desc" style="margin-top: 10px">媒体地址必须能被机器人访问（同网段），用于播放合成语音。</p>
      </div>

      <div class="card card-pad">
        <p class="section-title">供应商状态</p>
        <div v-if="hub" style="display: flex; gap: 8px; flex-wrap: wrap">
          <el-tag :type="hub.providers?.llm.keySet ? 'success' : 'danger'" effect="plain">LLM {{ hub.providers?.llm.model }}</el-tag>
          <el-tag :type="hub.providers?.tts.keySet ? 'success' : 'danger'" effect="plain">TTS {{ hub.providers?.tts.model }}</el-tag>
          <el-tag :type="hub.providers?.asr.keySet ? 'success' : 'danger'" effect="plain">ASR {{ hub.providers?.asr.model }}</el-tag>
          <el-tag type="info" effect="plain">设备 {{ hub.devices ?? 0 }} 台 / 在线 {{ hub.online ?? 0 }}</el-tag>
        </div>
        <p v-else class="card-desc">{{ hubError || '未连接' }}</p>
        <div style="display: flex; gap: 8px; margin-top: 14px">
          <el-button size="small" :loading="testing === 'llm'" @click="test('llm')">测试 LLM</el-button>
          <el-button size="small" :loading="testing === 'tts'" @click="test('tts')">测试 TTS</el-button>
        </div>
        <pre v-if="testResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 10px; border-radius: 8px; margin-top: 12px; font-size: 11.5px">{{ JSON.stringify(testResult, null, 2) }}</pre>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">机器人登记（数据面）</p>
      <el-table :data="robots" size="small" empty-text="未登记机器人">
        <el-table-column label="SN"><template #default="{ row }"><el-input v-model="row.sn" :disabled="!auth.can('settings:write')" /></template></el-table-column>
        <el-table-column label="名称"><template #default="{ row }"><el-input v-model="row.name" :disabled="!auth.can('settings:write')" /></template></el-table-column>
        <el-table-column label="IP"><template #default="{ row }"><el-input v-model="row.ip" :disabled="!auth.can('settings:write')" /></template></el-table-column>
        <el-table-column label="SDK 端口" width="130"><template #default="{ row }"><el-input-number v-model="row.sdkPort" :min="1" :max="65535" :disabled="!auth.can('settings:write')" size="small" /></template></el-table-column>
        <el-table-column v-if="auth.can('settings:write')" width="80">
          <template #default="{ $index }"><el-button size="small" type="danger" plain @click="robots.splice($index, 1)">删除</el-button></template>
        </el-table-column>
      </el-table>
      <el-button v-if="auth.can('settings:write')" size="small" style="margin-top: 10px" @click="robots.push({ sn: '', name: '', ip: '', sdkPort: 8800 })">添加机器人</el-button>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">大模型（LLM）</p>
      <div class="grid grid-2">
        <el-form label-position="top">
          <el-form-item label="Base URL"><el-input v-model="providers.llm.baseUrl" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="模型"><el-input v-model="providers.llm.model" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="API Key（留空保持不变）">
            <el-input v-model="providers.llm.apiKey" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="providers.llm.keySet ? '已配置 · 留空不修改' : '未配置'" />
          </el-form-item>
        </el-form>
        <el-form label-position="top">
          <el-form-item label="Temperature"><el-input-number v-model="providers.llm.temperature" :min="0" :max="2" :step="0.1" /></el-form-item>
          <el-form-item label="Max Tokens"><el-input-number v-model="providers.llm.maxTokens" :min="64" :max="8192" :step="64" /></el-form-item>
          <el-form-item label="超时（ms）"><el-input-number v-model="providers.llm.timeoutMs" :min="5000" :max="120000" :step="1000" /></el-form-item>
        </el-form>
      </div>
      <div class="section-title" style="margin-top: 16px">备用模型（主失败自动切换）</div>
      <el-table :data="providers.llm.backups" size="small" empty-text="未配置备用模型">
        <el-table-column label="名称" width="120"><template #default="{ row }"><el-input v-model="row.name" size="small" /></template></el-table-column>
        <el-table-column label="Base URL"><template #default="{ row }"><el-input v-model="row.baseUrl" size="small" /></template></el-table-column>
        <el-table-column label="模型" width="150"><template #default="{ row }"><el-input v-model="row.model" size="small" /></template></el-table-column>
        <el-table-column label="API Key" width="170">
          <template #default="{ row }"><el-input v-model="row.apiKey" type="password" show-password size="small" :placeholder="row.keySet ? '已配置' : '未配置'" /></template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row, $index }">
            <el-button size="small" :loading="testing === 'llm:' + ($index + 1)" @click="test('llm', $index + 1)">测试</el-button>
            <el-button size="small" type="danger" plain @click="providers.llm.backups.splice($index, 1)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-button size="small" style="margin-top: 8px" @click="addBackup('llm')">添加备用模型</el-button>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">语音合成（TTS）</p>
      <div class="grid grid-2">
        <el-form label-position="top">
          <el-form-item label="WebSocket URL"><el-input v-model="providers.tts.url" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="模型"><el-input v-model="providers.tts.model" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="默认音色"><el-input v-model="providers.tts.voice" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="API Key（留空保持不变）">
            <el-input v-model="providers.tts.apiKey" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="providers.tts.keySet ? '已配置 · 留空不修改' : '未配置'" />
          </el-form-item>
        </el-form>
        <el-form label-position="top">
          <el-form-item label="采样率"><el-input-number v-model="providers.tts.sampleRate" :min="8000" :max="48000" :step="1000" /></el-form-item>
          <el-form-item label="默认音量（0-100）"><el-input-number v-model="providers.tts.volume" :min="0" :max="100" /></el-form-item>
          <el-form-item label="默认语速"><el-input-number v-model="providers.tts.rate" :min="0.5" :max="2" :step="0.05" /></el-form-item>
          <el-form-item label="语气指令"><el-input v-model="providers.tts.instruction" placeholder="语气亲切、温暖，像面对面聊天" /></el-form-item>
        </el-form>
      </div>
      <div class="section-title" style="margin-top: 16px">备用语音（主失败自动切换）</div>
      <el-table :data="providers.tts.backups" size="small" empty-text="未配置备用语音">
        <el-table-column label="名称" width="120"><template #default="{ row }"><el-input v-model="row.name" size="small" /></template></el-table-column>
        <el-table-column label="WebSocket URL"><template #default="{ row }"><el-input v-model="row.url" size="small" /></template></el-table-column>
        <el-table-column label="模型" width="150"><template #default="{ row }"><el-input v-model="row.model" size="small" /></template></el-table-column>
        <el-table-column label="音色" width="150"><template #default="{ row }"><el-input v-model="row.voice" size="small" /></template></el-table-column>
        <el-table-column label="API Key" width="160">
          <template #default="{ row }"><el-input v-model="row.apiKey" type="password" show-password size="small" :placeholder="row.keySet ? '已配置' : '未配置'" /></template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row, $index }">
            <el-button size="small" :loading="testing === 'tts:' + ($index + 1)" @click="test('tts', $index + 1)">测试</el-button>
            <el-button size="small" type="danger" plain @click="providers.tts.backups.splice($index, 1)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-button size="small" style="margin-top: 8px" @click="addBackup('tts')">添加备用语音</el-button>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">向量检索（Embedding）</p>
      <div class="grid grid-2">
        <el-form label-position="top">
          <el-form-item label="启用向量检索"><el-switch v-model="providers.embedding.enabled" /></el-form-item>
          <el-form-item label="Base URL"><el-input v-model="providers.embedding.baseUrl" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="模型"><el-input v-model="providers.embedding.model" :disabled="!auth.can('settings:write')" /></el-form-item>
        </el-form>
        <el-form label-position="top">
          <el-form-item label="API Key（留空保持不变）">
            <el-input v-model="providers.embedding.apiKey" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="providers.embedding.keySet ? '已配置 · 留空不修改' : '未配置'" />
          </el-form-item>
          <el-form-item label="超时（ms）"><el-input-number v-model="providers.embedding.timeoutMs" :min="3000" :max="60000" :step="1000" /></el-form-item>
          <el-form-item label="连通性">
            <el-button size="small" :loading="testing === 'embedding:0'" @click="test('embedding', 0)">测试 Embedding</el-button>
          </el-form-item>
        </el-form>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">检索与技能安全</p>
      <div class="grid grid-2">
        <el-form label-position="top">
          <el-form-item label="向量最低相似度"><el-input-number v-model="routing.vectorMinScore" :min="0" :max="0.9" :step="0.05" /></el-form-item>
          <el-form-item label="向量权重"><el-input-number v-model="routing.vectorWeight" :min="0" :max="1" :step="0.05" /></el-form-item>
          <el-form-item label="字面权重"><el-input-number v-model="routing.lexicalWeight" :min="0" :max="1" :step="0.05" /></el-form-item>
        </el-form>
        <el-form label-position="top">
          <el-form-item label="HTTP 技能允许主机（逗号分隔）">
            <el-input v-model="allowHostsText" placeholder="127.0.0.1,localhost" />
          </el-form-item>
          <el-form-item label="说明">
            <div class="card-desc">未在允许列表中的 HTTP 技能会拒绝执行，避免任意出站。生产环境只加入可信业务域名。</div>
          </el-form-item>
        </el-form>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">告警外发安全</p>
      <el-form label-position="top">
        <el-form-item label="允许的告警主机（逗号分隔）">
          <el-input v-model="alertsAllowHostsText" placeholder="127.0.0.1,localhost,qyapi.weixin.qq.com" />
        </el-form-item>
        <p class="card-desc">告警通道 URL 的主机必须在此列表；生产环境加入企微等可信域名。</p>
      </el-form>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <p class="section-title">语音识别（ASR · 留档）</p>
      <div class="grid grid-2">
        <el-form label-position="top">
          <el-form-item label="URL"><el-input v-model="providers.asr.url" :disabled="!auth.can('settings:write')" /></el-form-item>
          <el-form-item label="模型"><el-input v-model="providers.asr.model" :disabled="!auth.can('settings:write')" /></el-form-item>
        </el-form>
        <el-form label-position="top">
          <el-form-item label="API Key（留空保持不变）">
            <el-input v-model="providers.asr.apiKey" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="providers.asr.keySet ? '已配置 · 留空不修改' : '未配置'" />
          </el-form-item>
          <el-form-item label="说明">
            <div class="card-desc">M1 设备语音识别走机器人内置 ASR；此配置预留给后续文件识别与备用链路。</div>
          </el-form-item>
        </el-form>
      </div>
    </div>
      <div v-if="auth.can('devices:read') && runtimeMode?.controlMode !== 'companion'" class="card card-pad" style="margin-top: 14px">
      <p class="section-title">AIControl 运行时（内置 8801）</p>
      <Aicontrol mode="config" />
    </div>
</div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';
import Aicontrol from './Aicontrol.vue';

const auth = useAuth();
const cfg = reactive({ hubUrl: '', port: '', mediaBase: '' });
const hub = ref(null);
const hubError = ref('');
const runtimeMode = ref(null);
const switching = ref(false);
const robots = ref([]);
const mediaBase = ref('');
const saving = ref(false);
const motionSaving = ref(false);
const motionInitial = ref(false);
const motion = reactive({ allowChargingMotion: false, devices: [] });
const testing = ref('');
const testResult = ref(null);
const providers = reactive({
  llm: { baseUrl: '', model: '', apiKey: '', keySet: false, temperature: 0.7, maxTokens: 512, timeoutMs: 60000, backups: [] },
  tts: { url: '', model: '', apiKey: '', keySet: false, voice: '', sampleRate: 24000, volume: 60, rate: 1, instruction: '', backups: [] },
  asr: { url: '', model: '', apiKey: '', keySet: false },
  embedding: { enabled: true, baseUrl: '', model: 'text-embedding-v4', apiKey: '', keySet: false, timeoutMs: 20000 },
});
const routing = reactive({ vectorMinScore: 0.35, vectorWeight: 0.6, lexicalWeight: 0.4 });
const allowHostsText = ref('127.0.0.1,localhost');
const alertsAllowHostsText = ref('127.0.0.1,localhost');

async function load() {
  try {
    const [data, mode] = await Promise.all([api('/api/settings'), api('/api/runtime/mode')]);
    runtimeMode.value = mode;
    Object.assign(cfg, data.config || {});
    mediaBase.value = cfg.mediaBase || '';
    robots.value = (cfg.robots || []).map((r) => ({ ...r }));
    const motionData = data.motion || {};
    motion.allowChargingMotion = !!(motionData.allowChargingMotion !== undefined ? motionData.allowChargingMotion : data.allowChargingMotion);
    motion.devices = Array.isArray(motionData.devices) ? motionData.devices : [];
    motionInitial.value = motion.allowChargingMotion;
    hubError.value = data.hub?.error || '';
    const h = data.hub?.providers ? data.hub : null;
    hub.value = h;
    if (h && h.providers) {
      for (const kind of ['llm', 'tts', 'asr', 'embedding']) {
        Object.assign(providers[kind], h.providers[kind] || {});
        providers[kind].apiKey = '';
        if (kind === 'llm' || kind === 'tts') providers[kind].backups = (h.providers[kind].backups || []).map((b) => ({ ...b, apiKey: '' }));
      }
      if (h.routing) Object.assign(routing, h.routing);
      allowHostsText.value = ((h.skills && h.skills.allowHosts) || []).join(',');
    }
    alertsAllowHostsText.value = ((data.alerts && data.alerts.allowHosts) || []).join(',');
  } catch (e) {
    hubError.value = e.message;
  }
}

async function switchCompanion() {
  try {
    await ElMessageBox.confirm('将禁用机器人上的 AIControl、启动 Companion，并隐藏 AIControl 设备。确认切换？', '切换为 Companion', { type: 'warning' });
  } catch { return; }
  switching.value = true;
  try {
    const r = await api('/api/runtime/switch-companion', { method: 'POST', body: {} });
    ElMessage.success(r.restartRequired ? '已切换到 Companion，请重启统一后端' : '已切换到 Companion');
    await load();
  } catch (e) {
    ElMessage.error(e.message || '切换失败');
  } finally { switching.value = false; }
}

async function save() {
  saving.value = true;
  try {
    const body = { mediaBase: mediaBase.value, robots: robots.value, providers: {}, routing: { ...routing }, skills: { allowHosts: allowHostsText.value.split(',').map((x) => x.trim()).filter(Boolean) }, alerts: { allowHosts: alertsAllowHostsText.value.split(',').map((x) => x.trim()).filter(Boolean) } };
    if (motion.allowChargingMotion !== motionInitial.value) {
      body.motion = { allowChargingMotion: motion.allowChargingMotion };
    }
    for (const kind of ['llm', 'tts', 'asr', 'embedding']) {
      body.providers[kind] = { ...providers[kind] };
      delete body.providers[kind].keySet;
      if (Array.isArray(body.providers[kind].backups)) {
        body.providers[kind].backups = body.providers[kind].backups.map((b) => {
          const copy = { ...b };
          delete copy.keySet;
          return copy;
        });
      }
    }
    await api('/api/settings', { method: 'POST', body });
    ElMessage.success('已保存');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function saveMotion() {
  motionSaving.value = true;
  try {
    const r = await api('/api/settings', {
      method: 'PUT',
      body: { motion: { allowChargingMotion: !!motion.allowChargingMotion } },
    });
    const reloads = Array.isArray(r.reloads) ? r.reloads : [];
    const offline = reloads.filter((x) => !x.ok && !x.skipped).length;
    ElMessage.success(offline ? `已保存；${offline} 台设备 Companion 离线，已忽略重载` : '已保存并通知设备重载配置');
    await load();
  } catch (e) {
    ElMessage.error(e.message || '保存失败');
  } finally {
    motionSaving.value = false;
  }
}

function addBackup(kind) {
  const list = providers[kind].backups;
  if (kind === 'llm') {
    list.push({ name: `backup-${list.length + 1}`, baseUrl: '', model: '', apiKey: '', timeoutMs: 30000, enabled: true });
  } else {
    list.push({ name: `backup-${list.length + 1}`, url: '', model: '', voice: '', apiKey: '', sampleRate: 24000, volume: 60, rate: 1, timeoutMs: 30000, enabled: true });
  }
}

async function test(kind, index = 0) {
  testing.value = `${kind}:${index}`;
  testResult.value = null;
  try {
    testResult.value = await api('/api/settings/test', { method: 'POST', body: { kind, index } });
    if (testResult.value.ok) ElMessage.success('连通性正常');
    else ElMessage.warning('测试未通过，请看结果详情');
  } catch (e) {
    testResult.value = { ok: false, error: e.message };
    ElMessage.error(e.message);
  } finally {
    testing.value = '';
  }
}

onMounted(load);
</script>
