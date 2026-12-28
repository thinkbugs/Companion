<template>
  <div v-if="device">
    <div class="page-head">
      <el-button text @click="$router.back()"><el-icon><ArrowLeft /></el-icon> 返回</el-button>
      <div>
        <h2>{{ device.name }}</h2>
        <p class="mono">{{ device.sn }} · {{ device.model }} · {{ device.ip }}</p>
      </div>
      <div class="spacer"></div>
      <el-tag :type="device.online ? 'success' : 'danger'" effect="plain">{{ device.online ? '在线' : '离线' }}</el-tag>
      <el-tag v-if="isAicontrol" effect="plain" type="warning">AIControl</el-tag>
      <el-tag v-else :type="device.companionOnline || device.sdkOnline ? 'success' : 'warning'" effect="plain">{{ device.companionOnline ? 'Companion 在线' : `SDK ${device.sdkOnline ? '在线' : '未启动'}` }}</el-tag>
      <el-tag v-if="!isAicontrol" effect="plain" type="info">电量 {{ device.battery ?? '未知' }}{{ device.battery !== null && device.battery !== undefined ? '%' : '' }}</el-tag>
      <el-button :loading="refreshing" @click="refresh">刷新状态</el-button>
    </div>

    <el-tabs v-model="tab" type="border-card">
      <el-tab-pane label="概览与绑定" name="overview">
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">设备状态</p>
            <div class="kv">
              <span class="k">在线</span><span>{{ device.online ? '是' : '否' }} <span class="muted">{{ device.statusText }}</span></span>
              <template v-if="isAicontrol">
                <span class="k">接入通道</span><span>xiaozhi · WS 实时语音</span>
                <span class="k">服务端</span><span>8801 {{ detailXiaozhi?.ready ? '已就绪' : '未就绪' }}</span>
              </template>
              <template v-else>
                <span class="k">Companion</span><span>{{ device.companionOnline ? '在线' : '未连接' }}</span>
                <span class="k">执行通道</span><span>Companion 本地通道（动作、表情、人脸、移动）</span>
                <span class="k">电量</span><span>{{ device.battery ?? '未知' }}{{ device.charging ? ' · 充电中' : '' }}</span>
              </template>
              <span class="k">{{ isAicontrol ? '应用版本' : '固件' }}</span><span class="mono">{{ device.firmware || '-' }}</span>
              <span class="k">最近心跳</span><span>{{ fmt(device.lastSeen) }}</span>
              <span class="k">能力</span><span>{{ capabilityText }}</span>
            </div>
          </div>
          <div v-if="isAicontrol" class="card card-pad">
            <p class="section-title">运行链路</p>
            <div class="kv">
              <span class="k">服务端</span><span>AIControl 8801</span>
              <span class="k">MCP 工具</span><span>{{ (detailXiaozhi?.tools || []).length }} 个</span>
              <span class="k">同步对话</span><span>{{ turns.length }} 条</span>
              <span class="k">设备标识</span><span class="mono">{{ device.sn }}</span>
              <span class="k">机构</span><span>{{ device.orgId ? `机构 #${device.orgId}` : '未绑定' }}</span>
            </div>
          </div>
          <div v-if="!isAicontrol" class="card card-pad">
            <p class="section-title">场景与角色绑定</p>
            <el-form label-position="top">
              <el-form-item label="场景模板">
                <el-select v-model="bindForm.sceneId" style="width: 100%">
                  <el-option v-for="s in scenes" :key="s.id" :label="s.name" :value="s.id" />
                </el-select>
              </el-form-item>
              <el-form-item label="角色人设">
                <el-select v-model="bindForm.personaId" style="width: 100%">
                  <el-option v-for="p in personas" :key="p.id" :label="p.name" :value="p.id" />
                </el-select>
              </el-form-item>
              <div style="display: flex; gap: 8px; align-items: center">
                <el-button type="primary" :disabled="!auth.can('bindings:write')" :loading="publishing" @click="publish">保存并发布</el-button>
                <span class="muted" style="font-size: 12px">当前发布版本 v{{ device.bindingVersion || 0 }}</span>
              </div>
            </el-form>
          </div>
          <div v-if="!isAicontrol" class="card card-pad">
            <p class="section-title">归属与资产</p>
            <div class="kv">
              <span class="k">归属机构</span><span>{{ device.orgName || '未归属' }} <span v-if="device.orgType" class="muted">({{ device.orgType }})</span></span>
              <span class="k">归属方式</span><span>{{ ownerLabel() }}</span>
              <span class="k">设备顾问</span><span>{{ device.advisorName || '未指定' }}</span>
              <span class="k">MAC</span><span class="mono">{{ device.mac || '未登记' }}</span>
              <span class="k">资产编号</span><span class="mono">{{ device.assetNo || '未登记' }}</span>
              <span class="k">激活状态</span><span><el-tag size="small" :type="statusTag(device.activationStatus)">{{ statusLabel(device.activationStatus) }}</el-tag></span>
              <span class="k">设备组</span><span><el-tag v-for="g in device.groups || []" :key="g.id" size="small" effect="plain" style="margin-right:4px">{{ g.name }} · {{ groupRoleLabel(g.role) }}</el-tag><span v-if="!(device.groups || []).length" class="muted">未分组</span></span>
            </div>
            <div v-if="auth.can('devices:write')" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
              <el-button v-if="device.activationStatus !== 'active'" size="small" type="primary" @click="issueActivationCode">签发激活码</el-button>
              <el-button v-if="device.activationStatus !== 'lost'" size="small" type="warning" @click="runLifecycle('report-lost')">报失</el-button>
              <el-button v-if="device.activationStatus === 'lost'" size="small" type="success" @click="runLifecycle('recover')">恢复</el-button>
              <el-button v-if="device.activationStatus !== 'disabled'" size="small" @click="runLifecycle('disable')">禁用</el-button>
              <el-button v-if="device.activationStatus === 'disabled'" size="small" type="success" @click="runLifecycle('enable')">启用</el-button>
              <el-button size="small" @click="openTransfer">转移归属</el-button>
              <el-popconfirm title="解绑后将回到未激活状态，确认继续？" @confirm="runLifecycle('unbind')">
                <template #reference><el-button size="small" type="danger" plain>解绑</el-button></template>
              </el-popconfirm>
            </div>
            <p class="section-title" style="margin-top: 16px">生命周期</p>
            <el-table :data="lifecycleEvents" size="small" empty-text="暂无记录" max-height="220">
              <el-table-column label="事件" width="120"><template #default="{ row }">{{ eventLabel(row.event) }}</template></el-table-column>
              <el-table-column label="说明" min-width="180"><template #default="{ row }">{{ row.reason || '-' }}</template></el-table-column>
              <el-table-column label="操作人" width="110"><template #default="{ row }">{{ row.actorName || '-' }}</template></el-table-column>
              <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            </el-table>
          </div>
        </div>
        <div v-if="isAicontrol" class="card card-pad" style="margin-top: 14px">
          <p class="section-title">AIControl 运行设置</p>
          <el-form label-position="top">
            <div class="grid grid-2">
              <el-form-item label="名称"><el-input v-model="renameName" /></el-form-item>
              <el-form-item label="启用"><el-switch v-model="settingsForm.enabled" /></el-form-item>
            </div>
            <el-form-item label="人格 Prompt"><el-input v-model="settingsForm.persona" type="textarea" :rows="4" /></el-form-item>
            <div class="grid grid-2">
              <el-form-item label="专属音色">
                <el-select v-model="settingsForm.voice" clearable filterable allow-create style="width:100%">
                  <el-option label="龙安欢（女·亲切）" value="longanhuan_v3.1" />
                  <el-option label="龙安灵心（女·知心）" value="longanlingxin_v3.1" />
                  <el-option label="龙安风悦（女·自然）" value="longanfengyue_v3.1" />
                  <el-option label="许南川（男·磁性）" value="xunanchuan_v3.1" />
                </el-select>
              </el-form-item>
              <el-form-item label="开场白"><el-input v-model="settingsForm.greeting" /></el-form-item>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <el-button type="primary" :loading="savingSettings" @click="saveAicontrolSettings">保存设置</el-button>
              <el-button @click="renameAicontrol">保存名称</el-button>
              <el-button @click="toggleActivation">{{ device.activated ? '取消激活' : '标记激活' }}</el-button>
              <el-popconfirm title="确认删除该设备？" @confirm="removeAicontrol">
                <template #reference><el-button type="danger" plain>删除设备</el-button></template>
              </el-popconfirm>
            </div>
          </el-form>
          <p class="section-title" style="margin-top:18px">工具</p>
          <el-tag v-for="t in detailXiaozhi?.tools || []" :key="t.name" size="small" effect="plain" style="margin:0 6px 6px 0">{{ t.name }}</el-tag>
        </div>
        <div v-if="!isAicontrol" class="card card-pad" style="margin-top: 14px">
          <p class="section-title">发布版本</p>
          <el-table :data="versions" size="small" empty-text="暂无发布记录">
            <el-table-column prop="version" label="版本" width="80">
              <template #default="{ row }">v{{ row.version }}</template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="100" />
            <el-table-column prop="created_by" label="发布人" width="140" />
            <el-table-column label="时间">
              <template #default="{ row }">{{ fmt(row.created_at) }}</template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="远程指令" name="command">
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">下发指令</p>
            <el-alert
              v-if="!isAicontrol" type="info" :closable="false" show-icon style="margin-bottom: 12px"
              title="Companion 本地通道"
              description="动作、表情、行为、人脸与移动均由 Companion 提供，不依赖 AIControl 运行时。"
            />
            <el-form label-position="top">
              <el-form-item label="指令类型">
                <el-select v-model="command.type" style="width: 100%">
                  <el-option v-if="isAicontrol" label="服务端播报" value="say" />
                  <el-option v-if="isAicontrol" label="调用工具" value="tool" />
                  <el-option v-if="isAicontrol" label="刷新状态" value="status" />
                  <el-option v-if="!isAicontrol" label="播报（Companion Qwen 语音）" value="say" />
                  <el-option v-if="!isAicontrol" label="设置音量" value="volume" />
                  <el-option v-if="!isAicontrol" label="内置动作" value="action" />
                  <el-option v-if="!isAicontrol" label="表情" value="expression" />
                  <el-option v-if="!isAicontrol" label="行为 / 舞蹈" value="behavior" />
                  <el-option v-if="!isAicontrol" label="停止" value="stop" />
                </el-select>
              </el-form-item>
              <el-form-item v-if="!isAicontrol && ['action','expression','behavior'].includes(command.type)" label="动作 / 表情标识">
                <el-input v-model="command.name" placeholder="例如 011、001blink、w_stand_0001" />
              </el-form-item>
              <el-form-item v-if="command.type === 'say'" label="播报文本">
                <el-input v-model="command.text" type="textarea" :rows="3" placeholder="例如：老班长您好，欢迎来到服务站。" />
              </el-form-item>
              <el-form-item v-if="command.type === 'tool'" label="工具名称">
                <el-select v-model="command.toolName" filterable allow-create style="width:100%">
                  <el-option v-for="t in detailXiaozhi?.tools || []" :key="t.name" :label="t.name" :value="t.name" />
                </el-select>
              </el-form-item>
              <el-form-item v-if="command.type === 'tool'" label="参数（JSON）">
                <el-input v-model="command.toolArgs" type="textarea" :rows="3" class="mono" placeholder='{"action":"get_device_status"}' />
              </el-form-item>
              <el-form-item v-if="command.type === 'volume'" label="音量">
                <el-slider v-model="command.value" :min="0.1" :max="1" :step="0.05" show-input />
              </el-form-item>
              <el-form-item v-if="command.type === 'stop'" label="停止">
                <span class="muted">同时停止 TTS 与实时语音</span>
              </el-form-item>
              <el-button type="primary" :loading="commandLoading" :disabled="!auth.can('devices:command')" @click="sendCommand">下发</el-button>
            </el-form>
          </div>
          <div class="card card-pad">
            <p class="section-title">执行结果</p>
            <pre v-if="commandResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 12px; border-radius: 8px; max-height: 420px; overflow: auto">{{ JSON.stringify(commandResult, null, 2) }}</pre>
            <div v-else class="empty" style="padding: 30px 10px">
              <div class="empty-mark"><el-icon><Promotion /></el-icon></div>
              <h3>尚未下发指令</h3>
              <p>下发结果会显示在这里，包括设备返回与错误原因。</p>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="遥控" name="remote">
        <div class="grid grid-2">
          <div class="card card-pad">
            <div class="between">
              <p class="section-title">实时画面</p>
              <el-button size="small" :disabled="!auth.can('devices:command')" @click="toggleRemoteStream">
                {{ remoteOn ? '停止画面' : '开始画面' }}
              </el-button>
            </div>
            <div v-if="remoteOn" class="remote-video-wrap">
              <img :src="remoteStreamUrl" class="remote-video" alt="机器人画面" />
            </div>
            <div v-else class="empty" style="padding: 40px 10px">
              <div class="empty-mark"><el-icon><VideoCamera /></el-icon></div>
              <h3>画面未开启</h3>
              <p>经平台代理拉取机器人 MJPEG，机器人令牌不下发到浏览器。</p>
            </div>
            <div class="muted" style="margin-top: 8px">仅局域网可用；离开页面会自动停止。</div>
          </div>
          <div class="card card-pad">
            <p class="section-title">按住移动</p>
            <div class="row" style="align-items: center; gap: 8px; margin-bottom: 8px">
              <span class="muted">步数</span>
              <el-radio-group v-model="remote.step" size="small">
                <el-radio-button :value="1">1</el-radio-button>
                <el-radio-button :value="2">2</el-radio-button>
                <el-radio-button :value="3">3</el-radio-button>
              </el-radio-group>
              <span v-if="remoteStatus" class="muted">电量 {{ remoteStatus.battery }}%{{ remoteStatus.charging ? ' · 充电中' : '' }}</span>
            </div>
            <div class="remote-pad">
              <button class="remote-dir up" :disabled="!auth.can('devices:command')" @pointerdown="startRemote('forward')" @pointerup="stopRemote" @pointerleave="stopRemote">▲</button>
              <button class="remote-dir left" :disabled="!auth.can('devices:command')" @pointerdown="startRemote('left')" @pointerup="stopRemote" @pointerleave="stopRemote">◀</button>
              <button class="remote-dir center" :disabled="!auth.can('devices:command')" @click="stopRemote">■</button>
              <button class="remote-dir right" :disabled="!auth.can('devices:command')" @pointerdown="startRemote('right')" @pointerup="stopRemote" @pointerleave="stopRemote">▶</button>
              <button class="remote-dir down" :disabled="!auth.can('devices:command')" @pointerdown="startRemote('backward')" @pointerup="stopRemote" @pointerleave="stopRemote">▼</button>
            </div>
            <div class="muted">按住移动，松开停止；充电或低电量时机器人会拒绝执行。</div>
            <div v-if="remoteError" class="muted" style="color: #a8423a; margin-top: 6px">{{ remoteError }}</div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="健康" name="health">
        <div class="card card-pad">
          <div class="between">
            <p class="section-title">设备健康</p>
            <div>
              <el-button size="small" @click="loadHealth">刷新</el-button>
              <el-button size="small" type="primary" @click="recoverMic">恢复麦克风</el-button>
            </div>
          </div>
          <div v-if="health" class="grid grid-4">
            <div class="card card-pad">
              <div class="muted">麦克风 RMS</div>
              <div style="font-size: 22px; font-weight: 600">{{ health.app ? health.app.micDb : '—' }} dB</div>
              <div class="muted">peak {{ health.app ? health.app.micPeak : '—' }} · source {{ health.app ? health.app.micSource : '—' }}</div>
            </div>
            <div class="card card-pad">
              <div class="muted">唤醒</div>
              <div style="font-size: 18px; font-weight: 600">{{ health.app && health.app.kwsZh ? '中文正常' : '中文关闭' }} / {{ health.app && health.app.kwsEn ? '英文正常' : '英文关' }}</div>
              <div class="muted">自愈重开 {{ health.app ? health.app.silentReopens : 0 }} 次</div>
            </div>
            <div class="card card-pad">
              <div class="muted">实时语音</div>
              <div style="font-size: 18px; font-weight: 600">{{ health.app && health.app.realtime ? '连接中' : '未连接' }}</div>
              <div class="muted">ready {{ health.app && health.app.realtimeReady ? '是' : '否' }} · 窗口 {{ Math.round(((health.app && health.app.windowMs) || 0) / 1000) }}s</div>
            </div>
            <div class="card card-pad">
              <div class="muted">{{ isAicontrol ? 'AIControl / 电量' : 'Companion / 电量' }}</div>
              <div style="font-size: 18px; font-weight: 600">{{ isAicontrol ? '第三方 App' : (health.app ? 'Companion 正常' : 'Companion 未连接') }}</div>
              <div class="muted">{{ isAicontrol ? 'AIControl 数据仅作参考' : '动作/表情/人脸/移动由 Companion 本地通道执行' }}</div>
              <div class="muted">{{ (health.app && health.app.battery) || (health.state && health.state.battery) || '—' }}% · {{ (health.app && health.app.charging) || (health.state && health.state.charging) ? '充电中' : '未充电' }}</div>
            </div>
          </div>
          <div v-if="health" class="muted" style="margin-top: 14px; line-height: 1.8">
            最近实时错误：{{ (health.app && health.app.lastRealtimeError) || '无' }}<br>
            供应商：{{ (health.provider && health.provider.code) || 'ok' }} {{ (health.provider && health.provider.message) || '' }} · model {{ (health.provider && health.provider.model) || '—' }}<br>
            最近自定义动作：{{ (health.app && health.app.lastCustomAction && health.app.lastCustomAction.name) || '无' }} · {{ health.app && health.app.lastCustomAction && health.app.lastCustomAction.ok ? '成功' : ((health.app && health.app.lastCustomAction && health.app.lastCustomAction.error) || '未执行') }}
          </div>
          <div v-if="health && health.appError" class="muted" style="margin-top: 8px; color: #a8423a">App 健康接口：{{ health.appError }}</div>
          <div v-if="healthMsg" class="muted" style="margin-top: 8px">{{ healthMsg }}</div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="能力设置" name="caps">
        <div class="card card-pad" id="device-motion-card" style="margin-bottom: 16px">
          <p class="section-title">充电时动作（本设备）</p>
          <p class="card-desc">允许充电时执行动作：大厅常插电接待开启；表演/展示请关闭并拔电。默认跟随全局（当前全局：{{ deviceMotion.global ? '允许' : '禁止' }}）；设备覆盖优先于全局，岗位任务级（config / params / guards）优先于设备。</p>
          <el-radio-group v-model="motionOverrideChoice" :disabled="!auth.can('devices:write')">
            <el-radio-button value="global">跟随全局（{{ deviceMotion.global ? '允许' : '禁止' }}）</el-radio-button>
            <el-radio-button value="allow">允许充电时动作</el-radio-button>
            <el-radio-button value="deny">禁止充电时动作</el-radio-button>
          </el-radio-group>
          <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
            <el-tag :type="deviceMotion.allowChargingMotion ? 'warning' : 'info'" effect="plain">
              当前生效：{{ deviceMotion.allowChargingMotion ? '允许' : '禁止' }}（{{ motionSourceLabel }}）
            </el-tag>
            <el-button type="primary" size="small" :loading="motionSaving" :disabled="!auth.can('devices:write')" @click="saveMotionPolicy">保存充电动作设置</el-button>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">唤醒与音频</p>
            <el-form label-position="top">
              <el-form-item label="唤醒">
                <el-switch v-model="capsForm.wake.enabled" active-text="开启唤醒" inactive-text="关闭唤醒" />
                <div class="muted" style="margin-top: 6px">关闭后仅保留控制台指令，不再响应唤醒词。</div>
              </el-form-item>
              <el-form-item label="自定义唤醒词（中文，逗号分隔）">
                <el-input v-model="capsWords" placeholder="留空使用内置：云班长 / 班长 / 云班" />
                <div class="muted" style="margin-top: 6px">最多 5 个，每个 2–8 个汉字；保存时校验发音模型词表并生成拼音词条。</div>
              </el-form-item>
              <el-form-item label="英文唤醒（可选）">
                <el-switch v-model="capsForm.wake.enEnabled" active-text="启用英文唤醒" />
                <el-input v-model="capsEnWords" placeholder="HI ALPHA, HI JARVIS" style="margin-top: 8px" />
                <div class="muted" style="margin-top: 6px">独立英文 KWS 模型；留空使用 HI ALPHA / HI JARVIS / HI CINDY。</div>
              </el-form-item>
              <el-form-item label="回声消除（AEC）">
                <el-radio-group v-model="capsForm.audio.aec">
                  <el-radio-button value="hard">硬件 AEC</el-radio-button>
                  <el-radio-button value="soft">软件 AEC</el-radio-button>
                  <el-radio-button value="off">关闭</el-radio-button>
                </el-radio-group>
                <div class="muted" style="margin-top: 6px">硬件：平台 AEC + 免提通道；软件：关闭平台 AEC，依赖语义打断过滤。<b>本机实时语音建议软件 AEC</b>（硬件 AEC 与实时 AudioTrack 组合会压掉麦克风）。</div>
              </el-form-item>
              <el-button type="primary" :loading="capsSaving" @click="saveCaps">保存并同步</el-button>
              <div class="muted" style="margin-top: 8px">设备每分钟自动拉取一次；保存后也可在「远程指令」让设备立即同步。</div>
            </el-form>
          </div>
          <div class="card card-pad">
            <p class="section-title">前台闲时闲聊</p>
            <el-form label-position="top">
              <el-form-item label="开关">
                <el-switch v-model="capsForm.idleChat.enabled" />
              </el-form-item>
              <el-form-item label="无人说话多久后主动开口">
                <el-input-number v-model="capsSilenceMin" :min="1" :max="60" /> 分钟
              </el-form-item>
              <el-form-item label="免打扰时段">
                <el-input v-model="capsForm.idleChat.quietStart" style="width: 100px" placeholder="22:00" />
                <span style="margin: 0 8px">至</span>
                <el-input v-model="capsForm.idleChat.quietEnd" style="width: 100px" placeholder="08:00" />
              </el-form-item>
              <el-form-item label="闲聊话题（每行一条，留空用内置）">
                <el-input v-model="capsTopics" type="textarea" :rows="4" />
              </el-form-item>
            </el-form>
          </div>
        </div>

        <div class="card card-pad" style="margin-top: 16px">
          <p class="section-title">自定义表情</p>
          <div class="row" style="gap: 8px; margin-bottom: 10px; align-items: center">
            <el-input v-model="emotionForm.name" placeholder="名称，如 欢迎" style="width: 160px" />
            <el-input v-model="emotionForm.expressionId" placeholder="表情标识，如 001blink" style="width: 200px" />
            <el-button type="primary" :loading="emotionSaving" @click="addEmotion">添加</el-button>
          </div>
          <el-table :data="emotions" size="small">
            <el-table-column prop="name" label="名称" width="160" />
            <el-table-column prop="expressionId" label="表情标识" />
            <el-table-column label="操作" width="100">
              <template #default="{ row }">
                <el-button link type="danger" @click="removeEmotion(row)">删除</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div class="muted" style="margin-top: 8px">表情标识来自机器人全量表情目录；设备每分钟同步，可由控制台或 /api/emotion 按名称触发。</div>
        </div>

        <div class="card card-pad" style="margin-top: 16px">
          <div class="between">
            <p class="section-title">设备自定义动作（覆盖 cus/* 缺口）</p>
            <el-button size="small" :loading="customLoading" @click="loadCustomActions">刷新</el-button>
          </div>
          <div class="muted">来自机器人 /sdcard/customize/actions，由 Companion 本地通道执行；充电或低电量时会被拒绝。</div>
          <el-table :data="customActions" size="small" max-height="260" style="margin-top: 8px">
            <el-table-column prop="name" label="动作" />
            <el-table-column prop="sizeText" label="大小" width="100" />
            <el-table-column label="格式" width="120">
              <template #default="{ row }">
                <span>{{ row.ubx ? 'UBX' : 'Legacy' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button link type="primary" :loading="customPlaying === row.name" @click="playCustom(row)">试播</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div v-if="customMsg" class="muted" style="margin-top: 6px">{{ customMsg }}</div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="AI 试跑" name="turn">
        <div class="grid grid-2">
          <div class="card card-pad">
            <p class="section-title">用「{{ device.persona?.name || '当前角色' }}」与知识试跑</p>
            <el-form label-position="top">
              <el-form-item label="问题">
                <el-input v-model="turnForm.text" type="textarea" :rows="4" placeholder="例如：优待证需要带哪些材料？" />
              </el-form-item>
              <el-form-item label="关联记忆（可选，填写当事人标识）">
                <el-input v-model="turnForm.personKey" placeholder="例如：张老兵" />
              </el-form-item>
              <el-checkbox v-if="!isAicontrol" v-model="turnForm.speak">合成语音并让机器人播放（Companion Qwen 语音）</el-checkbox>
              <div v-if="isAicontrol" class="card-desc">AIControl 试跑使用当前设备角色人设 + 服务端 LLM；真实语音由 AIControl 实时链路负责。</div>
              <div style="margin-top: 14px">
                <el-button type="primary" :loading="turnLoading" :disabled="!auth.can('hub:test')" @click="runTurn">开始试跑</el-button>
              </div>
            </el-form>
          </div>
          <div class="card card-pad">
            <p class="section-title">试跑结果</p>
            <div v-if="turnResult">
              <div class="chat-q">Q {{ turnForm.text }}</div>
              <div class="chat-a">{{ turnResult.reply }}</div>
              <div class="chat-meta">
                <span>模型 {{ turnResult.model }}</span>
                <span>检索 {{ turnResult.ragMode }}</span>
                <span>首字 {{ turnResult.metrics.ttftMs }}ms</span>
                <span>总耗时 {{ turnResult.metrics.totalMs }}ms</span>
                <span v-if="turnResult.workflow" class="warn">编排 {{ turnResult.workflow }}</span>
                <span v-if="turnResult.failover" class="warn">主备切换</span>
                <span v-if="turnResult.ttsProvider">TTS {{ turnResult.ttsProvider }}</span>
                <span v-if="turnResult.spoken" class="good">已让机器人播放</span>
                <span v-else-if="turnForm.speak" class="warn">未播放：SDK 不在线</span>
              </div>
              <div v-if="turnResult.tools?.length" style="margin-top: 8px">
                <el-tag
                  v-for="t in turnResult.tools" :key="t.name + t.latencyMs"
                  size="small" :type="t.ok ? 'success' : 'danger'" effect="plain"
                  style="margin: 0 6px 6px 0"
                >
                  工具 {{ t.name }} · {{ t.ok ? '成功' : '失败' }} · {{ t.latencyMs }}ms
                </el-tag>
              </div>
              <div v-if="turnResult.audioUrl" style="margin-top: 10px">
                <audio controls :src="proxyAudio(turnResult.audioUrl)" style="width: 100%"></audio>
              </div>
              <div v-if="turnResult.sources?.length" style="margin-top: 10px">
                <p class="section-title" style="margin-bottom: 6px">知识来源</p>
                <el-tag v-for="s in turnResult.sources" :key="s.title" size="small" effect="plain" style="margin: 0 6px 6px 0">
                  {{ s.title }} · {{ s.score }}
                </el-tag>
              </div>
              <el-alert v-if="turnResult.error" type="error" :closable="false" :title="turnResult.error" style="margin-top: 10px" />
            </div>
            <div v-else class="empty" style="padding: 30px 10px">
              <div class="empty-mark"><el-icon><MagicStick /></el-icon></div>
              <h3>等待试跑</h3>
              <p>试跑会记录到对话列表（含时延与知识来源），便于后续审计。</p>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="记忆" name="memory">
        <div class="card card-pad">
          <div class="toolbar">
            <div>
              <p class="card-title">记忆列表</p>
              <p class="card-desc">仅展示未撤回的记忆；删除即撤回，可审计</p>
            </div>
            <div class="spacer"></div>
            <el-input v-model="memoryForm.personKey" placeholder="当事人标识" style="width: 160px" />
            <el-input v-model="memoryForm.text" placeholder="记忆内容" style="width: 260px" />
            <el-checkbox v-model="memoryForm.consented">已授权</el-checkbox>
            <el-button type="primary" :disabled="!auth.can('memories:write')" @click="addMemory">新增</el-button>
            <el-button type="danger" plain :disabled="!auth.can('memories:write') || !memoryForm.personKey" @click="forgetPerson">遗忘此人</el-button>
          </div>
          <el-table :data="memories" size="small" empty-text="暂无记忆">
            <el-table-column prop="person_key" label="当事人" width="140" />
            <el-table-column prop="kind" label="类型" width="100">
              <template #default="{ row }">{{ row.kind === 'identity' ? '身份' : '情节' }}</template>
            </el-table-column>
            <el-table-column prop="text" label="内容" min-width="280" show-overflow-tooltip />
            <el-table-column label="授权" width="90">
              <template #default="{ row }"><el-tag size="small" :type="row.consented ? 'success' : 'info'">{{ row.consented ? '已授权' : '未标注' }}</el-tag></template>
            </el-table-column>
            <el-table-column label="时间" width="130">
              <template #default="{ row }">{{ fmt(row.created_at) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button size="small" type="danger" plain :disabled="!auth.can('memories:write')" @click="revokeMemory(row)">撤回</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="最近对话" name="turns">
        <div class="card card-pad">
          <el-table :data="turns" size="small" empty-text="暂无对话">
            <el-table-column label="时间" width="140">
              <template #default="{ row }">{{ fmt(row.ts) }}</template>
            </el-table-column>
            <el-table-column prop="user_text" label="问题" min-width="200" show-overflow-tooltip />
            <el-table-column prop="assistant_text" label="回复" min-width="300" show-overflow-tooltip />
            <el-table-column label="知识" width="80">
              <template #default="{ row }"><el-tag v-if="row.kb_hit" size="small" type="success">命中</el-tag><span v-else class="muted">-</span></template>
            </el-table-column>
            <el-table-column label="首字" width="90">
              <template #default="{ row }">{{ row.ttft_ms || '-' }} ms</template>
            </el-table-column>
            <el-table-column label="错误" min-width="160" show-overflow-tooltip>
              <template #default="{ row }"><span :class="row.error ? 'danger' : 'muted'">{{ row.error || '-' }}</span></template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="codeVisible" title="设备激活码" width="380px">
      <div style="text-align: center; padding: 8px 0 16px">
        <div class="muted" style="margin-bottom: 8px">请把 6 位激活码交给最终用户，在小程序「绑定设备」中兑换</div>
        <div class="mono" style="font-size: 38px; letter-spacing: 8px; font-weight: 700">{{ issuedCode.code }}</div>
        <div class="muted" style="margin-top: 8px">有效期至 {{ fmt(issuedCode.expiresAt) }}</div>
      </div>
      <template #footer><el-button type="primary" @click="codeVisible = false">知道了</el-button></template>
    </el-dialog>

    <el-dialog v-model="transferVisible" title="转移设备归属" width="460px">
      <el-form label-position="top">
        <el-form-item label="归属类型">
          <el-radio-group v-model="transfer.ownerType">
            <el-radio-button value="org">机构</el-radio-button>
            <el-radio-button value="user">个人</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="transfer.ownerType === 'org'" label="目标机构">
          <el-select v-model="transfer.orgId" style="width: 100%">
            <el-option v-for="o in orgs" :key="o.id" :label="`${o.name}（${o.typeLabel || o.type}）`" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="transfer.ownerType === 'user'" label="目标用户">
          <el-select v-model="transfer.appUserId" filterable style="width: 100%" placeholder="选择小程序用户">
            <el-option v-for="u in appUsers" :key="u.id" :label="`${u.nickname || '未命名'}（${u.openidTail || u.id}）`" :value="u.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="原因"><el-input v-model="transfer.reason" placeholder="转让/调拨/销售，选填" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="transferVisible = false">取消</el-button>
        <el-button type="primary" :loading="transferring" @click="submitTransfer">确认转移</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const route = useRoute();
const device = ref(null);
const binding = ref(null);
const turns = ref([]);
const memories = ref([]);
const versions = ref([]);
const scenes = ref([]);
const personas = ref([]);
const tab = ref('overview');
const refreshing = ref(false);
const publishing = ref(false);
const commandLoading = ref(false);
const turnLoading = ref(false);
const commandResult = ref(null);
const turnResult = ref(null);
const detailXiaozhi = ref(null);
const renameName = ref('');
const savingSettings = ref(false);
const lifecycleEvents = ref([]);
const codeVisible = ref(false);
const issuedCode = ref({});
const transferVisible = ref(false);
const transferring = ref(false);
const orgs = ref([]);
const appUsers = ref([]);
const transfer = reactive({ ownerType: 'org', orgId: null, appUserId: null, reason: '' });

const bindForm = reactive({ sceneId: null, personaId: null });
const command = reactive({ type: 'say', text: '', name: '', value: 0.6, what: 'audio', timeoutMs: 8000, turn: true, speak: true, toolName: '', toolArgs: '{}' });
const turnForm = reactive({ text: '', personKey: '', speak: false });
const memoryForm = reactive({ personKey: '', text: '', consented: true });
const settingsForm = reactive({ enabled: true, persona: '', voice: '', greeting: '' });
const capsForm = reactive({
  wake: { enabled: true, enEnabled: false },
  audio: { aec: 'hard' },
  idleChat: { enabled: false, quietStart: '22:00', quietEnd: '08:00' },
});
const capsWords = ref('');
const capsEnWords = ref('');
const customActions = ref([]);
const customMsg = ref('');
const customLoading = ref(false);
const customPlaying = ref('');
const capsTopics = ref('');
const capsSilenceMin = ref(10);
const capsSaving = ref(false);
const motionSaving = ref(false);
const motionOverrideChoice = ref('global');
const deviceMotion = reactive({ allowChargingMotion: false, global: false, deviceOverride: null, source: 'default' });
const motionSourceLabel = computed(() => {
  if (deviceMotion.source === 'device') return deviceMotion.deviceOverride ? '设备覆盖：允许' : '设备覆盖：禁止';
  if (deviceMotion.source === 'global') return '全局设置';
  return '默认安全值';
});
const emotions = ref([]);
const emotionForm = reactive({ name: '', expressionId: '' });
const emotionSaving = ref(false);
const remoteOn = ref(false);
const remoteStreamUrl = ref('');
const remote = reactive({ step: 2 });
const remoteStatus = ref(null);
const remoteError = ref('');
const health = ref(null);
const healthMsg = ref('');
let remoteHoldTimer = null;
let remoteHoldMax = null;
let remoteHoldDir = '';
let remoteStatusTimer = null;
let remoteInflight = false;
const isAicontrol = computed(() => device.value?.protocol === 'aicontrol');

const capabilityText = computed(() => {
  if (isAicontrol.value) return '实时语音 · MCP 工具 · 动作/表情';
  const c = device.value?.capability || {};
  const bits = [];
  if (c.servos) bits.push(`${c.servos} 舵机`);
  if (c.camera) bits.push('摄像头');
  if (c.face) bits.push('人脸');
  if (c.sdk) bits.push('SDK');
  if (c.shell) bits.push('Shell');
  if (c.calls4g) bits.push('4G');
  return bits.join(' · ') || '-';
});

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function proxyAudio(url) {
  const name = String(url || '').split('/').pop();
  return `/api/media/${name}`;
}

async function load() {
  const [data, life] = await Promise.all([
    api(`/api/devices/${route.params.id}`),
    api(`/api/devices/${route.params.id}/lifecycle`).catch(() => ({ events: [] })),
  ]);
  device.value = data.device;
  lifecycleEvents.value = life.events || [];
  binding.value = data.binding;
  turns.value = data.turns || [];
  memories.value = data.memories || [];
  versions.value = data.versions || [];
  detailXiaozhi.value = data.xiaozhi || null;
  bindForm.sceneId = data.binding?.scene_id || null;
  bindForm.personaId = data.binding?.persona_id || null;
  renameName.value = data.device?.name || '';
  Object.assign(settingsForm, data.settings || {});
  const motionData = data.motion || (data.device && data.device.motion) || {};
  Object.assign(deviceMotion, {
    allowChargingMotion: !!motionData.allowChargingMotion,
    global: !!motionData.global,
    deviceOverride: motionData.deviceOverride === true ? true : (motionData.deviceOverride === false ? false : null),
    source: motionData.source || 'default',
  });
  motionOverrideChoice.value = deviceMotion.deviceOverride === true ? 'allow' : (deviceMotion.deviceOverride === false ? 'deny' : 'global');
  const caps = data.settings?.caps || {};
  capsForm.wake.enabled = caps.wake?.enabled !== false;
  capsForm.wake.enEnabled = !!caps.wake?.enEnabled;
  capsWords.value = (caps.wake?.words || []).join('，');
  capsEnWords.value = (caps.wake?.enWords || []).join('，');
  capsForm.audio.aec = caps.audio?.aec || 'hard';
  capsForm.idleChat.enabled = !!caps.idleChat?.enabled;
  capsForm.idleChat.quietStart = caps.idleChat?.quietStart || '22:00';
  capsForm.idleChat.quietEnd = caps.idleChat?.quietEnd || '08:00';
  capsSilenceMin.value = Math.max(1, Math.round((caps.idleChat?.silenceMs || 600000) / 60000));
  capsTopics.value = (caps.idleChat?.topics || []).join('\n');
  try {
    const emo = await api(`/api/devices/${route.params.id}/emotions`);
    emotions.value = emo.emotions || [];
  } catch {
    emotions.value = [];
  }
  loadCustomActions();
  loadHealth();
}

async function loadHealth() {
  try {
    health.value = await api(`/api/devices/${route.params.id}/health`);
  } catch (e) {
    healthMsg.value = e.message;
  }
}

async function recoverMic() {
  healthMsg.value = '正在恢复麦克风…';
  try {
    const r = await api(`/api/devices/${route.params.id}/remote/mic`, {
      method: 'POST',
      body: { src: 0 },
    });
    healthMsg.value = r.ok ? '麦克风已恢复' : (r.error || '恢复失败');
    await loadHealth();
  } catch (e) {
    healthMsg.value = e.message;
  }
}

async function loadCustomActions() {
  customLoading.value = true;
  try {
    const r = await api(`/api/devices/${route.params.id}/custom-actions`);
    customActions.value = (r.actions || []).map((a) => Object.assign({}, a, {
      sizeText: a.size > 1024 ? `${(a.size / 1024).toFixed(1)} KB` : `${a.size} B`,
    }));
  } catch (e) {
    customMsg.value = e.message;
  } finally {
    customLoading.value = false;
  }
}

async function playCustom(row) {
  customPlaying.value = row.name;
  customMsg.value = '';
  try {
    const r = await api(`/api/devices/${route.params.id}/custom-action`, {
      method: 'POST',
      body: { name: row.name },
    });
    customMsg.value = r.ok ? `已执行 ${row.name}` : (r.error || '执行失败');
  } catch (e) {
    customMsg.value = e.message;
  } finally {
    customPlaying.value = '';
  }
}

async function addEmotion() {
  if (!emotionForm.name.trim() || !emotionForm.expressionId.trim()) {
    ElMessage.warning('请填写名称和表情标识');
    return;
  }
  emotionSaving.value = true;
  try {
    const r = await api(`/api/devices/${route.params.id}/emotions`, {
      method: 'POST',
      body: { name: emotionForm.name.trim(), expressionId: emotionForm.expressionId.trim() },
    });
    emotions.value = r.emotions || [];
    emotionForm.name = '';
    emotionForm.expressionId = '';
    ElMessage.success('已添加，设备将在 1 分钟内同步');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    emotionSaving.value = false;
  }
}

async function removeEmotion(row) {
  try {
    const r = await api(`/api/devices/${route.params.id}/emotions/${row.id}`, { method: 'DELETE' });
    emotions.value = r.emotions || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function toggleRemoteStream() {
  if (remoteOn.value) {
    remoteOn.value = false;
    remoteStreamUrl.value = '';
    if (remoteStatusTimer) { clearInterval(remoteStatusTimer); remoteStatusTimer = null; }
    stopRemote();
    return;
  }
  remoteOn.value = true;
  remoteStreamUrl.value = `/api/devices/${route.params.id}/remote/stream?ts=${Date.now()}`;
  fetchRemoteStatus();
  remoteStatusTimer = setInterval(fetchRemoteStatus, 3000);
}

async function fetchRemoteStatus() {
  try {
    remoteStatus.value = await api(`/api/devices/${route.params.id}/remote/status`);
  } catch {
    /* ignore */
  }
}

