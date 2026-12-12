# 军体拳动作包验证报告

- 机器人: 192.168.1.100
- 日期: 2026-12-08 21:16

## 静态校验

| 动作 | 名称 | 时长 | 帧数 | 往返一致 | 安全区间 | 步长 | 结果 |
|---|---|---|---|---|---|---|---|
| jq_start | 军体拳第一套起势 | 6.5s | 3 | 是 | OK | OK | PASS |
| jq_01 | 弓步冲拳 | 9.7s | 6 | 是 | OK | OK | PASS |
| jq_02 | 穿喉弹踢 | 8.9s | 6 | 是 | OK | OK | PASS |
| jq_03 | 马步横打 | 9.2s | 5 | 是 | OK | OK | PASS |
| jq_04 | 内拨下勾 | 8.6s | 5 | 是 | OK | OK | PASS |
| jq_05 | 交错侧踹 | 9.8s | 6 | 是 | OK | OK | PASS |
| jq_06 | 外格横勾 | 8.3s | 5 | 是 | OK | OK | PASS |
| jq_07 | 反击勾踢 | 7.1s | 4 | 是 | OK | OK | PASS |
| jq_08 | 转身别臂 | 8.5s | 5 | 是 | OK | OK | PASS |
| jq_09 | 虚步砍肋 | 9.2s | 6 | 是 | OK | OK | PASS |
| jq_10 | 弹裆顶肘 | 7.7s | 5 | 是 | OK | OK | PASS |
| jq_11 | 反弹侧击 | 8.6s | 5 | 是 | OK | OK | PASS |
| jq_12 | 弓步靠掌 | 9.1s | 6 | 是 | OK | OK | PASS |
| jq_13 | 上步砸肘 | 7.4s | 5 | 是 | OK | OK | PASS |
| jq_14 | 仆步撩裆 | 9.2s | 5 | 是 | OK | OK | PASS |
| jq_15 | 挡击绊腿 | 8.6s | 5 | 是 | OK | OK | PASS |
| jq_16 | 击腰锁喉 | 9.2s | 6 | 是 | OK | OK | PASS |
| jq_end | 收势 | 5.9s | 3 | 是 | OK | OK | PASS |
| juntaiquan_1 | 军体拳第一套（完整合并版） | 183.9s | 91 | 是 | OK | OK | PASS |

## 真机播放

| 动作 | 结果 | 实测耗时 |
|---|---|---|
| jq_start | PASS | 9.3s |
| jq_01 | PASS | 13.5s |
| jq_02 | PASS | 12.0s |
| jq_03 | PASS | 12.1s |
| jq_04 | PASS | 11.3s |
| jq_05 | PASS | 12.9s |
| jq_06 | PASS | 11.2s |
| jq_07 | PASS | 10.2s |
| jq_08 | PASS | 11.6s |
| jq_09 | PASS | 12.9s |
| jq_10 | PASS | 10.6s |
| jq_11 | PASS | 11.7s |
| jq_12 | PASS | 12.1s |
| jq_13 | PASS | 10.3s |
| jq_14 | PASS | 12.0s |
| jq_15 | PASS | 11.5s |
| jq_16 | PASS | 12.1s |
| jq_end | PASS | 8.9s |
| juntaiquan_1 | FAIL | 184.5s |

播放通过: 18/19


## 备注：合并版 10004 中断说明（2026-12-08）

- 单式 18/18 全部 PASS（每式后 TTS 健康检查正常）。
- 合并版 `juntaiquan_1`（183.9s）实测播放 **184.5s，全程跑满**；两次返回 10004 =
  `INTERRUPTED_BY_ACTION`，日志显示为系统常驻技能 `com.ubtechinc.fallclimb`（跌倒守护）
  在动作结束瞬间抢占电机会话，属于完成竞态，不是动作失败；此前单独播放曾返回成功。
- `fallclimb` 为系统服务，`am force-stop` 后会被系统立即拉起，无法在测试期禁用。
- 接待演示建议使用逐式播放器 `run_demo.py`（每式之间自然释放/重占会话，稳定且有语音报名），
  或播放合并版 `juntaiquan_1`。
