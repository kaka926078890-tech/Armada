# Armada：卡片执行态与详情对齐 Cursor

- 日期：2026-12-11
- 状态：**v1 已落地（待 Grok 4.7 对照验收）** — 决策已锁定并合入 `origin/master`。
- 权威对照：本机 `/Applications/Grok Build.app` workbench（`isComposerRunning` / `isComposerLive` / agent list `done|in_progress|needs_attention|error`）。
- 相关：
  - `hub/src/composerDb.ts`（`composerTurnInFlight`、收口、`heldForContinuation`）
  - `hub/src/runs.ts`（`tryArmLiveGeneration`、`reopenForOwnerGeneration`、`sweepSilentRunning`）
  - `hub/web/src/boardState.ts`（「已无活动」）
  - `hub/web/src/completionNotify.ts`、`desktop-core` / relay 完成通知
  - [2026-09-04-armada-generation-ownership-design.md](../../../../docs/superpowers/specs/2026-09-04-armada-generation-ownership-design.md)

---

## 0. TL;DR

| 项 | 内容 |
| --- | --- |
| 问题 | 看板「运行中」跟 hub live/stop 与协议续写托底，不跟 Cursor 侧栏小豆子；Cursor 已 idle 时卡仍转十几秒到几十秒。另有 `NO_ACTIVITY` /「已无活动」等中台自造态。 |
| 核心方案 | **卡片 busy/收口 = Cursor `isComposerRunning` / `isComposerLive` 等价条件。** idle 立即收口；Cursor 因 subagent/协议再 `generating` 时同卡 reopen。完成通知按「操作员这一轮第一次收口」；详情完整对照 Cursor，纯通知折叠。删除 `NO_ACTIVITY` 及「已无活动」展示。 |
| 关键约束 | ① 不另造状态机与文案。② 一卡一条 `conversation_id`，彼此独立。③ 收口 p95 ≤ 读库 2 个周期（默认 ≤2s）；>3s 无协议托底算回归。④ Armada 取消 = 代停 Cursor，失败不先改卡。⑤ Windows 库内 `aborted` 按 Cursor UI：idle + 有结论 → `completed`。 |
| 明确不做 | 用进程/侧栏 DOM 猜状态；保留 5 分钟 `NO_ACTIVITY` 结卡；为协议句故意拖延收口（`heldForContinuation` 在 Cursor 已 idle 时）；**idle 时用协议 Briefly inform BSP 把终态拉回 running**；每次 reopen 再灭都弹完成横幅 / APNs；把子 agent 摊成主卡假正文；推公司仓（除非点名）。 |

**备选（不选）：**

| 方案 | 为什么不选 |
| --- | --- |
| 继续 `heldForContinuation` 拖到协议句写完 | 与「跟随小豆子」冲突；已实测 Cursor idle 而卡仍转 ~46s |
| idle 也武装纯/`Briefly inform` 协议 gen 并等其 stop | 同上；应 idle 收口，真又 generating 再 reopen |
| 保留 `NO_ACTIVITY` 作极端兜底 | 操作员明确要求删掉；正常路径只信读库 |

---

## 1. 背景与需求

| # | 原始诉求 | 设计映射 |
| --- | --- | --- |
| R1 | 卡片运行结束跟随 Cursor 执行状态 | busy = `composerTurnInFlight` / Cursor `isComposerRunning`∪blocking∪plan；灭则 stop |
| R2 | Cursor 停了又因 subagent 等再跑，卡也跟随 | 终态仅在**真写作活动**（`afterAgentThought` / `afterAgentResponse`）或**操作员 BSP** 时 → `reopenForOwnerGeneration`；**协议 Briefly inform BSP / 纯 notification / 单独 preToolUse 不 reopen**（避免 shell-notify 与退役 gen 二次完成） |
| R3 | 详情完整对照 Cursor | 主对话+思考+工具；纯 `system_notification` 折叠；协议句进时间线；subagent 可展开 |
| R4 | 完成要通知；reopen 与弹窗不冲突 | 操作员轮次首次收口通知一次；同轮 reopen 再灭不重复 |
| R5 | 不另造状态机/文案 | 去掉「已无活动」、`NO_ACTIVITY` 结卡文案；薄映射 Cursor |
| R6 | 多任务独立 | 一卡一 cid；他窗 generating 不拖本卡 |
| R7 | Windows `aborted` 按 Cursor 逻辑 | 见 §5；有结论的 idle → `completed` |

