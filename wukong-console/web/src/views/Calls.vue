<template>
  <div>
    <div class="page-head">
      <div>
        <h2>通信与告警</h2>
        <p>4G/VoIP 规则与记录、静默联动、告警外发；真实拨号依赖电话网关</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="loadAll">刷新</el-button>
    </div>

    <el-tabs v-model="tab">
      <el-tab-pane label="通话规则" name="rules">
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">设备与号码规则</p>
            <el-form label-position="top">
              <el-form-item label="设备">
                <el-select v-model="ruleDeviceId" style="width: 100%" @change="loadRules">
                  <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
                </el-select>
              </el-form-item>
              <el-form-item label="紧急联系人">
                <div style="width: 100%">
                  <div v-for="(c, idx) in rule.emergencyContacts" :key="idx" style="display: flex; gap: 8px; margin-bottom: 8px">
                    <el-input v-model="c.name" placeholder="称呼" style="width: 35%" />
                    <el-input v-model="c.number" placeholder="号码" />
                    <el-button @click="rule.emergencyContacts.splice(idx, 1)">删除</el-button>
                  </div>
                  <el-button size="small" @click="rule.emergencyContacts.push({ name: '', number: '' })">添加联系人</el-button>
                </div>
              </el-form-item>
              <el-form-item label="白名单（逗号分隔；非空时只允许这些号码）">
                <el-input v-model="whitelistText" placeholder="13800000000,13900000000" />
              </el-form-item>
              <el-form-item label="黑名单（逗号分隔，优先拒绝）">
                <el-input v-model="blacklistText" />
              </el-form-item>
              <div class="grid grid-2">
                <el-form-item label="自动接听"><el-switch v-model="rule.autoAnswer" /></el-form-item>
                <el-form-item label="静默联动"><el-switch v-model="rule.silenceEnabled" /></el-form-item>
              </div>
              <el-form-item label="静默阈值（分钟）"><el-input-number v-model="rule.silenceMinutes" :min="0" :max="1440" /></el-form-item>
              <el-button type="primary" :disabled="!auth.can('calls:write')" :loading="savingRule" @click="saveRule">保存规则</el-button>
            </el-form>
          </div>

          <div class="card card-pad">
            <p class="section-title">静默检查</p>
            <p class="card-desc">用于验证联动：把“上次交互”模拟为 N 分钟前，立即触发一次检查。</p>
            <div style="display: flex; gap: 10px; align-items: center; margin-top: 12px">
              <el-input-number v-model="simulateMinutes" :min="0" :max="1440" />
              <span class="muted">分钟前</span>
              <el-button :loading="checking" @click="checkSilence">立即检查</el-button>
            </div>
            <pre v-if="silenceResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 10px; border-radius: 8px; margin-top: 12px; font-size: 11.5px">{{ JSON.stringify(silenceResult, null, 2) }}</pre>

            <template v-if="auth.can('settings:read')">
              <p class="section-title" style="margin-top: 20px">拨号网关</p>
              <p class="card-desc">Alpha Mini SDK 未暴露电话栈；配置网关后可派发拨号请求。VoIP 媒体服务未接入。</p>
              <el-form label-position="top" style="margin-top: 10px">
                <el-form-item label="模式">
                  <el-select v-model="telephony.mode" :disabled="!auth.can('settings:write')" style="width: 100%">
                    <el-option label="未接入" value="none" />
                    <el-option label="电话网关" value="gateway" />
                  </el-select>
                </el-form-item>
                <el-form-item label="网关 URL"><el-input v-model="telephony.gatewayUrl" :disabled="!auth.can('settings:write')" placeholder="https://gateway.example.com/dial" /></el-form-item>
                <el-form-item label="网关 Token（留空保持不变）">
                  <el-input v-model="telephony.token" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="telephony.tokenSet ? '已配置' : '未配置'" />
                </el-form-item>
                <el-button size="small" :disabled="!auth.can('settings:write')" @click="saveTelephony">保存网关</el-button>
              </el-form>
            </template>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="通话记录" name="records">
        <div class="grid grid-4" style="margin-bottom: 14px">
          <div class="card stat"><div class="stat-label">通话总数</div><div class="stat-value">{{ callStats.total }}</div><div class="stat-hint">已接通 {{ callStats.connected }}</div></div>
          <div class="card stat"><div class="stat-label">通话时长</div><div class="stat-value">{{ Math.round((callStats.durationSec || 0) / 60) }}<span style="font-size: 15px; opacity: .7"> 分</span></div><div class="stat-hint">累计秒 {{ callStats.durationSec || 0 }}</div></div>
          <div class="card stat"><div class="stat-label">平均 MOS</div><div class="stat-value">{{ callStats.avgMos ?? '-' }}</div><div class="stat-hint">来自网关/设备回调</div></div>
          <div class="card stat"><div class="stat-label">告警投递失败</div><div class="stat-value">{{ business.deliveriesFailed ?? 0 }}</div><div class="stat-hint">近 24 小时</div></div>
        </div>

        <div class="card card-pad" v-if="auth.can('calls:dial')">
          <p class="section-title">拨号测试</p>
          <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
            <el-select v-model="dial.deviceId" style="width: 180px">
              <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
            </el-select>
            <el-input v-model="dial.number" placeholder="号码" style="width: 180px" />
            <el-select v-model="dial.type" style="width: 120px">
              <el-option label="4G" value="4g" /><el-option label="VoIP" value="voip" />
            </el-select>
            <el-button type="primary" :loading="dialing" @click="doDial">拨号</el-button>
          </div>
          <pre v-if="dialResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 10px; border-radius: 8px; margin-top: 12px; font-size: 11.5px">{{ JSON.stringify(dialResult, null, 2) }}</pre>
        </div>

        <div class="card" style="margin-top: 14px">
          <el-table :data="calls" size="default" empty-text="暂无通话记录">
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.startedAt) }}</template></el-table-column>
            <el-table-column prop="deviceName" label="设备" width="150" />
            <el-table-column label="方向" width="90"><template #default="{ row }">{{ row.direction === 'inbound' ? '呼入' : '呼出' }}</template></el-table-column>
            <el-table-column label="类型" width="80"><template #default="{ row }">{{ row.type === 'voip' ? 'VoIP' : '4G' }}</template></el-table-column>
            <el-table-column label="对方" min-width="160">
              <template #default="{ row }">{{ row.peerName || '-' }} <span class="mono muted">{{ row.peerNumber }}</span></template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }"><el-tag size="small" :type="row.status === 'connected' ? 'success' : row.status === 'missed' ? 'warning' : 'info'">{{ callStatus(row.status) }}</el-tag></template>
            </el-table-column>
            <el-table-column label="时长" width="90"><template #default="{ row }">{{ row.durationSec }}s</template></el-table-column>
            <el-table-column label="质量" width="150">
              <template #default="{ row }">
                <span v-if="row.mos">MOS {{ row.mos }}</span>
                <span v-if="row.packetLoss !== null && row.packetLoss !== undefined" class="muted"> · 丢包 {{ row.packetLoss }}%</span>
                <span v-if="!row.mos" class="muted">-</span>
              </template>
            </el-table-column>
            <el-table-column prop="source" label="来源" width="100" />
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="告警通道" name="channels">
        <div class="toolbar">
          <p class="card-desc">支持企微机器人与通用 webhook；主机需在允许列表（系统设置）。</p>
          <div class="spacer"></div>
          <el-button v-if="auth.can('alerts:write')" type="primary" @click="openChannel()">新增通道</el-button>
        </div>
        <div class="card">
          <el-table :data="channels" size="default" empty-text="暂无告警通道">
            <el-table-column prop="name" label="名称" width="160" />
            <el-table-column label="类型" width="100"><template #default="{ row }">{{ row.type === 'wecom' ? '企微' : 'Webhook' }}</template></el-table-column>
            <el-table-column prop="url" label="URL" min-width="280" show-overflow-tooltip />
            <el-table-column label="密钥" width="90"><template #default="{ row }"><el-tag size="small" :type="row.secretSet ? 'success' : 'info'">{{ row.secretSet ? '已配置' : '无' }}</el-tag></template></el-table-column>
            <el-table-column label="启用" width="80"><template #default="{ row }"><el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '是' : '否' }}</el-tag></template></el-table-column>
            <el-table-column v-if="auth.can('alerts:write')" label="操作" width="230" fixed="right">
              <template #default="{ row }">
                <el-button size="small" :loading="testingChannel === row.id" @click="testChannel(row)">测试</el-button>
                <el-button size="small" @click="openChannel(row)">编辑</el-button>
                <el-popconfirm title="确认删除？" @confirm="removeChannel(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div class="card card-pad" style="margin-top: 14px">
          <p class="section-title">最近投递</p>
          <el-table :data="deliveries" size="small" empty-text="暂无投递记录">
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column prop="channelName" label="通道" width="150" />
            <el-table-column label="状态" width="100"><template #default="{ row }"><span :class="row.status === 'delivered' ? 'good' : 'danger'">{{ row.status }}</span></template></el-table-column>
            <el-table-column prop="httpStatus" label="HTTP" width="80" />
            <el-table-column prop="response" label="响应" min-width="280" show-overflow-tooltip />
          </el-table>
        </div>
      </el-tab-pane>
      <el-tab-pane label="多机协同" name="cluster">
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">发言租约（防抢话）</p>
            <p class="card-desc">同一分组同一时刻只允许一台设备持有发言权；租约过期自动释放。</p>
            <el-table :data="leases" size="small" empty-text="当前无活跃租约" style="margin-top: 10px">
              <el-table-column prop="group_name" label="分组" width="120" />
              <el-table-column prop="device_sn" label="持有设备" min-width="170" />
              <el-table-column label="到期" width="140"><template #default="{ row }">{{ fmt(row.expires_at) }}</template></el-table-column>
              <el-table-column label="Token" width="130"><template #default="{ row }"><span class="mono">{{ String(row.token).slice(0, 12) }}…</span></template></el-table-column>
              <el-table-column v-if="auth.can('devices:command')" label="操作" width="90">
                <template #default="{ row }"><el-button size="small" @click="releaseLease(row)">释放</el-button></template>
              </el-table-column>
            </el-table>
            <div style="display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap">
              <el-input v-model="leaseForm.group" placeholder="分组" style="width: 130px" />
              <el-input v-model="leaseForm.sn" placeholder="设备 SN" style="width: 190px" />
              <el-input-number v-model="leaseForm.ttlSec" :min="2" :max="60" />
              <el-button v-if="auth.can('devices:command')" type="primary" @click="acquireLease">申请发言权</el-button>
              <el-button v-if="auth.can('devices:write')" plain @click="clearLeases">清空租约</el-button>
            </div>
            <pre v-if="leaseResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 10px; border-radius: 8px; margin-top: 12px; font-size: 11.5px">{{ JSON.stringify(leaseResult, null, 2) }}</pre>
          </div>

          <div class="card card-pad">
            <p class="section-title">协同配置</p>
            <p class="card-desc">关闭后 Hub 不再申请租约；TTL 决定单次发言占用时长。</p>
            <el-form label-position="top" style="margin-top: 10px">
              <el-form-item label="启用防抢话"><el-switch v-model="cluster.enabled" :disabled="!auth.can('settings:write')" /></el-form-item>
              <el-form-item label="租约 TTL（秒）"><el-input-number v-model="cluster.ttlSec" :min="2" :max="60" :disabled="!auth.can('settings:write')" /></el-form-item>
              <el-button size="small" :disabled="!auth.can('settings:write')" @click="saveCluster">保存协同配置</el-button>
            </el-form>
            <p class="card-desc" style="margin-top: 16px">说明：真实双机同时播放需至少两台在线且 SDK 可用的设备；当前仅一台真机，双机播放标记 NOT-RUN。</p>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="channelVisible" :title="channelForm.id ? '编辑告警通道' : '新增告警通道'" width="500px">
      <el-form label-position="top">
        <el-form-item label="名称"><el-input v-model="channelForm.name" /></el-form-item>
        <el-form-item label="类型">
          <el-radio-group v-model="channelForm.type">
            <el-radio-button value="webhook">通用 Webhook</el-radio-button>
            <el-radio-button value="wecom">企微机器人</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="URL"><el-input v-model="channelForm.url" /></el-form-item>
        <el-form-item label="签名密钥（可选，留空保持不变）">
          <el-input v-model="channelForm.secret" type="password" show-password :placeholder="channelForm.secretSet ? '已配置' : '未配置'" />
        </el-form-item>
        <el-form-item label="启用"><el-switch v-model="channelForm.enabled" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="channelVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingChannel" @click="saveChannel">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const tab = ref('rules');
