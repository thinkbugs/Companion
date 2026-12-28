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
              <p class="section-title" style="margin-top: 20px">拨号网关 / 本地电话 Agent</p>
              <p class="card-desc">真实 4G 拨号支持两种模式：电话网关（HTTP）或本地电话 Agent（USB 手机 + ADB，通过长轮询领取任务）。Alpha Mini SDK 未暴露电话栈。</p>
              <el-form label-position="top" style="margin-top: 10px">
                <el-form-item label="模式">
                  <el-select v-model="telephony.mode" :disabled="!auth.can('settings:write')" style="width: 100%">
                    <el-option label="未接入" value="none" />
                    <el-option label="电话网关（HTTP）" value="gateway" />
                    <el-option label="本地电话 Agent" value="agent" />
                  </el-select>
                </el-form-item>
                <template v-if="telephony.mode === 'gateway'">
                  <el-form-item label="网关 URL"><el-input v-model="telephony.gatewayUrl" :disabled="!auth.can('settings:write')" placeholder="https://gateway.example.com/dial" /></el-form-item>
                  <el-form-item label="网关 Token（留空保持不变）">
                    <el-input v-model="telephony.token" type="password" show-password :disabled="!auth.can('settings:write')" :placeholder="telephony.tokenSet ? '已配置' : '未配置'" />
                  </el-form-item>
                </template>
                <template v-if="telephony.mode === 'agent'">
                  <el-form-item label="Agent Token（只写不回显；本地 Agent 用 Bearer 鉴权）">
                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                      <el-tag size="small" :type="telephony.agentTokenSet ? 'success' : 'warning'">{{ telephony.agentTokenSet ? '已生成' : '未生成' }}</el-tag>
                      <el-button size="small" :disabled="!auth.can('settings:write')" :loading="generatingToken" @click="generateAgentToken">
                        {{ telephony.agentTokenSet ? '重置 Agent Token' : '生成 Agent Token' }}
                      </el-button>
                    </div>
                  </el-form-item>
                  <el-alert v-if="agentTokenShown" type="warning" :closable="false" show-icon style="margin-bottom: 10px">
                    <template #title>Agent Token 仅显示一次，请立即复制保存（不会回显）</template>
                    <pre id="telephony-agent-token" class="mono" style="white-space: pre-wrap; margin: 6px 0 0; font-size: 11.5px">{{ agentTokenShown }}</pre>
                  </el-alert>
                </template>
                <el-button size="small" :disabled="!auth.can('settings:write')" @click="saveTelephony">保存网关</el-button>
              </el-form>
            </template>

            <div id="telephony-agent-card" class="card card-pad" style="margin-top: 16px; background: #faf9f5">
              <div style="display: flex; align-items: center; gap: 8px">
                <p class="section-title" style="margin: 0">电话 Agent 状态</p>
                <el-tag size="small" :type="telephonyAgent.online ? 'success' : 'danger'">{{ telephonyAgent.online ? '在线' : '离线' }}</el-tag>
              </div>
              <div class="kv" style="margin-top: 8px; font-size: 12px">
                <span class="k">最后心跳</span><span>{{ telephonyAgent.lastSeen ? `${fmt(telephonyAgent.lastSeen)}（${telephonyAgent.ageMs}ms 前）` : '-' }}</span>
                <span class="k">Agent ID</span><span class="mono">{{ telephonyAgent.agentId || '-' }}</span>
                <span class="k">ADB serial</span><span class="mono">{{ telephonyAgent.adbSerial || '-' }} <el-tag size="small" :type="telephonyAgent.adbOk ? 'success' : 'info'" style="margin-left: 4px">{{ telephonyAgent.adbOk ? 'ADB 正常' : 'ADB 未就绪' }}</el-tag></span>
                <span class="k">运营商</span><span>{{ telephonyAgent.operator || '-' }}</span>
                <span class="k">voiceRegistered</span><span>{{ telephonyAgent.voiceRegistered ? '已注册 (IN_SERVICE)' : '未注册/未知' }}</span>
                <span class="k">当前 call</span><span>{{ telephonyAgent.callState || 'IDLE' }} <span class="mono muted">{{ telephonyAgent.currentCallId || '' }}</span></span>
                <span class="k">待领取任务</span><span>{{ telephonyAgent.pendingJobs ?? 0 }}（已领取 {{ telephonyAgent.claimedJobs ?? 0 }}）</span>
                <span class="k">版本</span><span>{{ telephonyAgent.version || '-' }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="card card-pad" id="emergency-config-card" style="margin-top: 14px">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px">
            <div>
              <p class="section-title" style="margin: 0">紧急联系人与紧急呼叫</p>
              <p class="card-desc" style="margin-top: 4px">检测到摔倒/紧急求助时按优先级依次拨打紧急联系人；无联系人时不会自动拨号。播报内容支持占位符 {device} / {contactName} / {trigger}。</p>
            </div>
            <div class="spacer"></div>
            <el-button size="small" id="emergency-import-contacts" :disabled="!auth.can('calls:write')" @click="importEmergencyFromBook">从电话簿导入</el-button>
          </div>
          <el-form label-position="top">
            <div class="grid grid-2">
              <el-form-item label="启用紧急自动呼叫">
                <div id="emergency-enabled-wrap"><el-switch id="emergency-enabled" v-model="emergency.enabled" :disabled="!auth.can('calls:write')" /></div>
              </el-form-item>
              <el-form-item label="每位联系人最多尝试（次）">
                <el-input-number v-model="emergency.maxAttemptsPerContact" :min="1" :max="5" :disabled="!auth.can('calls:write')" />
              </el-form-item>
              <el-form-item label="倒计时（秒）">
                <el-input-number v-model="emergency.countdownSec" :min="0" :max="120" :disabled="!auth.can('calls:write')" />
              </el-form-item>
              <el-form-item label="单次呼叫超时（秒）">
                <el-input-number v-model="emergency.callTimeoutSec" :min="5" :max="300" :disabled="!auth.can('calls:write')" />
              </el-form-item>
            </div>
            <el-form-item label="播报标题">
              <el-input id="emergency-script-title" v-model="emergency.scriptTitle" maxlength="80" :disabled="!auth.can('calls:write')" />
            </el-form-item>
            <el-form-item label="AI 语音播报内容（支持占位符 {device} / {contactName} / {trigger}）">
              <el-input id="emergency-script-body" v-model="emergency.scriptBody" type="textarea" :rows="3" maxlength="500" :disabled="!auth.can('calls:write')" />
            </el-form-item>
            <el-button id="emergency-save-settings" type="primary" :loading="savingEmergencySettings" :disabled="!auth.can('calls:write')" @click="saveEmergencySettings">保存紧急呼叫配置</el-button>
          </el-form>
          <el-divider style="margin: 16px 0" />
          <p class="section-title" style="margin: 0 0 8px">有序紧急联系人（按优先级从小到大依次拨打）</p>
          <div id="emergency-contacts-list">
            <el-empty v-if="!emergency.contacts.length" description="暂无紧急联系人（无联系人时不会自动拨号）" :image-size="60" />
            <div
              v-for="(c, idx) in emergency.contacts" :key="idx" class="emergency-contact-row" :data-priority="c.priority"
              style="display: flex; gap: 8px; align-items: center; margin-bottom: 8px; flex-wrap: wrap"
            >
              <el-tag size="small" type="danger">优先级 {{ c.priority }}</el-tag>
              <el-input v-model="c.name" placeholder="姓名/称呼" style="width: 130px" :disabled="!auth.can('calls:write')" />
              <el-input v-model="c.number" placeholder="号码" style="width: 170px" :disabled="!auth.can('calls:write')" />
              <el-input v-model="c.relation" placeholder="关系" style="width: 110px" :disabled="!auth.can('calls:write')" />
              <el-switch v-model="c.enabled" active-text="启用" :disabled="!auth.can('calls:write')" />
              <el-button size="small" :disabled="idx === 0 || !auth.can('calls:write')" @click="moveEmergencyContact(idx, -1)">上移</el-button>
              <el-button size="small" :disabled="idx === emergency.contacts.length - 1 || !auth.can('calls:write')" @click="moveEmergencyContact(idx, 1)">下移</el-button>
              <el-button size="small" type="danger" plain :disabled="!auth.can('calls:write')" @click="removeEmergencyContact(idx)">删除</el-button>
            </div>
          </div>
          <div style="display: flex; gap: 8px; margin-top: 8px">
            <el-button size="small" id="emergency-contact-add" :disabled="!auth.can('calls:write')" @click="addEmergencyContact">添加联系人</el-button>
            <el-button size="small" id="emergency-save-contacts" type="primary" :loading="savingEmergencyContacts" :disabled="!auth.can('calls:write')" @click="saveEmergencyContacts">保存紧急联系人</el-button>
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

        <div class="card card-pad" id="call-dial-card" v-if="auth.can('calls:dial')">
          <p class="section-title">拨号测试</p>
          <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
            <el-select v-model="dial.deviceId" style="width: 180px">
              <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
            </el-select>
            <el-input id="dial-number" v-model="dial.number" placeholder="号码" style="width: 180px" />
            <el-select v-model="dial.type" style="width: 120px">
              <el-option label="4G" value="4g" /><el-option label="VoIP" value="voip" />
            </el-select>
            <el-button id="dial-btn" type="primary" :loading="dialing" @click="doDial">拨号</el-button>
          </div>
          <el-alert
            v-if="dialResult && dialResult.warning"
            type="warning" :closable="false" show-icon style="margin-top: 10px"
            :title="dialResult.warning === 'telephony_agent_offline' ? '电话 Agent 离线，任务已入队' : '电话 Agent Token 未配置'"
            :description="dialResult.hint || ''"
          />
          <pre v-if="dialResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 10px; border-radius: 8px; margin-top: 12px; font-size: 11.5px">{{ JSON.stringify(dialResult, null, 2) }}</pre>
        </div>

        <div class="card" style="margin-top: 14px">
          <el-table id="calls-table" :data="calls" size="default" empty-text="暂无通话记录">
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.startedAt) }}</template></el-table-column>
            <el-table-column prop="deviceName" label="设备" width="150" />
            <el-table-column label="方向" width="90"><template #default="{ row }">{{ row.direction === 'inbound' ? '呼入' : '呼出' }}</template></el-table-column>
            <el-table-column label="类型" width="80"><template #default="{ row }">{{ row.type === 'voip' ? 'VoIP' : '4G' }}</template></el-table-column>
            <el-table-column label="模式" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.emergency || row.mode === 'emergency'" size="small" type="danger">紧急</el-tag>
                <el-tag v-else-if="row.mode === 'ai'" size="small" type="primary">AI</el-tag>
                <el-tag v-else size="small" type="info">人工</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="触发" width="90"><template #default="{ row }">{{ triggerLabel(row.trigger) }}</template></el-table-column>
            <el-table-column label="对方" min-width="150">
              <template #default="{ row }">{{ row.peerName || '-' }} <span class="mono muted">{{ row.peerNumber }}</span></template>
            </el-table-column>
            <el-table-column label="摘要" min-width="180" show-overflow-tooltip>
              <template #default="{ row }">{{ row.summary || '-' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }"><el-tag size="small" :type="statusTag(row.status)">{{ callStatus(row.status) }}</el-tag></template>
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
            <el-table-column v-if="auth.can('calls:dial')" label="操作" width="100">
              <template #default="{ row }">
                <el-button
                  v-if="['queued', 'dialing', 'ringing', 'connected'].includes(row.status)"
                  size="small" type="danger" plain :loading="hangupId === row.id" @click="doHangup(row)"
                >挂断</el-button>
                <span v-else-if="row.status === 'ending'" class="muted" style="font-size: 12px">挂断中</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="联系人与电话簿" name="contacts">
        <div class="card card-pad" id="contacts-card">
          <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
            <p class="section-title" style="margin: 0">联系人 / 电话簿</p>
            <div class="spacer"></div>
            <el-select v-model="contactsDeviceId" style="width: 190px" @change="loadContacts">
              <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
            </el-select>
            <el-button size="small" :loading="contactsImporting" :disabled="!auth.can('calls:write')" @click="importContacts">从紧急联系人/白名单导入</el-button>
          </div>
          <p class="card-desc" style="margin-top: 8px">机器人语音拨号（call_contact）按姓名/号码解析本设备启用的联系人；黑名单/白名单拦截仍生效；Admin 新增/启用的联系人也可作为允许拨打的号码。</p>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 12px">
            <el-input id="contact-name" v-model="contactForm.name" placeholder="姓名/称呼" style="width: 150px" :disabled="!auth.can('calls:write')" />
            <el-input id="contact-number" v-model="contactForm.number" placeholder="号码，如 13800000000" style="width: 190px" :disabled="!auth.can('calls:write')" />
            <el-input id="contact-relation" v-model="contactForm.relation" placeholder="备注/关系，如 家属、同事" style="width: 190px" :disabled="!auth.can('calls:write')" />
            <el-switch v-model="contactForm.enabled" active-text="启用" :disabled="!auth.can('calls:write')" />
            <el-button id="contact-save-btn" type="primary" :loading="contactSaving" :disabled="!auth.can('calls:write')" @click="saveContact">{{ contactEditingId ? '保存修改' : '添加联系人' }}</el-button>
            <el-button v-if="contactEditingId" @click="resetContactForm">取消</el-button>
          </div>
          <el-table id="contacts-table" :data="contacts" size="small" empty-text="暂无联系人" style="margin-top: 12px">
            <el-table-column prop="name" label="姓名" width="160" />
            <el-table-column prop="number" label="号码" width="170"><template #default="{ row }"><span class="mono">{{ row.number }}</span></template></el-table-column>
            <el-table-column label="备注/关系" min-width="160"><template #default="{ row }">{{ row.relation || '-' }}</template></el-table-column>
            <el-table-column label="启用" width="100">
              <template #default="{ row }"><el-switch :model-value="!!row.enabled" :disabled="!auth.can('calls:write')" @change="toggleContact(row)" /></template>
            </el-table-column>
            <el-table-column v-if="auth.can('calls:write')" label="操作" width="160">
              <template #default="{ row }">
                <el-button size="small" @click="editContact(row)">编辑</el-button>
                <el-button size="small" type="danger" plain @click="removeContact(row)">删除</el-button>
              </template>
            </el-table-column>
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
import { onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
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
const hangupId = ref(null);
const generatingToken = ref(false);
const agentTokenShown = ref('');
const telephonyAgent = reactive({ online: false, lastSeen: null, ageMs: null, agentId: '', adbSerial: '', adbOk: false, operator: '', voiceRegistered: false, callState: '', currentCallId: '', version: '', pendingJobs: 0, claimedJobs: 0 });
let agentPollTimer = null;
const callStats = reactive({ total: 0, connected: 0, durationSec: 0, avgMos: null });
const business = reactive({ deliveriesFailed: 0 });
const rule = reactive({ emergencyContacts: [], autoAnswer: true, silenceEnabled: false, silenceMinutes: 0 });
const emergency = reactive({
  enabled: true, countdownSec: 10, callTimeoutSec: 30, maxAttemptsPerContact: 1,
  scriptTitle: '紧急呼叫通知',
  scriptBody: '您好，我是{device}的陪伴机器人。检测到{contactName}可能摔倒或需要紧急帮助，请尽快联系或查看。',
  contacts: [],
});
const savingEmergencySettings = ref(false);
const savingEmergencyContacts = ref(false);
const telephony = reactive({ mode: 'none', gatewayUrl: '', token: '', tokenSet: false, agentTokenSet: false });
const contacts = ref([]);
const contactsDeviceId = ref(null);
const contactForm = reactive({ name: '', number: '', relation: '', enabled: true });
const contactEditingId = ref(null);
const contactSaving = ref(false);
const contactsImporting = ref(false);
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
function callStatus(s) { return { queued: '排队中', dialing: '拨号中', ringing: '振铃中', connected: '已接通', missed: '未接', rejected: '已拒接', failed: '失败', ending: '挂断中', ended: '已结束', cancelled: '已取消' }[s] || s; }
function statusTag(s) { return s === 'connected' ? 'success' : (s === 'failed' || s === 'rejected') ? 'danger' : (s === 'ending' || s === 'ringing' || s === 'missed') ? 'warning' : 'info'; }
function triggerLabel(t) { return { fall: '摔倒', voice: '语音', button: '按键', admin: '后台', test: '测试' }[t] || '-'; }

async function loadAll() {
  try {
    const d = await api('/api/devices');
    devices.value = d.devices || [];
    if (!ruleDeviceId.value) ruleDeviceId.value = devices.value[0]?.id || null;
    if (!contactsDeviceId.value) contactsDeviceId.value = devices.value[0]?.id || null;
    dial.deviceId = dial.deviceId || devices.value[0]?.id || null;
    const [c, cs, ch, dl, dash, settings, ls, st, ct] = await Promise.all([
      api('/api/calls?limit=200'), api('/api/calls/stats'), api('/api/alert-channels'),
      api('/api/alert-deliveries'), api('/api/dashboard?range=24'),
      auth.can('settings:read') ? api('/api/settings') : Promise.resolve({}),
      api('/api/cluster/leases'),
      api('/api/calls/agent-status').catch(() => ({})),
      contactsDeviceId.value ? api(`/api/call-contacts?deviceId=${contactsDeviceId.value}`).catch(() => ({ contacts: [] })) : Promise.resolve({ contacts: [] }),
    ]);
    contacts.value = ct.contacts || [];
    leases.value = ls.leases || [];
    if (settings.hub && settings.hub.cluster) Object.assign(cluster, settings.hub.cluster);
    calls.value = c.calls || [];
    Object.assign(callStats, cs);
    channels.value = ch.channels || [];
    deliveries.value = dl.deliveries || [];
    Object.assign(business, dash.business || {});
    if (settings.telephony) Object.assign(telephony, settings.telephony, { token: '' });
    if (st.telephony) Object.assign(telephony, { mode: st.telephony.mode, gatewayUrl: st.telephony.gatewayUrl || '', tokenSet: !!st.telephony.tokenSet, agentTokenSet: !!st.telephony.agentTokenSet, token: '' });
    if (st.agent) Object.assign(telephonyAgent, st.agent);
    if (settings.telephonyAgent) Object.assign(telephonyAgent, settings.telephonyAgent);
    await loadRules();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function loadRules() {
  if (!ruleDeviceId.value) return;
  try {
    const [data, ec, es] = await Promise.all([
      api(`/api/call-rules?deviceId=${ruleDeviceId.value}`),
      api(`/api/calls/emergency-contacts?deviceId=${ruleDeviceId.value}`).catch(() => ({ contacts: [] })),
      api('/api/calls/emergency-settings').catch(() => ({ settings: {} })),
    ]);
    const r = (data.rules || [])[0] || {};
    rule.emergencyContacts = (r.emergencyContacts || []).map((c) => ({ ...c }));
    rule.autoAnswer = r.autoAnswer !== false;
    rule.silenceEnabled = !!r.silenceEnabled;
    rule.silenceMinutes = r.silenceMinutes || 0;
    whitelistText.value = (r.whitelist || []).join(',');
    blacklistText.value = (r.blacklist || []).join(',');
    if (data.telephony) Object.assign(telephony, data.telephony, { token: '' });
    emergency.contacts = (ec.contacts || []).map((c, idx) => ({
      name: c.name || '', number: c.number || '', relation: c.relation || '',
      priority: Number(c.priority) || idx + 1, enabled: c.enabled !== false,
    }));
    const st = es.settings || {};
    if (Object.keys(st).length) {
      emergency.enabled = st.enabled !== false;
      emergency.countdownSec = Number(st.countdownSec ?? 10);
      emergency.callTimeoutSec = Number(st.callTimeoutSec ?? 30);
      emergency.maxAttemptsPerContact = Number(st.maxAttemptsPerContact ?? 1);
      emergency.scriptTitle = st.scriptTitle || '紧急呼叫通知';
      emergency.scriptBody = st.scriptBody || emergency.scriptBody;
    }
  } catch (e) { ElMessage.error(e.message); }
}

function reindexEmergencyContacts() {
  emergency.contacts.forEach((c, i) => { c.priority = i + 1; });
}
function addEmergencyContact() {
  emergency.contacts.push({ name: '', number: '', relation: '', priority: emergency.contacts.length + 1, enabled: true });
  reindexEmergencyContacts();
}
function removeEmergencyContact(idx) {
  emergency.contacts.splice(idx, 1);
  reindexEmergencyContacts();
}
function moveEmergencyContact(idx, delta) {
  const j = idx + delta;
  if (j < 0 || j >= emergency.contacts.length) return;
  const arr = emergency.contacts;
  const tmp = arr[idx];
  arr[idx] = arr[j];
  arr[j] = tmp;
  reindexEmergencyContacts();
}
async function saveEmergencyContacts() {
  if (!ruleDeviceId.value) return;
  const contacts = emergency.contacts
    .filter((c) => String(c.name || '').trim() || String(c.number || '').trim())
    .map((c, idx) => ({ name: String(c.name || '').trim(), number: String(c.number || '').trim(), relation: String(c.relation || '').trim(), priority: idx + 1, enabled: c.enabled !== false }));
  savingEmergencyContacts.value = true;
  try {
    const r = await api('/api/calls/emergency-contacts', { method: 'PUT', body: { deviceId: ruleDeviceId.value, contacts } });
    emergency.contacts = (r.contacts || []).map((c, idx) => ({
      name: c.name || '', number: c.number || '', relation: c.relation || '',
      priority: Number(c.priority) || idx + 1, enabled: c.enabled !== false,
    }));
    ElMessage.success('紧急联系人已保存');
  } catch (e) { ElMessage.error(e.message); } finally { savingEmergencyContacts.value = false; }
}
async function saveEmergencySettings() {
  savingEmergencySettings.value = true;
  try {
    const r = await api('/api/calls/emergency-settings', {
      method: 'PUT',
      body: { settings: {
        enabled: emergency.enabled,
        countdownSec: Number(emergency.countdownSec),
        callTimeoutSec: Number(emergency.callTimeoutSec),
        maxAttemptsPerContact: Number(emergency.maxAttemptsPerContact),
        scriptTitle: emergency.scriptTitle,
        scriptBody: emergency.scriptBody,
      } },
    });
    if (r.settings) Object.assign(emergency, { enabled: r.settings.enabled, countdownSec: r.settings.countdownSec, callTimeoutSec: r.settings.callTimeoutSec, maxAttemptsPerContact: r.settings.maxAttemptsPerContact, scriptTitle: r.settings.scriptTitle, scriptBody: r.settings.scriptBody });
    ElMessage.success('紧急呼叫配置已保存');
  } catch (e) { ElMessage.error(e.message); } finally { savingEmergencySettings.value = false; }
}
async function importEmergencyFromBook() {
  if (!ruleDeviceId.value) return;
  try {
    const r = await api(`/api/call-contacts?deviceId=${ruleDeviceId.value}`);
    const existing = new Set(emergency.contacts.map((c) => String(c.number || '').trim()));
    let added = 0;
    for (const c of (r.contacts || [])) {
      if (c.enabled === false || !c.number || existing.has(c.number)) continue;
      emergency.contacts.push({ name: c.name || '', number: c.number, relation: c.relation || '', priority: emergency.contacts.length + 1, enabled: true });
      existing.add(c.number);
      added += 1;
    }
    reindexEmergencyContacts();
    ElMessage.success(`已从电话簿导入 ${added} 个联系人，请点击保存紧急联系人`);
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
    telephony.token = '';
    ElMessage.success('电话配置已保存');
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function generateAgentToken() {
  if (telephony.agentTokenSet) {
    try {
      await ElMessageBox.confirm('重置后旧 Agent Token 立即失效，本地 Agent 需更新启动参数。确认重置？', '重置 Agent Token', { type: 'warning' });
    } catch { return; }
  }
  generatingToken.value = true;
  try {
    const r = await api('/api/settings/telephony/agent-token', { method: 'POST', body: {} });
    agentTokenShown.value = r.agentToken || '';
    telephony.agentTokenSet = !!(r.telephony && r.telephony.agentTokenSet);
    ElMessage.success('Agent Token 已生成，仅显示一次');
  } catch (e) { ElMessage.error(e.message); } finally { generatingToken.value = false; }
}

async function loadAgentStatus() {
  try {
    const st = await api('/api/calls/agent-status');
    if (st.agent) Object.assign(telephonyAgent, st.agent);
  } catch { /* keep last status */ }
}

async function doDial() {
  dialing.value = true;
  dialResult.value = null;
  try {
    dialResult.value = await api('/api/calls/dial', { method: 'POST', body: { ...dial } });
    if (dialResult.value && dialResult.value.warning) ElMessage.warning(dialResult.value.hint || '电话 Agent 离线，任务已入队');
    tab.value = 'records';
    await loadAll();
  } catch (e) {
    dialResult.value = { error: e.message, data: e.data };
  } finally { dialing.value = false; }
}

async function doHangup(row) {
  hangupId.value = row.id;
  try {
    const r = await api(`/api/calls/${row.id}/hangup`, { method: 'POST', body: {} });
    if (r.warning) ElMessage.warning(r.hint || '电话 Agent 离线，挂断任务已入队');
    else ElMessage.success(r.alreadyEnded ? '通话已结束' : '挂断请求已提交');
    await loadAll();
  } catch (e) { ElMessage.error(e.message); } finally { hangupId.value = null; }
}

async function loadContacts() {
  if (!contactsDeviceId.value) { contacts.value = []; return; }
  try {
    const r = await api(`/api/call-contacts?deviceId=${contactsDeviceId.value}`);
    contacts.value = r.contacts || [];
  } catch (e) { ElMessage.error(e.message); }
}

function resetContactForm() {
  contactEditingId.value = null;
  contactForm.name = '';
  contactForm.number = '';
  contactForm.relation = '';
  contactForm.enabled = true;
}

function editContact(row) {
  contactEditingId.value = row.id;
  contactForm.name = row.name || '';
  contactForm.number = row.number || '';
  contactForm.relation = row.relation || '';
  contactForm.enabled = !!row.enabled;
}

async function saveContact() {
  if (!contactForm.name.trim() || !contactForm.number.trim()) { ElMessage.warning('请填写联系人姓名和号码'); return; }
  contactSaving.value = true;
  try {
    if (contactEditingId.value) {
      await api(`/api/call-contacts/${contactEditingId.value}`, { method: 'PATCH', body: { name: contactForm.name.trim(), number: contactForm.number.trim(), relation: contactForm.relation.trim(), enabled: contactForm.enabled } });
      ElMessage.success('联系人已更新');
    } else {
      await api('/api/call-contacts', { method: 'POST', body: { deviceId: contactsDeviceId.value, name: contactForm.name.trim(), number: contactForm.number.trim(), relation: contactForm.relation.trim(), enabled: contactForm.enabled } });
      ElMessage.success('联系人已添加');
    }
    resetContactForm();
    await loadContacts();
  } catch (e) { ElMessage.error(e.message); } finally { contactSaving.value = false; }
}

async function toggleContact(row) {
  try {
    await api(`/api/call-contacts/${row.id}`, { method: 'PATCH', body: { enabled: !row.enabled } });
    await loadContacts();
  } catch (e) { ElMessage.error(e.message); }
}

async function removeContact(row) {
  try {
    await ElMessageBox.confirm(`确认删除联系人“${row.name}”？`, '删除联系人', { type: 'warning' });
  } catch { return; }
  try {
    await api(`/api/call-contacts/${row.id}`, { method: 'DELETE' });
    ElMessage.success('联系人已删除');
    await loadContacts();
  } catch (e) { ElMessage.error(e.message); }
}

async function importContacts() {
  if (!contactsDeviceId.value) return;
  contactsImporting.value = true;
  try {
    const r = await api('/api/call-contacts/import', { method: 'POST', body: { deviceId: contactsDeviceId.value } });
    ElMessage.success(`导入完成：新增 ${r.imported || 0}，跳过已存在 ${r.skipped || 0}`);
    await loadContacts();
  } catch (e) { ElMessage.error(e.message); } finally { contactsImporting.value = false; }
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

onMounted(async () => {
  await loadAll();
  agentPollTimer = setInterval(loadAgentStatus, 3000);
});
onUnmounted(() => {
  if (agentPollTimer) { clearInterval(agentPollTimer); agentPollTimer = null; }
});
</script>