决策记录（grill 锁定）：

| 题 | 结论 |
| --- | --- |
| Q1 执行态 | 跟随小豆子 |
| Q2 弹窗 | 完成应通知；reopen 不重复吵 |
| Q3 详情 | 通知折叠；协议句进线；subagent 子线程 |
| Q4 状态文案 | 完全跟随 Cursor，不另造 |
| Q5 多卡 | 彼此独立（与 Cursor 多任务一致） |
| Q6 通知次数 | 操作员轮次首次收口一次（建议 B） |
| Q7 看板列 | 薄映射；删「已无活动」 |
| Q8 取消 | 代停 Cursor（建议 A）；本 v1 若代停未就绪则保持现状并在风险登记，不扩大「先改卡」 |
| Q9 延迟 | ≤2s 目标；>3s bug |
| Q10 Windows aborted | 查 Cursor 源码：UI done ≠ 库字段 aborted |
| Q11 详情密度 | 按建议 |
| Q12 兜底清扫 | **删掉** `NO_ACTIVITY` |

---

## 2. 现状盘点

| 类别 | 内容 |
| --- | --- |
| 可复用 | `composerTurnInFlight`（已对齐 glass：`generating` / Ask / plan）；`reopenForOwnerGeneration`；`isNotificationOnlyPrompt`（纯通知不武装）；`completionNotify` / relay edge；详情气泡管线 |
| 需改 | `heldForContinuation` 在 Cursor idle 时仍挡 stop；带 `user_query` 的协议 BSP 在 idle 前 rearm 拖 live；`sweepSilentRunning` → `NO_ACTIVITY`；`boardState`「已无活动」；完成通知对 reopen 再 completed 的去重；详情对纯 notification 的折叠 |
| 有害 / 删除 | `SWEEP_NO_ACTIVITY` 及依赖它的「找回 liveUnseen」测试叙事中的结卡路径；看板 `CARD_IDLE_AFTER_MS` 文案 |

代码锚点：

| 位置 | 今天 | 目标 |
| --- | --- | --- |
| `hub/src/composerDb.ts` `heldForContinuation` | 协议续写不 stop | Cursor **idle** 时必须可 stop；仅当 `composerTurnInFlight` 仍真时才继续等 |
| `hub/src/runs.ts` `tryArmLiveGeneration` | 纯通知已 skip；`NOTIF+user_query` 仍 rearm | 不改变「Cursor 真 generating 时武装」；收口以 idle 为准，不靠拖 live |
| `hub/src/runs.ts` `sweepSilentRunning` | 5min → `unknown`/`NO_ACTIVITY` | **删除**该结卡路径 |
| `hub/web/src/boardState.ts` | running + 1min 无事件 →「已无活动」 | 删除该展示；running 只显示计时 |
| `hub/web/src/completionNotify.ts` | 每次 completed 可通知 | 同卡同「操作员轮次」只通知一次；reopen 再完成跳过 |
| `hub/web/src/chatView.ts` 等 | 纯通知可能进主线 | 折叠；协议句保留 |

---

## 3. 设计原则

1. **单一真相**：执行态只信 Cursor composer（读库字段与 `composerTurnInFlight`），不信中台事件静默时长。
2. **idle 优先于协议礼貌**：小豆子灭了就收口；协议/subagent 再亮再 reopen。
3. **通知跟轮次不跟每一次 stop**：避免「完成→再跑→再完成」双横幅。
4. **详情保真**：能在 Cursor 对话里看到的操作员相关内容，详情要能对上；系统纯通知不抢主线。
5. **可验证**：每个必须做都有测试或对照验收项（见 §8、§10）。
6. **指标**：读库默认 1s 一轮；收口相对 Cursor idle 的延迟 p95 ≤ 2s，回归阈值 >3s。

---

## 4. 数据模型 / 接口契约

### 4.1 卡状态（薄映射）

| Cursor 侧 | Armada `runs.status` | 看板 |
| --- | --- | --- |
| `generating` / codeblock applying / blocking Ask / pending plan | `running`（Ask/计划时可带 `pending_ask`） | 运行中（可附待处理） |
| idle 且本轮有助手结论（含 Windows 库内 `aborted`+正文） | `completed` | 完成 |
| idle 且用户中止、无结论 | `aborted` | 中止 |
| idle 且 error | `error` | 错误 |
| 操作员代停成功后 Cursor aborted | `aborted`（或现网 `cancelled` 仅当代停契约已如此；v1 不新造文案） | 跟 stop 载荷 |

