<template>
  <div>
    <div v-if="mode !== 'config'" class="page-head">
      <div>
        <h2>AIControl 运行时</h2>
        <p>内置 AIControl 运行时：设备、知识、对话、模型/语音、日志与固件</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="loadAll">刷新</el-button>
    </div>

    <el-tabs v-model="tab" @tab-change="onTab">
      <el-tab-pane v-if="mode !== 'config'" label="总览" name="overview">
        <div class="grid grid-4">
          <div class="card stat accent"><div class="stat-label">设备在线</div><div class="stat-value">{{ state?.devices?.filter(d => d.online).length ?? '-' }}<span style="font-size:15px;opacity:.7"> / {{ state?.devices?.length ?? '-' }}</span></div><div class="stat-hint">OTA 次数 {{ otaTotal }} · 运行 {{ uptime }}</div></div>
          <div class="card stat"><div class="stat-label">24h 轮次</div><div class="stat-value">{{ state?.metrics?.turns24h ?? '-' }}</div><div class="stat-hint">ASR {{ state?.metrics?.avgAsrMs || 0 }}ms · 首字 {{ state?.metrics?.avgFirstTokenMs || 0 }}ms</div></div>
          <div class="card stat"><div class="stat-label">单轮 / 首帧</div><div class="stat-value">{{ state?.metrics?.avgTotalMs || 0 }}</div><div class="stat-hint">ms 单轮 · 首帧 {{ state?.metrics?.avgFirstAudioMs || 0 }}ms</div></div>
          <div class="card stat"><div class="stat-label">知识 / 缓存</div><div class="stat-value">{{ state?.knowledge?.docs ?? 0 }}</div><div class="stat-hint">片段 {{ state?.knowledge?.chunks ?? 0 }} · TTS {{ state?.ttsCache?.size ?? 0 }} 条</div></div>
        </div>
        <div class="grid grid-2" style="margin-top: 14px">
          <div class="card card-pad">
            <p class="section-title">实时会话</p>
            <el-table :data="state?.sessions || []" size="small" empty-text="无活动会话">
              <el-table-column prop="mac" label="MAC" width="170" />
              <el-table-column prop="state" label="状态" width="100" />
              <el-table-column prop="mode" label="模式" width="100" />
              <el-table-column prop="voiceEngine" label="语音" width="100" />
              <el-table-column label="MCP" width="90"><template #default="{ row }">{{ row.mcpReady ? row.mcpTools + ' 工具' : '-' }}</template></el-table-column>
              <el-table-column label="最近活动"><template #default="{ row }">{{ fmt(row.lastActivity) }}</template></el-table-column>
            </el-table>
          </div>
          <div class="card card-pad">
            <p class="section-title">供应商</p>
            <div v-if="state?.providers" style="display:flex;gap:8px;flex-wrap:wrap">
              <el-tag :type="state.providers.llm.keySet ? 'success' : 'danger'" effect="plain">LLM {{ state.providers.llm.model }}</el-tag>
              <el-tag :type="state.providers.tts.keySet ? 'success' : 'danger'" effect="plain">TTS {{ state.providers.tts.model }}</el-tag>
              <el-tag :type="state.providers.asr.keySet ? 'success' : 'danger'" effect="plain">ASR {{ state.providers.asr.model }}</el-tag>
              <el-tag type="info" effect="plain">语音引擎 {{ runtimeVoice }}</el-tag>
            </div>
            <p class="section-title" style="margin-top:16px">最近对话</p>
            <div v-for="t in state?.recentTurns || []" :key="t.ts" class="chat-line">
              <div class="chat-q">Q {{ t.user }}</div>
              <div class="chat-a">{{ t.assistant }}</div>
              <div class="chat-meta"><span>{{ t.mac }}</span><span>{{ fmt(t.ts) }}</span></div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane v-if="mode !== 'config'" label="设备" name="devices">
        <div class="card">
          <el-table :data="state?.devices || []" size="default" empty-text="暂无设备" @row-click="openDevice">
            <el-table-column label="设备" min-width="220">
              <template #default="{ row }">
                <span class="tag-dot" :style="{ background: row.online ? '#3e9c77' : '#a8423a' }"></span>
                <b>{{ row.name || '未命名' }}</b>
                <div class="mono muted">{{ row.mac }}</div>
              </template>
            </el-table-column>
            <el-table-column label="在线 / 会话" width="150">
              <template #default="{ row }">{{ row.online ? '在线' : '离线' }}<div class="muted" style="font-size:12px">{{ row.session ? row.session.state + ' · ' + row.session.mode : '无会话' }}</div></template>
            </el-table-column>
            <el-table-column prop="transport" label="通道" width="90" />
            <el-table-column label="版本" width="130"><template #default="{ row }">{{ row.appVersion || '-' }}<div class="muted" style="font-size:12px">{{ row.board || '' }}</div></template></el-table-column>
            <el-table-column label="OTA" width="80"><template #default="{ row }">{{ row.otaCount }}</template></el-table-column>
            <el-table-column label="最近心跳"><template #default="{ row }">{{ fmt(row.lastSeen) }}</template></el-table-column>
            <el-table-column label="操作" width="100"><template #default="{ row }"><el-button size="small" @click.stop="openDevice(row)">管理</el-button></template></el-table-column>
          </el-table>
        </div>

        <el-drawer v-model="deviceVisible" :title="detail?.device?.name || detail?.device?.mac || '设备详情'" size="760px">
          <template v-if="detail">
            <el-tabs v-model="deviceTab">
              <el-tab-pane label="设置" name="settings">
                <el-form label-position="top">
                  <div class="grid grid-2">
                    <el-form-item label="名称"><el-input v-model="renameName" /></el-form-item>
                    <el-form-item label="启用"><el-switch v-model="deviceForm.enabled" /></el-form-item>
                  </div>
                  <el-form-item label="人格 Prompt"><el-input v-model="deviceForm.persona" type="textarea" :rows="4" /></el-form-item>
                  <div class="grid grid-2">
                    <el-form-item label="专属音色">
                      <el-select v-model="deviceForm.voice" clearable filterable allow-create style="width:100%">
                        <el-option v-for="v in config?.tts?.voices || []" :key="v.id" :label="`${v.name}（${v.id}）`" :value="v.id" />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="开场白"><el-input v-model="deviceForm.greeting" /></el-form-item>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <el-button type="primary" @click="saveDeviceSettings">保存设置</el-button>
                    <el-button @click="renameDevice">保存名称</el-button>
                    <el-button @click="setActivation(!detail.device.activated)">{{ detail.device.activated ? '取消激活' : '标记激活' }}</el-button>
                    <el-popconfirm title="确认删除该设备？" @confirm="removeDevice">
                      <template #reference><el-button type="danger" plain>删除设备</el-button></template>
                    </el-popconfirm>
                  </div>
                </el-form>
                <p class="section-title" style="margin-top:18px">服务端播报</p>
                <div style="display:flex;gap:8px">
                  <el-input v-model="sayText" placeholder="要让机器人说的话" />
                  <el-button type="primary" :loading="saying" @click="say">播报</el-button>
                </div>
              </el-tab-pane>

              <el-tab-pane label="记忆" name="memory">
                <div class="toolbar">
                  <el-input v-model="memoryText" placeholder="新增记忆内容" style="width:260px" />
                  <el-button type="primary" @click="addMemory">新增</el-button>
                  <div class="spacer"></div>
                  <el-button type="danger" plain @click="clearMemories">清空全部</el-button>
                </div>
                <el-table :data="detail.memories || []" size="small">
                  <el-table-column prop="text" label="内容" min-width="360" show-overflow-tooltip />
                  <el-table-column prop="source" label="来源" width="100" />
                  <el-table-column label="时间" width="130"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
                  <el-table-column label="操作" width="90"><template #default="{ row }"><el-button size="small" type="danger" plain @click="removeMemory(row)">删除</el-button></template></el-table-column>
                </el-table>
              </el-tab-pane>

              <el-tab-pane label="工具" name="tools">
                <el-table :data="detail.tools || []" size="small">
                  <el-table-column prop="name" label="工具" width="220" />
                  <el-table-column prop="description" label="说明" min-width="280" show-overflow-tooltip />
                  <el-table-column label="操作" width="90"><template #default="{ row }"><el-button size="small" @click="pickTool(row)">调用</el-button></template></el-table-column>
                </el-table>
                <div v-if="toolForm.name" style="margin-top:12px">
                  <p class="section-title">调用 {{ toolForm.name }}</p>
                  <el-input v-model="toolForm.args" type="textarea" :rows="4" class="mono" placeholder='{"key":"value"}' />
                  <el-button type="primary" style="margin-top:8px" :loading="calling" @click="callTool">执行</el-button>
                  <pre v-if="toolResult" class="mono" style="white-space:pre-wrap;background:#f7f6f1;padding:10px;border-radius:8px;margin-top:10px">{{ JSON.stringify(toolResult, null, 2) }}</pre>
                </div>
              </el-tab-pane>

              <el-tab-pane label="最近对话" name="turns">
                <el-table :data="detail.turns || []" size="small">
                  <el-table-column label="时间" width="130"><template #default="{ row }">{{ fmt(row.ts) }}</template></el-table-column>
                  <el-table-column prop="user" label="问题" min-width="200" show-overflow-tooltip />
                  <el-table-column prop="assistant" label="回复" min-width="280" show-overflow-tooltip />
                  <el-table-column label="首字" width="80"><template #default="{ row }">{{ row.metrics?.firstTokenMs || '-' }}</template></el-table-column>
                </el-table>
              </el-tab-pane>
            </el-tabs>
          </template>
        </el-drawer>
      </el-tab-pane>

      <el-tab-pane v-if="mode !== 'config'" label="知识库" name="knowledge">
        <div class="toolbar">
          <el-input v-model="kbForm.title" placeholder="资料标题" style="width:220px" />
          <el-input v-model="kbForm.tags" placeholder="标签，逗号分隔" style="width:200px" />
          <input ref="kbFile" type="file" accept=".txt,.md" style="display:none" @change="onKbFile" />
          <el-button @click="kbFile.click()">导入 txt/md</el-button>
          <el-button type="primary" :loading="kbSaving" @click="addKb">新增资料</el-button>
          <div class="spacer"></div>
          <el-input v-model="kbSearchQ" placeholder="检索测试" style="width:220px" @keyup.enter="searchKb" />
          <el-button @click="searchKb">检索</el-button>
        </div>
        <el-form label-position="top">
          <el-form-item label="正文"><el-input v-model="kbForm.text" type="textarea" :rows="5" placeholder="粘贴资料内容；AIControl 将自动分块" /></el-form-item>
        </el-form>
        <div v-if="kbHits.length" class="card card-pad" style="margin-bottom:14px">
          <p class="section-title">检索结果</p>
          <div v-for="h in kbHits" :key="h.chunkId || h.docId" class="chat-line">
            <b>{{ h.title }}</b> <span class="muted" style="font-size:12px">分数 {{ h.score }}</span>
            <div class="chat-a muted">{{ h.text }}</div>
          </div>
        </div>
        <div class="card">
          <el-table :data="kbDocs" size="default" empty-text="知识库为空">
            <el-table-column prop="title" label="标题" min-width="240" />
            <el-table-column label="标签" min-width="160"><template #default="{ row }"><el-tag v-for="t in row.tags" :key="t" size="small" effect="plain" style="margin-right:4px">{{ t }}</el-tag></template></el-table-column>
            <el-table-column prop="chars" label="字数" width="90" />
            <el-table-column prop="chunkCount" label="片段" width="80" />
            <el-table-column label="时间" width="130"><template #default="{ row }">{{ fmt(row.createdAt) }}</template></el-table-column>
            <el-table-column label="操作" width="90"><template #default="{ row }"><el-popconfirm title="确认删除？" @confirm="removeKb(row)"><template #reference><el-button size="small" type="danger" plain>删除</el-button></template></el-popconfirm></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane v-if="mode !== 'config'" label="对话" name="conversations">
        <div class="toolbar">
          <el-select v-model="convMac" clearable placeholder="全部设备" style="width:220px" @change="loadHistory">
            <el-option v-for="d in state?.devices || []" :key="d.mac" :label="d.name || d.mac" :value="d.mac" />
          </el-select>
          <el-input-number v-model="convLimit" :min="10" :max="200" :step="10" @change="loadHistory" />
          <el-button @click="loadHistory">刷新</el-button>
          <div class="spacer"></div>
          <el-button :disabled="!convMac" @click="exportTurns">导出 NDJSON</el-button>
          <el-popconfirm title="确认清空该设备对话？" @confirm="clearTurns"><template #reference><el-button type="danger" plain :disabled="!convMac">清空</el-button></template></el-popconfirm>
        </div>
        <div class="card">
          <el-table :data="history" size="default" empty-text="暂无对话">
            <el-table-column type="expand">
              <template #default="{ row }">
                <div style="padding:4px 18px 14px">
                  <div class="chat-a">{{ row.assistant }}</div>
                  <div class="chat-meta">
                    <span>ASR {{ row.metrics?.asrMs || 0 }}ms</span>
                    <span>首字 {{ row.metrics?.firstTokenMs || 0 }}ms</span>
                    <span>总耗时 {{ row.metrics?.totalMs || 0 }}ms</span>
                    <span v-if="row.metrics?.sources?.length">来源 {{ row.metrics.sources.length }}</span>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.ts) }}</template></el-table-column>
            <el-table-column prop="mac" label="设备" width="170" />
            <el-table-column prop="user" label="问题" min-width="220" show-overflow-tooltip />
            <el-table-column prop="assistant" label="回复" min-width="320" show-overflow-tooltip />
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="配置" name="config">
        <div v-if="config">
          <div class="card card-pad">
            <p class="section-title">运行</p>
            <div class="grid grid-3">
              <el-form label-position="top"><el-form-item label="Public Host"><el-input v-model="config.server.publicHost" /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="HTTP 端口（由统一后端固定）"><el-input-number v-model="config.server.httpPort" :min="1" :max="65535" disabled /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="管理口令（留空不改）"><el-input v-model="adminToken" type="password" show-password :placeholder="config.admin?.tokenSet ? '已配置' : '未配置'" /></el-form-item></el-form>
            </div>
            <div class="grid grid-3" style="margin-top:10px">
              <el-form label-position="top"><el-form-item label="MQTT 端口"><el-input-number v-model="config.server.mqttPort" :min="1" :max="65535" /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="UDP 端口"><el-input-number v-model="config.server.udpPort" :min="1" :max="65535" /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="WS 令牌（留空不改）"><el-input v-model="config.ota.wsToken" type="password" show-password placeholder="设备 WS 鉴权" /></el-form-item></el-form>
            </div>
            <div style="display:flex;gap:16px;flex-wrap:wrap">
              <el-checkbox v-model="config.transports.ws">WS</el-checkbox>
              <el-checkbox v-model="config.transports.mqtt">MQTT</el-checkbox>
              <el-checkbox v-model="config.ota.activation">设备激活码</el-checkbox>
              <el-checkbox v-model="config.mqtt.requireSignature">MQTT 签名</el-checkbox>
            </div>
            <el-form label-position="top" style="margin-top:10px">
              <el-form-item label="全局提示词"><el-input v-model="config.prompt" type="textarea" :rows="4" /></el-form-item>
            </el-form>
          </div>

          <div class="grid grid-2" style="margin-top:14px">
            <div class="card card-pad">
              <p class="section-title">LLM</p>
              <el-form label-position="top">
                <el-form-item label="Base URL"><el-input v-model="config.llm.baseUrl" /></el-form-item>
                <el-form-item label="模型"><el-input v-model="config.llm.model" /></el-form-item>
                <el-form-item label="API Key（留空不改）"><el-input v-model="config.llm.apiKey" type="password" show-password :placeholder="config.llm.apiKeySet ? '已配置' : '未配置'" /></el-form-item>
                <div class="grid grid-2">
                  <el-form-item label="Temperature"><el-input-number v-model="config.llm.temperature" :min="0" :max="2" :step="0.1" /></el-form-item>
                  <el-form-item label="Max Tokens"><el-input-number v-model="config.llm.maxTokens" :min="64" :max="8192" :step="64" /></el-form-item>
                </div>
              </el-form>
            </div>
            <div class="card card-pad">
              <p class="section-title">ASR</p>
              <el-form label-position="top">
                <el-form-item label="URL"><el-input v-model="config.asr.url" /></el-form-item>
                <el-form-item label="模型"><el-input v-model="config.asr.model" /></el-form-item>
                <el-form-item label="API Key（留空不改）"><el-input v-model="config.asr.apiKey" type="password" show-password :placeholder="config.asr.apiKeySet ? '已配置' : '未配置'" /></el-form-item>
                <div class="grid grid-2">
                  <el-form-item label="语言"><el-input v-model="config.asr.language" /></el-form-item>
                  <el-form-item label="超时 ms"><el-input-number v-model="config.asr.timeoutMs" :min="3000" :max="120000" :step="1000" /></el-form-item>
                </div>
              </el-form>
            </div>
          </div>

          <div class="card card-pad" style="margin-top:14px">
            <p class="section-title">TTS</p>
            <div class="grid grid-2">
              <el-form label-position="top">
                <el-form-item label="Provider"><el-input v-model="config.tts.provider" /></el-form-item>
                <el-form-item label="WebSocket URL"><el-input v-model="config.tts.url" /></el-form-item>
                <el-form-item label="模型"><el-input v-model="config.tts.model" /></el-form-item>
                <el-form-item label="API Key（留空不改）"><el-input v-model="config.tts.apiKey" type="password" show-password :placeholder="config.tts.apiKeySet ? '已配置' : '未配置'" /></el-form-item>
              </el-form>
              <el-form label-position="top">
                <el-form-item label="默认音色">
                  <el-select v-model="config.tts.voice" filterable allow-create style="width:100%">
                    <el-option v-for="v in config.tts.voices || []" :key="v.id" :label="`${v.name}（${v.id}）`" :value="v.id" />
                  </el-select>
                </el-form-item>
                <el-form-item label="语速"><el-input-number v-model="config.tts.rate" :min="0.5" :max="2" :step="0.05" /></el-form-item>
                <el-form-item label="音量"><el-input-number v-model="config.tts.volume" :min="0" :max="100" /></el-form-item>
                <el-form-item label="语气指令"><el-input v-model="config.tts.instruction" /></el-form-item>
              </el-form>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <el-input v-model="ttsText" placeholder="试听文本" style="width:260px" />
              <el-button :loading="ttsLoading" @click="previewTts">试听</el-button>
              <audio v-if="ttsUrl" :src="ttsUrl" controls style="height:34px"></audio>
            </div>
          </div>

          <div class="card card-pad" style="margin-top:14px">
            <p class="section-title">实时语音</p>
            <div class="grid grid-3">
              <el-form label-position="top"><el-form-item label="引擎"><el-select v-model="config.voice.engine" style="width:100%"><el-option label="级联" value="cascade" /><el-option label="实时" value="realtime" /></el-select></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="实时模型"><el-input v-model="config.voice.realtime.model" /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="音色"><el-input v-model="config.voice.realtime.voice" /></el-form-item></el-form>
            </div>
            <div style="display:flex;gap:16px;flex-wrap:wrap">
              <el-checkbox v-model="config.voice.realtime.enabled">启用实时</el-checkbox>
              <el-checkbox v-model="config.voice.realtime.greeting">开场问候</el-checkbox>
              <span class="muted" style="font-size:12px">VAD</span>
              <el-input v-model="config.voice.realtime.turnDetection" style="width:160px" />
            </div>
          </div>

          <div class="card card-pad" style="margin-top:14px">
            <p class="section-title">对话后端（云班长 Open API）</p>
            <div class="grid grid-3">
              <el-form label-position="top"><el-form-item label="Provider"><el-select v-model="config.chat.provider" style="width:100%"><el-option label="本地 LLM" value="local" /><el-option label="云班长" value="cloud" /></el-select></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="Profile"><el-input v-model="config.chat.cloud.profileCode" /></el-form-item></el-form>
              <el-form label-position="top"><el-form-item label="Action Planner"><el-switch v-model="config.chat.cloud.actionPlanner" /></el-form-item></el-form>
            </div>
            <el-form label-position="top">
              <el-form-item label="Base URL"><el-input v-model="config.chat.cloud.baseUrl" /></el-form-item>
              <el-form-item label="API Key（留空不改）"><el-input v-model="config.chat.cloud.apiKey" type="password" show-password :placeholder="config.chat.cloud.apiKeySet ? '已配置' : '未配置'" /></el-form-item>
            </el-form>
          </div>

          <div class="card card-pad" style="margin-top:14px">
            <p class="section-title">知识 / 记忆 / 缓存</p>
            <div class="grid grid-3">
              <el-form label-position="top">
                <el-form-item label="知识库"><el-switch v-model="config.knowledge.enabled" /></el-form-item>
                <el-form-item label="TopK"><el-input-number v-model="config.knowledge.topK" :min="1" :max="10" /></el-form-item>
                <el-form-item label="最低分"><el-input-number v-model="config.knowledge.minScore" :min="0" :max="1" :step="0.05" /></el-form-item>
                <el-form-item label="注入上限字符"><el-input-number v-model="config.knowledge.maxInjectChars" :min="100" :max="5000" :step="100" /></el-form-item>
              </el-form>
              <el-form label-position="top">
                <el-form-item label="长期记忆"><el-switch v-model="config.memory.enabled" /></el-form-item>
                <el-form-item label="记忆注入条数"><el-input-number v-model="config.memory.maxInject" :min="0" :max="50" /></el-form-item>
              </el-form>
              <el-form label-position="top">
                <el-form-item label="TTS 缓存"><el-switch v-model="config.ttsCache.enabled" /></el-form-item>
                <el-form-item label="最大条数"><el-input-number v-model="config.ttsCache.maxItems" :min="0" :max="1000" /></el-form-item>
                <el-form-item label="最大字节"><el-input-number v-model="config.ttsCache.maxBytes" :min="0" :max="100000000" :step="1048576" /></el-form-item>
              </el-form>
            </div>
          </div>

          <div class="card card-pad" style="margin-top:14px">
            <p class="section-title">测试与缓存</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <el-button :loading="testing" @click="testProviders">测试供应商</el-button>
              <el-input v-model="chatTestText" placeholder="对话试跑" style="width:240px" />
              <el-button :loading="testingChat" @click="testChat">试跑</el-button>
              <el-button @click="clearTtsCache">清空 TTS 缓存</el-button>
              <input ref="fwFile" type="file" style="display:none" @change="onFwFile" />
              <input ref="asrFile" type="file" accept="audio/*" style="display:none" @change="onAsrFile" />
              <el-button :loading="asrLoading" @click="asrFile.click()">ASR 识别测试</el-button>
              <el-input v-model="fwVersion" placeholder="固件版本" style="width:140px" />
              <el-button @click="fwFile.click()">上传固件</el-button>
            </div>
            <pre v-if="testResult" class="mono" style="white-space:pre-wrap;background:#f7f6f1;padding:10px;border-radius:8px;margin-top:10px">{{ JSON.stringify(testResult, null, 2) }}</pre>
            <p v-if="state?.ttsCache" class="card-desc" style="margin-top:8px">TTS 缓存 {{ state.ttsCache.size }} 条 / {{ state.ttsCache.bytes }} 字节</p>
          </div>

          <div style="margin-top:14px;display:flex;gap:8px">
            <el-button type="primary" :loading="savingConfig" @click="saveConfig">保存全部配置</el-button>
            <span class="muted" style="font-size:12px">端口/传输变更需重启统一后端</span>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="日志" name="logs">
        <div class="toolbar">
          <el-button @click="toggleLogs">{{ logPaused ? '继续' : '暂停' }}</el-button>
          <el-button @click="logs = []">清空</el-button>
          <span class="muted" style="font-size:12px">{{ logs.length }} 行</span>
        </div>
        <pre class="mono" style="white-space:pre-wrap;background:#101a17;color:#cfe3d8;padding:12px;border-radius:8px;max-height:560px;overflow:auto">{{ logs.join('\n') }}</pre>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const props = defineProps({ mode: { type: String, default: 'full' } });
