# Armada：卡片执行态与详情对齐 Cursor

- 日期：2026-12-11
- 状态：**实施基准 v1.1（拆除旁路）** — 产品决策锁定；代码按 §12 拆除清单落地，未拆完不得标完成。
- 权威对照：本机 `/Applications/Grok Build.app` workbench（`isComposerRunning` / `isComposerLive` / agent list）。
- 相关：
  - `hub/src/composerDb.ts`（`composerTurnInFlight`、收口）
  - `hub/src/runs.ts`、`hub/src/generationOwnership.ts`、`hub/src/ingest.ts`
  - `hub/web/src/{boardState,completionNotify,chatView}.ts`
  - `relay/src/notifyEdge.ts`
  - [2026-09-04-armada-generation-ownership-design.md](../../../../docs/superpowers/specs/2026-09-04-armada-generation-ownership-design.md)（**将被本基准覆盖执行态部分**；ownership 降为审计）

---

## 0. TL;DR

| 项 | 内容 |
| --- | --- |
| 问题 | 看板 busy/idle 仍被 generation 武装、`decideStop` 闸门、静默扫、协议/队列/子代理旁路左右；不是 Cursor 小豆子的薄映射。操作员要求：**完整按 Cursor，冗余/兜底/特殊逻辑都不应存在。** |
| 核心方案 | **`runs.status` busy = `composerTreeBusy`（父∪Task 子 `composerTurnInFlight`：generating/Ask/plan，或匹配 live uuid 的 `conversationState.lastRun.status===RUNNING`）。通知显隐不参与忙闲。`lastRun` 已 COMPLETED/FAILED/INTERRUPTED 时，即使磁盘仍是 aborted+ura+uuid 也 idle。idle 后终态种类跟 Cursor 写下的 `status`+`abortReason`：`COMPLETED`/`status=completed` → `completed`；`isUserAbortedComposer` → `aborted`；`FAILED`/`abortReason=error` → `error`。芯片跟 `isBackgroundTaskCompletion`，合成句跟 `isSimulatedUserHidden`，通知后正文跟 `foldNotificationGroups`。双 idle → 立刻终态。终态且仍 busy → 单一 `reopenWhenDbBusy`。** 详情只画 Cursor 可见正文。 |
| 关键约束 | ① 不另造状态机与文案。② 一卡一 `conversation_id`。③ 收口 p95 ≤ 读库 2 周期（默认 ≤2s）；>3s 无协议托底算回归。④ 取消 = 代停 Cursor，**失败不先改卡**。⑤ 终态种类跟 Cursor `lastRun` 收口写下的 `status` + `abortReason`：用户中止只认 `isUserAbortedComposer`（`aborted` 且 `abortReason` 为 `user`/`remote_control`）。磁盘单独一个 `aborted` 壳不是用户中止。⑥ 有 live 时迟到 RETIRED/MISMATCH 只审计 ignore；**无 live 时 retired stop 仍 apply**（避免假 loading）。⑦ Task 子 busy 只认子 inFlight；feed **一条** reopen 路径并同步武装 live。 |
| 明确不做 | 进程/DOM 猜状态；任何静默时长结卡（含 `NO_ACTIVITY`、phantom/orphan/unstarted）；为协议句拖延收口；idle 时用协议 BSP 拉回 running；双入口 `reopenWhenComposerInFlight`+`reopenWhenDbBusy` 分叉；用 `closed`/正文事件钉死父卡；关窗映射成 completed；推公司仓（除非点名）。 |

**备选（不选）：**

| 方案 | 为什么不选 |
| --- | --- |
| reopen 不武装、靠 STOP_UNARMED 旁路糊弄 | 直接 Cursor 续聊后常见 retired stop；无 live 时虽可 apply，但 live 与 Cursor uuid 不对齐仍假 loading / 漏通知 |
| 保留 QUEUE_DRAIN / BG_DRAIN「等队列/子代理」 | 玻璃侧栏不因 queue/后台 shell 钉 busy；父卡只看父∪Task 子 inFlight |
| 保留 5 分钟静默扫作兜底 | 操作员明确禁止；读库挂了就暴露健康问题 |
| feed 上双 reopen（父 probe + 后再 tree busy） | 解闩/武装时序分叉，易漏武装或重复路径 |

