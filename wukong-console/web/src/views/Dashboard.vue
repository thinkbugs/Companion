<template>
  <div>
    <div class="page-head">
      <div>
        <h2>运营工作台</h2>
        <p>设备健康、AI 效能、内容与告警的全局视图</p>
      </div>
      <div class="spacer"></div>
      <el-radio-group v-model="range" size="small" @change="load">
        <el-radio-button :value="24">24 小时</el-radio-button>
        <el-radio-button :value="72">3 天</el-radio-button>
        <el-radio-button :value="168">7 天</el-radio-button>
      </el-radio-group>
      <el-button size="small" :loading="loading" @click="load">刷新</el-button>
    </div>

    <el-alert
      v-if="data && !data.hub.online"
      type="warning" show-icon :closable="false" style="margin-bottom: 14px"
      title="数据面 Hub 未连接"
      :description="data.hub.error || '请确认 hub 进程已启动（npm run hub），否则设备状态与试跑不可用。'"
    />

    <div class="grid grid-4">
      <div class="card stat accent">
        <div class="stat-label"><el-icon><Cpu /></el-icon>设备在线</div>
        <div class="stat-value">{{ data?.devices.online ?? '-' }}<span style="font-size: 15px; opacity: .7"> / {{ data?.devices.total ?? '-' }}</span></div>
        <div class="stat-hint">SDK 控制在线 {{ data?.devices.sdkOnline ?? 0 }} 台 · 低电量 {{ data?.devices.lowBattery ?? 0 }} 台</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><ChatDotRound /></el-icon>{{ rangeLabel }}对话轮次</div>
        <div class="stat-value">{{ data?.metrics.turns ?? '-' }}</div>
        <div class="stat-hint">失败 {{ data?.metrics.errors ?? 0 }} 轮 · 知识命中 {{ data?.metrics.kbHits ?? 0 }} 轮</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Collection /></el-icon>知识命中率</div>
        <div class="stat-value">{{ kbRate }}<span style="font-size: 15px; opacity: .7">%</span></div>
        <div class="stat-hint">已发布 {{ data?.kb.published ?? 0 }} 篇 · 待审 {{ data?.pendingKb ?? 0 }} 篇 · 向量/混合 {{ data?.metrics.vectorTurns ?? 0 }} 轮</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Timer /></el-icon>首字 / 单轮</div>
        <div class="stat-value">{{ data?.metrics.avgTtftMs ?? '-' }}</div>
        <div class="stat-hint">ms 首字 · 单轮 {{ data?.metrics.avgTotalMs ?? '-' }} ms · 工具调用 {{ data?.metrics.toolTurns ?? 0 }} 轮 · 主备切换 {{ data?.metrics.failoverTurns ?? 0 }} 轮</div>
      </div>
    </div>

    <div class="grid grid-4" style="margin-top: 14px">
      <div class="card stat">
        <div class="stat-label"><el-icon><TrendCharts /></el-icon>CRM 线索</div>
        <div class="stat-value">{{ data?.business.leadsTotal ?? 0 }}</div>
        <div class="stat-hint">新线索 {{ data?.business.leadsNew ?? 0 }} · 高意向 {{ data?.business.leadsHigh ?? 0 }}</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Service /></el-icon>转人工工单</div>
        <div class="stat-value">{{ data?.business.handoffsPending ?? 0 }}</div>
        <div class="stat-hint">待处理工单</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><Phone /></el-icon>通话</div>
        <div class="stat-value">{{ data?.business.callsTotal ?? 0 }}</div>
        <div class="stat-hint">接通 {{ data?.business.callsConnected ?? 0 }} · 累计 {{ Math.round((data?.business.callDurationSec ?? 0) / 60) }} 分钟</div>
      </div>
      <div class="card stat">
        <div class="stat-label"><el-icon><DocumentChecked /></el-icon>合规抽检</div>
        <div class="stat-value">{{ data?.business.reviewsPending ?? 0 }}</div>
        <div class="stat-hint">待判定 · 违规 {{ data?.business.reviewsViolation ?? 0 }} · 投递失败 {{ data?.business.deliveriesFailed ?? 0 }}</div>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px">
        <div>
          <p class="card-title">岗位运营</p>
          <p class="card-desc">{{ rangeLabel }}岗位会话、审批与工具质量（趋势为最近 7 天）</p>
        </div>
        <div style="flex: 1"></div>
        <el-tag size="small" effect="plain">共 {{ jmTotals.sessions }} 次会话</el-tag>
      </div>
      <div class="grid grid-4">
        <div class="card stat">
          <div class="stat-label"><el-icon><Collection /></el-icon>岗位会话</div>
          <div class="stat-value">{{ jmTotals.sessions }}</div>
          <div class="stat-hint">完成 {{ jmTotals.completed }} · 失败 {{ jmTotals.failed }}</div>
        </div>
        <div class="card stat">
          <div class="stat-label"><el-icon><CircleCheck /></el-icon>完成率</div>
          <div class="stat-value">{{ jmTotals.completionRatePct ?? 0 }}<span style="font-size: 15px; opacity: .7">%</span></div>
          <div class="stat-hint">completed / 全部会话</div>
        </div>
        <div class="card stat">
          <div class="stat-label"><el-icon><Timer /></el-icon>平均会话时长</div>
          <div class="stat-value">{{ fmtDuration(jmAvgDuration) }}</div>
          <div class="stat-hint">仅统计 completed 会话（ended-started）</div>
        </div>
        <div class="card stat">
          <div class="stat-label"><el-icon><DocumentChecked /></el-icon>审批通过率</div>
          <div class="stat-value">{{ jmApproval.ratePct ?? 0 }}<span style="font-size: 15px; opacity: .7">%</span></div>
          <div class="stat-hint">平均等待 {{ fmtDuration(jmApproval.avgWaitMs) }} · 待审批 {{ jobMetrics?.pendingApprovals ?? 0 }}</div>
        </div>
      </div>
      <div class="grid grid-2" style="margin-top: 12px">
        <div class="card card-pad">
          <p class="card-title">岗位表现</p>
          <p class="card-desc" style="margin-bottom: 8px">按岗位统计会话数 / 完成 / 失败 / 完成率</p>
          <div v-if="!jmTotals.sessions" class="empty" style="padding: 24px 10px">
            <div class="empty-mark"><el-icon><Collection /></el-icon></div>
            <h3>暂无岗位运营数据</h3>
            <p>当前范围还没有岗位会话；调整时间范围或启动一个岗位任务后查看。</p>
          </div>
          <el-table v-else :data="jobMetrics?.byJob || []" size="small">
            <el-table-column label="岗位" min-width="140">
              <template #default="{ row }">
                <b>{{ row.name }}</b>
                <div class="muted mono">{{ row.code }}</div>
              </template>
            </el-table-column>
            <el-table-column prop="sessions" label="会话" width="70" />
            <el-table-column prop="completed" label="完成" width="70" />
            <el-table-column prop="failed" label="失败" width="70" />
            <el-table-column label="完成率" width="90">
              <template #default="{ row }">{{ row.completionRatePct ?? 0 }}%</template>
            </el-table-column>
          </el-table>
        </div>
        <div class="card card-pad">
          <div style="display: flex; align-items: center; gap: 8px">
            <div>
              <p class="card-title">最近 7 天趋势</p>
              <p class="card-desc">每日会话数 / 完成数</p>
            </div>
            <div style="flex: 1"></div>
            <span class="jm-legend"><i class="jm-dot total"></i>会话</span>
            <span class="jm-legend"><i class="jm-dot done"></i>完成</span>
          </div>
          <div class="jm-trend">
            <div v-for="d in jmTrend" :key="d.date" class="jm-day">
              <div class="jm-bars">
                <div class="jm-bar total" :style="{ height: barHeight(d.sessions) }" :title="`${d.date} 会话 ${d.sessions}`"></div>
                <div class="jm-bar done" :style="{ height: barHeight(d.completed) }" :title="`${d.date} 完成 ${d.completed}`"></div>
              </div>
              <div class="jm-day-label">{{ String(d.date || '').slice(5) }}</div>
              <div class="jm-day-num">{{ d.sessions }}/{{ d.completed }}</div>
            </div>
          </div>
          <p v-if="!jmTotals.sessions" class="muted" style="font-size: 12px; margin: 6px 0 0; text-align: center">最近 7 天暂无岗位会话</p>
        </div>
      </div>
      <div class="grid grid-2" style="margin-top: 12px">
        <div class="card card-pad">
          <p class="card-title">审批统计</p>
          <p class="card-desc" style="margin-bottom: 8px">申请总数、通过 / 拒绝 / 超时与平均等待时长</p>
          <div class="jm-kv">
            <div class="jm-kv-item"><span>申请总数</span><b>{{ jmApproval.total || 0 }}</b></div>
            <div class="jm-kv-item"><span>通过</span><b class="good">{{ jmApproval.approved || 0 }}</b></div>
            <div class="jm-kv-item"><span>拒绝</span><b class="danger">{{ jmApproval.rejected || 0 }}</b></div>
            <div class="jm-kv-item"><span>超时</span><b class="warn">{{ jmApproval.expired || 0 }}</b></div>
            <div class="jm-kv-item"><span>待审批</span><b>{{ jobMetrics?.pendingApprovals ?? 0 }}</b></div>
            <div class="jm-kv-item"><span>平均等待</span><b>{{ fmtDuration(jmApproval.avgWaitMs) }}</b></div>
          </div>
          <p v-if="!jmApproval.total" class="muted" style="font-size: 12px; margin: 6px 0 0">当前范围暂无审批记录</p>
        </div>
        <div class="card card-pad">
          <p class="card-title">工具失败（按工具）</p>
          <p class="card-desc" style="margin-bottom: 8px">调用总数 / 失败 / 拒绝 / 错误率</p>
          <div v-if="!jmToolErrors.length" class="empty" style="padding: 20px 10px">
            <div class="empty-mark"><el-icon><Service /></el-icon></div>
            <h3>暂无工具调用</h3>
            <p>岗位执行工具后，这里会汇总失败次数与错误率。</p>
          </div>
          <el-table v-else :data="jmToolErrors" size="small">
            <el-table-column prop="tool" label="工具" min-width="110" />
            <el-table-column prop="total" label="调用" width="70" />
            <el-table-column prop="failed" label="失败" width="70" />
            <el-table-column prop="denied" label="拒绝" width="70" />
            <el-table-column label="错误率" width="90">
              <template #default="{ row }">{{ row.errorRatePct ?? 0 }}%</template>
            </el-table-column>
          </el-table>
        </div>
      </div>

      <div class="card card-pad" style="margin-top: 12px">
        <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 10px">
          <div>
            <p class="card-title">预算 / 熔断 / 估算成本</p>
            <p class="card-desc">任务级工具调用、时长与成本预算；成本为配置权重估算（估算成本单位），不接真实计费</p>
          </div>
          <div style="flex: 1"></div>
          <el-tag size="small" effect="plain">{{ jmBudgetTotals.sessionsWithBudget || 0 }} 次会话记录预算</el-tag>
        </div>
        <div class="grid grid-4">
          <div class="card stat">
            <div class="stat-label"><el-icon><Service /></el-icon>工具调用数</div>
            <div class="stat-value">{{ jmBudgetTotals.toolCalls || 0 }}</div>
            <div class="stat-hint">平均工具预算利用率 {{ fmtPct(jmBudgetTotals.avgToolCallUtilization) }}</div>
          </div>
          <div class="card stat">
            <div class="stat-label"><el-icon><Coin /></el-icon>估算成本（估算成本单位）</div>
            <div class="stat-value">{{ fmtNum(jmBudgetTotals.costUnits) }}</div>
            <div class="stat-hint">配置权重估算，不接真实计费 · 平均成本预算利用率 {{ fmtPct(jmBudgetTotals.avgCostUtilization) }}</div>
          </div>
          <div class="card stat">
            <div class="stat-label"><el-icon><Timer /></el-icon>平均活跃时长利用率</div>
            <div class="stat-value">{{ fmtPct(jmBudgetTotals.avgDurationUtilization) }}</div>
            <div class="stat-hint">活跃 {{ fmtDuration(jmBudgetTotals.avgActiveDurationMs) }} · 墙钟 {{ fmtDuration(jmBudgetTotals.avgWallDurationMs) }}</div>
          </div>
          <div class="card stat">
            <div class="stat-label"><el-icon><Warning /></el-icon>熔断次数</div>
            <div class="stat-value">{{ jmBudgetTotals.circuitBreakerTrips || 0 }}</div>
            <div class="stat-hint">预算超限 {{ jmBudgetTotals.budgetExceeded || 0 }} · 时长超限 {{ jmBudgetTotals.durationExceeded || 0 }}</div>
          </div>
        </div>
        <div class="grid grid-2" style="margin-top: 12px">
          <div class="card card-pad">
            <p class="card-title">当前预算配置（只读）</p>
            <p class="card-desc" style="margin-bottom: 8px">来自 /api/job-budget；时长上限按活跃时长计算（暂停、审批、离线等待不计入）</p>
            <div v-if="!jmBudgetSettings" class="muted" style="font-size: 12px">预算配置暂不可用</div>
            <template v-else>
              <div class="jm-kv">
                <div class="jm-kv-item"><span>最大工具调用数</span><b>{{ jmBudgetSettings.maxToolCalls ?? '—' }}</b></div>
                <div class="jm-kv-item"><span>最大活跃时长</span><b>{{ fmtDuration(jmBudgetSettings.maxDurationMs) }}</b></div>
                <div class="jm-kv-item"><span>最大估算成本（估算成本单位）</span><b>{{ fmtNum(jmBudgetSettings.maxCostUnits) }}</b></div>
                <div class="jm-kv-item"><span>熔断阈值</span><b>{{ jmBudgetSettings.failureThreshold ?? '—' }} 次</b></div>
                <div class="jm-kv-item"><span>视觉估算权重（估算成本单位）</span><b>{{ jmBudgetSettings.visionCostUnits ?? '—' }}</b></div>
                <div class="jm-kv-item"><span>超限 / 熔断策略</span><b>{{ jmBudgetSettings.failurePolicy === 'pause' ? '暂停等待' : jmBudgetSettings.failurePolicy === 'fail' ? '失败终止' : (jmBudgetSettings.failurePolicy || '—') }}</b></div>
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px">
                <el-tag v-for="(v, k) in (jmBudgetSettings.toolCosts || {})" :key="k" size="small" effect="plain" type="info">{{ k }}: {{ v }}</el-tag>
              </div>
              <p class="muted" style="font-size: 12px; margin: 8px 0 0">成本权重仅用于预算估算，不代表真实金额或第三方计费。</p>
            </template>
          </div>
          <div class="card card-pad">
            <p class="card-title">工具调用与估算成本（按工具）</p>
            <p class="card-desc" style="margin-bottom: 8px">调用数 / 失败 / 估算成本单位（配置权重估算）</p>
            <div v-if="!jmBudgetTools.length" class="empty" style="padding: 20px 10px">
              <div class="empty-mark"><el-icon><Coin /></el-icon></div>
              <h3>暂无工具成本数据</h3>
              <p>岗位执行工具后，这里会按工具汇总调用数与估算成本单位。</p>
            </div>
            <el-table v-else :data="jmBudgetTools" size="small" max-height="240">
              <el-table-column prop="tool" label="工具" min-width="110" />
              <el-table-column prop="calls" label="调用" width="64" />
              <el-table-column prop="failed" label="失败" width="64" />
              <el-table-column label="估算成本单位" width="110">
                <template #default="{ row }">{{ fmtNum(row.estimatedCostUnits) }}</template>
              </el-table-column>
              <el-table-column label="单次均值" width="86">
                <template #default="{ row }">{{ fmtNum(row.avgCostUnitsPerCall) }}</template>
              </el-table-column>
            </el-table>
          </div>
        </div>
        <div class="card card-pad" style="margin-top: 12px">
          <p class="card-title">会话预算明细（按会话）</p>
          <p class="card-desc" style="margin-bottom: 8px">最近 {{ jmBudgetSessions.length }} 条（最多展示 20 条）；利用率为已用 / 上限；活跃时长不含暂停、审批与离线挂起等待</p>
          <div v-if="!jmBudgetSessions.length" class="empty" style="padding: 20px 10px">
            <div class="empty-mark"><el-icon><Timer /></el-icon></div>
            <h3>暂无会话预算数据</h3>
            <p>当前范围还没有带预算统计的岗位会话。</p>
          </div>
          <el-table v-else :data="jmBudgetSessions" size="small" max-height="320">
            <el-table-column label="岗位 / 会话" min-width="150">
              <template #default="{ row }">
                <b>{{ row.jobName || row.jobCode || '—' }}</b>
                <div class="muted mono">{{ shortId(row.sessionId) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <span>{{ row.status || '—' }}</span>
                <span v-if="row.circuitOpen" class="danger"> · 熔断中</span>
              </template>
            </el-table-column>
            <el-table-column label="工具调用 / 上限" width="120">
              <template #default="{ row }">
                {{ row.toolCalls ?? '—' }} / {{ row.maxToolCalls ?? '—' }}
                <div class="muted">{{ fmtPct(row.toolCallUtilization) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="估算成本 / 上限" width="130">
              <template #default="{ row }">
                {{ fmtNum(row.costUnits) }} / {{ fmtNum(row.maxCostUnits) }}
                <div class="muted">{{ fmtPct(row.costUtilization) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="活跃 / 墙钟时长" width="150">
              <template #default="{ row }">
                {{ fmtDuration(row.activeDurationMs) }} / {{ fmtDuration(row.wallDurationMs) }}
                <div class="muted">{{ fmtPct(row.durationUtilization) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="熔断" width="64">
              <template #default="{ row }">{{ row.circuitBreakerTrips ?? 0 }}</template>
            </el-table-column>
            <el-table-column label="超限" width="96">
              <template #default="{ row }">
                <span v-if="row.budgetExceeded" class="danger">预算超限</span>
                <span v-else-if="row.durationExceeded" class="danger">时长超限</span>
                <span v-else class="muted">—</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <p v-if="jobMetrics && !jmBudgetTotals.sessions" class="muted" style="font-size: 12px; margin: 8px 0 0">当前范围暂无岗位会话，预算指标显示为空状态。</p>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top: 14px">
      <div class="card card-pad span-2">
        <div style="display: flex; align-items: center">
          <div>
            <p class="card-title">对话趋势</p>
            <p class="card-desc">{{ rangeLabel }}轮次、知识命中与失败分布</p>
          </div>
          <div style="flex: 1"></div>
          <el-tag size="small" effect="plain">共 {{ data?.metrics.turns ?? 0 }} 轮</el-tag>
        </div>
        <div ref="chartEl" class="trend-chart"></div>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top: 14px">
      <div class="card card-pad">
        <div style="display: flex; align-items: center; margin-bottom: 8px">
          <div>
            <p class="card-title">最近对话</p>
            <p class="card-desc">来自真实设备与运营试跑</p>
          </div>
          <div style="flex: 1"></div>
          <router-link to="/conversations" style="font-size: 12px">全部</router-link>
        </div>
        <div v-if="!data?.recentTurns.length" class="empty">
          <div class="empty-mark"><el-icon><ChatLineRound /></el-icon></div>
          <h3>还没有对话</h3>
          <p>在设备详情里发起一次“试跑”，或让机器人在线后对话，数据会实时汇总到这里。</p>
        </div>
        <div v-for="t in data?.recentTurns || []" :key="t.id" class="chat-line">
          <div class="chat-q">Q {{ t.user_text }}</div>
          <div class="chat-a">{{ t.assistant_text }}</div>
          <div class="chat-meta">
            <span>{{ t.device_name || t.sn || '未绑定设备' }}</span>
            <span>{{ fmt(t.ts) }}</span>
            <span v-if="t.kb_hit" class="good">知识命中</span>
            <span v-if="t.error" class="danger">{{ t.error }}</span>
          </div>
        </div>
      </div>

      <div class="card card-pad">
        <div style="display: flex; align-items: center; margin-bottom: 8px">
          <div>
            <p class="card-title">告警</p>
            <p class="card-desc">离线、低电量、异常与紧急呼叫</p>
          </div>
          <div style="flex: 1"></div>
          <el-tag v-if="data?.openAlertCount" type="danger" size="small">{{ data.openAlertCount }} 条未处理</el-tag>
        </div>
        <div v-if="!data?.alerts.length" class="empty" style="padding: 30px 10px">
          <div class="empty-mark" style="background: var(--jade-soft)"><el-icon><CircleCheck /></el-icon></div>
          <h3>暂无未处理告警</h3>
          <p>设备离线、低电量或紧急呼叫时，会自动上报到这里。</p>
        </div>
        <div v-for="a in data?.alerts || []" :key="a.id" class="chat-line">
          <div style="display: flex; align-items: center; gap: 8px">
            <el-tag :type="['critical', 'high'].includes(a.severity) ? 'danger' : 'warning'" size="small">{{ a.severity === 'critical' ? '紧急' : a.severity === 'high' ? '高' : '中' }}</el-tag>
            <b style="font-size: 13px">{{ a.message }}</b>
          </div>
          <div class="chat-meta"><span>{{ a.type === 'emergency_call' ? '紧急呼叫' : a.type }}</span><span>{{ fmt(a.created_at) }}</span></div>
        </div>
      </div>
    </div>

    <div class="card card-pad" style="margin-top: 14px">
      <div style="display: flex; align-items: center; margin-bottom: 8px">
        <div>
          <p class="card-title">设备概览</p>
          <p class="card-desc">点击设备进入台账与试跑</p>
        </div>
        <div style="flex: 1"></div>
        <router-link to="/devices" style="font-size: 12px">设备台账</router-link>
      </div>
      <el-table :data="data?.devicesBrief || []" size="small" empty-text="尚未登记设备">
        <el-table-column label="设备" min-width="200">
          <template #default="{ row }">
            <router-link :to="`/devices/${row.id}`" style="font-weight: 600">{{ row.name }}</router-link>
            <div class="mono muted">{{ row.sn }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="120">
          <template #default="{ row }">
            <span class="tag-dot" :style="{ background: row.online ? '#3e9c77' : '#a8423a' }"></span>{{ row.online ? '在线' : '离线' }}
          </template>
        </el-table-column>
        <el-table-column label="SDK" width="100">
          <template #default="{ row }">
            <span :class="row.sdkOnline ? 'good' : 'muted'">{{ row.sdkOnline ? '在线' : '未启动' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="电量" width="90">
          <template #default="{ row }">{{ row.battery === null || row.battery === undefined ? '-' : row.battery + '%' }}</template>
        </el-table-column>
        <el-table-column prop="firmware" label="固件" min-width="170" show-overflow-tooltip />
        <el-table-column label="角色 / 场景" min-width="170">
          <template #default="{ row }">
            <span v-if="row.persona">{{ row.persona.name }} <span class="muted">/ {{ row.scene?.name }}</span></span>
            <span v-else class="warn">未绑定</span>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import * as echarts from 'echarts';
import { api } from '../api/client';

const data = ref(null);
const jobMetrics = ref(null);
const jobBudget = ref(null);
const loading = ref(false);
const range = ref(24);
const chartEl = ref(null);
let chart = null;
let timer = null;

const rangeLabel = computed(() => (range.value === 24 ? '24 小时' : range.value === 72 ? '3 天' : '7 天'));
const kbRate = computed(() => {
  const d = data.value;
  if (!d || !d.metrics.turns) return 0;
  return Math.round((d.metrics.kbHits / d.metrics.turns) * 100);
});
const jmTotals = computed(() => jobMetrics.value?.totals || { sessions: 0, completed: 0, failed: 0, completionRate: 0, completionRatePct: 0 });
const jmAvgDuration = computed(() => (jobMetrics.value ? jobMetrics.value.avgSessionDurationMs : null));
const jmApproval = computed(() => jobMetrics.value?.approvalStats || { total: 0, approved: 0, rejected: 0, expired: 0, pending: 0, cancelled: 0, decided: 0, avgWaitMs: null, rate: 0, ratePct: 0 });
const jmToolErrors = computed(() => jobMetrics.value?.toolErrors || []);
const jmTrend = computed(() => jobMetrics.value?.trend || []);
const jmBudget = computed(() => jobMetrics.value?.budget || { totals: {}, byTool: [], bySession: [] });
const jmBudgetTotals = computed(() => jmBudget.value.totals || {});
const jmBudgetTools = computed(() => jmBudget.value.byTool || []);
const jmBudgetSessions = computed(() => (jmBudget.value.bySession || []).slice(0, 20));
const jmBudgetSettings = computed(() => jobBudget.value?.settings || null);
const jmTrendMax = computed(() => Math.max(1, ...jmTrend.value.map((d) => Math.max(Number(d.sessions) || 0, Number(d.completed) || 0))));

function barHeight(v) {
  const n = Number(v) || 0;
  if (n <= 0) return '2px';
  return `${Math.max(4, Math.round((n / jmTrendMax.value) * 100))}%`;
}
function fmtNum(v) {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '—';
  return String(Math.round(Number(v) * 1000) / 1000);
}
function fmtPct(v) {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '—';
  return `${Math.round(Number(v) * 1000) / 10}%`;
}
function shortId(v) {
  const s = String(v || '');
  return s.length > 12 ? `${s.slice(0, 8)}…` : s;
}
function fmtDuration(ms) {
  if (ms === null || ms === undefined || ms === '' || !Number.isFinite(Number(ms))) return '-';
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m} 分 ${r} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h} 小时 ${rm} 分` : `${h} 小时`;
}

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function load() {
  loading.value = true;
  try {
    const to = Date.now();
    const from = to - Number(range.value) * 3600 * 1000;
    const [dash, jm, jb] = await Promise.all([
      api(`/api/dashboard?range=${range.value}`),
      api(`/api/job-metrics?from=${from}&to=${to}`).catch(() => null),
      api('/api/job-budget').catch(() => null),
    ]);
    data.value = dash;
    jobMetrics.value = jm && jm.ok ? jm : null;
    jobBudget.value = jb && jb.ok ? jb : null;
    await nextTick();
    renderChart();
  } finally {
    loading.value = false;
  }
}

function renderChart() {
  if (!chartEl.value || !data.value) return;
  if (!chart) chart = echarts.init(chartEl.value);
  const trend = data.value.trend || [];
  const labels = trend.map((b) => {
    const d = new Date(b.at);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`;
  });
  chart.setOption({
    grid: { left: 42, right: 18, top: 26, bottom: 34 },
    tooltip: { trigger: 'axis' },
    legend: { right: 0, top: 0, textStyle: { fontSize: 11, color: '#6b7a73' }, itemWidth: 12, itemHeight: 6 },
    xAxis: {
      type: 'category', data: labels,
      axisLine: { lineStyle: { color: '#e3e6df' } },
      axisLabel: { color: '#8a978f', fontSize: 10, hideOverlap: true },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value', minInterval: 1,
      splitLine: { lineStyle: { color: '#eef0ea' } },
      axisLabel: { color: '#8a978f', fontSize: 10 },
    },
    series: [
      {
        name: '轮次', type: 'line', smooth: true, symbol: 'circle', symbolSize: 4,
        data: trend.map((b) => b.turns),
        lineStyle: { color: '#2f6b57', width: 2 },
        itemStyle: { color: '#2f6b57' },
        areaStyle: { color: 'rgba(47,107,87,.10)' },
      },
      {
        name: '知识命中', type: 'line', smooth: true, symbol: 'none',
        data: trend.map((b) => b.kb),
        lineStyle: { color: '#b8843f', width: 1.5, type: 'dashed' },
        itemStyle: { color: '#b8843f' },
      },
      {
        name: '失败', type: 'bar', barWidth: 6,
        data: trend.map((b) => b.errors),
        itemStyle: { color: 'rgba(168,66,58,.55)', borderRadius: [3, 3, 0, 0] },
      },
    ],
  }, true);
}

function resize() { if (chart) chart.resize(); }

onMounted(async () => {
  await load();
  window.addEventListener('resize', resize);
  timer = setInterval(load, 30000);
});
onUnmounted(() => {
  window.removeEventListener('resize', resize);
  if (timer) clearInterval(timer);
  if (chart) { chart.dispose(); chart = null; }
});
</script>

<style scoped>
.jm-legend { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); }
.jm-dot { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.jm-dot.total { background: #b3cbc1; }
.jm-dot.done { background: var(--jade); }
.jm-trend { display: flex; align-items: stretch; gap: 8px; height: 180px; padding-top: 12px; }
.jm-day { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.jm-bars { flex: 1; width: 100%; display: flex; align-items: flex-end; justify-content: center; gap: 3px; border-bottom: 1px solid var(--line); padding: 0 2px; }
.jm-bar { width: 10px; min-height: 2px; border-radius: 3px 3px 0 0; transition: height .25s ease; }
.jm-bar.total { background: #b3cbc1; }
.jm-bar.done { background: var(--jade); }
.jm-day-label { font-size: 11px; color: var(--muted); white-space: nowrap; }
.jm-day-num { font-size: 10px; color: var(--muted); }
.jm-kv { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.jm-kv-item { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; background: #fbfcfa; }
.jm-kv-item span { font-size: 11px; color: var(--muted); }
.jm-kv-item b { font-size: 14px; }
</style>