async function sendRemoteMove(dir) {
  if (remoteInflight) return;
  remoteInflight = true;
  try {
    const r = await api(`/api/devices/${route.params.id}/remote/move`, {
      method: 'POST',
      body: { dir, step: remote.step },
    });
    if (!r.ok) throw new Error(r.error || r.detail || '移动失败');
    remoteError.value = '';
  } catch (e) {
    remoteError.value = e.message;
    stopRemote();
  } finally {
    remoteInflight = false;
  }
}

function startRemote(dir) {
  if (!auth.can('devices:command') || remoteHoldDir) return;
  remoteHoldDir = dir;
  remoteError.value = '';
  sendRemoteMove(dir);
  remoteHoldTimer = setInterval(() => sendRemoteMove(dir), 900);
  remoteHoldMax = setTimeout(() => stopRemote(), 12000);
}

async function stopRemote() {
  remoteHoldDir = '';
  if (remoteHoldTimer) { clearInterval(remoteHoldTimer); remoteHoldTimer = null; }
  if (remoteHoldMax) { clearTimeout(remoteHoldMax); remoteHoldMax = null; }
  const deviceId = route.params.id || (device.value && device.value.id);
  if (!deviceId) return;
  try {
    await api(`/api/devices/${deviceId}/remote/stop`, { method: 'POST', body: {} });
  } catch {
    /* ignore */
  }
}