**目标形态：**

```mermaid
flowchart LR
  A[父 composerTurnInFlight] --> C{composerTreeBusy?}
  B[Task 子 inFlight] --> C
  C -->|是且终态| D["reopenWhenDbBusy + 武装 live"]
  C -->|否| E[立刻 stop 终态]
  F[详情] --> G[事件原样含 subagent]
  H["有 live 时 RETIRED/MISMATCH"] --> I[只审计 ignore]
```

---

## 1. 背景与需求

| # | 原始诉求 | 设计映射 |
| --- | --- | --- |
| R1 | 卡片运行结束跟随 Cursor | busy = `composerTurnInFlight`；灭则 stop |
| R2 | Cursor 停了又跑，卡也跟随 | **本拍 `composerTreeBusy`** 才 `running`。Agents Window 磁盘常停在 `aborted`+ura+uuid；忙闲跟匹配 uuid 的 `lastRun`。通知轮 `lastRun=RUNNING` 仍 busy；`lastRun` 已收口则 idle。单一 `reopenWhenDbBusy` 并武装 Cursor uuid |
| R3 | 详情完整对照 Cursor | 主对话+思考+工具；纯 notification 折叠；协议句进时间线；subagent 可展开 |
| R4 | 完成要通知；reopen 不重复吵 | 操作员轮次首次 completed 通知一次 |
| R5 | 不另造状态机/文案 | 删静默文案与全部静默结卡；薄映射 |
| R6 | 多任务独立 | 一卡一 cid |
| R7 | 终态种类按 Cursor | idle 后跟 `lastRun` 收口的 `status`+`abortReason`。`isUserAbortedComposer` 才是用户中止。磁盘 `aborted` 壳不是 |
| R8 | **完整按 Cursor；拆冗余/兜底/特殊逻辑** | 见 §12 拆除清单；ownership 不否决 idle |

决策记录（grill + 后续锁定）：

| 题 | 结论 |
| --- | --- |
| Q1 执行态 | 跟随小豆子 |
| Q2 弹窗 | 完成应通知；同轮不重复 |
| Q3 详情 | 通知折叠；协议句进线；subagent 子线程 |
| Q4 状态文案 | 完全跟随 Cursor |
| Q5 多卡 | 彼此独立 |
| Q6 通知次数 | 操作员轮次首次一次 |
| Q7 看板列 | 薄映射；无「已无活动」 |
| Q8 取消 | 代停 Cursor；失败不先改卡 |
| Q9 延迟 | ≤2s；>3s bug |
| Q10 磁盘 aborted | UI 终态 ≠ 库字段 aborted。用户中止认 `abortReason=user\|remote_control` |
| Q11 详情密度 | 按建议 |
| Q12 兜底清扫 | **全部删掉**（含 NO_ACTIVITY 亲戚） |
| Q13 旁路 | **不保留**「为旧闸门服务」的特殊逻辑；拆到只剩薄映射 |

---

## 2. 现状盘点

| 类别 | 内容 |
| --- | --- |
| 可复用 | `composerTurnInFlight`（generating / Ask / plan）；读库 feed；详情/通知去重管线 |
| 已删（v1） | `sweepSilentRunning` / `NO_ACTIVITY` 写入；看板「已无活动」；手机时钟「已无活动」 |
| **仍有害（v1.1 拆）** | 见 §12：phantom/orphan/unstarted 静默扫；`QUEUE_DRAIN`/`BG_DRAIN`；`childBusy`；`heldForContinuation` 文案三分；`decideStop` 否决 idle；reopen 文案白名单与 reopen 武装；jsonl/`sessionEnd` 改卡；取消先改卡 等 |
| 规格冲突 | 2026-09-04 ownership 把忙闲定义成「live gen 对得上才收口」；**本基准覆盖执行态**：idle 直达终态，gen 表只审计。终态种类跟 `mapLastRunOutcomeToComposerStatus` / `isUserAbortedComposer`，不跟磁盘单独一个 `aborted` 壳，也不跟「有没有正文」 |

---

