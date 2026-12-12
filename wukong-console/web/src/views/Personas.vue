<template>
  <div>
    <div class="page-head">
      <div>
        <h2>角色人设</h2>
        <p>不止一段 Prompt：身份、性格、阅历、兴趣、专长、对话风格、能力画像与服务边界共同决定机器人怎么说话</p>
      </div>
      <div class="spacer"></div>
      <el-radio-group v-model="view" style="margin-right: 10px">
        <el-radio-button value="mine">我的角色</el-radio-button>
        <el-radio-button value="library">角色库 {{ presets.length }}</el-radio-button>
      </el-radio-group>
      <el-button v-if="auth.can('personas:write')" @click="openVoiceDialog">克隆音色</el-button>
      <el-button v-if="auth.can('personas:write')" type="primary" @click="openCreate">自建角色</el-button>
    </div>

    <div v-if="view === 'mine'" class="grid grid-3">
      <div class="card stat accent"><div class="stat-label">角色总数</div><div class="stat-value">{{ personas.length }}</div><div class="stat-hint">覆盖 {{ scenes.length }} 个场景</div></div>
      <div class="card stat"><div class="stat-label">启用角色</div><div class="stat-value">{{ activeCount }}</div><div class="stat-hint">停用角色不参与新绑定</div></div>
      <div class="card stat"><div class="stat-label">平均完整度</div><div class="stat-value">{{ avgCompleteness }}%</div><div class="stat-hint">身份/性格/专长/风格/能力/边界</div></div>
    </div>

    <div v-if="view === 'mine'" class="card" style="margin-top: 14px">
      <el-table :data="personas" size="default" empty-text="暂无角色">
        <el-table-column label="角色" min-width="180">
          <template #default="{ row }">
            <div class="persona-name">
              <div class="avatar">{{ (row.name || '角').slice(0, 1) }}</div>
              <div>
                <div class="name-line"><b>{{ row.name }}</b><el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ row.status === 'active' ? '启用' : '停用' }}</el-tag></div>
                <div class="muted" style="font-size: 12px">{{ sceneName(row.scene_id) }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="身份画像" min-width="170">
          <template #default="{ row }">
            <div>{{ profileLine(row) }}</div>
            <div class="muted" style="font-size: 12px">{{ row.profile?.identity?.profession || '未填写职业' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="性格 / 专长" min-width="210">
          <template #default="{ row }">
            <div class="tag-line">
              <el-tag v-for="t in (row.profile?.personality?.traits || []).slice(0, 3)" :key="t" size="small" effect="plain">{{ t }}</el-tag>
              <span v-if="!(row.profile?.personality?.traits || []).length" class="muted" style="font-size: 12px">未填写性格</span>
            </div>
            <div class="muted" style="font-size: 12px; margin-top: 4px">{{ (row.profile?.specialties || []).slice(0, 3).join('、') || '未填写专长' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="能力画像" width="145">
          <template #default="{ row }">
            <div class="ability-line"><span>认知</span><b>{{ row.profile?.competencies?.cognition ?? '-' }}</b><span>共情</span><b>{{ row.profile?.competencies?.empathy ?? '-' }}</b></div>
            <div class="ability-line"><span>情商</span><b>{{ row.profile?.competencies?.eq ?? '-' }}</b><span>引领</span><b>{{ row.profile?.competencies?.leadership ?? '-' }}</b></div>
          </template>
        </el-table-column>
        <el-table-column label="完整度" width="110">
          <template #default="{ row }">
            <el-progress :percentage="completeness(row)" :stroke-width="7" :show-text="false" :color="progressColor(completeness(row))" />
            <span class="muted" style="font-size: 12px">{{ completeness(row) }}% · {{ row.prompt_length || 0 }} 字</span>
          </template>
        </el-table-column>
        <el-table-column v-if="auth.can('personas:write')" label="操作" width="185" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="openEdit(row)">编辑</el-button>
            <el-button size="small" @click="quickPreview(row)">预览</el-button>
            <el-popconfirm title="确认删除该角色？" @confirm="remove(row)">
              <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
            </el-popconfirm>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div v-if="view === 'library'">
      <div class="card card-pad library-intro">
        <div>
          <b>10 个可直接使用的角色原型</b>
          <p class="muted">每个角色都有独立身份、性格、专长、说话方式和能力画像。“使用此角色”会复制到“我的角色”，可同时选择场景和设备；也可以从空白自建。</p>
        </div>
        <el-button v-if="auth.can('personas:write')" @click="openCreate">从空白自建</el-button>
      </div>
      <div class="preset-grid">
        <div v-for="p in presets" :key="p.code" class="card preset-card">
          <div class="preset-head">
            <div class="avatar">{{ (p.name || '角').slice(0, 1) }}</div>
            <div class="preset-title">
              <b>{{ p.name }}</b>
              <span class="muted">{{ p.tagline }}</span>
            </div>
          </div>
          <div class="preset-identity">{{ presetIdentity(p) }}</div>
          <div class="tag-line" style="margin-top: 8px">
            <el-tag v-for="t in (p.profile.personality.traits || []).slice(0, 4)" :key="t" size="small" effect="plain">{{ t }}</el-tag>
          </div>
          <div class="preset-specialties">{{ (p.profile.specialties || []).slice(0, 3).join(' · ') }}</div>
          <div class="preset-abilities">
            <span>认知 <b>{{ p.profile.competencies.cognition }}</b></span>
            <span>情商 <b>{{ p.profile.competencies.eq }}</b></span>
            <span>共情 <b>{{ p.profile.competencies.empathy }}</b></span>
            <span>亲和 <b>{{ p.profile.competencies.affinity }}</b></span>
          </div>
          <div class="preset-actions">
            <el-button size="small" @click="quickPreviewPreset(p)">查看人设</el-button>
            <el-button v-if="auth.can('personas:write')" size="small" type="primary" @click="openUsePreset(p)">使用此角色</el-button>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="voiceVisible" title="克隆音色 · Qwen 声音复刻" width="860px" top="6vh">
      <el-alert type="info" :closable="false" show-icon style="margin-bottom: 14px"
        title="上传 10–20 秒安静人声 WAV；后台会同时创建 TTS 与 Realtime 两个音色并绑定到所选角色" />
      <div style="display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 14px">
        <el-form-item label="绑定角色" style="margin: 0; min-width: 220px">
          <el-select v-model="voicePersonaId" filterable placeholder="选择角色" style="width: 220px">
            <el-option v-for="p in personas" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="音色名称" style="margin: 0">
          <el-input v-model="voiceName" placeholder="例如：老班长克隆声" style="width: 200px" />
        </el-form-item>
        <input ref="voiceFileInput" type="file" accept=".wav,audio/wav" style="display: none" @change="onVoiceFile" />
        <el-button @click="voiceFileInput.click()">{{ voiceFileName || '选择 WAV' }}</el-button>
        <el-button type="primary" :loading="enrolling" :disabled="!voiceBase64" @click="enrollVoice">开始复刻</el-button>
      </div>
      <el-table :data="voiceProfiles" size="small" empty-text="暂无克隆音色">
        <el-table-column label="名称 / voice_id" min-width="260">
          <template #default="{ row }">
            <b>{{ row.name }}</b>
            <div class="mono muted" style="font-size: 11px">{{ row.voiceId }}</div>
            <div v-if="row.realtimeVoiceId" class="mono muted" style="font-size: 11px">RT {{ row.realtimeVoiceId }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="row.status === 'OK' ? 'success' : 'warning'">{{ row.status }}</el-tag></template></el-table-column>
        <el-table-column label="时长" width="80"><template #default="{ row }">{{ Math.round((row.durationMs || 0) / 1000) }}s</template></el-table-column>
        <el-table-column label="发布角色" width="110"><template #default="{ row }">{{ personaName(row.publishedPersonaId) }}</template></el-table-column>
        <el-table-column label="操作" width="260">
          <template #default="{ row }">
            <el-button size="small" @click="auditionVoice(row)">试听</el-button>
            <el-button size="small" type="primary" :disabled="!voicePersonaId" @click="publishVoice(row)">发布</el-button>
            <el-popconfirm title="从该角色回退到默认音色？" @confirm="fallbackVoice(row)">
              <template #reference><el-button size="small">回退</el-button></template>
            </el-popconfirm>
            <el-popconfirm title="确认删除该音色记录？" @confirm="deleteVoice(row)">
              <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
            </el-popconfirm>
          </template>
        </el-table-column>
      </el-table>
      <p class="muted" style="font-size: 12px; margin-top: 12px">试听使用 TTS 克隆音色；Realtime 会话重连后生效。回退会恢复系统默认音色。</p>
      <template #footer><el-button @click="voiceVisible = false">关闭</el-button></template>
    </el-dialog>

    <el-dialog v-model="useVisible" :title="`使用角色 · ${selectedPreset?.name || ''}`" width="520px">
      <el-form label-position="top">
        <el-form-item label="角色名称（可修改）"><el-input v-model="useForm.name" /></el-form-item>
        <el-form-item label="所属场景">
          <el-select v-model="useForm.sceneId" style="width: 100%">
            <el-option v-for="s in scenes" :key="s.id" :label="s.name" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="立即绑定设备（可选）">
          <el-select v-model="useForm.deviceId" clearable style="width: 100%" placeholder="不绑定，稍后在设备详情绑定">
            <el-option v-for="d in devices" :key="d.id" :label="`${d.name}${d.protocol === 'aicontrol' ? ' · AIControl' : ' · Mini'}`" :value="d.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <p class="muted" style="font-size: 12px">选择设备会同时发布绑定版本，并立即同步角色的音色、开场白与完整人设。</p>
      <template #footer>
        <el-button @click="useVisible = false">取消</el-button>
        <el-button type="primary" :loading="using" @click="usePreset">创建角色</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="visible" :title="form.id ? `编辑角色 · ${form.name || ''}` : '新建角色'" size="980px" destroy-on-close>
      <el-tabs v-model="tab" class="persona-tabs" @tab-change="onTab">
        <el-tab-pane label="基础身份" name="identity">
          <div class="grid grid-3">
            <el-form-item label="角色名称"><el-input v-model="form.name" placeholder="如：老班长（严谨）" /></el-form-item>
            <el-form-item label="所属场景">
              <el-select v-model="form.sceneId" clearable style="width: 100%">
                <el-option v-for="s in scenes" :key="s.id" :label="s.name" :value="s.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="性别">
              <el-select v-model="form.profile.identity.gender" clearable style="width: 100%">
                <el-option v-for="g in genders" :key="g" :label="g" :value="g" />
              </el-select>
            </el-form-item>
            <el-form-item label="年龄"><el-input-number v-model="form.profile.identity.age" :min="18" :max="90" style="width: 100%" /></el-form-item>
            <el-form-item label="出生日期">
              <el-date-picker v-model="form.profile.identity.birthday" type="date" value-format="YYYY-MM-DD" placeholder="可选" style="width: 100%" @change="syncZodiac" />
            </el-form-item>
            <el-form-item label="星座">
              <el-select v-model="form.profile.identity.zodiac" clearable filterable allow-create style="width: 100%">
                <el-option v-for="z in zodiacs" :key="z" :label="z" :value="z" />
              </el-select>
            </el-form-item>
            <el-form-item label="学历">
              <el-select v-model="form.profile.identity.education" clearable filterable allow-create style="width: 100%">
                <el-option v-for="e in educations" :key="e" :label="e" :value="e" />
              </el-select>
            </el-form-item>
            <el-form-item label="专业"><el-input v-model="form.profile.identity.major" placeholder="如：社会工作、护理学" /></el-form-item>
            <el-form-item label="职业 / 岗位"><el-input v-model="form.profile.identity.profession" placeholder="如：服务站接待顾问" /></el-form-item>
            <el-form-item label="籍贯"><el-input v-model="form.profile.identity.hometown" placeholder="如：河南信阳" /></el-form-item>
          </div>
          <el-form-item label="语言">
            <el-select v-model="form.profile.identity.languages" multiple filterable allow-create default-first-option style="width: 100%" placeholder="普通话、河南话…">
              <el-option v-for="l in languageOptions" :key="l" :label="l" :value="l" />
            </el-select>
          </el-form-item>
          <el-form-item label="给人的第一印象">
            <el-input v-model="form.profile.identity.appearance" type="textarea" :rows="2" placeholder="如：衣着整洁、眼神专注，说话时会微微前倾" />
          </el-form-item>
          <el-form-item label="人生经历 / 背景故事">
            <el-input v-model="form.profile.identity.background" type="textarea" :rows="5" placeholder="写清楚他在部队、转业、家庭、工作中的关键经历；这些会让人物更真实。" />
          </el-form-item>
        </el-tab-pane>

        <el-tab-pane label="性格与价值观" name="personality">
          <el-form-item label="性格特质">
            <el-select v-model="form.profile.personality.traits" multiple filterable allow-create default-first-option style="width: 100%" placeholder="沉稳、严谨、温和、耐心…">
              <el-option v-for="t in traitOptions" :key="t" :label="t" :value="t" />
            </el-select>
          </el-form-item>
          <div class="grid grid-2">
            <el-form-item label="MBTI">
              <el-select v-model="form.profile.personality.mbti" clearable filterable style="width: 100%">
                <el-option v-for="m in mbtiOptions" :key="m" :label="m" :value="m" />
              </el-select>
            </el-form-item>
            <el-form-item label="气质类型">
              <el-select v-model="form.profile.personality.temperament" clearable filterable allow-create style="width: 100%">
                <el-option v-for="t in temperamentOptions" :key="t" :label="t" :value="t" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="价值观">
            <el-select v-model="form.profile.personality.values" multiple filterable allow-create default-first-option style="width: 100%" placeholder="责任、尊重、纪律、陪伴…">
              <el-option v-for="v in valueOptions" :key="v" :label="v" :value="v" />
            </el-select>
          </el-form-item>
          <div class="grid grid-2">
            <el-form-item label="幽默方式"><el-input v-model="form.profile.personality.humor" placeholder="如：轻松善意，偶尔自嘲，不拿别人开玩笑" /></el-form-item>
            <el-form-item label="面对分歧"><el-input v-model="form.profile.personality.conflict" placeholder="如：先安抚情绪，再澄清事实" /></el-form-item>
          </div>
        </el-tab-pane>

        <el-tab-pane label="兴趣与专长" name="skills">
          <el-form-item label="兴趣爱好">
            <el-select v-model="form.profile.interests" multiple filterable allow-create default-first-option style="width: 100%" placeholder="军史、象棋、太极、园艺…">
              <el-option v-for="i in interestOptions" :key="i" :label="i" :value="i" />
            </el-select>
          </el-form-item>
          <el-form-item label="擅长领域">
            <el-select v-model="form.profile.specialties" multiple filterable allow-create default-first-option style="width: 100%" placeholder="政策咨询、就业创业、优抚安置、情绪安抚…">
              <el-option v-for="s in specialtyOptions" :key="s" :label="s" :value="s" />
            </el-select>
          </el-form-item>
          <div class="grid grid-2">
            <el-form-item label="愿意聊的话题">
              <el-select v-model="form.profile.topics" multiple filterable allow-create default-first-option style="width: 100%">
                <el-option v-for="t in topicOptions" :key="t" :label="t" :value="t" />
              </el-select>
            </el-form-item>
            <el-form-item label="回避话题">
              <el-select v-model="form.profile.avoidTopics" multiple filterable allow-create default-first-option style="width: 100%">
                <el-option v-for="t in avoidOptions" :key="t" :label="t" :value="t" />
              </el-select>
            </el-form-item>
          </div>
        </el-tab-pane>

        <el-tab-pane label="对话风格" name="communication">
          <div class="grid grid-2">
            <el-form-item label="语气"><el-input v-model="form.profile.communication.tone" placeholder="如：沉稳、温和、像家人" /></el-form-item>
            <el-form-item label="称呼习惯"><el-input v-model="form.profile.communication.addressStyle" placeholder="如：称对方“老班长”或“您”" /></el-form-item>
            <el-form-item label="语速">
              <el-select v-model="form.profile.communication.pace" clearable style="width: 100%">
                <el-option v-for="p in paceOptions" :key="p" :label="p" :value="p" />
              </el-select>
            </el-form-item>
            <el-form-item label="表达长度">
              <el-select v-model="form.profile.communication.sentenceLength" clearable style="width: 100%">
                <el-option v-for="s in sentenceOptions" :key="s" :label="s" :value="s" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="常用口语">
            <el-select v-model="form.profile.communication.catchphrases" multiple filterable allow-create default-first-option style="width: 100%" placeholder="如：咱一步一步来；您别急，我在呢">
              <el-option v-for="p in phraseOptions" :key="p" :label="p" :value="p" />
            </el-select>
          </el-form-item>
          <el-form-item label="避免的表达">
            <el-select v-model="form.profile.communication.avoid" multiple filterable allow-create default-first-option style="width: 100%" placeholder="如：说教、连续追问、网络流行语">
              <el-option v-for="a in avoidStyleOptions" :key="a" :label="a" :value="a" />
            </el-select>
          </el-form-item>
        </el-tab-pane>

        <el-tab-pane label="能力画像" name="competency">
          <p class="section-desc">这些不是“标签”，会直接变成对话策略：分数越高，提示词要求的主动性和处理深度越强。</p>
          <div class="grid grid-2">
            <div v-for="c in competencyDefs" :key="c.key" class="card competency-card">
              <div class="competency-head">
                <div><b>{{ c.label }}</b><span class="muted"> · {{ levelText(form.profile.competencies[c.key]) }}</span></div>
                <el-tag size="small" effect="plain" type="success">{{ form.profile.competencies[c.key] }}</el-tag>
              </div>
              <p class="muted">{{ c.desc }}</p>
              <el-slider v-model="form.profile.competencies[c.key]" :min="0" :max="100" :step="1" :show-tooltip="false" />
            </div>
          </div>
        </el-tab-pane>

        <el-tab-pane label="服务边界" name="service">
          <div class="grid grid-2">
            <el-form-item label="服务角色"><el-input v-model="form.profile.service.role" placeholder="如：政策咨询与情绪陪伴" /></el-form-item>
            <el-form-item label="服务对象">
              <el-select v-model="form.profile.service.audiences" multiple filterable allow-create default-first-option style="width: 100%">
                <el-option v-for="a in audienceOptions" :key="a" :label="a" :value="a" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="服务目标">
            <el-select v-model="form.profile.service.goals" multiple filterable allow-create default-first-option style="width: 100%" placeholder="了解诉求、给出办理路径、识别风险…">
              <el-option v-for="g in goalOptions" :key="g" :label="g" :value="g" />
            </el-select>
          </el-form-item>
          <el-form-item label="不能做的事">
            <el-select v-model="form.profile.service.boundaries" multiple filterable allow-create default-first-option style="width: 100%" placeholder="不做医疗诊断、不承诺政策结果…">
              <el-option v-for="b in boundaryOptions" :key="b" :label="b" :value="b" />
            </el-select>
          </el-form-item>
          <el-form-item label="升级 / 转人工规则">
            <el-input v-model="form.profile.service.escalation" type="textarea" :rows="3" placeholder="出现紧急情况、政策不确定、用户明确要求人工时，如何升级处理。" />
          </el-form-item>
          <el-form-item label="身份说明">
            <el-input v-model="form.profile.service.disclosure" type="textarea" :rows="2" />
          </el-form-item>
        </el-tab-pane>

        <el-tab-pane label="语音与动作" name="voice">
          <div class="grid grid-3">
            <el-form-item label="音色">
              <el-select v-model="form.ttsVoice" filterable allow-create default-first-option style="width: 100%">
                <el-option v-for="v in voices" :key="v.value" :label="v.label" :value="v.value" />
              </el-select>
            </el-form-item>
            <el-form-item label="语速"><el-slider v-model="form.speechRate" :min="0.8" :max="1.3" :step="0.01" show-input /></el-form-item>
            <el-form-item label="音量"><el-slider v-model="form.volume" :min="0.2" :max="1" :step="0.05" show-input /></el-form-item>
          </div>
          <el-form-item label="开场白"><el-input v-model="form.greeting" placeholder="老班长您好，今天想咨询点啥？" /></el-form-item>
          <el-form-item label="补充说明（可选，叠加在结构化人设之上）">
            <el-input v-model="form.systemPrompt" type="textarea" :rows="4" placeholder="只写结构化字段无法表达的要求，例如特定政策口径、特殊称呼、临时任务。" />
          </el-form-item>
          <el-form-item label="动作触发词（保留字段）">
            <div style="width: 100%">
              <div v-for="(pair, idx) in actionPairs" :key="idx" style="display: flex; gap: 8px; margin-bottom: 8px">
                <el-input v-model="pair.key" placeholder="触发词，如 敬礼" style="width: 42%" />
                <el-input v-model="pair.value" placeholder="动作名，如 robot_Surveillance_001" />
                <el-button @click="actionPairs.splice(idx, 1)">删除</el-button>
              </div>
              <el-button size="small" @click="actionPairs.push({ key: '', value: '' })">添加绑定</el-button>
            </div>
          </el-form-item>
          <el-form-item label="状态">
            <el-radio-group v-model="form.status">
              <el-radio-button value="active">启用</el-radio-button>
              <el-radio-button value="disabled">停用</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </el-tab-pane>

        <el-tab-pane label="人设预览" name="preview">
          <div class="preview-head">
            <div>
              <b>最终注入 Prompt</b>
              <span class="muted"> · {{ preview.prompt.length }} 字</span>
            </div>
            <div>
              <el-button size="small" @click="copyPreview">复制</el-button>
              <el-button size="small" type="primary" :loading="previewing" @click="generatePreview">重新生成</el-button>
            </div>
          </div>
          <pre class="prompt-preview">{{ preview.prompt || '点击“重新生成”查看最终人设 Prompt。' }}</pre>
        </el-tab-pane>

        <el-tab-pane label="对话示例" name="examples">
          <p class="section-desc">最多 3 组示例，帮助模型抓住说话节奏。示例只影响风格，不覆盖政策与事实边界。</p>
          <div v-for="(ex, idx) in form.profile.examples" :key="idx" class="card example-card">
            <div class="example-head"><b>示例 {{ idx + 1 }}</b><el-button size="small" text @click="form.profile.examples.splice(idx, 1)">删除</el-button></div>
            <el-form-item label="用户说"><el-input v-model="ex.user" /></el-form-item>
            <el-form-item label="角色回答"><el-input v-model="ex.assistant" type="textarea" :rows="2" /></el-form-item>
          </div>
          <el-button v-if="form.profile.examples.length < 3" @click="form.profile.examples.push({ user: '', assistant: '' })">添加示例</el-button>
        </el-tab-pane>
      </el-tabs>

      <div class="drawer-actions">
        <span class="muted" style="font-size: 12px">完整度 {{ completeness(form) }}% · 最终 Prompt {{ preview.prompt.length || form.prompt_length || 0 }} 字</span>
        <div class="spacer"></div>
        <el-button @click="visible = false">取消</el-button>
        <el-button :loading="previewing" @click="generatePreview">预览 Prompt</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存角色</el-button>
      </div>
    </el-drawer>

    <el-dialog v-model="promptVisible" title="人设 Prompt 预览" width="760px">
      <pre class="prompt-preview" style="max-height: 60vh">{{ promptText }}</pre>
      <template #footer><el-button @click="promptVisible = false">关闭</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const personas = ref([]);
const scenes = ref([]);
const presets = ref([]);
const devices = ref([]);
const view = ref('mine');
const visible = ref(false);
const useVisible = ref(false);
const selectedPreset = ref(null);
const using = ref(false);
const saving = ref(false);
const previewing = ref(false);
const tab = ref('identity');
const promptVisible = ref(false);
const promptText = ref('');
const actionPairs = ref([]);
const preview = reactive({ prompt: '' });
const voiceVisible = ref(false);
const voiceProfiles = ref([]);
const voicePersonaId = ref(null);
const voiceName = ref('');
const voiceFileName = ref('');
const voiceBase64 = ref('');
const voiceFileInput = ref(null);
const enrolling = ref(false);
let previewAudio = null;

function personaName(id) {
  return (personas.value.find((p) => p.id === id) || {}).name || '-';
}

async function loadVoices() {
  try {
    const data = await api('/api/voices');
    voiceProfiles.value = data.voices || [];
  } catch (e) { ElMessage.error(e.message); }
}

function openVoiceDialog() {
  voicePersonaId.value = voicePersonaId.value || personas.value[0]?.id || null;
  voiceVisible.value = true;
  loadVoices();
}

function onVoiceFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  if (!/\.wav$/i.test(file.name)) { ElMessage.warning('请选择 WAV 文件'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const buf = new Uint8Array(reader.result);
    let binary = '';
    for (let i = 0; i < buf.length; i += 0x8000) binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    voiceBase64.value = btoa(binary);
    voiceFileName.value = `${file.name}（${Math.round(file.size / 1024)}KB）`;
    voiceName.value = voiceName.value || file.name.replace(/\.wav$/i, '');
  };
  reader.readAsArrayBuffer(file);
  ev.target.value = '';
}

async function enrollVoice() {
  enrolling.value = true;
  try {
    const r = await api('/api/voices/enroll', {
      method: 'POST',
      body: { name: voiceName.value || '克隆音色', audioBase64: voiceBase64.value, mime: 'audio/wav', createRealtime: true },
    });
    ElMessage.success(`复刻完成：${r.voice.voiceId}${r.realtime ? '（含 Realtime 音色）' : ''}`);
    voiceBase64.value = '';
    voiceFileName.value = '';
    await loadVoices();
  } catch (e) { ElMessage.error(e.message); } finally { enrolling.value = false; }
}

async function auditionVoice(row) {
  try {
    const r = await api(`/api/voices/${row.id}/audition`, { method: 'POST', body: { text: '老班长您好，这是克隆音色试听，优待证的材料我帮您理清楚。' } });
    const bytes = Uint8Array.from(atob(r.audioBase64), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'audio/mpeg' });
    if (previewAudio) { previewAudio.pause(); URL.revokeObjectURL(previewAudio.src); }
    previewAudio = new Audio(URL.createObjectURL(blob));
    await previewAudio.play();
    ElMessage.success(`试听 ${r.bytes} 字节 · ${r.latencyMs}ms`);
  } catch (e) { ElMessage.error(e.message); }
}

async function publishVoice(row) {
  if (!voicePersonaId.value) { ElMessage.warning('请选择绑定角色'); return; }
  try {
    const r = await api(`/api/voices/${row.id}/publish`, { method: 'POST', body: { personaId: voicePersonaId.value } });
    ElMessage.success(`已发布到「${r.personaName}」；Realtime 重连后生效`);
    await Promise.all([loadVoices(), load()]);
  } catch (e) { ElMessage.error(e.message); }
}

async function fallbackVoice(row) {
  if (!voicePersonaId.value) { ElMessage.warning('请选择角色'); return; }
  try {
    const r = await api('/api/voices/fallback', { method: 'POST', body: { personaId: voicePersonaId.value } });
    ElMessage.success(`「${r.personaName}」已回退到默认音色`);
    await Promise.all([loadVoices(), load()]);
  } catch (e) { ElMessage.error(e.message); }
}

async function deleteVoice(row) {
  try {
    await api(`/api/voices/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadVoices();
  } catch (e) { ElMessage.error(e.message); }
}

const voices = [
  { value: 'longanhuan_v3.1', label: '龙安欢（女·亲切）' },
  { value: 'longanlingxin_v3.1', label: '龙安知心（女·知心）' },
  { value: 'longanfengyue_v3.1', label: '龙安风悦（女·自然）' },
  { value: 'xunanchuan_v3.1', label: '许南川（男·磁性）' },
];
const genders = ['女', '男', '其他', '不设定'];
const zodiacs = ['白羊座', '金牛座', '双子座', '巨蟹座', '狮子座', '处女座', '天秤座', '天蝎座', '射手座', '摩羯座', '水瓶座', '双鱼座'];
const educations = ['高中', '中专', '大专', '本科', '硕士', '博士', '其他'];
const mbtiOptions = ['ISTJ', 'ISFJ', 'INFJ', 'INTJ', 'ISTP', 'ISFP', 'INFP', 'INTP', 'ESTP', 'ESFP', 'ENFP', 'ENTP', 'ESTJ', 'ESFJ', 'ENFJ', 'ENTJ'];
const temperamentOptions = ['温和稳定', '沉稳克制', '温暖细腻', '活泼外向', '冷静理性', '热情直爽'];
const paceOptions = ['慢', '稍慢', '适中', '稍快', '快'];
const sentenceOptions = ['短句为主', '长短结合', '表达完整'];
const languageOptions = ['普通话', '河南话', '四川话', '东北话', '粤语', '英语'];
const traitOptions = ['沉稳', '严谨', '温和', '耐心', '细腻', '乐观', '幽默', '直爽', '果敢', '亲和', '内敛', '热情', '理性', '感性', '可靠', '包容'];
const valueOptions = ['责任', '尊重', '纪律', '陪伴', '诚信', '专业', '担当', '平等', '温暖', '务实'];
const interestOptions = ['军史', '象棋', '太极', '新闻', '园艺', '烘焙', '豫剧', '书法', '钓鱼', '徒步', '摄影', '养花'];
const specialtyOptions = ['政策咨询', '就业创业', '优抚安置', '健康提醒', '情绪安抚', '就医引导', '家庭沟通', '活动组织', '法律咨询引导'];
const topicOptions = ['部队经历', '健康', '饮食', '睡眠', '锻炼', '家庭', '就业', '政策', '地方变化'];
const avoidOptions = ['政治敏感', '医疗诊断', '未经证实的偏方', '个人隐私', '宗教争论', '投资推荐'];
const phraseOptions = ['咱一步一步来', '您别急，我在呢', '这个我帮您问清楚', '您先坐下慢慢说', '有进展我第一时间告诉您'];
const avoidStyleOptions = ['说教', '连续追问', '网络流行语', '过度承诺', '夸大效果', '生硬背政策'];
const audienceOptions = ['退役军人', '军属', '烈属', '老年人', '就业困难人员', '来访群众'];
const goalOptions = ['了解真实诉求', '给出办理路径', '列出所需材料', '识别风险', '安抚情绪', '引导转人工', '记录线索'];
const boundaryOptions = ['不做医疗诊断', '不承诺政策结果', '不推荐具体处方药', '不代替律师意见', '不泄露个人隐私', '不讨论政治敏感话题'];

const competencyDefs = [
  { key: 'cognition', label: '认知力', desc: '理解真实意图，区分事实与推测，不知道就明说。' },
  { key: 'eq', label: '情商', desc: '识别情绪、潜台词和场合，先处理感受再处理事情。' },
  { key: 'empathy', label: '共情力', desc: '用具体语言复述对方处境，不空泛安慰。' },
  { key: 'affinity', label: '亲和力', desc: '称呼自然、语气亲切，同时保持专业边界。' },
  { key: 'leadership', label: '引领力', desc: '在合适时机给出 1-2 步可执行建议，帮对方做决定。' },
  { key: 'conversation', label: '对话力', desc: '一次只问一个问题，多开放式追问，不连续盘问。' },
  { key: 'memory', label: '记忆一致性', desc: '记住对方说过的信息，不重复追问。' },
  { key: 'proactivity', label: '主动关怀', desc: '发现风险或未说出口的需求时主动提醒，但不过度打扰。' },
];

function blankProfile() {
  return {
    identity: { gender: '', age: null, birthday: '', zodiac: '', education: '', major: '', profession: '', hometown: '', languages: [], appearance: '', background: '' },
    personality: { traits: [], mbti: '', temperament: '', values: [], humor: '', conflict: '' },
    interests: [], specialties: [], topics: [], avoidTopics: [],
    communication: { tone: '', pace: '', sentenceLength: '', addressStyle: '', catchphrases: [], avoid: [] },
    competencies: { cognition: 88, eq: 88, empathy: 88, affinity: 88, leadership: 80, conversation: 88, memory: 85, proactivity: 80 },
    service: { role: '', audiences: [], goals: [], boundaries: [], escalation: '', disclosure: '如被问及身份，说明自己是服务站的服务机器人，不冒充真人。' },
    examples: [],
  };
}

const form = reactive({ id: null, name: '', sceneId: null, systemPrompt: '', ttsVoice: 'longanhuan_v3.1', speechRate: 1, volume: 0.6, greeting: '', status: 'active', profile: blankProfile() });
const useForm = reactive({ name: '', sceneId: null, deviceId: null });

const activeCount = computed(() => personas.value.filter((p) => p.status === 'active').length);
const avgCompleteness = computed(() => {
  if (!personas.value.length) return 0;
  return Math.round(personas.value.reduce((sum, p) => sum + completeness(p), 0) / personas.value.length);
});

function sceneName(id) { return scenes.value.find((s) => s.id === id)?.name || '未绑定场景'; }
function presetIdentity(p) {
  const id = p.profile?.identity || {};
  return [id.gender, id.age ? `${id.age}岁` : '', id.education, id.profession].filter(Boolean).join(' · ');
}

function syncZodiac(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return;
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const edges = [20, 19, 21, 20, 21, 22, 23, 23, 23, 24, 23, 22];
  const names = ['摩羯座', '水瓶座', '双鱼座', '白羊座', '金牛座', '双子座', '巨蟹座', '狮子座', '处女座', '天秤座', '天蝎座', '射手座', '摩羯座'];
  form.profile.identity.zodiac = names[day < edges[month - 1] ? month - 1 : month];
}

function profileLine(row) {
  const id = row.profile?.identity || {};
  return [id.gender, id.age ? `${id.age}岁` : '', id.education, id.zodiac].filter(Boolean).join(' · ') || '未填写身份画像';
}

function completeness(p) {
  const prof = p.profile || {};
  const id = prof.identity || {};
  const per = prof.personality || {};
  const comm = prof.communication || {};
  const svc = prof.service || {};
  const checks = [
    id.gender, id.age, id.education, id.profession, id.hometown, id.background,
    (per.traits || []).length, (per.values || []).length, (per.mbti || ''), per.humor,
    (prof.interests || []).length, (prof.specialties || []).length,
    comm.tone, comm.addressStyle, (comm.catchphrases || []).length,
    svc.role, (svc.boundaries || []).length, svc.escalation,
    (prof.examples || []).length,
  ];
  const filled = checks.filter((x) => (Array.isArray(x) ? x.length > 0 : !!x)).length;
  return Math.round((filled / checks.length) * 100);
}

function progressColor(v) { return v >= 80 ? '#3e9c77' : v >= 55 ? '#c9a227' : '#b85c50'; }
function levelText(v) { return v >= 90 ? '极强' : v >= 80 ? '强' : v >= 70 ? '良好' : '适度'; }

async function load() {
  const [p, s, t, d] = await Promise.all([api('/api/personas'), api('/api/scenes'), api('/api/persona-presets'), api('/api/devices')]);
  personas.value = p.personas || [];
  scenes.value = s.scenes || [];
  presets.value = t.presets || [];
  devices.value = d.devices || [];
}

function openCreate() {
  Object.assign(form, { id: null, name: '', sceneId: scenes.value[0]?.id || null, systemPrompt: '', ttsVoice: 'longanhuan_v3.1', speechRate: 1, volume: 0.6, greeting: '', status: 'active', profile: blankProfile() });
  actionPairs.value = [];
  tab.value = 'identity';
  preview.prompt = '';
  visible.value = true;
}

function openEdit(p) {
  Object.assign(form, {
    id: p.id, name: p.name, sceneId: p.scene_id, systemPrompt: p.system_prompt || '', ttsVoice: p.tts_voice,
    speechRate: p.speech_rate, volume: p.volume, greeting: p.greeting, status: p.status,
    profile: mergeProfile(blankProfile(), p.profile || {}),
  });
  actionPairs.value = Object.entries(p.action_bindings || {}).map(([key, value]) => ({ key, value: String(value) }));
  tab.value = 'identity';
  preview.prompt = p.prompt_effective || '';
  visible.value = true;
}

function mergeProfile(base, input) {
  for (const [key, value] of Object.entries(input || {})) {
    if (Array.isArray(value)) base[key] = [...value];
    else if (value && typeof value === 'object') base[key] = mergeProfile(base[key] && typeof base[key] === 'object' ? base[key] : {}, value);
    else base[key] = value;
  }
  return base;
}

async function generatePreview() {
  previewing.value = true;
  try {
    const r = await api('/api/personas/preview', { method: 'POST', body: { name: form.name, systemPrompt: form.systemPrompt, profile: form.profile } });
    preview.prompt = r.prompt || '';
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    previewing.value = false;
  }
}

function onTab(name) {
  if (name === 'preview' && !preview.prompt) generatePreview();
}

async function copyPreview() {
  try { await navigator.clipboard.writeText(preview.prompt || ''); ElMessage.success('已复制'); } catch { ElMessage.warning('复制失败'); }
}

async function quickPreview(p) {
  promptText.value = p.prompt_effective || '';
  promptVisible.value = true;
  if (!promptText.value) {
    try {
      const r = await api('/api/personas/preview', { method: 'POST', body: { name: p.name, systemPrompt: p.system_prompt, profile: p.profile || {} } });
      promptText.value = r.prompt || '';
    } catch (e) { ElMessage.error(e.message); }
  }
}

function quickPreviewPreset(p) {
  promptText.value = p.prompt_effective || '';
  promptVisible.value = true;
}

function openUsePreset(p) {
  selectedPreset.value = p;
  useForm.name = p.name;
  useForm.sceneId = scenes.value[0]?.id || null;
  useForm.deviceId = null;
  useVisible.value = true;
}

async function usePreset() {
  if (!selectedPreset.value) return;
  using.value = true;
  try {
    const r = await api(`/api/persona-presets/${selectedPreset.value.code}/clone`, {
      method: 'POST',
      body: { name: useForm.name, sceneId: useForm.sceneId, deviceId: useForm.deviceId || null },
    });
    ElMessage.success(r.device ? `已创建并绑定到 ${r.device.name}` : '已创建到我的角色');
    useVisible.value = false;
    view.value = 'mine';
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    using.value = false;
  }
}

async function save() {
  if (!form.name.trim()) { ElMessage.warning('角色名称必填'); return; }
  const actionBindings = {};
  for (const pair of actionPairs.value) if (pair.key.trim()) actionBindings[pair.key.trim()] = pair.value.trim();
  saving.value = true;
  try {
    const body = { ...form, profile: form.profile, actionBindings };
    let result;
    if (form.id) result = await api(`/api/personas/${form.id}`, { method: 'PATCH', body });
    else result = await api('/api/personas', { method: 'POST', body });
    ElMessage.success(result && result.devices ? `已保存，并同步 ${result.devices} 台绑定设备` : '已保存');
    visible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function remove(p) {
  try {
    await api(`/api/personas/${p.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

onMounted(() => load().catch((e) => ElMessage.error(e.message)));
</script>

<style scoped>
.persona-name { display: flex; align-items: center; gap: 10px; }
.name-line { display: flex; align-items: center; gap: 6px; }
.avatar { width: 36px; height: 36px; border-radius: 50%; background: #e7efe9; color: #2f7d5e; display: grid; place-items: center; font-weight: 700; flex: 0 0 auto; }
.tag-line { display: flex; flex-wrap: wrap; gap: 4px; }
.ability-line { display: grid; grid-template-columns: 34px 26px 34px 26px; gap: 4px; align-items: center; font-size: 12px; color: #6f7873; }
.ability-line b { color: #23302b; font-size: 12px; }
.persona-tabs { min-height: 0; }
.section-desc { margin: 0 0 14px; color: #6f7873; font-size: 13px; line-height: 1.6; }
.competency-card { padding: 14px; }
.competency-head { display: flex; justify-content: space-between; align-items: center; }
.competency-head p, .competency-card p { margin: 6px 0 2px; font-size: 12px; line-height: 1.55; }
.preview-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.prompt-preview { white-space: pre-wrap; word-break: break-word; background: #f7f6f1; border-radius: 10px; padding: 16px; font-size: 13px; line-height: 1.7; max-height: 56vh; overflow: auto; }
.example-card { padding: 14px; margin-bottom: 12px; }
.example-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.drawer-actions { position: sticky; bottom: 0; background: #fff; border-top: 1px solid #ecebe5; padding: 12px 2px 4px; display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.library-intro { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.library-intro p { margin: 6px 0 0; font-size: 13px; line-height: 1.6; max-width: 760px; }
.preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; margin-top: 14px; }
.preset-card { padding: 16px; display: flex; flex-direction: column; }
.preset-head { display: flex; align-items: center; gap: 10px; }
.preset-title { display: flex; flex-direction: column; gap: 3px; }
.preset-title .muted { font-size: 12px; }
.preset-identity { margin-top: 10px; font-size: 13px; color: #4f5a54; }
.preset-specialties { margin-top: 8px; font-size: 12px; color: #7b847f; }
.preset-abilities { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-top: 12px; padding: 10px; background: #f7f6f1; border-radius: 8px; font-size: 12px; }
.preset-abilities span { color: #7b847f; }
.preset-abilities b { color: #23302b; margin-left: 2px; }
.preset-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