const devices = ref([]);
const calls = ref([]);
const channels = ref([]);
const deliveries = ref([]);
const ruleDeviceId = ref(null);
const whitelistText = ref('');
const blacklistText = ref('');
const savingRule = ref(false);
const checking = ref(false);
const simulateMinutes = ref(60);
const silenceResult = ref(null);
const dialing = ref(false);
const dialResult = ref(null);
const callStats = reactive({ total: 0, connected: 0, durationSec: 0, avgMos: null });
const business = reactive({ deliveriesFailed: 0 });
const rule = reactive({ emergencyContacts: [], autoAnswer: true, silenceEnabled: false, silenceMinutes: 0 });
const telephony = reactive({ mode: 'none', gatewayUrl: '', token: '', tokenSet: false });
const dial = reactive({ deviceId: null, number: '', type: '4g' });
const testingChannel = ref(null);
const leases = ref([]);
const leaseResult = ref(null);
const leaseForm = reactive({ group: '大厅', sn: 'SN-A', ttlSec: 8 });
const cluster = reactive({ enabled: true, ttlSec: 8 });
const channelVisible = ref(false);
const savingChannel = ref(false);
const channelForm = reactive({ id: null, name: '', type: 'webhook', url: '', secret: '', secretSet: false, enabled: true });

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function callStatus(s) { return { connected: '已接通', dialing: '拨号中', missed: '未接', rejected: '已拒接', ended: '已结束' }[s] || s; }