**删除**：`end_reason = NO_ACTIVITY` 的写入；看板「已无活动」字符串。

### 4.2 完成通知去重

| 字段/手段 | 约定 |
| --- | --- |
| 触发 | `run.completed`（或现网等价 completed 边）且本操作员轮次尚未通知 |
| 操作员轮次 | 自最近一次 **操作员** 派发/续聊（`operatorAlertPrompt` 非空的 followup/start）起，到第一次完成通知 |
| reopen 后再 completed | **不**再发完成横幅 / APNs「任务完成」 |
| 新操作员续聊 | 新轮次，允许再通知 |

实现落点（v1 已定）：

- 桌面：`completionNotify` 用 `alert_prompt+prompt` 闩住同轮 `completed`；reopen→`running` **不清**闩。
- 手机 APNs：`relay/notifyEdges` 镜像同一闩（`notified_status` + `notified_prompt_key`）；reopen→`running` 保留 `completed` 闩；仅操作员键变化才允许再推。

### 4.3 详情

| 内容 | 契约 |
| --- | --- |
| 用户 / 助手 / 思考 / 工具 | 必须出现，与 Cursor 同序同义 |
| 纯 `<system_notification>` 无 `<user_query>` | 折叠或不进主气泡流（与现 `chatView` 空串策略对齐并统一） |
| 通知 + 协议 `<user_query>` | 进时间线 |
| subagent | 子线程可展开；不把子正文伪造成主卡唯一回复 |

### 4.4 兼容

| 项 | 策略 |
| --- | --- |
| 已 `NO_ACTIVITY` 的历史卡 | 只读展示保留旧 `end_reason` 字符串映射可删文案；新写入不再产生 |
| 扩展版本 | 本变中台为主；`REQUIRED_EXTENSION_VERSION` 不升除非扩展必改 |
| 公司仓 | 默认不推；点名再推 |

---

## 5. Cursor 源码对照（Q10）

摘自本机 Grok Build `workbench.desktop.main.js` / `workbench.glass.main.js`：

```text
isComposerRunning(e):
  status === "generating"
  OR codeBlockData.*.status === "applying" && !isNotApplied

isComposerLive(e,t):
  isComposerRunning(t) OR t.data.hasBlockingPendingActions === true

status === "aborted" → 若干「是否在跑」辅助函数直接 false

agent list: blocking/plan → needs_attention；否则偏 done
后台纯 shell 默认不把列表钉在 in_progress
```

**推论（实施必须遵守）：**

1. 卡 busy 条件 = Armada 已有 `composerTurnInFlight`（generating / blocking / plan），并确认 applying 若读库能拿到则纳入；拿不到则 v1 以 status+blocking+plan 为准，在风险登记。
2. Windows 正常结束常见 `status=aborted` + 有正文：侧栏 idle → 卡应 `completed`（现网 composerDb「有正文则 completed」与 Cursor UI done 一致，保留）。
3. 不得把「库内 aborted」单独展示成失败，除非无结论或明确 error。

---

## 6. 运行时链路

```mermaid
sequenceDiagram
  participant C as Cursor composer
  participant F as composerDb feed
  participant H as hub runs
  participant B as 看板/通知

  C->>F: tick status=generating
  F->>H: BSP / tools / text
  H->>B: running

  C->>F: tick idle (非 generating, 无 blocking/plan)
  F->>H: stop(completed|aborted|error)
  H->>B: 终态；若本轮首次 completed → 通知一次

  Note over C,H: 协议/subagent 再次 generating
  C->>F: 新 BSP / generating
  F->>H: reopen + arm
  H->>B: 再 running（不二次完成横幅直到…本轮规则）
  C->>F: 再 idle
  F->>H: stop
  H->>B: 终态；跳过重复完成通知
```

**失败路径：**

| 失败 | 行为 |
| --- | --- |
| 读库锁/半帧 | 下周期重试；不写 `NO_ACTIVITY` |
| stop 带错 gen | 现网 `decideStop`；不得为对齐而放宽 `STOP_GEN_RETIRED` 乱收口 |
| 代停 Cursor 失败 | 卡保持原状；审计失败原因（v1 范围见风险） |

**降级：** 无。删除 `NO_ACTIVITY` 后，读库长期不可用则卡可一直 running — 接受并靠扩展/机器健康暴露，不靠静默猜停。