## 3. 设计原则

1. **单一真相**：执行态只信父 composer `composerTurnInFlight`（及可读到的 applying）。输入必须能指回 Cursor `isComposerRunning` / `isComposerLive`。
2. **idle 立刻收口**：小豆子灭了就终态；禁止静默时长、队列、子代理、文案分支拖延。
3. **再亮再跟**：只有读到又 in flight 才回到 `running`；不靠 hook 文案猜。
4. **闸门降级为审计**：`decideArm` / `decideStop` / live / retired **不得**把已确认的 idle stop 丢掉。
5. **详情保真**：Cursor 对话里能看见的正文，详情能对上。芯片跟 `isBackgroundTaskCompletion`，合成句跟 `isSimulatedUserHidden`，通知折叠跟 `foldNotificationGroups`。
6. **通知跟轮次**：同操作员轮次完成横幅 / APNs 一次。
7. **可验证**：§12 每项拆除都有测试或「代码不存在」验收。夹具是 composer 真气泡。
8. **参考代码优先**：本机 workbench 与本文冲突时，先改本文和代码去贴源码。见 `armada-cursor-reference.mdc`。
9. **终态种类跟 Cursor**：idle 后读 `mapLastRunOutcomeToComposerStatus` 写下的 `status`+`abortReason`。用户中止只认 `isUserAbortedComposer`。禁止用「有没有助手正文」或磁盘单独一个 `aborted` 壳决定 `completed`/`aborted`。

---

## 4. 数据模型 / 接口契约

### 4.1 卡状态（薄映射）

| Cursor 侧 | Armada `runs.status` | 看板 |
| --- | --- | --- |
| `generating` / applying / blocking Ask / pending plan，或匹配 uuid 的 `lastRun=RUNNING` | `running`（可带 `pending_ask`） | 运行中 |
| idle 且 `lastRun=COMPLETED`，或 composer `status=completed` | `completed` | 完成 |
| idle 且 `isUserAbortedComposer`：`status=aborted` 且 `abortReason` 为 `user` 或 `remote_control` | `aborted` | 中止。看板列并进「已完成」，详情写已中止 |
| idle 且 `lastRun=FAILED`，或 `abortReason=error` | `error` | 错误 |
| 仅有磁盘 `status=aborted`、`abortReason` 为空 | 不是用户中止 | 忙闲仍看 `lastRun`。idle 时不得收成 `aborted` |
| 代停成功且 `isUserAbortedComposer` | `cancelled` | 已取消 |

**禁止写入：** `NO_ACTIVITY`、`FOLLOWUP_NOT_STARTED`（静默猜）、`STOP_PHANTOM_REARM` / `STOP_ORPHAN_RUNNING` 结卡路径。

### 4.2 完成通知去重

| 约定 | 说明 |
| --- | --- |
| 触发 | 本操作员轮次第一次真正的 `completed`。`completed` 只来自 Cursor idle 且 `lastRun=COMPLETED` 或 `status=completed` |
| 轮次键 | `alert_prompt + prompt`（操作员句） |
| reopen→running→再 completed | 同键不二次横幅 / APNs |
| 新操作员续聊 | 键变 → 允许再通知 |
| `aborted` 横幅 / APNs | 只在卡片按 `isUserAbortedComposer` 收成 `aborted` 时发。磁盘 `aborted` 壳不得触发「任务已中止」 |

落点：桌面 `completionNotify`；relay `notified_status` + `notified_prompt_key`。

### 4.3 详情

| 内容 | 契约 |
| --- | --- |
| 用户 / 助手 / 思考 / 工具 | 与 Cursor 同序同义 |
| 纯 `<system_notification>` 无 `<user_query>` | 折叠 |
| 通知 + 协议 `<user_query>` | 进时间线 |
| subagent | 可展开；不伪造成主回复 |
| 卡仍 busy | 详情须可见「仍在执行」（转圈 / 生成中一行），与小豆子同灭 |

### 4.4 generation 字段（降级）

| 字段 | v1.1 角色 |
| --- | --- |
| `live_generation_id` / `retired_generation_ids` | 可选审计与派发相关；**不决定**能否从 idle 收口 |
| `STOP_*` 审计码 | 可保留日志；`onStopEvent` 在 composer idle 证据下必须能落终态 |