watch(tab, (value) => {
  if (value !== 'remote' && remoteOn.value) {
    toggleRemoteStream();
  }
});

onUnmounted(() => {
  stopRemote();
  if (remoteStatusTimer) { clearInterval(remoteStatusTimer); remoteStatusTimer = null; }
  if (remoteOn.value) remoteOn.value = false;
});

async function saveMotionPolicy() {
  motionSaving.value = true;
  try {
    const value = motionOverrideChoice.value === 'global' ? null : motionOverrideChoice.value === 'allow';
    const r = await api(`/api/devices/${route.params.id}/settings`, {
      method: 'POST',
      body: { settings: { allowChargingMotion: value } },
    });
    if (r.motion) {
      Object.assign(deviceMotion, {
        allowChargingMotion: !!r.motion.allowChargingMotion,
        global: !!r.motion.global,
        deviceOverride: r.motion.deviceOverride === true ? true : (r.motion.deviceOverride === false ? false : null),
        source: r.motion.source || 'default',
      });
    }
    const reload = r.reload || (Array.isArray(r.reloads) ? r.reloads[0] : null);
    if (reload && !reload.ok && !reload.skipped) {
      ElMessage.warning('设置已保存；Companion 离线，重载配置已忽略');
    } else {
      ElMessage.success(value === null ? '已清除设备覆盖，跟随全局设置' : '本设备充电动作设置已保存');
    }
    await load();
  } catch (e) {
    ElMessage.error(e.message || '保存失败');
  } finally {
    motionSaving.value = false;
  }
}