**回滚：** `git revert` 本变；overlay 回上一包。

---

## 7. 安全与威胁模型

| 威胁 | 缓解 |
| --- | --- |
| 过早 completed 导致操作员以为结束、Cursor 仍在改文件 | idle 条件含 Ask/plan/blocking；generating 中不收口 |
| 重复完成推送骚扰 | 轮次去重 |
| 误把他人窗 composer 算进本卡 | 严格 cid 绑定 |
| 边界外：Cursor 改 glass 语义 | 验收对照本机 workbench；升级 Cursor 后重跑对照测试 |

审计：保留 `GEN_ARMED` / `GEN_ARMED_SKIP` / stop 相关；新增或复用 `NOTIFY_COMPLETED`（若走 hub）。

---

## 8. 实施路线图

### Phase v1（本变，必须）

| 项 | 验收 |
| --- | --- |
| Cursor idle → 合成 stop，去掉 idle 下的 `heldForContinuation` 硬挡 | 单测：结论已出 + 协议气泡已在 + status 非 generating → 出 stop；侧栏等价 idle |
| 再 generating → reopen | 单测：completed 后 BSP/generating → running |
| 删除 `sweepSilentRunning` 的 `NO_ACTIVITY` 结卡 | 单测删除或改为「不再结卡」；代码无 `NO_ACTIVITY` 写入 |
| 删除看板「已无活动」 | `boardState` 测试更新 |
| 完成通知去重 | `completionNotify` / hub 测：reopen 再 completed 不二次 |
| 详情纯通知折叠 | `chatView` 测 |
| CHANGELOG Unreleased | 有修复说明 |
| 测试绿 + push `origin/master` + overlay | 包装 bun 含改动 |

### Phase v1.5（触发：代停未对齐或 applying 读不到）

| 触发 | 做 |
| --- | --- |
| 操作员取消仍先改卡 | 扩展代停 Cursor 后再跟 stop |
| 读库无 codeBlock applying | 若回归发现 applying 期间小豆子亮而卡灭，补字段 |

### Phase v2（触发：产品要列表态 `needs_attention` 独立列）

| 触发 | 做 |
| --- | --- |
| 看板要显式「待 Ask/计划」列 | 与 Cursor agent list 四态对齐，仍不另造文案 |

**上线 gate（v1）：** 单测绿；设计验收清单勾完；Grok 4.7 subagent 对照本文无 Critical 偏离；overlay 后 7380 为包装 bun。

---

## 9. 风险与未决

| 风险 | 影响 | 应对 | 状态 |
| --- | --- | --- | --- |
| idle 收口后桌面弹完成，协议又立刻 reopen | 横幅与再亮并存感 | 通知去重 + reopen 合法 | 开放-实施中 |
| 删除 `NO_ACTIVITY` 后卡永转（扩展挂死） | 操作员无自动收口 | 机器/扩展健康；不恢复静默猜停 | 接受 |
| 代停未做完 | Q8 部分未满 | v1.5；风险登记 | 未决-v1.5 |
| applying 未进读库 | 短暂状态偏离 | v1.5 | 未决 |
| 阻塞项 | 无 | — | 无 |

---

## 10. 评审检查清单

- [x] 固定章节骨架覆盖
- [x] MVP/v1/v1.5+ 切分
- [x] 非目标、风险、阻塞、验收
- [x] 跨面：中台为主；扩展不升号则同号 overlay；公司仓不默认推
- [x] 修订记录

**落地验收（Grok 4.7 对照）：**

1. 规范条文 ↔ 代码/测试一一有据  
2. 无残留 `NO_ACTIVITY` 写入与「已无活动」展示  
3. idle + 协议气泡不得再挡 stop  
4. reopen 与通知去重符合 §4.2  
5. 详情折叠策略符合 §4.3  
6. 指出任何「自造状态机」回归  

---

## 11. 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-11 | 初稿：grill 锁定 R1–R7 / Q1–Q12；标为实施基准 v1 |
| 2026-12-11 | v1 落地：idle 收口、协议可 reopen、删 NO_ACTIVITY/已无活动、完成通知去重、详情协议句可见 |
| 2026-12-11 | Critical 修订：协议 BSP 不 reopen（真活动才拉回）；纯通知 idle 可 stop；relay APNs 同轮去重；iOS/Android 删「已无活动」 |