const auth = useAuth();
const tab = ref(props.mode === 'config' ? 'config' : 'overview');
const state = ref(null);
const config = ref(null);
const adminToken = ref('');
const kbDocs = ref([]);
const kbStats = ref({});
const kbForm = reactive({ title: '', tags: '', text: '' });
const kbSearchQ = ref('');
const kbHits = ref([]);
const kbSaving = ref(false);
const kbFile = ref(null);
const history = ref([]);
const convMac = ref('');
const convLimit = ref(50);
const deviceVisible = ref(false);
const deviceTab = ref('settings');
const detail = ref(null);
const renameName = ref('');
const deviceForm = reactive({ enabled: true, persona: '', voice: '', greeting: '' });
const sayText = ref('老班长您好，我是云班长。');
const saying = ref(false);
const memoryText = ref('');
const toolForm = reactive({ name: '', args: '{}' });
const toolResult = ref(null);
const calling = ref(false);
const testing = ref(false);
const testingChat = ref(false);
const testResult = ref(null);
const chatTestText = ref('请用一句话介绍你自己。');
const ttsText = ref('老班长您好，我是云班长。');
const ttsLoading = ref(false);
const ttsUrl = ref('');
const savingConfig = ref(false);
const fwFile = ref(null);
const asrFile = ref(null);
const asrLoading = ref(false);
const fwVersion = ref('');
const logs = ref([]);
const logPaused = ref(false);
let es = null;