async function loadAll() {
  try {
    const d = await api('/api/devices');
    devices.value = d.devices || [];
    if (!ruleDeviceId.value) ruleDeviceId.value = devices.value[0]?.id || null;
    dial.deviceId = dial.deviceId || devices.value[0]?.id || null;
    const [c, cs, ch, dl, dash, settings, ls] = await Promise.all([
      api('/api/calls?limit=200'), api('/api/calls/stats'), api('/api/alert-channels'),
      api('/api/alert-deliveries'), api('/api/dashboard?range=24'),
      auth.can('settings:read') ? api('/api/settings') : Promise.resolve({}),
      api('/api/cluster/leases'),
    ]);
    leases.value = ls.leases || [];
    if (settings.hub && settings.hub.cluster) Object.assign(cluster, settings.hub.cluster);
    calls.value = c.calls || [];
    Object.assign(callStats, cs);
    channels.value = ch.channels || [];
    deliveries.value = dl.deliveries || [];
    Object.assign(business, dash.business || {});
    if (settings.telephony) Object.assign(telephony, settings.telephony, { token: '' });
    await loadRules();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function loadRules() {
  if (!ruleDeviceId.value) return;
  try {
    const data = await api(`/api/call-rules?deviceId=${ruleDeviceId.value}`);
    const r = (data.rules || [])[0] || {};
    rule.emergencyContacts = (r.emergencyContacts || []).map((c) => ({ ...c }));
    rule.autoAnswer = r.autoAnswer !== false;
    rule.silenceEnabled = !!r.silenceEnabled;
    rule.silenceMinutes = r.silenceMinutes || 0;
    whitelistText.value = (r.whitelist || []).join(',');
    blacklistText.value = (r.blacklist || []).join(',');
    if (data.telephony) Object.assign(telephony, data.telephony, { token: '' });
  } catch (e) { ElMessage.error(e.message); }
}

async function saveRule() {
  savingRule.value = true;
  try {
    await api('/api/call-rules', {
      method: 'POST',
      body: {
        deviceId: ruleDeviceId.value,
        emergencyContacts: rule.emergencyContacts.filter((c) => c.number),
        whitelist: whitelistText.value.split(',').map((x) => x.trim()).filter(Boolean),
        blacklist: blacklistText.value.split(',').map((x) => x.trim()).filter(Boolean),
        autoAnswer: rule.autoAnswer,
        silenceEnabled: rule.silenceEnabled,
        silenceMinutes: rule.silenceMinutes,
      },
    });
    ElMessage.success('规则已保存');
  } catch (e) { ElMessage.error(e.message); } finally { savingRule.value = false; }
}

async function checkSilence() {
  checking.value = true;
  silenceResult.value = null;
  try {
    silenceResult.value = await api('/api/calls/silence-check', {
      method: 'POST',
      body: { deviceId: ruleDeviceId.value, lastTurnAt: Date.now() - Number(simulateMinutes.value || 0) * 60000 },
    });
  } catch (e) { silenceResult.value = { error: e.message }; } finally { checking.value = false; }
}

async function saveTelephony() {
  try {
    await api('/api/settings', {
      method: 'POST',
      body: { telephony: { mode: telephony.mode, gatewayUrl: telephony.gatewayUrl, token: telephony.token } },
    });
    ElMessage.success('拨号网关已保存');
  } catch (e) { ElMessage.error(e.message); }
}

async function doDial() {
  dialing.value = true;
  dialResult.value = null;
  try {
    dialResult.value = await api('/api/calls/dial', { method: 'POST', body: { ...dial } });
    await loadAll();
  } catch (e) {
    dialResult.value = { error: e.message, data: e.data };
  } finally { dialing.value = false; }
}

function openChannel(row) {
  Object.assign(channelForm, row ? {
    id: row.id, name: row.name, type: row.type, url: row.url, secret: '', secretSet: row.secretSet, enabled: row.enabled,
  } : { id: null, name: '', type: 'webhook', url: '', secret: '', secretSet: false, enabled: true });
  channelVisible.value = true;
}

async function saveChannel() {
  if (!channelForm.name || !channelForm.url) { ElMessage.warning('名称与 URL 必填'); return; }
  savingChannel.value = true;
  try {
    const body = { name: channelForm.name, type: channelForm.type, url: channelForm.url, secret: channelForm.secret, enabled: channelForm.enabled };
    if (channelForm.id) await api(`/api/alert-channels/${channelForm.id}`, { method: 'PATCH', body });
    else await api('/api/alert-channels', { method: 'POST', body });
    ElMessage.success('已保存');
    channelVisible.value = false;
    await loadAll();
  } catch (e) { ElMessage.error(e.message); } finally { savingChannel.value = false; }
}

async function removeChannel(row) {
  try {
    await api(`/api/alert-channels/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function acquireLease() {
  leaseResult.value = null;
  try {
    leaseResult.value = await api('/api/cluster/token', { method: 'POST', body: { ...leaseForm } });
    await loadAll();
  } catch (e) { leaseResult.value = { error: e.message, data: e.data }; }
}

async function releaseLease(row) {
  try {
    await api('/api/cluster/release', { method: 'POST', body: { token: row.token } });
    ElMessage.success('已释放');
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function clearLeases() {
  try {
    const r = await api('/api/cluster/clear', { method: 'POST', body: {} });
    ElMessage.success(`已清理 ${r.removed} 条租约`);
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function saveCluster() {
  try {
    await api('/api/settings', { method: 'POST', body: { cluster: { ...cluster } } });
    ElMessage.success('协同配置已保存');
  } catch (e) { ElMessage.error(e.message); }
}

async function testChannel(row) {
  testingChannel.value = row.id;
  try {
    const r = await api(`/api/alert-channels/${row.id}/test`, { method: 'POST', body: {} });
    ElMessage.success(`投递成功 HTTP ${r.status}`);
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    testingChannel.value = null;
    await loadAll();
  }
}

onMounted(loadAll);
</script>