### 4.5 兼容

| 项 | 策略 |
| --- | --- |
| 历史 `NO_ACTIVITY` | 中台不展示；手机旧映射文案删除 |
| 扩展号 | 中台为主；能不升则不升 |
| 公司仓 | 默认不推 |

---

## 5. Cursor 源码对照

```text
isComposerRunning(e):
  status === "generating"
  OR codeBlockData.*.status === "applying" && !isNotApplied

isComposerLive(e,t):
  isComposerRunning(t) OR t.data.hasBlockingPendingActions === true

status === "aborted" → 若干「是否在跑」辅助直接 false
后台纯 shell 默认不把列表钉在 in_progress

mapLastRunOutcomeToComposerStatus(lastRun, isLocalStop) 把 lastRun.outcome 写成 composer status + abortReason：
  COMPLETED → status=completed, abortReason 空
  FAILED → status=aborted, abortReason=error
  INTERRUPTED + USER_STOP → status=aborted, abortReason= isLocalStop ? user : remote_control
  INTERRUPTED + FOLLOW_UP → status=none, abortReason 空
  INTERRUPTED + CLIENT_ERROR|HOST → status=aborted, abortReason=error
  INTERRUPTED + UNSPECIFIED|缺省 → status=aborted, abortReason=user
  其它 outcome → status=none, abortReason 空
收口时把 status 与 abortReason 写回 composer。
isUserAbortedComposer(e): status==="aborted" && (abortReason==="user" || abortReason==="remote_control")
```

**推论：**

1. Armada busy = `composerTurnInFlight`；applying 读得到则纳入，否则登记风险，**禁止**另加启发式。
2. 终态种类跟 Cursor 写下的 `status` + `abortReason`，也跟 `lastRun` 收口。禁止只看见磁盘 `aborted` 就映射 Armada `aborted`。
3. 父卡不因开着的子代理 / queueItems 保持 running。

---

## 6. 运行时链路

```mermaid
sequenceDiagram
  participant C as Cursor composer
  participant F as composerDb feed
  participant H as hub runs
  participant B as 看板/通知

  C->>F: tick in flight
  F->>H: 事件入库
  H->>B: running

  C->>F: tick idle
  F->>H: stop(completed|aborted|error)
  Note over H: 不经 QUEUE/BG/文案闸否决
  H->>B: 终态；同轮首次 completed → 通知

  C->>F: 再次 in flight
  F->>H: 本拍读到 in flight → running
  H->>B: 再 running（不清完成闩）
```

**失败路径：**

| 失败 | 行为 |
| --- | --- |
| 读库锁/半帧 | 下周期重试；不静默结卡 |
| 代停失败 | 卡保持原状 |
| 读库长期不可用 | 可一直 running；靠机器/扩展健康暴露 |

**降级：** 无静默猜停。  
**回滚：** `git revert`；overlay 回上一包。

---

## 7. 安全与威胁模型

| 威胁 | 缓解 |
| --- | --- |
| 过早 completed | busy 含 Ask/plan/blocking（及 applying） |
| 重复完成推送 | 轮次去重 |
| 串窗 | cid 绑定 |
| 边界：Cursor 改 glass | 对照本机 workbench 重验 |

---

## 8. 实施路线图

### Phase v1（已合入，部分旁路仍在）

idle 收口初版、删 `NO_ACTIVITY`/「已无活动」、通知去重、详情协议句。**未完成「完整按 Cursor」。**

### Phase v1.1（本拆除变，必须）

按 §12 顺序拆除。每步验收：相关单测改绿或改为「路径不存在」；手工/Grok 对照无 Critical 自造态回归。