const otaTotal = computed(() => (state.value?.devices || []).reduce((a, d) => a + (d.otaCount || 0), 0));
const uptime = computed(() => {
  const up = state.value?.stats?.uptimeMs || 0;
  return `${Math.round(up / 3600000)}h`;
});
const runtimeVoice = computed(() => state.value?.providers ? (config.value?.voice?.engine === 'realtime' ? config.value?.voice?.realtime?.model : config.value?.llm?.model) : '-');

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function loadAll() {
  try {
    const [s, c] = await Promise.all([api('/api/aicontrol/state'), api('/api/aicontrol/config')]);
    state.value = s;
    config.value = c;
    if (!config.value.server) config.value.server = {};
    if (!config.value.transports) config.value.transports = {};
    if (!config.value.ota) config.value.ota = {};
    if (!config.value.mqtt) config.value.mqtt = {};
    if (!config.value.voice) config.value.voice = {};
    if (!config.value.voice.realtime) config.value.voice.realtime = {};
    adminToken.value = '';
  } catch (e) { ElMessage.error(e.message); }
}

async function loadKnowledge() {
  try {
    const d = await api('/api/aicontrol/knowledge');
    kbDocs.value = d.docs || [];
    kbStats.value = d.stats || {};
  } catch (e) { ElMessage.error(e.message); }
}