async function saveCaps() {
  capsSaving.value = true;
  try {
    const words = capsWords.value.split(/[，,、\s]+/).map((s) => s.trim()).filter(Boolean);
    const enWords = capsEnWords.value.split(/[，,]+/).map((s) => s.trim()).filter(Boolean);
    const topics = capsTopics.value.split('\n').map((s) => s.trim()).filter(Boolean);
    const caps = {
      wake: { enabled: capsForm.wake.enabled, words, enEnabled: capsForm.wake.enEnabled, enWords },
      audio: { aec: capsForm.audio.aec },
      idleChat: {
        enabled: capsForm.idleChat.enabled,
        silenceMs: capsSilenceMin.value * 60000,
        quietStart: capsForm.idleChat.quietStart,
        quietEnd: capsForm.idleChat.quietEnd,
        topics,
      },
    };
    const r = await api(`/api/devices/${route.params.id}/capabilities`, { method: 'POST', body: { caps } });
    capsWords.value = (r.settings?.caps?.wake?.words || []).join('，');
    ElMessage.success('能力设置已保存，设备将在 1 分钟内同步');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    capsSaving.value = false;
  }
}

async function saveAicontrolSettings() {
  savingSettings.value = true;
  try {
    await api(`/api/devices/${route.params.id}/settings`, { method: 'POST', body: { settings: { ...settingsForm } } });
    ElMessage.success('设置已保存');
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { savingSettings.value = false; }
}

async function renameAicontrol() {
  try {
    await api(`/api/devices/${route.params.id}`, { method: 'PATCH', body: { name: renameName.value } });
    ElMessage.success('名称已保存');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function toggleActivation() {
  try {
    await api(`/api/devices/${route.params.id}/activation`, { method: 'POST', body: { activated: !device.value.activated } });
    ElMessage.success('激活状态已更新');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function removeAicontrol() {
  try {
    await api(`/api/devices/${route.params.id}`, { method: 'DELETE' });
    ElMessage.success('设备已删除');
    window.history.back();
  } catch (e) { ElMessage.error(e.message); }
}

async function loadOptions() {
  const [s, p, o, u] = await Promise.all([
    api('/api/scenes'), api('/api/personas'), api('/api/orgs'), api('/api/app-users').catch(() => ({ users: [] })),
  ]);
  scenes.value = s.scenes || [];
  personas.value = p.personas || [];
  orgs.value = o.orgs || [];
  appUsers.value = u.users || [];
}

function statusLabel(s) {
  return s === 'inactive' ? '未激活' : s === 'lost' ? '已报失' : s === 'disabled' ? '已禁用' : '已激活';
}
function statusTag(s) {
  return s === 'active' ? 'success' : s === 'lost' ? 'danger' : s === 'disabled' ? 'info' : 'warning';
}
function ownerLabel() {
  if (device.value?.ownerType === 'user') return `个人：${device.value.ownerAppName || device.value.ownerAppUserId}`;
  if (device.value?.ownerType === 'org') return '机构资产';
  return '未归属';
}
function groupRoleLabel(r) {
  return r === 'leader' ? '组长' : r === 'backup' ? '备份' : '成员';
}
function eventLabel(e) {
  const map = {
    created: '登记', activation_code: '签发激活码', activate: '激活', transfer: '转移归属',
    disable: '禁用', enable: '启用', 'report-lost': '报失', recover: '恢复', unbind: '解绑',
  };
  return map[e] || e;
}

async function issueActivationCode() {
  try {
    const data = await api(`/api/devices/${route.params.id}/activation-code`, { method: 'POST', body: { ttlSeconds: 86400 } });
    issuedCode.value = data.code;
    codeVisible.value = true;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function runLifecycle(action) {
  let reason = '';
  if (action === 'disable' || action === 'report-lost') {
    try {
      const { value } = await ElMessageBox.prompt(`请填写${action === 'disable' ? '禁用' : '报失'}原因`, action === 'disable' ? '禁用设备' : '设备报失', {
        inputPlaceholder: '例如：设备故障返修 / 用户报失', inputPattern: /^.{2,200}$/, inputErrorMessage: '至少 2 个字',
      });
      reason = value;
    } catch { return; }
  }
  try {
    await api(`/api/devices/${route.params.id}/lifecycle`, { method: 'POST', body: { action, reason } });
    ElMessage.success('状态已更新');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function openTransfer() {
  Object.assign(transfer, {
    ownerType: 'org', orgId: device.value?.orgId || orgs.value[0]?.id || null,
    appUserId: appUsers.value[0]?.id || null, reason: '',
  });
  transferVisible.value = true;
}

async function submitTransfer() {
  if (transfer.ownerType === 'org' && !transfer.orgId) { ElMessage.warning('请选择目标机构'); return; }
  if (transfer.ownerType === 'user' && !transfer.appUserId) { ElMessage.warning('请选择目标用户'); return; }
  transferring.value = true;
  try {
    await api(`/api/devices/${route.params.id}/lifecycle`, {
      method: 'POST',
      body: { action: 'transfer', ownerType: transfer.ownerType, orgId: transfer.orgId, ownerAppUserId: transfer.appUserId, reason: transfer.reason },
    });
    ElMessage.success('归属已转移');
    transferVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { transferring.value = false; }
}

async function refresh() {
  refreshing.value = true;
  try {
    await api(`/api/devices/${route.params.id}/sync`, { method: 'POST', body: {} });
    await load();
    ElMessage.success('已刷新');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    refreshing.value = false;
  }
}

async function publish() {
  if (!bindForm.sceneId || !bindForm.personaId) { ElMessage.warning('请选择场景与角色'); return; }
  publishing.value = true;
  try {
    const r = await api('/api/bindings', {
      method: 'POST',
      body: { deviceId: Number(route.params.id), sceneId: bindForm.sceneId, personaId: bindForm.personaId },
    });
    ElMessage.success(`已发布 v${r.version}${r.hub?.ok ? '，数据面已同步' : '，数据面同步失败'}`);
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    publishing.value = false;
  }
}

async function sendCommand() {
  commandLoading.value = true;
  commandResult.value = null;
  try {
    const payload = {};
    if (command.type === 'say') payload.text = command.text;
    if (['action', 'expression', 'behavior'].includes(command.type)) payload.name = command.name;
    if (command.type === 'volume') payload.value = command.value;
    if (command.type === 'stop') payload.what = command.what;
    if (command.type === 'listen') { payload.timeoutMs = command.timeoutMs; payload.turn = command.turn; payload.speak = command.speak; }
    if (command.type === 'face') payload.timeoutMs = command.timeoutMs;
    if (command.type === 'tool') {
      let args = {};
      try { args = JSON.parse(command.toolArgs || '{}'); } catch { ElMessage.warning('工具参数不是合法 JSON'); commandLoading.value = false; return; }
      payload.name = command.toolName;
      payload.arguments = args;
    }
    commandResult.value = await api(`/api/devices/${route.params.id}/command`, {
      method: 'POST', body: { type: command.type, payload },
    });
    ElMessage.success('指令已下发');
    await load();
  } catch (e) {
    commandResult.value = { error: e.message, data: e.data };
    ElMessage.error(e.message);
  } finally {
    commandLoading.value = false;
  }
}

async function runTurn() {
  if (!turnForm.text.trim()) { ElMessage.warning('请输入问题'); return; }
  turnLoading.value = true;
  turnResult.value = null;
  try {
    turnResult.value = await api(`/api/devices/${route.params.id}/turn`, {
      method: 'POST',
      body: { text: turnForm.text.trim(), speak: isAicontrol.value ? false : turnForm.speak, personKey: turnForm.personKey.trim() },
    });
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    turnLoading.value = false;
  }
}

async function addMemory() {
  if (!memoryForm.personKey.trim() || !memoryForm.text.trim()) { ElMessage.warning('请填写当事人与内容'); return; }
  try {
    await api('/api/memories', {
      method: 'POST',
      body: { deviceId: Number(route.params.id), personKey: memoryForm.personKey.trim(), text: memoryForm.text.trim(), consented: memoryForm.consented, kind: 'episodic' },
    });
    ElMessage.success('已新增');
    memoryForm.text = '';
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function revokeMemory(row) {
  try {
    await api(`/api/memories/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已撤回');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function forgetPerson() {
  try {
    await ElMessageBox.confirm(`确认遗忘「${memoryForm.personKey}」在本设备的全部记忆？该操作不可恢复。`, '隐私操作确认', { type: 'warning' });
    const r = await api('/api/memories/forget', {
      method: 'POST', body: { deviceId: Number(route.params.id), personKey: memoryForm.personKey.trim() },
    });
    ElMessage.success(`已遗忘 ${r.revoked} 条`);
    await load();
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败');
  }
}

let es = null;
onMounted(async () => {
  try {
    await Promise.all([load(), loadOptions()]);
  } catch (e) {
    ElMessage.error(e.message);
  }
  es = new EventSource('/api/events');
  es.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'device.status' && msg.device?.sn === device.value?.sn) {
        device.value = { ...device.value, online: msg.device.online, sdkOnline: msg.device.sdkOnline, battery: msg.device.battery, charging: msg.device.charging, firmware: msg.device.firmware, statusText: msg.device.statusText, lastSeen: msg.device.lastSeen };
      }
    } catch { /* ignore */ }
  };
});
onUnmounted(() => { if (es) es.close(); });
watch(() => route.params.id, async () => {
  tab.value = 'overview';
  commandResult.value = null;
  turnResult.value = null;
  try { await load(); } catch (e) { ElMessage.error(e.message); }
});
</script>

<style scoped>
.remote-video-wrap {
  background: #000;
  border-radius: 10px;
  overflow: hidden;
  min-height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.remote-video { width: 100%; max-height: 420px; object-fit: contain; display: block; }
.remote-pad {
  display: grid;
  grid-template-columns: repeat(3, 64px);
  grid-template-rows: repeat(3, 64px);
  gap: 8px;
  justify-content: center;
  margin: 18px 0;
}
.remote-dir {
  border: 1px solid #d9d2c2;
  background: #fffdf7;
  border-radius: 12px;
  font-size: 20px;
  color: #33463d;
  cursor: pointer;
  user-select: none;
  touch-action: none;
}
.remote-dir:active { background: #e3efe9; }
.remote-dir:disabled { opacity: 0.45; cursor: not-allowed; }
.remote-dir.up { grid-area: 1 / 2; }
.remote-dir.left { grid-area: 2 / 1; }
.remote-dir.center { grid-area: 2 / 2; }
.remote-dir.right { grid-area: 2 / 3; }
.remote-dir.down { grid-area: 3 / 2; }
</style>