| 序 | 步骤 | 验收 |
| --- | --- | --- |
| 1 | 删三条静默扫（phantom / orphan / unstarted） | 代码无 `STOP_PHANTOM_REARM` / `STOP_ORPHAN_RUNNING` / 静默 `FOLLOWUP_NOT_STARTED`；单测更新 |
| 2 | composer idle 合成 stop **直达终态**（`decideStop` 不再因 QUEUE/BG/UNARMED 等丢掉 idle 收口） | idle 后卡必终态；单测覆盖原 QUEUE/BG 场景改为「立刻 completed」 |
| 3 | 拆 `childBusy`、`heldForContinuation` 文案三分；收口只认 `composerTurnInFlight` | 协议/通知/操作员气泡不再单独决定能不能 stop |
| 4 | reopen **只认 in flight**；去掉 reopen 武装与协议文案白名单 | 无 `reopen_activity` 武装；终态→running 仅当读库 in flight |
| 5 | jsonl `turn_ended` / `sessionEnd` **不改卡**（详情可留） | 关窗≠ completed；无第二条收口通道 |
| 6 | 取消不先改卡；详情 busy 可见（转圈/生成中） | 代停失败卡仍原状；running 详情可见执行中 |
| 7 | CHANGELOG + 测绿 + `origin/master` + overlay | 7380 为包装 bun |

### Phase v1.5

| 触发 | 做 |
| --- | --- |
| applying 读不到导致亮豆灭卡 | 补读库字段 |
| 代停链路未齐 | 扩展代停后再跟 stop |

### Phase v2

| 触发 | 做 |
| --- | --- |
| 产品要独立「待 Ask/计划」列 | 对齐 agent list，仍不另造文案 |

**上线 gate（v1.1）：** §12 A/B 项清零或标注「仅审计」；单测绿；Grok 对照无 Critical 旁路；overlay 验证。

---

## 9. 风险与未决

| 风险 | 影响 | 应对 | 状态 |
| --- | --- | --- | --- |
| 拆 QUEUE_DRAIN 后续发未注入就 completed | 操作员以为结束 | 出站失败走 outbound 状态/回填，**不**挡父卡 idle | 拆除时验收 |
| 拆 BG_DRAIN 后父卡先完成、子代理仍跑 | 看板假完成（middleware `r-3acc473d`） | `composerTreeBusy`；终态且仍 busy → 单一 `reopenWhenDbBusy`+武装（禁 transcript reopen / closed 粘滞） | 2026-12-14 修订 |
| 直接 Cursor 续聊 reopen 后无 live | 假 loading / 手机漏 completed | reopen 优先武装 `chatGenerationUUID`；无 live 时 retired stop 仍 apply | 2026-12-14 一次做完 |
| 删静默扫后扩展挂死永转 | 无自动收口 | 机器/扩展健康；不恢复静默扫 | 接受 |
| applying 未进读库 | 短暂偏离 | v1.5 | 未决 |
| 2026-09-04 ownership 文档仍写 gen 闸门 | 两套规格 | 本基准覆盖执行态；ownership 文档标注降级 | 拆除时改注 |
| 阻塞项 | 无 | — | 无 |

---

## 10. 评审检查清单

- [x] 固定章节骨架
- [x] v1 / v1.1 / v1.5+ 切分
- [x] 非目标、风险、拆除清单、验收
- [x] 跨面：中台为主；公司仓不默认推
- [x] 修订记录
- [x] §12 A/B 代码清零（落地后勾；扩展 `transcriptBind` 合成 stop 仍见 §12.B 备注）

**验收（Grok / 人工）：**

1. 条文 ↔ 代码有据  
2. 无静默结卡、无「已无活动」  
3. idle 不被 QUEUE/BG/文案留住；无 live 时 retired stop 仍收口  
4. reopen 单一路径 + 同步武装 Cursor uuid（契约 C7/C8）  
5. 详情保真 + busy 可见  

6. 指出任何自造状态机回归  

---