async function loadHistory() {
  try {
    const d = await api(`/api/aicontrol/history?mac=${encodeURIComponent(convMac.value || '')}&limit=${convLimit.value}`);
    history.value = d.items || d.turns || [];
  } catch (e) { ElMessage.error(e.message); }
}

function onTab(name) {
  if (name === 'knowledge') loadKnowledge();
  if (name === 'conversations') loadHistory();
  if (name === 'logs') startLogs();
}

async function openDevice(row) {
  deviceTab.value = 'settings';
  try {
    const d = await api(`/api/aicontrol/device?mac=${encodeURIComponent(row.mac)}`);
    detail.value = d;
    renameName.value = d.device?.name || '';
    Object.assign(deviceForm, d.settings || {});
    deviceVisible.value = true;
  } catch (e) { ElMessage.error(e.message); }
}

async function saveDeviceSettings() {
  try {
    await api('/api/aicontrol/device/settings', { method: 'POST', body: { mac: detail.value.device.mac, settings: { ...deviceForm } } });
    ElMessage.success('设备设置已保存');
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function renameDevice() {
  try {
    await api('/api/aicontrol/rename', { method: 'POST', body: { mac: detail.value.device.mac, name: renameName.value } });
    ElMessage.success('名称已保存');
    await openDevice(detail.value.device);
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function setActivation(value) {
  try {
    await api('/api/aicontrol/device/activation', { method: 'POST', body: { mac: detail.value.device.mac, activated: value } });
    ElMessage.success('激活状态已更新');
    await openDevice(detail.value.device);
  } catch (e) { ElMessage.error(e.message); }
}

async function removeDevice() {
  try {
    await api(`/api/aicontrol/device?mac=${encodeURIComponent(detail.value.device.mac)}`, { method: 'DELETE' });
    ElMessage.success('设备已删除');
    deviceVisible.value = false;
    await loadAll();
  } catch (e) { ElMessage.error(e.message); }
}

async function say() {
  saying.value = true;
  try {
    await api('/api/aicontrol/say', { method: 'POST', body: { mac: detail.value.device.mac, text: sayText.value } });
    ElMessage.success('已下发播报');
  } catch (e) { ElMessage.error(e.message); } finally { saying.value = false; }
}

async function addMemory() {
  if (!memoryText.value.trim()) return;
  try {
    const r = await api('/api/aicontrol/memories', { method: 'POST', body: { mac: detail.value.device.mac, text: memoryText.value.trim() } });
    detail.value.memories = r.memories || detail.value.memories;
    memoryText.value = '';
    ElMessage.success('已新增');
  } catch (e) { ElMessage.error(e.message); }
}

async function removeMemory(row) {
  try {
    const r = await api('/api/aicontrol/memories', { method: 'DELETE', body: { mac: detail.value.device.mac, id: row.id } });
    detail.value.memories = r.memories || [];
  } catch (e) { ElMessage.error(e.message); }
}

async function clearMemories() {
  try {
    await api('/api/aicontrol/memories/clear', { method: 'POST', body: { mac: detail.value.device.mac } });
    detail.value.memories = [];
    ElMessage.success('已清空');
  } catch (e) { ElMessage.error(e.message); }
}

function pickTool(row) {
  toolForm.name = row.name;
  toolForm.args = '{}';
  toolResult.value = null;
}

async function callTool() {
  let args = {};
  try { args = JSON.parse(toolForm.args || '{}'); } catch { ElMessage.warning('参数不是合法 JSON'); return; }
  calling.value = true;
  try {
    toolResult.value = await api('/api/aicontrol/tool-call', { method: 'POST', body: { mac: detail.value.device.mac, name: toolForm.name, arguments: args } });
  } catch (e) { toolResult.value = { error: e.message }; } finally { calling.value = false; }
}

async function addKb() {
  if (!kbForm.title.trim() || !kbForm.text.trim()) { ElMessage.warning('标题与正文必填'); return; }
  kbSaving.value = true;
  try {
    await api('/api/aicontrol/knowledge', { method: 'POST', body: { title: kbForm.title, tags: kbForm.tags, text: kbForm.text } });
    ElMessage.success('资料已加入 AIControl 知识库');
    kbForm.title = ''; kbForm.tags = ''; kbForm.text = '';
    await loadKnowledge();
    await loadAll();
  } catch (e) { ElMessage.error(e.message); } finally { kbSaving.value = false; }
}

function onKbFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    kbForm.title = file.name.replace(/\.(txt|md)$/i, '');
    kbForm.text = String(reader.result || '');
    ElMessage.success('已载入文本');
  };
  reader.readAsText(file, 'utf-8');
  ev.target.value = '';
}

async function removeKb(row) {
  try {
    await api('/api/aicontrol/knowledge', { method: 'DELETE', body: { id: row.id } });
    ElMessage.success('已删除');
    await loadKnowledge();
  } catch (e) { ElMessage.error(e.message); }
}

async function searchKb() {
  if (!kbSearchQ.value.trim()) return;
  try {
    const d = await api('/api/aicontrol/knowledge/search', { method: 'POST', body: { query: kbSearchQ.value.trim(), topK: 5 } });
    kbHits.value = d.hits || [];
  } catch (e) { ElMessage.error(e.message); }
}

function exportTurns() {
  window.open(`/api/aicontrol/conversations/export?mac=${encodeURIComponent(convMac.value)}`, '_blank');
}

async function clearTurns() {
  try {
    await api(`/api/aicontrol/conversations?mac=${encodeURIComponent(convMac.value)}`, { method: 'DELETE' });
    ElMessage.success('已清空');
    await loadHistory();
  } catch (e) { ElMessage.error(e.message); }
}

async function saveConfig() {
  savingConfig.value = true;
  try {
    const payload = JSON.parse(JSON.stringify(config.value));
    for (const key of ['llm', 'asr', 'tts']) {
      delete payload[key].apiKeySet;
      delete payload[key].apiKeyLast4;
      if (!payload[key].apiKey) payload[key].apiKey = '';
    }
    if (payload.voice?.realtime) { delete payload.voice.realtime.apiKeySet; delete payload.voice.realtime.apiKeyLast4; }
    if (payload.chat?.cloud) { delete payload.chat.cloud.apiKeySet; delete payload.chat.cloud.apiKeyLast4; }
    if (payload.admin) { delete payload.admin.tokenSet; if (adminToken.value) payload.admin.token = adminToken.value; else delete payload.admin; }
    if (payload.mqtt) delete payload.mqtt.signatureKey;
    await api('/api/aicontrol/config', { method: 'POST', body: payload });
    ElMessage.success('配置已保存');
    adminToken.value = '';
    await loadAll();
  } catch (e) { ElMessage.error(e.message); } finally { savingConfig.value = false; }
}

async function testProviders() {
  testing.value = true;
  try { testResult.value = await api('/api/aicontrol/test-providers', { method: 'POST', body: {} }); } catch (e) { testResult.value = { error: e.message }; } finally { testing.value = false; }
}

async function testChat() {
  testingChat.value = true;
  try { testResult.value = await api('/api/aicontrol/test-chat', { method: 'POST', body: { text: chatTestText.value } }); } catch (e) { testResult.value = { error: e.message }; } finally { testingChat.value = false; }
}

async function previewTts() {
  ttsLoading.value = true;
  try {
    const blob = await api('/api/aicontrol/test-tts', { method: 'POST', body: { text: ttsText.value, voice: config.value?.tts?.voice }, blob: true });
    if (ttsUrl.value) URL.revokeObjectURL(ttsUrl.value);
    ttsUrl.value = URL.createObjectURL(blob);
  } catch (e) { ElMessage.error(e.message); } finally { ttsLoading.value = false; }
}

async function clearTtsCache() {
  try { await api('/api/aicontrol/tts-cache', { method: 'DELETE' }); ElMessage.success('已清空'); await loadAll(); } catch (e) { ElMessage.error(e.message); }
}

function onAsrFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  asrLoading.value = true;
  file.arrayBuffer().then(async (buf) => {
    try {
      const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      testResult.value = await api('/api/aicontrol/test-asr', { method: 'POST', body: { wavBase64: b64 } });
    } catch (e) { testResult.value = { error: e.message }; } finally { asrLoading.value = false; }
  });
  ev.target.value = '';
}

function onFwFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  if (!fwVersion.value) { ElMessage.warning('请先填写固件版本'); ev.target.value = ''; return; }
  file.arrayBuffer().then(async (buf) => {
    try {
      await api('/api/aicontrol/firmware', { method: 'POST', body: buf, rawBody: true, headers: { 'x-filename': encodeURIComponent(file.name), 'x-version': fwVersion.value, 'Content-Type': 'application/octet-stream' } });
      ElMessage.success('固件已上传');
      await loadAll();
    } catch (e) { ElMessage.error(e.message); }
  });
  ev.target.value = '';
}

function startLogs() {
  if (es) return;
  es = new EventSource('/api/aicontrol/logs');
  es.onmessage = (ev) => {
    if (logPaused.value) return;
    try {
      const e = JSON.parse(ev.data);
      logs.value.push(`[${new Date(e.ts || Date.now()).toLocaleTimeString()}] ${e.level || 'info'} ${e.message || ''}`);
      if (logs.value.length > 300) logs.value.splice(0, logs.value.length - 300);
    } catch { /* ignore */ }
  };
}

function toggleLogs() { logPaused.value = !logPaused.value; }

onMounted(() => { loadAll(); });
onUnmounted(() => { if (es) es.close(); });

</script>