## 11. 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-11 | 初稿；v1 落地；Critical 修订（协议 BSP / 通知 / APNs / 手机文案） |
| 2026-12-11 | **v1.1 拆除基准**：锁定「完整按 Cursor、拆冗余兜底特殊逻辑」；新增 §12 拆除清单与实施序；R2/R8 与 ownership 降级；明确不做 reopen 武装补丁 |
| 2026-12-14 | §12.A：代码侧清掉 deferred-stop / QUEUE·BG 残骸（列可残留仅清理） |
| 2026-12-14 | 工程化落地：RunService 拆 Outbound/Ask/ChatGPT；ALERT_* 单源；cancel_requested_at 持久化；probe 三态 null；陈旧 uuid+新用户不早停；契约测 `statusParity.contract.test.ts`。unstarted 不恢复静默扫——注入失败走扩展 `FOLLOWUP_NOT_STARTED` 回执。 |
| 2026-12-14 | middleware：busy 改为父∪Task 子 inFlight；删除 transcript `reopenWhenOpenSubagent` 与 `closed` 挡停；`reopenWhenDbBusy` 仅在读库仍 busy 时拉回。 |
| 2026-12-14 | **一次做完**：feed 去掉双 reopen；`reopenWhenDbBusy` 统一武装 live（优先 Cursor uuid）；`composerTreeBusy`；契约 C7/C8（直聊 busy→idle→completed、reopen arm、操作员轮次键）；`decideStop` 无 live 时 retired 仍 apply。 |
| 2026-12-14 | Cursor 主对话已开跑且未挂卡 → 自动收养：`composerAdopt.ts`（规则/扫库）与 `adoptFromCursorComposer`（落库）分离；feed 编排；子代理不建卡；不回扫历史；契约 C9。 |
| 2026-12-14 | 中途 steer 空 requestId：`shouldHoldStopBeforeTurnLived` — 空 openReq 认 hub live ∈ livedGens 放行 stop；未 lived 仍挡误早停；契约 C10。 |
| 2026-12-17 | 空 requestId 插话的收口改看这一轮自己的 settled step。`livedGens` 只在 `generating` 时写入，Agents Window 用不上，不能当放行条件。无自身回复的新用户仍不收。 |
| 2026-12-23 | `r-dc6e907a`：纯通知开轮在非 generating 时，残留 `aborted`+ura+uuid 不钉 busy、不 reopen；uuid 未清且从未 lived 时仍允许 stop。操作员 Agents Window 续聊仍认 ura+uuid。Mac/Windows 共用 `composerTurnInFlight`。 |
| 2026-12-24 | `r-f7b200f9`：reason 3 后台任务完成气泡附带 Briefly inform 时，同样不把残留 ura+uuid 当成操作员续聊。核心思想改为：显示与忙闲只跟 Cursor 落地函数，禁止自造文案闸。 |
| 2026-12-28 | 终态种类改跟 Cursor `lastRun` 收口的 `status`+`abortReason`。用户中止只认 `isUserAbortedComposer`。删掉「Windows aborted+正文 → completed」和「idle + 用户中止、无结论」这两条会把磁盘 `aborted` 壳判成中止的旧表。契约改用工程名，不再把 Cursor 压缩函数名写成判据。 |

---

## 12. 拆除基准（v1.1）

原则：下列各项凡改 `runs.status` 或挡住 idle 收口的，按表处理。路径以拆除当日代码为准。

### 12.A 必须拆除

| 项 | 位置（约） | 问题 | 动作 |
| --- | --- | --- | --- |
| `sweepPhantomRearm` / `STOP_PHANTOM_REARM` / `SILENT_RUNNING_MS` | `runs.ts` | 5min 无事件猜 completed | **删除** |
| `hasOpenToolUse` | `runs.ts` | 静默扫配套死代码 | **删除** |
| `sweepOrphanRunning` / `STOP_ORPHAN_RUNNING` | `runs.ts` | live 空 + jsonl 形状直接 completed | **删除** |
| `sweepUnstartedFollowups` 静默 → `FOLLOWUP_NOT_STARTED` | `runs.ts` | 30s 无事件猜没开轮 | **删除**该改执行态路径（注入失败走派发回执，不静默改 status） |
| `QUEUE_DRAIN` + 120s 重放 | `decideStop` / `outboundClaim` / `writeDeferredStop` | 队列挡住已 idle 的 stop | **已删**（无写入、无 replay、无 `QUEUE_DRAIN_MS`） |
| `BG_DRAIN` + 120s | `decideStop` / 子 jsonl latch | 子代理挡住父卡 stop | **已删**（无 `hasOpenSubagentTranscript` latch） |
| `childStillBusy` / `childBusy` | `composerDb.ts` | 父收口绑子 composer | **删除**闸 |
| `heldForContinuation` + 协议/通知/操作员三分 | `composerDb.ts` | 文案决定能不能 stop | **收窄**为：`composerTurnInFlight` 为真则不 stop；删 continuation/noteOnly 分支 |
| `abortHold` | `composerDb.ts` | idle 后故意晚一拍 | **删除** |
| `livedGens` 挡 aborted 收口 | `composerDb.ts` | 未见 generating 永不收 | **收窄**：`!inFlight` 即收；lived 只审计 |
| `toolStillRunning` 挡 settled | `composerDb.ts` | 工具未完成挡收口 | **删除**对收口的否决 |
| uuid 空仍提前 return | `composerDb.ts` | idle 不发 stop | **删除** |
| `reopenForOwnerGeneration` 文案白名单 | `runs.ts` | 不读 in flight | **收窄**：仅本拍 `composerTurnInFlight` |
| `reopen_activity` 武装 | `runs.ts` | 为避免 STOP_UNARMED 而武装 | **删除**；根因在拆 decideStop 否决 |
| `reopenAfterResumeStall` | `runs.ts` | 空转后用户句复活 | **删除** |
| 取消先改卡 | `runs.ts` `onCancelRequested` | 豆还亮卡已终态 | **收窄**：只发代停；等 Cursor idle/aborted |
| plan `askQuestion` 直接 `running` | `runs.ts` | 不读 pending plan 字段 | **收窄**：pending_ask 只展示；busy 跟 in flight |

### 12.B 应简化（ownership → 审计）

| 项 | 位置 | 动作 |
| --- | --- | --- |
| `decideStop` 对 idle 的 ignore（`STOP_UNARMED` / `STOP_GEN_*` / `STOP_NO_GEN*` 等） | `generationOwnership.ts` | **收窄**：composer idle 合成 stop **必 apply**；cid 串台可 ignore；其余码可审计 |
| `STOP_SESSION_GEN` / `liveTurnSettled` | 同上 | **删除**「有过正文就放行别 gen」 |
| `liveUnseen` 夺回 | `decideArm` / `runs.ts` | **删除** |
| `notification_only` / preToolUse 武装 | `tryArmLiveGeneration` | 武装机降级后删除或不再影响 status |
| hub `randomUUID` 当 Mac live | `attachHubGeneration` | Mac 执行态不依赖 |
| 合成 stop 改写 gen 喂闸门 | `composerDb.ts` | 不再为过闸挑 id |
| jsonl `turn_ended` 改卡 | `ingest.ts` | **不改卡**；详情可留 |
| `sessionEnd` → completed（含关窗） | `stopFromCursorSessionEnd` / replay | **收窄**：不把关窗当任务完成；不二次收口通道 |
| 扩展 `generationStamp` 同表 | `extension/` | 与 hub 同步收成 idle 即停 |
| `composerTurnInFlight` 缺 applying | `composerDb.ts` | **保留函数**；补字段前写风险，不加平行启发式 |

### 12.C 可暂留（与 busy 无关）

`DISPATCH_TIMEOUT` / `BIND_TIMEOUT`、读库轮询、cid 归属、SSE、机器离线、出站认领文案、ChatGPT 产品线、窗口选闲给派发。  
**约束：** 不得再推断「running 该不该结束」。

### 12.D 详情 / 通知

| 保留 | 收窄 / 删 |
| --- | --- |
| 纯通知折叠、协议进线、同轮通知去重、协议不切操作员轮 | `applyCursorGenerations` 少改中间代结构；手机历史 `NO_ACTIVITY` 文案删除 |
| 详情 busy 可见（v1.1 序 6） | 与小豆子同灭 |

### 12.E 已对齐、不必再拆

- 无 `sweepSilentRunning` / 无新 `NO_ACTIVITY` 写入  
- 中台看板无「已无活动」  
- 完成横幅 / APNs 同轮去重（不写 status）  

### 12.F 拆除顺序（绑定 §8）

1 → 2 → 3 → 4 → 5 → 6 → 7（测绿 push overlay）。  
禁止在拆除完成前再增加「为旧闸门服务」的特殊补丁。
