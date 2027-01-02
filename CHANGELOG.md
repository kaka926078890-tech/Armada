## 2026-12-02 — 扩展 0.4.84 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

- Mac 续聊按 Cursor 的 bundle id 解析 System Events 进程名，不再写死 `process "Cursor"`。本机 Cursor 3.32 的本地化显示名是 “Grok Build”，0.4.83 会立刻 `FOCUS_LOST`。
- 同时认 `finclip.code-workspace` / `finclip.code-workspace (Workspace)` 这类标题段；System Events 失败时用 `open -b` 打开本窗工作区文件提到前台，仍不 activate 整个应用后乱发键。

装扩展 **0.4.84**。同号 0.4.83 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.84` 的包装 hub，覆盖安装后用 now 强制 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，这一轮不用升。中转这一轮不用升。

## 2026-12-02 — 扩展 0.4.83 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

- 多窗口续聊选窗改为按工作区标题切段，并核对本窗 `data-armada-window-id`。不再把 `vscodeWindowId` 当成 `sessionId`，也不再在标题 contains 失败或只 activate「Cursor」之后继续发键。
- 选不中目标窗时直接 `FOCUS_LOST`，避免 Cmd-V / 回车打进另一扇窗后空等 20 秒报 `FOLLOWUP_NOT_STARTED`。同文重试仍须 transcript 变大或本轮 hook。

装扩展 **0.4.83**。同号 0.4.82 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.83` 的包装 hub，覆盖安装后用 now 强制 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，这一轮不用升。中转这一轮不用升。

## 2026-12-02 — 扩展 0.4.82 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

- 续聊开始判定不再把上一轮 hook 或后来找到的旧 transcript 当成这一轮已发出。
- Mac 多窗口续聊会先聚焦目标对话，再把本窗口提到前台，然后才粘贴回车；不会新开聊天，也不走调试口。

装扩展 **0.4.82**。同号 0.4.81 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.82` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，这一轮不用升。中转这一轮不用升。

## 2026-12-02 — 扩展 0.4.81 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

- Mac 续聊在调试口不通时，先把 Cursor 拉到前台再按键提交。前台列表为空或 AppleScript -1719 时不再把原始 osascript 错误抛成 FOLLOWUP_FAILED；已绑定的对话仍然不会新开聊天。
- 续聊被拒绝后，卡片上的 `prompt` 仍是上一句，但 `alert_prompt` 留下没发出去的原文，手机看板搜得到。
- 已经开始的工具（还没有 postToolUse）视为活动，不再因为 5 分钟没有新事件就标成无活动。只有 beforeSubmitPrompt、工具已结束的静默卡片仍会收成异常。

装扩展 **0.4.81**。同号 0.4.80 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.81` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，这一轮不用升。中转这一轮不用升。

## 2026-12-01 — 扩展 0.4.80 · Android 0.1.20

- 续聊注入成功后等 Cursor 真正开轮（beforeSubmitPrompt 或 transcript 新用户句）再报 running；超时以 FOLLOWUP_NOT_STARTED 拒绝，避免假 running 和失败后粘滞重试。
- 多根工作区下按所有 workspace folder 查找并监视 transcript（jsonl 常落在第一个文件夹的 project slug 下）。
- Android：详情轮询读当前 `streamHealthy`；派发/续聊 POST 成功立刻 `applyStreamRun`；全量刷新并行且不覆盖更新的本地快照；详情续聊不再第二次全量刷新；目标还在跑时不让选图。

装 `Armada-Remote-0.1.20-release.apk`（versionCode 21），盖掉 **0.1.19**。扩展须空闲 Reload 到 **0.4.80**（同号不会覆盖）。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.80` 的包装 hub。不要先装再 Reload 漏掉 vsix 小版本。中转这一轮不用升。

# Changelog

Armada 按 **面** 发版：扩展、桌面、iOS、Android 可以不同号。README 顶部「当前版本」表只反映此刻要装的号；本文件按日期记下每个号修了什么、新了什么。

格式：[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。版本号来源见 skill `armada-release-docs`。

未打新号就合进 `master` 的改动先写在 **Unreleased**；下次升号时整段搬进对应版本。

---

## Unreleased

### 修复

- Mac hub 读 Cursor `state.vscdb` 时每拍重新打开只读连接。长连接会停在通知轮写完之前的快照上：`r-babc191c` 在 02:22:16 已经结束，卡片却要等到 02:39:49 才补上结果。
- 空 header 长对话里，后台任务通知用户气泡第一次落盘时文本可能还是空的。中台现在把这条空用户也当成当前开轮，随后原地填上的正文、思考和回复会在下一拍读到，卡片不用再等到窗口重新获得焦点才出结果。
- 通知用户气泡第一次读库失败时，中台会继续重试这一行，并盯住它所属的那一轮。用户、思考和回复随后原地填上时，卡片不用再等 key 数量变化或窗口重新获得焦点才出结果。
- 运行中 steer 不再把「上一轮还在 generating」当成这一句已经发出。扩展要看到这一句自己的 beforeSubmitPrompt 或 transcript 新用户句才 ACK。后一句已经落地、或卡片 completed 时，从未出现的 steered 标 failed，详情不再把这句假用户气泡挂在末尾（`r-fcfa0548`「停一下。我觉得你现在的实现特别有问题。」）。
- 长对话按需读库：第一次仍整段装入，之后只核对当前轮长度和新增气泡。忙闲只读对话头；已停卡片不再每秒给全部历史气泡做 `length(value)` 指纹。已跟上的卡片只规划最后一条已见用户之后的气泡，历史工具/思考用集合判断是否发过。空头列表的长对话不再堵住中台主线程（`r-1b059366`）。
- 卡片忙闲改跟 Cursor `conversationState.lastRun`：Agents Window 通知轮磁盘仍是 `aborted`+`unfinishedRunAt`+uuid 时，`lastRun.status===RUNNING` 且 runId 对上 live uuid 就继续转；`COMPLETED`/`FAILED`/`INTERRUPTED` 即使壳还在也收口。不再用通知显隐当执行态（`r-1b059366` 提前 completed，同时保住 `r-dc6e907a` / `r-f7b200f9` 停转）。Mac hub 与 Windows 扩展仍共用 `composerTurnInFlight`。
- 详情、手机对话、复制正文按 Cursor `akl`/`lkl` 折叠后台任务通知：连续提醒合成一颗 Finished 芯片；有工具时只留最后一条助手正文，没有工具时提醒回复全部不进正文。操作员自己的正文仍在。
- 提醒回复若先于 Finished 芯片入库（`r-3fda0d78` seq 414 再 416），按父气泡把回复排到芯片后面再折叠。操作员轮次只留最后一条正文，中间进度不进详情。
- 详情用户气泡补上 Cursor `selectedImages` 缩略图，并把 richText mention 画成芯片。Cursor 里直接发的图和 `@文件` 不再只剩纯文本。
- 详情、手机对话、复制正文按 Cursor `akl`/`lkl` 分开折叠：`kind: subagent` 与后面的 `kind: shell` 不是同一组。子代理完成后 Cursor 留下的报告（`r-1b059366` 的实机结果表）继续显示；详情页带上工具事件，后面连续 shell 提醒仍只留最后一条正文。

### 工程化

- 删除已无写入路径的 `writeDeferredStop` / `maybeReplayDeferredStop`、子 jsonl `BG_DRAIN` latch、以及无引用的 `QUEUE_DRAIN_MS`；出站/队列不再通过 deferred 重放挡收口。`deferred_stop` 列仅作历史残留清理。matching live stop 仍立刻终态；迟到旧 gen 仍只审计 ignore。
- `RunService` 拆出 `runsOutbound` / `runsAsk` / `runsChatgpt` / `runsFollowup`（facade 不变）。扩展 `activate` 状态收进 `RunTracker`。通知常量 `ALERT_*` 单源 `hub/src/alertNotify.ts`（web/relay 共用）；relay 不再手写 LIVE 数组。执行态契约白名单：`hub/test/statusParity.contract.test.ts`。
- 取消意图落库 `cancel_requested_at`（抗 hub 重启）。composer in-flight 探针三态：远端/库不可达返回 `null`，不 reopen、不当 idle。

### 修复

- 详情按 Cursor 同一判据画后台任务完成：`isSimulatedMsg` 且 `simulatedMsgReason===3` 时不把确认句画成用户气泡，改画 `Finished` 加 `simulatedMessageMetadata.title`；`suppressUIDisplay` 则整颗芯片也不画。这一折不展示思考，工具按紧凑行露出，助手正文仍在。
- `r-dc6e907a`：Agents Window 纯 `system_notification` 轮磁盘仍可能停在 `aborted`+`unfinishedRunAt`+live uuid，Cursor 已 idle。共享 `composerTurnInFlight` 不再把这拍当成操作员续聊 busy；Mac hub feed 与 Windows 扩展 feed 同一套。操作员直聊 `ura+uuid` 仍 busy；通知轮仍 `generating` 也仍 busy。探针 `readComposerTurnInFlight` 读开轮用户句，避免 ingest 把终态卡拉回。
- 详情收到终态时补拉事件。`run.status` 只刷新了标题，正文还停在第一句用户气泡上时，打开着的卡片会整页空白（`r-6feb639e`）。`/api` 响应带 `Cache-Control: no-store`。
- 详情不再把 Cursor 的合成确认句画成用户气泡。后台任务完成和子代理 hidden summary 在 Cursor 里不是用户消息；`Implement the plan as specified` 仍显示。已入库、没有 `isSimulatedMsg` 的旧事件按确认文案隐藏。收口逻辑不变。
- `r-6fcfec37`（Windows 续聊卡死运行中）：同拍协议 BSP 把 live 推走并 retire 了 openReq，idle stop 仍盖 openReq → `STOP_GEN_RETIRED`。`onStopEvent` 在 live 已见且非操作员 BSP 武装时按 live 收口（`STOP_STAMP_REPAIR`）；hub 启动 `reconcileRetiredIdleStops` 收已卡住的卡。uuid 清空 stop 优先盖 `liveGenerationId`；`shouldHoldStopBeforeTurnLived` 在 live 未 lived 时挡停（保护刚续聊）。不改 `decideStop` 出口表；sidecar `STOP_GEN_MISMATCH` 仍 ignore。中台 overlay 即可清这张卡，不必重装 Windows 扩展。
- 中途 steer 空 `requestId`、Cursor 已 completed：收口看这一轮自己的 `turnDurationMs`，不再要求 live 先被记成 `generating`。Agents Window 整轮不写 `generating`，`livedGens` 会一直是空的，卡片就收不回去（`r-d5b5658f`）。没有自己回复的新用户仍挡在上一轮 completed 壳上。契约 C10。
- Cursor 直接开跑、Armada 尚无卡：`composerAdopt`（门闩+扫候选人）与 `RunService.adoptFromCursorComposer`（落库）分开；feed 只编排。主对话 busy 且未绑才建 running 卡，子代理不建；同区有待绑派发本拍让路。不回扫历史。契约 C9。
- 执行态一次做完：feed 单一 `reopenWhenDbBusy`（父∪子 `composerTreeBusy`）并武装 Cursor `chatGenerationUUID`；去掉早期 `reopenWhenComposerInFlight` 分叉。契约 C7/C8 覆盖直聊开跑→收口→通知键。无 live 时 retired stop 仍 apply。
- 边缘态假转圈（`r-6aeaa533`「先复述」）：新用户落在上一轮 completed/none 壳上时，须本轮见过 generating 才允许 uuid 清空收口，避免同拍误发旧 gen 的 `stop:completed`。Mac feed 传入 `live_generation_id`；`decideStop` ignore 后解开 `stopped` 闩并用 hub live 重武装；`reopenWhenComposerInFlight` 成功同样解闩。`aborted`/`error` 不再被残留 Ask/plan 标志当成 in-flight。代停未发出时清 `cancelRequested`，避免随后 completed 记成 cancelled。`cursorFromEmitted` 从思考/工具/回复事件恢复 `livedGens`。
- 新用户落库而 `chatGenerationUUID` 仍挂上一轮 gen 时，不得用旧轮 settled / cut 再发 stop；本轮 lived 键只认最新用户 `requestId`。stop 解闩有 `STOP_RESEND_MAX` 上限。
- middleware 假完成（`r-3acc473d`）：busy = 父∪Task 子 `composerTurnInFlight`（loading 并集）。子仍 generating 时不收父卡；双 idle 立刻 stop。删除 transcript `reopenWhenOpenSubagent` 与 `closed` 粘滞挡停；终态仅在读库仍 busy 时 `reopenWhenDbBusy`。
- 直接在 Cursor（Agents Window）续聊：库内 status 常停在 `aborted`，但会写 `unfinishedRunAt`。busy 认 **`unfinishedRunAt` + 仍有 live `chatGenerationUUID`**（裸 ura 是旧 Task 粘滞，不钉卡）。终态卡可 reopen，回合结束仍发 completed，方便手机通知。
- feed：DB 已是 `running` 但 cursor 仍被历史 `stop` 闩住时解闩，避免 hub 重启后 idle 永不再发 stop（假 loading）。
- `decideStop`：无 live 时 retired gen 的 stop 改为 apply（直接续聊 reopen 后常见）；有 live 时仍 ignore RETIRED，保护在跑续聊。

- 看板在途对齐 Cursor 侧栏小点（glass `c0n` / `isComposerRunning`）：只认 `generating`、Ask 阻塞、待确认计划。不再把残留 `chatGenerationUUID` / `queueItems` / `unfinishedRunAt` 当 busy。
- 去掉 `unfinishedRunAt` 专用收口。中途 abort 且侧栏已 idle（`!composerTurnInFlight`）即收；`livedGens` 只审计（v1.1 序 3 覆盖旧 `r-7d236cbc` / `r-02f61132` 闸门）。
- running 时纯 `system_notification`（无 `user_query`）不再武装/退役 generation；真轮 composer stop 不会变成 `STOP_GEN_RETIRED`（同卡 shell 通知竞态）。带协议 `user_query` 的续跑仍正常 rearm。中台即可，扩展不用升。
- 卡片执行态对齐 Cursor 小豆子：Cursor idle 时协议续写不再拖收口；纯通知 idle 可 stop；协议 Briefly inform BSP / 纯 notification / 单独 preToolUse 不 reopen，真写作（思考/回复）或操作员 BSP 才拉回。删除 `NO_ACTIVITY` 结卡与中台/手机看板「已无活动」。同操作员轮次 reopen 再完成不重复弹「任务完成」/APNs。详情折叠纯通知。合成确认句不再画成用户气泡。见 `docs/superpowers/specs/2026-12-11-armada-cursor-status-parity-design.md`。
- 思考/回复 reopen 终态卡时同步武装 live generation，避免随后 stop 变 `STOP_UNARMED`、卡永久「进行中」（`r-def80545`）。
- v1.1 拆除旁路（见设计文档 §12）：删除 phantom/orphan/unstarted 静默扫；`QUEUE_DRAIN` / `BG_DRAIN` 不再挡住已匹配的 completed stop。
- 续聊在 Cursor 仍为 aborted 壳、本 gen 未见 generating 时不再当拍 stop，避免误进「已取消」。看板 `aborted` 归「已完成」列（操作员取消仍是「已取消」）。
- v1.1 拆除 3：父卡收口不再看 `childBusy` / `childStillBusy`；删除 `heldForContinuation` 文案三分、`abortHold`、以及 `toolStillRunning` / `livedGens` 对收口的否决。busy 只认 `composerTurnInFlight`；`aborted` 且非 in flight 当拍收口。
- v1.1 拆除 4–6：终态卡在 composer feed **每拍**读到父 composer in flight 时回到 running（不单靠 BSP 时序）；删除 `reopen_activity` 武装、afterAgent* 复活、`reopenAfterResumeStall` 与文案白名单（上一条「思考/回复 reopen」作废）。`decideStop`：匹配 live / UNARMED / 无 live 初轮 apply；`STOP_GEN_RETIRED` / `STOP_GEN_MISMATCH` / `STOP_NO_GEN` 仍 ignore，避免迟到旧 gen 砍续聊；删 `STOP_SESSION_GEN`。
- jsonl `turn_ended` 与 `sessionEnd`（含关窗）不再改卡、不再重放成 stop，详情时间线照常保留。
- 取消在途卡不先改卡：只发 `run.cancel`，等 Cursor idle/aborted 的 stop 再收成 cancelled；还没有对话的派发/绑定中任务与排队任务仍立即取消。详情头部 `running` 显示与看板一致的转圈。

### 操作员注意

扩展升到 **0.4.110** 后须 overlay 中台，并空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **62**。Android 仍是 **0.1.36**。

---

## 2026-12-28 — 终态种类改跟 Cursor `status` + `abortReason`

- 卡片收口读 composer `abortReason`。用户中止只认 `isUserAbortedComposer`：`status=aborted` 且 `abortReason` 为 `user` 或 `remote_control`。磁盘单独一个 `aborted` 壳、通知轮没有新正文，都收成完成，不再误进已中止，也不再误弹「任务已中止」。
- `FAILED` / `abortReason=error` 记异常。忙闲仍跟 `lastRun`。Mac 中台与 Windows 扩展共用 `composerIdleStopStatus`。
- 规则和规格改用工程名（`isBackgroundTaskCompletion`、`foldNotificationGroups`、`isUserAbortedComposer`），不再把 Cursor 压缩函数名写成契约。
- 手机看板 `aborted` 与桌面一样进「已完成」列，详情写已中止。

本条改中台读库与手机列映射。扩展若从本仓源码打包，需重新 pack。桌面、手机号这一轮不升。

---

## 2026-12-24 — 扩展 0.4.111 · iOS TF 62 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 详情打开只拉最近一轮正文。对话记录仍拉全文。
- 续聊点发送后，中台收下就关掉发送页，列表刷新放到后台。发送过程不再跟着助手整轮对话一起转圈。

### 操作员注意

装 iOS TestFlight **62**。**61** 打开详情仍会拉整段对话，发送后要等刷新才关掉。公网中转已转发 `turns`，对话记录能拉全文。扩展仍是 **0.4.111**，不用 Reload。桌面仍是 **0.1.0**。Android 仍是 **0.1.36**（versionCode 37）。中台这一轮已经 overlay 过，不用再为这个包装一次。

---

## 2026-12-24 — 扩展 0.4.111 · iOS TF 61 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 后台任务完成气泡带 `isSimulatedMsg` 且 reason 3，并附上 `Briefly inform` 时，Cursor 已经 idle 后卡片不再继续 loading。判断跟 Cursor 的 `oj`，不再用「有没有 user_query」代替。
- 详情按 Cursor 同一判据画后台任务完成：reason 3 画 Finished 芯片；`suppressUIDisplay` 则整颗芯片也不画。这一折不展示思考。

### 操作员注意

装扩展 **0.4.111**。同号 **0.4.110** 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.111` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **61**。Android 仍是 **0.1.36**（versionCode 37）。中转不用升。

---

## 2026-12-23 — 扩展 0.4.110 · iOS TF 61 · Android 0.1.36 · 桌面 0.1.0

### 修复

- Agents Window 纯系统通知轮如果磁盘还停在 `aborted` + `unfinishedRunAt` + live uuid，Cursor 已经 idle 时，卡片不再被拉回「运行中」，也不会一直转圈。Mac 中台读库和 Windows / 远端扩展读库走同一套判断。操作员在 Cursor 里直接续聊仍会保持运行中。

### 操作员注意

装扩展 **0.4.110**。同号 **0.4.109** 不会覆盖。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.110` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **61**。Android 仍是 **0.1.36**（versionCode 37）。中转不用升。

---

## 2026-12-23 — 扩展 0.4.109 · iOS TF 61 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 手机详情按整页排 Markdown，不再回收正在看的段落。流程图按缩放后的高度绘制，不再只剩第一个节点，图后面也不再空出一大块。滚动时正文不再闪一下又消失。

### 操作员注意

装 iOS TestFlight **61**。**60** 的详情仍会把流程图裁成半截，滚动时正文会闪、中间会空出大块空白。扩展仍是 **0.4.109**，不用 Reload。桌面仍是 **0.1.0**。Android 仍是 **0.1.36**（versionCode 37）。中转不用升。

---

## 2026-12-23 — 扩展 0.4.109 · iOS TF 60 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 手机详情里的流程图按真实尺寸绘制，不再被首帧高度压成看不清的小图。点「点击放大查看」可全屏滚动、双指缩放。
- 详情表格每列至少留四个汉字宽，表头不再挤成单字。正文按词换行，行距跟系统字体走。

### 操作员注意

装 iOS TestFlight **60**。**59** 的详情会把流程图缩成小图，表格表头也会挤成单字。扩展仍是 **0.4.109**，不用 Reload。桌面仍是 **0.1.0**。Android 仍是 **0.1.36**（versionCode 37）。中转不用升。

---

## 2026-12-18 — 扩展 0.4.109 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 非中台受控端读库收口时，`stop` 盖中台这一轮的 `live_generation_id`。本地把已退役的 Cursor requestId 记成 live 后，中台会以 `STOP_GEN_RETIRED` 丢掉这次收口，卡片停在运行中（`r-f98a51ac`）。

### 操作员注意

扩展装 **0.4.109**。同号 **0.4.108** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.109` 的包装 hub。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。

## 2026-12-18 — 扩展 0.4.108 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 非中台受控端由扩展读本机 `state.vscdb`，调用与中台本机 `composerDbFeed` 相同的游标、盯梢、忙闲和收养函数。中台本机仍由中台进程读库。还没确认是不是中台本机时，扩展不读。已完成的卡在父或子对话正在忙时拉回运行中；未挂卡的主对话建卡。Reload 先按已有事件恢复游标，不再把历史用户句重放成新的一轮。扩展开始读库后，transcript 的 size watch 和磁盘合成 stop 停掉。身份确认后补挂已有卡。续聊等待只在确认不是中台本机时才打开 `state.vscdb`。

### 操作员注意

扩展装 **0.4.108**。同号 **0.4.107** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.108` 的包装 hub。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。

## 2026-12-18 — 扩展 0.4.107 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- Windows 扩展重新打入 `planComposerTick`。中途插话没有 `requestId` 时，按这一轮自己已经写完的 `turnDurationMs` 收口，`stop` 使用中台 live 生成号。Agents Window 整轮不写 `generating` 时，卡片不再停在 loading（`r-d5b5658f`）。还没有自己回复的新用户仍不收口。

### 操作员注意

扩展装 **0.4.107**。同号 **0.4.106** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.107` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。这一轮不用升手机和中转。

---

## 2026-12-15 — 扩展 0.4.106 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 新建对话只要带上 `context`，`fileSelections` 就一定是数组。Cursor 用 `partialState.context` 整份换掉默认 `Fm()`（里面本来有 `fileSelections: []`）。只带图片时这个字段被丢掉，之后 `composer.addfilestocomposer` 对它做 `[...D, ...T]` 且没有默认值，抛 `D is not iterable`。
- 续聊文件只走这条命令。命令成功时自己写入文件芯片，不打开 `@` 菜单。然后聚焦 composer，回车一次。已经缺这个字段的旧对话不再改贴 `@路径`（那次回车只接受补全、不提交），直接拒绝 `FILE_SELECTIONS_MISSING`。

### 操作员注意

扩展装 **0.4.106**。同号 **0.4.105** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.106` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。这一轮不用升手机和中转。缺 `fileSelections` 的旧对话，带文件的续聊会拒绝；这版之后新开的对话可以续聊带文件。

---

## 2026-12-08 — 扩展 0.4.105 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- Mac 上文件芯片写在提示词下一行时，绑定仍能认上派发原文。不再停在「正在接上这次对话」。
- 续聊带文件、调试口不通时，Cursor 首次写入 `fileSelections` 若抛 `M is not iterable`，改为粘贴 `@.armada/inbox/…` 提及并继续提交，不再整轮 `FOLLOWUP_FAILED`。

### 操作员注意

扩展装 **0.4.105**。同号 **0.4.104** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.105` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。这一轮不用升手机和中转。

---

## 2026-12-07 — 扩展 0.4.104 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- Windows 作曲表上报的提交会回写本机生成号。没有 requestId 的后续收口使用这个号，不再带着续聊开始时已经退役的中台号，卡片不再停在运行中。

### 操作员注意

扩展装 **0.4.104**。同号 **0.4.103** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.104` 的包装 hub。Windows 把 `armada-agent-0.4.104.vsix` 解开到扩展目录后再 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **59**。Android 仍是 **0.1.36**。这一轮不用升手机和中转。

---

## 2026-12-07 — 扩展 0.4.103 · iOS TF 59 · Android 0.1.36 · 桌面 0.1.0

### 修复

- 手机详情里的行内代码改回文字绘制。`chatGenerationUUID`、仓库名和提交号不再变成空白。
- 表格按屏幕宽度折行。中文单元格不再被裁到屏幕外面。
- Windows 卡片在同一条用户气泡已经结束后，不再因为 `chatGenerationUUID` 换成另一个号就重新转圈。已经停过的那一轮如果被旧扩展又拉起来，安静五分钟后收回完成；新的一句仍会重新开始。这一条在中台，不在 TestFlight 包里。

### 操作员注意

装 iOS TestFlight **59**。**58** 的详情会丢掉行内代码，并把超宽表格裁在屏幕右缘。扩展仍是 **0.4.103**，不用 Reload。桌面仍是 **0.1.0**。Android 仍是 **0.1.36**（versionCode 37）。中转不用升。

---

## 2026-12-07 — 扩展 0.4.103 · iOS TF 58 · Android 0.1.36 · 桌面 0.1.0

### 新增

- 手机对话记录在列表比一屏长、人还在上部时，右下角显示「跳到最底部」。详情页保留「回到顶部」。

### 修复

- 已绑定续聊先在本窗工作台进程内写入。认窗在 `getAllWebContents()` 为空时改为从 `BrowserWindow` 收集页面，再按标题核对。生产包要退回按键时，先确认 `composer.getOrderedSelectedComposerIds` 选中的就是这条 conversationId，才全选、粘贴、回车。确认不了报 `FOLLOWUP_COMPOSER_UNCONFIRMED`，不再空等 20 秒。不把 `composer.openComposer` 没抛错当成已选中，也不把已绑定续聊改成 `composer.createNew`。系统按键只在目标窗真正拥有键盘焦点时发出；对不上停在 `WORKBENCH_UNAVAILABLE`。
- 手机详情和对话记录的 Markdown 改为原生块，随父列表滚动。只有 Mermaid 仍用有高度上限的 WebView。未展开时只显示去掉标记后的纯文本前缀，最多 240 个码点，不再为折叠去测量整段或启动 Mermaid。详情终态正文仍不折叠。连接失败显示在详情里。
- iOS 工程里 `MarkdownBlocks.swift` 与 `Assets.xcassets` 不再共用同一个文件 ID，归档会编进原生 Markdown。表格行属性不再和 `View.body` 重名，列宽计算不再把参数名当成 `min`。
- Mac 从中台打开文件夹改为按 Cursor 的 bundle id（`open -b`）。应用显示名或磁盘目录是 Grok Build 时，不再因为 `open -a Cursor` 找不到应用而提示「没有打开这个文件夹。」创建舰队时，`Grok Build.app` 和 `Cursor.app` 都算已安装。

### 操作员注意

扩展装 **0.4.103**。同号 **0.4.89** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.103` 的包装 hub，覆盖安装后空闲 Reload。Windows 把 `armada-agent-0.4.103.vsix` 解开到扩展目录后再 Reload。桌面仍是 **0.1.0**，打开文件夹的 bundle id 路径随这次覆盖安装生效。Android 安装包是 `app-release-unsigned.apk`（versionName **0.1.36**，versionCode 37），仓库里没有发布签名。装 iOS TestFlight **58**。**57** 没有原生 Markdown、240 码点折叠预览和「跳到最底部」。中转不用升。

---

## 2026-12-07 — 扩展 0.4.89 · iOS TF 57 · Android 0.1.25 · 桌面 0.1.0

### 修复

- 冷重放整段 Composer 时，已经结束的轮次上的工具不再带生成号，不能把当前轮从 live 上换下来。
- 退役过的生成号在这条任务里一直保留，不再只留最近 32 个。收口因此不会被记成 `STOP_GEN_RETIRED` 后丢掉，卡片不再在任务完成后一直转圈。
- 没有 requestId 的续聊，收口使用中台签发的生成号。
- Windows 续聊抢前台时先按一下 Alt，再用 SwitchToThisWindow。文件名提及允许中文。

### 操作员注意

扩展装 **0.4.89**。同号 **0.4.88** 不会覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.89` 的包装 hub。Windows 把 `armada-agent-0.4.89.vsix` 解开到扩展目录后再 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **57**。Android 仍是 **0.1.25**。这一轮不用升手机和中转。

---

## 2026-12-02 — 扩展 0.4.88 · iOS TF 57 · Android 0.1.25 · 桌面 0.1.0

### 修复

- iOS 详情把空白收成一个空格后再判断是不是同一句提示词。带空行的已落库用户句不再把已完成的这一轮藏掉。

### 操作员注意

装 iOS TestFlight **57**。**56** 仍按原文比较，空行不同就会藏掉这一轮。扩展仍是 **0.4.88**。桌面仍是 **0.1.0**。Android 仍是 **0.1.25**。这一处比较在 App 里，不需要为它更新公网中转。

---

## 2026-12-02 — 扩展 0.4.88 · iOS TF 56 · Android 0.1.25 · 桌面 0.1.0

### 修复

- 续聊发键前先把目标工作区那一扇窗抢回键盘焦点。焦点停在另一扇窗时，不往那边全选、粘贴或回车。
- 抢回之后先全选再删除，清掉上次贴进输入框却没按回车的草稿，然后重新贴上这一次的提示词并回车。

### 操作员注意

扩展装 **0.4.88**。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.88` 的包装 hub。Mac 覆盖安装后空闲 Reload。Windows 把 `armada-agent-0.4.88.vsix` 解开到扩展目录后再 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **56**。Android 版本号对齐到 **0.1.25**（versionCode 26），这一轮没有新 APK。

---

## 2026-12-02 — 扩展 0.4.87 · iOS TF 56 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 手机详情跟中台一样：进行中显示最近一句思考，对话记录里的思考可以折叠，任务还在跑时大约每秒刷新。续聊开始后详情只留当前这一轮（话、一块思考、回复）。iOS 与 Android 同一套。

### 操作员注意

装 iOS TestFlight **56**。**55** 的详情没有这段思考折叠，续聊后仍会堆上一轮。扩展仍是 **0.4.87**。桌面仍是 **0.1.0**。Android 源码已对齐，这一轮没有新 APK，已装的 **0.1.20** 仍是旧详情。思考进度要在手机上出现，公网中转也要换成带 `progress` 的这一版；旧中转仍只回原来的对话回合。

---

## 2026-12-02 — 扩展 0.4.87 · iOS TF 55 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 卡片是否还在跑，跟 Cursor 的在途判断一致：`status` 为 `generating`，或 `chatGenerationUUID` 还在，或 `queueItems` 没空。崩溃重启后这些字段由 Cursor 自己改写或清掉，清掉之后才收口。续聊等待用同一条，点还在时不再报 `FOLLOWUP_NOT_STARTED`。Mac 中台和 Windows 扩展走同一段判定。
- Windows 续聊的按键和贴图改走同一个预编译常驻进程。扩展激活时先加载 WinForms，READY 最多等 30 秒；之后按键仍是 8 秒、贴图仍是 15 秒。不再每次派发新开 PowerShell，避免冷启动超时后第一次失败、重试才成功。

### 操作员注意

扩展装 **0.4.87**。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.87` 的包装 hub。Mac 覆盖安装后空闲 Reload。Windows 把 `armada-agent-0.4.87.vsix` 解开到扩展目录后再 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **55**。Android 仍是 **0.1.20**。

---

## 2026-12-02 — 扩展 0.4.86 · iOS TF 55 · Android 0.1.20 · 桌面 0.1.0

### 修复

- iOS 对话记录的气泡按列表给出的宽度排，右侧留出和左侧一样的 16pt。上一版按整屏宽度排，文字从右边贴边溢出。

### 操作员注意

装 iOS TestFlight **55**。**54** 的对话记录右侧贴边。扩展仍是 **0.4.86**。桌面仍是 **0.1.0**。Android 仍是 **0.1.20**。

---

## 2026-12-02 — 扩展 0.4.86 · iOS TF 54 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 手机卡片的时长按这一轮的开始和结束时间计算。运行中的卡片不再停在 0 秒。hub 快照和中转带上 `startedAt`、`endedAt`。中转还是旧版时，App 仍用原来的计时。
- 详情底部把「对话记录」和「取消任务」收进和「复制正文」同一排。取消只在运行中出现，用红色。重试仍留在正文里。

### 操作员注意

装 iOS TestFlight **54**。**53** 的运行中卡片时长会停在 0 秒，详情里的取消是整行按钮。时长要准，公网中转也要换成带 `startedAt` / `endedAt` 的这一版。扩展仍是 **0.4.86**。桌面仍是 **0.1.0**。Android 源码已对齐，这一轮没有新 APK，已装的 **0.1.20** 仍是旧计时和旧底栏。

---

## 2026-12-02 — 扩展 0.4.86 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 卡片是否还在运行中，跟 Cursor 侧边栏同一个条件：composer status 仍是 `generating` 就保持运行中。状态已经离开 `generating`、跟进气泡没有 requestId 时，stop 带上当前武装的 generation。中台不再把这次收口记成 `STOP_NO_GEN`，卡片不再停在运行中。Windows 扩展和中台本机读表走同一段判定。
- Mac 续聊不再把按键打进另一扇 Cursor 窗。Cursor 不在前台时（例如操作员正在 Armada 里点发送），AXRaise 目标窗后激活应用，macOS 会把键盘焦点还给上一扇焦点窗：desk 的续聊「测试：你好2」被 Aris 窗口提交（2026-12-02 10:51）。现在每次发 Cmd+V、回车之前都读系统焦点窗，标题必须属于目标工作区。不是时先用 `open -b` 打开这个工作区，再退回精确标题 AXRaise，每步最多等 3 秒；仍不是就 `FOCUS_LOST`，一个键都不发。
- System Events 解析不到 Cursor 进程时无法核对焦点，直接 `FOCUS_LOST`，不再盲发。

### 操作员注意

扩展装 **0.4.86**。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.86` 的包装 hub。续聊会把目标 Cursor 窗切到前台，约 1.5 秒。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**。

---

## 2026-12-02 — 扩展 0.4.85 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- Mac 续聊按 bundle id 找 Cursor 进程的 AppleScript 用了保留字 `named` 当变量，每次都编译失败（-2741），只能靠 `open -b` 退路聚焦。变量改名，并在测试里用 `osacompile` 真编译生成的脚本。
- 发 Cmd+V / 回车被系统拒绝时，扩展日志写出 osascript 原始错误。`(1002)`「不允许发送按键」表示这一版 Cursor 没有授权：macOS 27 在「隐私与安全 → 设备控制和数据访问」，旧版叫「辅助功能」。

### 操作员注意

扩展装 **0.4.85**。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.85` 的包装 hub。续聊报 `KEY_SEND_FAILED` 且日志有 `(1002)` 时：在「设备控制和数据访问」里用「−」删掉 Cursor（本地化名可能是 Grok Build），再用「+」加回 `/Applications/Cursor.app`，⌘Q 退出 Cursor 后重开。Cursor 是 ad-hoc 签名，每次更新都可能让旧授权失效，开关仍显示打开。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**。

---

## 2026-12-02 — 扩展 0.4.84 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- Mac 续聊的 AppleScript 后备路径按官方 Cursor bundle id `com.todesktop.230313mzl4w4u92` 解析 System Events 进程名。0.4.83 写死 `process "Cursor"`，但 Cursor 3.32 在 en/zh_CN 等本地化 `InfoPlist.strings` 里把显示名改成了 “Grok Build”，列窗和 AXRaise 会立刻失败，已绑定的 finclip 续聊报 `FOCUS_LOST`（2026-12-02 08:22）。
- 窗口标题切段同时接受 `{folder}.code-workspace` 和 `{folder}.code-workspace (Workspace)`，不会把 `finclip-genui` 当成 `finclip`。
- System Events 解析进程或列窗失败时，用 `open -b` 打开本扩展所在窗的 `.code-workspace` / 文件夹，复用已打开的那一扇窗。仍然禁止只 activate 整个应用后发键。

### 操作员注意

扩展装 **0.4.84**。同号 **0.4.83** 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.84` 的包装 hub，覆盖安装后用 now 强制 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，不用装新包。中转这一轮不用升。

---

## 2026-12-02 — 扩展 0.4.83 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 已绑定对话的续聊在多窗口下，按官方窗口标题切段选中目标工作区，并核对本窗写入的 `data-armada-window-id`（即 `vscode.env.sessionId`）。不再用 `globalThis.vscodeWindowId` 去对 sessionId：前者是数字窗号，后者是 UUID，两扇窗时永远对不上，按键就会打进刚在前台的另一扇窗。
- AppleScript 后备路径先列出窗口、再精确 raise 命中的那一扇；选不中就 `FOCUS_LOST`，不再 `contains` 文件夹名，也不再 activate 整个「Cursor」应用后继续发键。
- 按键即使发出去，仍须本轮 `beforeSubmitPrompt` 或 transcript 变大且最后一句就是这次要发的内容，才算开始。同文重试（例如再发「你好」）在文件没变大时仍是 `FOLLOWUP_NOT_STARTED`。

### 操作员注意

扩展装 **0.4.83**。同号 **0.4.82** 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.83` 的包装 hub，覆盖安装后用 now 强制 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，不用装新包。中转这一轮不用升。

---

## 2026-12-02 — 扩展 0.4.82 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- 已绑定对话的续聊不再把上一轮的 `beforeSubmitPrompt` 当成这一轮已经发出。开始续聊前先清掉旧标记，只有本轮 hook，或 transcript 变大且最后一句就是这次要发的内容，才算开始。
- Mac 多窗口时，续聊先打开并聚焦目标 composer，再把本扩展所在的那一扇 Cursor 窗提到前台（Electron 窗口或标题匹配），然后才粘贴和回车。不再只 activate「Cursor」应用，避免 Cmd-V / 回车打进另一扇窗。新派发仍走 `composer.createNew({ autoSubmit: true })`，不依赖调试口。

### 操作员注意

扩展装 **0.4.82**。同号 **0.4.81** 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.82` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，不用装新包。中转这一轮不用升。

---

## 2026-12-02 — 扩展 0.4.81 · iOS TF 53 · Android 0.1.20 · 桌面 0.1.0

### 修复

- Mac 在调试口不通时续聊，先把 Cursor 拉到前台再粘贴、回车。前台进程列表为空或报 AppleScript -1719 时，不再把原始 osascript 错误抛出去；activate 之后列表仍空就继续发键。已绑定 `conversation_id` 的续聊不会改走 `composer.createNew`。
- 续聊或重试被拒绝后，卡片 `prompt` 仍回到上一句已提交的内容，但 `alert_prompt` 留下这次没发出去的原文。手机看板的主文案和搜索都能找到这句话。失败事件里的原文和桌面输入框回填不变。
- 提交之后如果还有未完成的 `preToolUse`（没有对应的 `postToolUse` / `postToolUseFailure`），5 分钟没有新事件也不会标成无活动。只有提交后一直没有思考/工具/回复，或工具已经结束仍长时间无新事件的卡片，才会收成异常。

### 操作员注意

扩展装 **0.4.81**。同号 **0.4.80** 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.81` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.20**，不用装新包。中转这一轮不用升。

---

## 2026-12-01 — 扩展 0.4.80 · Android 0.1.20

### 修复

- 扩展上报给中台的版本改为读取 `extension/package.json`，不再另写一份 `EXTENSION_VERSION`。0.4.80 的包会报 0.4.80。写死的 0.4.79 会让已解包的同号目录一直 Reload。
- 续聊注入成功后等 Cursor 真正开轮（beforeSubmitPrompt 或 transcript 新用户句）再报 running；超时以 FOLLOWUP_NOT_STARTED 拒绝，避免假 running 和失败后粘滞重试。
- 多根工作区下按所有 workspace folder 查找并监视 transcript（jsonl 常落在第一个文件夹的 project slug 下）。
- Android：详情轮询读当前 `streamHealthy`；派发/续聊 POST 成功立刻 `applyStreamRun`；全量刷新并行且不覆盖更新的本地快照；详情续聊不再第二次全量刷新；目标还在跑时不让选图。

### 操作员注意

装 `Armada-Remote-0.1.20-release.apk`（versionCode 21），盖掉 **0.1.19**。扩展须空闲 Reload 到 **0.4.80**（同号不会覆盖）。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.80` 的包装 hub。不要先装再 Reload 漏掉 vsix 小版本。中转这一轮不用升。

---

## 2026-12-01 — 扩展 0.4.79 · iOS TF 53 · Android 0.1.19 · 桌面 0.1.0

### 修复

- 手机舰队在运行中超过一分钟没有新事件时，卡片写「已无活动」，和中台看板同一规则。

### 操作员注意

装 `Armada-Remote-0.1.19-release.apk`（versionCode 20），盖掉 **0.1.18**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.79` 的包装 hub，再空闲 Reload 扩展 **0.4.79**。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。

---

## 2026-12-01 — 扩展 0.4.79 · iOS TF 53 · Android 0.1.18 · 桌面 0.1.0

### 修复

- Cursor 提交后立刻变成 aborted 或 error、助手正文是空的时，卡片收成异常或已取消，不再一直停在运行中。带 `errorDetails` 的空回合记为异常。
- 已经看到提交、但连续 5 分钟没有思考、工具、记录或回复的卡片，收成异常（无活动）。不等这台机器离线。问询和还没发出的续聊不动。
- 运行中超过一分钟没有新事件时，中台看板写「已无活动」，不再把开工后的时长显示成还在生成。待处理的问询仍用原来的计时。
- 扩展重新打包 `context.selections: []`。同号 **0.4.78** 不会被覆盖；若本机报的 0.4.78 是这条修复打进安装包之前的构建，空闲 Reload 到 **0.4.79** 才会带上。

### 操作员注意

扩展装 **0.4.79**。同号 **0.4.78** 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.79` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **53**。Android 仍是 **0.1.18**。手机上的「已无活动」在源码里，已装的 App 要等下一版才看得到；这一轮先在中台看板。

---

## 2026-12-01 — 扩展 0.4.78 · iOS TF 53 · Android 0.1.18 · 桌面 0.1.0

### 修复

- iOS 派发和续聊的输入框对齐 Android：圆角 24，文字区至少 56，麦克风、模型、附件和发送在下一行。空框不再被拉到最大高度。
- 手机锁屏和横幅的完成提醒用最近一句提示词。没有最近一句时才用第一次派发的那句。中转已经换上，不依赖这个 TestFlight。

### 操作员注意

装 iOS TestFlight **53**。**52** 的输入框仍会留出大块空白。扩展仍是 **0.4.78**。桌面仍是 **0.1.0**。Android 仍是 **0.1.18**。

---

## 2026-12-01 — 扩展 0.4.78 · iOS TF 52 · Android 0.1.18 · 桌面 0.1.0

### 修复

- 长连接不再带正文和模型目录。手机留着上一份；正文标记出现或任务结束时马上再拉全文。
- 打开详情先用看板上的卡片，不用等接口返回。
- 对话记录在状态、正文标记或最近一句变化时再拉。刚发出的那句先补在末尾。
- 任务还在跑时，详情不把上一轮答复当成这一轮。

### 操作员注意

装 iOS TestFlight **52**。**51** 会在瘦身的长连接里丢掉正文和模型目录，回复要等下一次轮询。扩展仍是 **0.4.78**。桌面仍是 **0.1.0**。Android 仍是 **0.1.18**。这一轮没有新 APK。

---

## 2026-12-01 — 扩展 0.4.78 · iOS TF 51 · Android 0.1.18 · 桌面 0.1.0

### 修复

- 当前窗口已经打开的工作区，注入任务不再弹出「允许 / 拒绝」。窗口里没有这个目录时仍然拒绝。
- 带附件的新派发会带上空的 `context.selections`。Cursor 3.32 提交前直接对这个数组做 map；缺了它时对话在出网前变成 aborted。
- Windows 续聊复用已经就绪的按键助手，找窗口不再走 WMI。第一次派发不再因为 8 秒内等不到就绪被拒绝。
- 按键前先把 Cursor 拉到前台，再聚焦输入框。粘贴和回车不再顺手抢焦点，避免提示词打进编辑器、输入框里原来的文字被发出去。
- 续聊发出后，卡片马上显示这一句。30 秒内 Cursor 没有开始这一轮，卡片回到异常。

### 操作员注意

扩展装 **0.4.78**。同号 0.4.77 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.78` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **51**。Android 仍是 **0.1.18**。

### 操作员注意

装扩展 **0.4.78**。同号 **0.4.77** 不会被覆盖。空闲窗口会 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **51**。Android 仍是 **0.1.18**。

---

## 2026-12-01 — 扩展 0.4.77 · iOS TF 51 · Android 0.1.18 · 桌面 0.1.0

### 修复

- Android 在中转不再下发模型目录时留着上一份目录；目录是空的时候点模型芯片会再拉一次。
- 详情在正文标记从无到有时再拉全文。对话记录在状态或正文标记变化时再拉。

### 操作员注意

装 `Armada-Remote-0.1.18-release.apk`（versionCode 19），盖掉 **0.1.17**。这一包可以先装，仍连现在的中转。看板要变快，还得先更新公网中转，再换本机中台。中转若先瘦掉模型目录、手机还是 **0.1.17**，芯片会退回原始模型 id。扩展仍是 **0.4.77**。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **51**。

---

## 2026-12-01 — 扩展 0.4.77 · iOS TF 51 · Android 0.1.17 · 桌面 0.1.0

### 新增

- iOS 派发和续聊没另选模型时，芯片显示这台 Cursor 正在用的变体名。没有上报模型名时仍写「当前模型」。

### 操作员注意

装 iOS TestFlight **51**。**50** 芯片仍写「当前模型」。扩展仍是 **0.4.77**；被控机低于这个号时，51 也显示「当前模型」。桌面仍是 **0.1.0**。Android 仍是 **0.1.17**。

---

## 2026-12-01 — 扩展 0.4.77 · iOS TF 50 · Android 0.1.17 · 桌面 0.1.0

### 修复

- Android 派发和续聊的输入框改成整宽圆角卡片：提示词在上，麦克风、模型、附件和发送在下一行。

### 操作员注意

装 `Armada-Remote-0.1.17-release.apk`（versionCode 18）。0.1.16 的输入框仍是窄条。扩展仍是 **0.4.77**。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **50**。

---

## 2026-12-01 — 扩展 0.4.77 · iOS TF 50 · Android 0.1.16 · 桌面 0.1.0

### 新增

- 中台、iOS、Android 没另选模型时，芯片用 Cursor 桌面同一条变体文案（`displayNameOutsidePicker`），不再自己拼 Effort 和 Fast。

### 修复

- 中台详情里点发送后，文字打进 Cursor，窗口会回到前面。注入还没结束时不会抢焦点。

### 操作员注意

扩展装 **0.4.77**。同号 0.4.76 不会被覆盖，也不会上报正在用的模型名，三端都会停在「当前模型」。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.77` 的包装 hub，覆盖安装后空闲 Reload。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **50**，这一版没有这段芯片文案。Android 仍是 **0.1.16**；已装今天打的 APK 时，扩展 Reload 后会显示模型名。

---

## 2026-12-01 — 扩展 0.4.76 · iOS TF 50 · Android 0.1.16 · 桌面 0.1.0

### 新增

- iOS 派发和续聊可以选这台 Cursor 报上来的模型，以及 Fast、Context、Effort。不选模型则沿用当前模型；选了模型没改参数，用该模型的默认档。

### 操作员注意

装 iOS TestFlight **50**。**49** 还不能选模型和参数。扩展仍是 **0.4.76**。桌面仍是 **0.1.0**。Android 仍是 **0.1.16**，这一轮没有新 APK，已装的 Android 还没有这些参数。

---

## 2026-12-01 — 扩展 0.4.76 · iOS TF 49 · Android 0.1.16 · 桌面 0.1.0

### 新增

- 选模型时可以同时指定这台 Cursor 弹层里的 Fast、Context、Effort。有哪几层、每层有哪些档，都跟这台 Cursor 报上来的定义走。不选模型则沿用当前模型；选了模型没改参数，用该模型的默认档。网页、iOS、Android 同一套。

### 操作员注意

扩展装 **0.4.76**。同号 0.4.75 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.76` 的包装 hub，重新打包并覆盖安装后，Mac 才会在空闲时 Reload 到这一版。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **49**。Android 仍是 **0.1.16**。已装的手机包还没有这些参数；源码里的 iOS / Android 有。

---

## 2026-12-01 — 扩展 0.4.75 · iOS TF 49 · Android 0.1.16 · 桌面 0.1.0

### 新增

- 新派发和续聊都可以选这台 Cursor 报上来的模型。不选则沿用 Cursor 当前模型。网页、iOS、Android 用同一份列表。

### 修复

- 调试口关闭时，窗口声明了 `commandAnswerAsk` 也可以回答普通问询。原先只有 `commandFollowup` 才放行。
- macOS 桌面壳把单独的 Shift 交给输入法。派发框和续聊框里可以按 Shift 切换中英文。重新打包桌面壳之后生效。
- 派发框改回 Enter 发送，Shift+Enter 换行，与续聊框一致。输入法正在选词时，Enter 仍不发送。

### 操作员注意

扩展装 **0.4.75**。同号 0.4.74 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.75` 的包装 hub，重新打包并覆盖安装后，Mac 才会在空闲时 Reload 到这一版。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **49**。Android 仍是 **0.1.16**。已装的手机包还没有模型选择；源码里的 iOS / Android 有。

---

## 2026-12-01 — 扩展 0.4.74 · iOS TF 49 · Android 0.1.16 · 桌面 0.1.0

### 修复

- 舰队页不再把中台的空提示画成蓝色的 `null`。导航栏按按钮文字占宽，「刷新」不再被裁成「刷」。

### 操作员注意

装 Android **0.1.16**（versionCode 17），盖掉 **0.1.15**。扩展仍是 **0.4.74**。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **49**。

---

## 2026-12-01 — 扩展 0.4.74 · iOS TF 49 · Android 0.1.15 · 桌面 0.1.0

### 修复

- Android 跟上 iOS TestFlight 49。调试口关掉时，工作区声明了不靠调试口提交，派发和重试不再灰掉。窗口声明了续聊时，同一条对话可以接着发。卡片主文案用最近一句。

### 操作员注意

装 Android **0.1.15**（versionCode 16）。**0.1.14** 仍只看调试口，Windows 没开 9222 时派发键是灰的。扩展仍是 **0.4.74**。桌面仍是 **0.1.0**。iOS 仍是 TestFlight **49**。

---

## 2026-11-30 — 扩展 0.4.74 · iOS TF 49 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 续聊和问询改用 SendInput 发按键。原先的 SendKeys 会装键盘钩子，钩子卡住后这次登录里的续聊时好时坏。

### 操作员注意

扩展装 **0.4.74**。同号 0.4.73 不会被覆盖。中台源码的要求号已是 0.4.74。正在跑的中台若仍是 0.4.73 包装，这台 Windows 装上更高号后仍可收任务；看板「现在 / 空闲 Reload」要等中台重新打包后才提示别的机器升级。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **49**。Android 仍是 **0.1.14**。

---

## 2026-11-30 — 扩展 0.4.73 · iOS TF 49 · Android 0.1.14 · 桌面 0.1.0

### 新增

- Mac 在调试口关闭时可以续聊，也可以回答普通问询。按键和 Windows 一样：打开原来的对话，粘贴后回车；问询用字母、Tab、Esc 和回车。Created Plan 的 Build 两边仍要调试口。

### 操作员注意

扩展装 **0.4.73**。同号 0.4.72 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.73` 的包装 hub，重新打包并重启后，Mac 才会声明可以不靠调试口续聊。Mac 要允许 Cursor 控制这台电脑，否则按键发不出去。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **49**。Android 仍是 **0.1.14**。

---

## 2026-11-30 — 扩展 0.4.72 · iOS TF 49 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机在调试口关闭时可以派发。工作区声明了命令提交时，派发和重试不再被红条关掉。Windows 续聊同样放开。Mac 续聊和问询仍要调试口。

### 操作员注意

装 iOS TestFlight **49**。**48** 只看调试口，Windows 没开 9222 时派发键是灰的。中转要换成带 `commandSubmit` 的这一版，否则新 App 仍收不到这条状态。扩展仍是 **0.4.72**。桌面仍是 **0.1.0**。Android 源码已对齐，这一轮没有新 APK，已装的 **0.1.14** 仍只看调试口。

---

## 2026-11-30 — 扩展 0.4.72 · iOS TF 48 · Android 0.1.14 · 桌面 0.1.0

### 新增

- Windows 问询卡片不依赖调试口。选择用字母键，Other 粘贴后回车，取消是 Esc，继续是每题都有选择后的回车。Created Plan 的 Build 仍要调试口。Mac 问询仍要调试口。

### 操作员注意

扩展装 **0.4.72**。同号 0.4.71 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.72` 的包装 hub，重新打包并重启后，看板上的问询才会发到 Windows。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **48**。Android 仍是 **0.1.14**。

---

## 2026-11-30 — 扩展 0.4.71 · iOS TF 48 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 扩展升到 **0.4.71**。0.4.70 同号不会覆盖已经安装的 vsix。这个号带上 Windows 在调试口关闭时的文件、图片派发，以及同一条对话续聊。问询回答仍要调试口。Mac 续聊仍要调试口。

### 操作员注意

扩展装 **0.4.71**。同号 0.4.70 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.71` 的包装 hub，重新打包并重启后才会放行。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **48**。Android 仍是 **0.1.14**。

---

## 2026-11-30 — 扩展 0.4.70 · iOS TF 48 · Android 0.1.14 · 桌面 0.1.0

### 新增

- Windows 在调试口关闭时可以派发文字、文件和图片，也可以在同一条对话里续聊并带上文件和图片。问询回答仍要调试口。Mac 续聊仍要调试口。

### 修复

- 调试口关闭时，新派发在 `composer.createNew` 发出后立刻回执。长任务不再因为这条命令挂到对话结束，而被中台在 30 秒标成 `DISPATCH_TIMEOUT`。

### 操作员注意

扩展装 **0.4.70**。同号 0.4.69 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.70` 的包装 hub，并且要重新打包、重启后，Windows 的文件、图片和续聊才会放行。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **48**。Android 仍是 **0.1.14**。

---

## 2026-11-30 — 扩展 0.4.69 · 桌面 0.1.0

### 修复

- Windows 上一轮回复已经写完、`chatGenerationUUID` 换成另一个值时，卡片和正文不再等到下一条消息才出现。没有写完的续跑仍保持运行。
- Windows 启动器不再给 Cursor 加调试口参数。Cursor 3.32 生产包见到调试口参数会立刻退出。调试口不通时，纯文字新派发改走 `composer.createNew`；续聊和贴图仍要调试口。旧扩展没有声明命令提交时，中台仍拒绝派发。

### 操作员注意

扩展装 **0.4.69**。同号 0.4.68 不会被覆盖。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.69` 的包装 hub。桌面号仍是 **0.1.0**。

---

## 2026-11-29 — 扩展 0.4.68 · iOS TF 48 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机任务列表和桌面一样：大字是最近一句，和第一次派发不同时下面标「最初」。不再把首次派发单独铺满卡片。
- 手机详情只显示最近一句，不再展开第一次派发的全文。

### 操作员注意

装 iOS TestFlight **48**。**47** 的列表和详情仍把第一次派发放在最前面。扩展仍是 **0.4.68**。桌面仍是 **0.1.0**。Android 仍是 **0.1.14**，这一轮没有新 APK。

---

## 2026-11-29 — 扩展 0.4.68 · iOS TF 47 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机完成、失败、异常、中止的锁屏正文改成这次派发的提示词。续聊不再占通知。派发原文是空白时才用最近一句。「需要你处理」仍显示问题本身。
- 手机任务卡片第一行是派发提示词，右侧是时间。续聊和派发不同时，下面一行标「最近」。状态改成一行小字。未读、待处理和失败仍有左侧色条。
- 详情先展示完整派发原文，过长可以展开。和派发不同的续聊放在「最近」。
- Windows 上一轮回复已经写完、`chatGenerationUUID` 换成另一个值时，卡片和正文不再等到下一条消息才出现。没有写完的续跑仍保持运行。

### 操作员注意

装 iOS TestFlight **47**。**46** 的锁屏和卡片大字仍是最近一句续聊。扩展仍是 **0.4.68**。桌面仍是 **0.1.0**。Android 仍是 **0.1.14**，这一轮没有新 APK。Windows 那条回复收口在源码 `master`，这一轮没有新 vsix。

---

## 2026-11-26 — 扩展 0.4.68 · iOS TF 46 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 派发附件单文件放到 32 MiB，一次合计 64 MiB。可以附 zip，以及 doc/docx、xls/xlsx、ppt/pptx。文件头不对（例如把可执行文件改名成 docx）仍然拒绝。不支持的类型会在派发框里提示。

### 修复

- 多行提示词还在写入 Composer 时，中台不再把这张卡标成异常。扩展在写入每一行时续命；静默满 30 秒仍会按派发超时处理。
- 详情正文在底部输入框聚焦时也可以拖选后复制。按下正文会松开输入框，并且不再把光标立刻拉回去。
- Windows 再次打开已安装的桌面时，会把包内更新的扩展解进 Cursor。以前记住远程看板后只重新打开页面，不走加入舰队，Reload 仍加载旧扩展。

### 操作员注意

扩展装 **0.4.68**。Mac 由这次覆盖安装解包，并在窗口空闲后 Reload。Windows 须把 `armada-agent-0.4.68.vsix` 装进那台 Cursor 再 Reload。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.68` 的包装 hub。0.4.67 同号会被跳过，不会装上续命修复。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **46**。Android 仍是 **0.1.14**。这一轮没有新的手机安装包；已装的 App 选图仍是 8 MiB，也不能选办公文档。

---

## 2026-11-19 — 扩展 0.4.67 · iOS TF 46 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 同一张卡取消后再续聊或重试，扩展要等这次注入拿到锁才清掉取消标记。0.4.66 在续聊一到就清标记，锁还被别的注入占着时，这次会被拒成已取消。正在贴的那一次取消仍然停掉。

### 操作员注意

扩展装 **0.4.67**。Mac 由这次覆盖安装解包，并在窗口空闲后 Reload。Windows 须把 `armada-agent-0.4.67.vsix` 装进那台 Cursor 再 Reload。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.67` 的包装 hub。0.4.66 同号会被跳过，不会装上这笔修复。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **46**。Android 仍是 **0.1.14**。手机不用更新。

---

## 2026-11-19 — 扩展 0.4.66 · iOS TF 46 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 取消过的卡片又在同一段对话里继续时，Cursor 弹出选择题会重新标红并弹出「需要你处理」。以前取消标记一直留着，选择题被丢掉，看板只显示运行中。

### 操作员注意

扩展装 **0.4.66**。Mac 由这次覆盖安装解包，并在窗口空闲后 Reload。Windows 须把 `armada-agent-0.4.66.vsix` 装进那台 Cursor 再 Reload。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.66` 的包装 hub。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **46**。Android 仍是 **0.1.14**。手机不用更新。

---

## 2026-11-19 — 扩展 0.4.65 · iOS TF 46 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 看板卡片、完成提醒和手机卡片的正文改成最近一条提示词。标题和第一次派发的那句不再占主文案；第一句不同时，下面仍标「最初」。

### 操作员注意

装 iOS TestFlight **46**。**45** 的卡片大字仍是第一句或标题。扩展仍是 **0.4.65**。桌面仍是 **0.1.0**，这一轮中台已经覆盖安装过。Android 仍是 **0.1.14**，这一轮没有新 APK。

---

## 2026-11-19 — 扩展 0.4.65 · iOS TF 45 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 任务进行中不再因为问询轮询扫 `state.vscdb` 把心跳堵住。机器不会在对话还在报事件时被收成离线。
- 中台心跳会把工作区的 CDP 状态再推给手机。漏了一帧时，手机不再一直停在红条。
- 另一条任务还在打进 Composer 时，续聊不再要求过几秒再发。这句话先等着，注入槽空了就打进原来的对话。运行中的这一轮不会被这句挡住。
- 续聊点发送后，输入框里的字在中台收下这一轮时就清掉，不再等对端把提示词写进 Cursor。注入失败时原文填回。Mac 和 Windows 同一条。
- 中台超过 45 秒没收到心跳时，仍会把进行中的卡标成异常（机器离线）。同一轮 generation 随后还在报工具或结束时，这张卡拉回运行中，结束能正常收口。别的 generation 不会被拉回来。

### 操作员注意

扩展装 **0.4.65**。Mac 由这次覆盖安装解包，并在窗口空闲后 Reload。Windows 须把 `armada-agent-0.4.65.vsix` 装进那台 Cursor 再 Reload；只升中台、Windows 仍是 0.4.64 时，心跳仍会被问询查询堵住。中台须是含 `REQUIRED_EXTENSION_VERSION=0.4.65` 的包装 hub。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **45**。Android 仍是 **0.1.14**。手机不用更新。

---

## 2026-11-17 — 扩展 0.4.64 · iOS TF 45 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 被控 Cursor 弹出选择题、人还没在那台电脑上回答时，中台会出现「待处理」。以前问题气泡已经落盘、会话头还没写上这张卡时，中台一直不响。

### 操作员注意

扩展装 **0.4.64**。Mac 和 Windows 都装 `armada-agent-0.4.64.vsix`，再 Reload。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.64` 的包装 hub；只装 vsix、看板仍是 0.4.63 时，空闲 Reload 不会升级。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **45**。Android 仍是 **0.1.14**。

---

## 2026-11-17 — 扩展 0.4.63 · iOS TF 45 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 续聊不再被上一轮的「已完成」立刻收口。新问题写进去、旧的 step 还排在后面时，卡片保持运行，输入框在这轮进入运行中后清掉。

### 操作员注意

扩展装 **0.4.63**。Mac 和 Windows 都装 `armada-agent-0.4.63.vsix`，再 Reload。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.63` 的包装 hub；只装 vsix、看板仍是 0.4.62 时，空闲 Reload 不会升级。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **45**。Android 仍是 **0.1.14**。

---

## 2026-11-17 — 扩展 0.4.62 · iOS TF 45 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机舰队在工作区有任务跑着时显示蓝色转圈。TestFlight **44** 那颗圈没有上色，白底上几乎看不见。
- 正在跑的任务不再因为排在最近 50 条之外而从手机列表消失。中台大约每 25 秒把仍在跑的任务再推给中转一次；内容没变不会重复通知。

### 操作员注意

装 iOS TestFlight **45**。**44** 的舰队行仍是淡灰点。覆盖安装桌面 **Armada.app 0.1.0**（号不变，包内中台会补推正在跑的任务）。扩展仍是 **0.4.62**，这次不用 Reload。Android 仍是 **0.1.14**。

---

## 2026-11-17 — 扩展 0.4.62 · iOS TF 44 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 中转不再用 Bun 默认的 10 秒空闲超时掐断手机实时流。流一断，详情页会去拉对话记录；这笔请求以前和续聊共用 5 分钟 20 次的额度，人没发几条也会被拒。拉对话记录和标记已读不再占这个额度。实时流断开时，详情轮询只刷新任务本身。
- 同一份文件再挂到另一个任务时，落盘文件名带上 runId。`@` 菜单仍按文件名全等，对上不止一行就不提交。

### 操作员注意

扩展装 **0.4.62**。Mac 和 Windows 都装 `armada-agent-0.4.62.vsix`，再 Reload。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.62` 的包装 hub；只装 vsix、看板仍是 0.4.61 时，空闲 Reload 不会升级。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **44**。Android 仍是 **0.1.14**。

---

## 2026-11-16 — 扩展 0.4.61 · iOS TF 44 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 扩展宿主连本机调试口时不再走共享连接池。调试页连不上时回报连接失败，不再写成找不到窗口。
- 已完成列把未读卡片排在前面。未读之间按还没看过的那次活动时间，新的在上。已经看过的卡片保持原来的先后。
- 详情正文可以用鼠标拖选后复制，不必只靠全文复制。对话滚动区不再把横向溢出写成 hidden，字号放大也不再用 CSS zoom。这两处都会让 WebKit 里拖选落空。字号仍按原倍率放大。

### 操作员注意

扩展装 **0.4.61**。Mac 和 Windows 都装 `armada-agent-0.4.61.vsix`，再 Reload。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.61` 的包装 hub；只装 vsix、看板仍是 0.4.60 时，空闲 Reload 不会升级。同号会被跳过。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **44**。Android 仍是 **0.1.14**。

---

## 2026-11-13 — 扩展 0.4.60 · iOS TF 44 · Android 0.1.14 · 桌面 0.1.0

### 修复

- iOS 打开或关掉「派发」「续聊」不再占用音频会话。没点麦克风时，正在播放的声音保持原样。点了语音时只在听写期间压低，停听后交还。

### 操作员注意

装 iOS TestFlight **44**。**43** 打开或关掉派发、续聊仍会打断正在播放的声音。扩展仍是 **0.4.60**。桌面仍是 **0.1.0**，这一轮不用覆盖安装 Armada.app。Android 仍是 **0.1.14**，这一轮没有新 APK。

---

## 2026-11-13 — 扩展 0.4.60 · iOS TF 43 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机详情里的用户气泡改为这一折的原话。同一张卡在 Cursor 里接着说之后，气泡不再停在第一次派发的那句，回复仍是最后一折。
- 本机调试口列页大约 3 秒才返回。注册和心跳不再干等这次探活，避免中台 10 秒收不到注册就把机器踢下线。列页时限盖住这 3 秒，新窗口的 `(Workspace) - Cursor` 标题可以写入内容。续聊注入失败时，已经完成的卡片回到完成，不再整张变成这次的错误。
- Cursor 插入 “Briefly inform the user” 时，如果这一轮还只有工具和思考、没有助手正文，不再把卡片收成已取消。协议句留在这张卡上，后面的回复可以收成已完成。
- 续聊在注入被接受之前不再改卡片上的句子。拒绝后回到原来的那一轮，不会把没发出去的句子显示成已完成。Composer 里更早的助手正文只属于它自己的那一轮，重新挂上会话时不能把新的 generation 收成完成。
- 续聊注入被拒绝时，卡片进异常，详情里另留一行「续聊没有发出去」。已经写在 Composer 里、但喂表时被跳过的助手正文，会在下一轮还开着的时候补进详情。

### 操作员注意

装 iOS TestFlight **43**。**42** 的详情气泡仍是第一次派发的那句。扩展仍是 **0.4.60**。桌面仍是 **0.1.0**，这一轮不用覆盖安装 Armada.app。Android 源码已是同一条规则，这一轮没有新 APK，仍是 **0.1.14**。上面几条中台修复在源码 `master`，没有新的桌面包装。

---

## 2026-11-13 — 扩展 0.4.60 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 注入超时仍回 `CDP_CALL_TIMEOUT`。扩展日志另起一行，标明是选窗读章（`cdp phase: stamp-read`）、写章（`cdp phase: stamp-write`）还是页已连上后的提交（`cdp phase: composer`）。

### 操作员注意

扩展装 **0.4.60**。Windows 上如果还留着 **0.4.59**，必须装这个更高的 vsix 再 Reload，否则仍跑旧扩展，新日志不会出现。桌面号仍是 **0.1.0**。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**。

---

## 2026-11-12 — 扩展 0.4.58 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 问询占着调试口时，续聊不再把列页超时当成端口已死。列页每次新开连接。心跳只有在连接被拒绝时，才把这台机器标成无法注入。

### 操作员注意

扩展装 **0.4.58**。桌面号仍是 **0.1.0**，须覆盖安装 Armada.app，空闲 Reload 才会要求 **0.4.58**。Mac 和 Windows 目录里要先有 `armada-agent-0.4.58.vsix` 并解包，只有 0.4.57 时 Reload 会跳过。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**。

---

## 2026-11-12 — 扩展 0.4.57 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 同一窗口连派多条时，卡住的调试页会立刻断开，不再占住 9222。后面的派发和续聊不再整机变成「在线但无法注入」。

### 操作员注意

扩展装 **0.4.57**。桌面号仍是 **0.1.0**，须覆盖安装 Armada.app，空闲 Reload 才会要求 **0.4.57**。Mac 和 Windows 目录里要先有 `armada-agent-0.4.57.vsix` 并解包，只有 0.4.56 时 Reload 会跳过。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**。

---

## 2026-11-12 — 扩展 0.4.56 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 同一窗口已有进行中的任务时，下一条跟 Mac 一样在原窗 `composer.createNew`。上一条进入运行中、注入槽空出来之后即可派发，不再整段停在排队。注入槽仍是整机一次一条。
- 问询轮询和派发注入共用调试口。注入正在粘贴时，问询不再扫全部页面，也不改窗口章。盖章写失败时这次注入拒绝，不再当成已经送达。
- 对话栏里的 pdf、md 等附件显示存下来的文件名，宽表格留在气泡里面。
- 主控机去掉 hooks / 表切换，固定读本机 Cursor 的 `state.vscdb`。其他 Mac 仍用 hooks 和 jsonl。Windows 仍由扩展自己读表。

### 操作员注意

扩展装 **0.4.56**。桌面号仍是 **0.1.0**，须覆盖安装 Armada.app，空闲 Reload 才会要求 **0.4.56**。目录里要先有 `armada-agent-0.4.56.vsix` 并解包，只有 0.4.55 时 Reload 会跳过。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**。

---

## 2026-11-11 — 扩展 0.4.55 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 表头为空时，按数字读 `/s:<n>` 的回复和思考，并读 text 为空的 `/t:call-` 工具。手机终态正文因此能拿到那份长回复。
- Cursor 把正常结束的对话标成 `aborted`。这一轮已经有助手回复时，收口是完成，不再进「已取消」。没有回复的中止仍是 `aborted`。

### 操作员注意

扩展装 **0.4.55**。桌面号仍是 **0.1.0**。Mac 表头有气泡编号时读法不变。Windows 目录里要先有 `armada-agent-0.4.55.vsix` 并解包，只有 0.4.54 时 Reload 会跳过。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**。

---

## 2026-11-11 — 扩展 0.4.54 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 派发改读本机 `state.vscdb`。新建对话后按 composer 对齐卡片，回合结束看 `chatGenerationUUID` 被清空。jsonl 迟到或重名不再把还在跑的任务标成异常。
- Windows 同一窗口已有进行中的任务时，下一条保持排队，不再新开对话把当前这次打断。

### 操作员注意

扩展装 **0.4.54**。这台 Mac 的桌面号仍是 **0.1.0**，覆盖安装 Armada.app 之后，空闲 Reload 才会要求 **0.4.54**。Mac 上的表模式不变；新的读表在 Windows 扩展里。Windows 目录里要先有 `armada-agent-0.4.54.vsix` 并解包到扩展目录，只有 0.4.53 时 Reload 会跳过。iOS 仍是 TestFlight **42**。Android 仍是 **0.1.14**，这一轮没有新 APK。

---

## 2026-11-03 — 扩展 0.4.53 · iOS TF 42 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 设置里「每次附件」和机器并发上限同一套：1–256，默认 32，保存后马上生效。手机选图跟着这个数，不能在手机上改。
- 派发或续发在任务写进库之前被拒绝时，中台记下原因、机器、工作区和附件张数。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变，包内网页已含「每次附件」）。扩展仍是 **0.4.53**，这次不用 Reload。装 iOS TestFlight **42**。**41** 选图仍最多 4 张。Android 仍是 **0.1.14**，这一轮没有新 APK。公网中转要先换成带附件上限的版本，否则新 App 仍按 4 张选。

---

## 2026-10-30 — 扩展 0.4.53 · iOS TF 41 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 别的对话里已经问了题，中台马上出卡片。题干写进会话库就发卡，不必先切到那条聊天、等屏幕上出现问题框。
- 未答选择题不再占住整扇 Cursor 窗口。同窗可以再派新任务，不再因此显示排队。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变）。扩展装 **0.4.53**，空闲后会 Reload。iOS 仍是 TestFlight **41**，Android 仍是 **0.1.14**。

---

## 2026-10-23 — 扩展 0.4.52 · iOS TF 41 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Cursor 停在别的对话时，Ask 卡片也会马上出现在中台和 App。以前扩展读不了 Cursor 的会话库（打包把 `node:sqlite` 改成了 `sqlite`），只有切到那个对话、屏幕上出现问题框，卡片才出现。
- 详情里，答完的 Ask 卡片在问题上方显示助手前面那段说明。以前这段说明被折进思考里，卡片只剩选项。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变）。扩展装 **0.4.52**，空闲后会 Reload。iOS 仍是 TestFlight **41**，Android 仍是 **0.1.14**。等待作答时卡片上还没有那段说明，这一项还在验证。

---

## 2026-10-23 — 扩展 0.4.51 · iOS TF 41 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 带图派发会贴进 Composer。以前 Cmd+V 到了输入框却不产生粘贴，任务以 `CHIP_COUNT` 失败。
- 详情里发送、派发框发送后，光标留在输入框。遮罩不再是一颗会抢走焦点的按钮。
- 看板一列挤满时不再把卡片压扁。打开详情后，这条任务有新进展不再被标成已读。
- 详情里的时序图能画出以关键字命名的参与者。图先显示小预览，点开再看整张。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变）。扩展装 **0.4.51**。空闲后会 Reload；这次对话还开着时不会立刻 Reload。iOS 仍是 TestFlight **41**，Android 仍是 **0.1.14**。这一轮没有新的手机包。

---

## 2026-10-21 — 扩展 0.4.50 · iOS TF 41 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 带图续聊时，公网若把传图成功的 201 改成 200，手机仍当作传完并继续发送。没有图片数据的 200 会提示「网络把响应换掉了，请重试」，不再显示裸的 HTTP 200。
- 任务完成后，Cursor 自己插入的 shell 汇报（`Briefly inform the user about the task result` 等）不再把卡片拉回运行中，手机不会为同一轮再收到一次「任务完成」。操作员在 Cursor 里亲手提交的下一句仍会复活卡片。

### 操作员注意

装 iOS TestFlight **41**。**40** 带图发送仍会把改写后的 200 当成失败，续聊页停住。扩展仍是 **0.4.50**；Android 仍是 **0.1.14**；桌面仍是 **0.1.0**。这一轮没有新 APK，也没有新扩展。中台那条「shell 汇报不再拉回运行中」在源码 `master`，这一轮没有新的桌面包装。

---

## 2026-10-15 — 扩展 0.4.50 · iOS TF 40 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 提问不在当前对话页上时，中台也能收到。扩展改读 Cursor 本地对话库，不再只看屏幕上那一条。
- 详情正文不再把同一轮思考接在回复后面再画一遍。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变）。扩展装 **0.4.50**。空闲后会 Reload；这次对话还开着时不会立刻 Reload。iOS 仍是 TestFlight **40**，Android 仍是 **0.1.14**。这一轮没有新的手机包。Windows 受控机这一轮没有在线，本地库路径按 Cursor 的默认位置写了，还没在那台机器上点过。

---

## 2026-10-15 — 扩展 0.4.49 · iOS TF 40 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 手机和中台的已读互相跟上。一边标已读或未读，另一边跟着变。受控机不记这份已读。

### 操作员注意

装 iOS TestFlight **40**。**39** 及更早的包只在手机本地记已读，中台红点不会消。开发测试中转已换上已读接口。扩展仍是 **0.4.49**；Android 仍是 **0.1.14**，这一轮没有新 APK；桌面仍是 **0.1.0**。

---

## 2026-10-15 — 扩展 0.4.49 · iOS TF 39 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机舰队改成分组列表：一块里的工作区整行可点，点按有高亮，行尾是进入箭头。某个仓标已读仍是向左滑。Cursor / ChatGPT 的标题条和中性色不变。

### 操作员注意

装 iOS TestFlight **39**。**38** 的行没有点按高亮，也看不出能点进工作区。扩展仍是 **0.4.49**；Android 仍是 **0.1.14**；桌面仍是 **0.1.0**。这一轮没有新 APK。

---

## 2026-10-15 — 扩展 0.4.49 · iOS TF 38 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机舰队的工作区行加高到可以整行点开。未读红点留在行内，「全部已读」改到侧滑，不再和箭头挤在同一行。

### 操作员注意

装 iOS TestFlight **38**。**37** 的 Cursor / ChatGPT 卡片行太矮，右边还有箭头和「全部已读」，不好点。扩展仍是 **0.4.49**；Android 仍是 **0.1.14**；桌面仍是 **0.1.0**。这一轮没有新 APK。

---

## 2026-10-14 — 扩展 0.4.49 · iOS TF 37 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机舰队把同一台电脑上的 Cursor 和 ChatGPT 分成两张卡片。Cursor 标题是灰底，ChatGPT 标题是反色。只有 Cursor 时仍是普通列表。
- 对话记录里，你的话在右侧灰底气泡，回复是左侧正文，不再两边都套边框。详情标题旁是 12pt 状态，排队消息是一张带边框的卡片。

### 操作员注意

装 iOS TestFlight **37** 看舰队分卡和对话样式。TestFlight **36** 仍是一整列工作区，对话两边都有边框。扩展仍是 **0.4.49**；Android 仍是 **0.1.14**；桌面仍是 **0.1.0**。这一轮没有新 APK。

---

## 2026-10-14 — 扩展 0.4.49 · iOS TF 36 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 手机界面改成和中台同一套：深色底、浅色主按钮、10px 圆角卡片。列筛选是实心块，不再是系统蓝胶囊。提问卡标题是「提问」和「计划」。
- 中台整页按显示大小一起放大。同一台电脑上的 Cursor 和 ChatGPT 分成两块。卡片只留标题和右上角用时，不再重复列名、电脑和工作区。已读卡片有边框；工作区切换，以及「改标题 / 隐藏」的展开，都有过渡。
- 手机上的 Codex 卡片在绑上线程后可以续聊。快照带上 `chatgptThreadId`，不再要求 Cursor 的 `conversationId`。ChatGPT 目标仍只发文字。

### 修复

- 显示放大后，续聊框留在详情底部，对话在上面滚。空的输入框不再自带滚动条。五列看板缩进窗口里，不再出现横向滚动条。
- 一台电脑还没报出 Cursor 工作区时，ChatGPT 的普通区和项目仍单独成一块，不再暂时铺成旧列表。
- 显示放大改为按最终像素重画，滚动和切换时字不再发糊。已隐藏不再带数字。窗口标题栏按中台主题设置窗口自己的外观，明亮主题下不再停在黑色。
- 放大后，切换电脑的侧栏不再整列被撑出滚动条；续聊输入框不再因横向溢出出现滚动条。列表仍可滚动，只是不占一条滚动条。
- 看板顶上那条空栏去掉。在线人数、已隐藏、设置、退出改到侧栏底部，当前工作区仍由侧栏选中行表示。

### 操作员注意

装 iOS TestFlight **36** 看新界面。TestFlight **35** 仍是系统蓝。扩展仍是 **0.4.49**；Android 仍是 **0.1.14**；桌面仍是 **0.1.0**。Android 源码已是同一套界面，这一轮没有新 APK。

---

## 2026-10-13 — 扩展 0.4.49 · iOS TF 35 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 本机侧栏在 Cursor 工作区下面列出 ChatGPT：普通区，以及已经打开的项目。可以从看板派 Codex 任务，卡片会走到完成并带上完整回复。Windows 没有这一列。
- 跨网络的另一台 Mac 经现有中转打开这支中台的完整看板。扩展仍登记到这支 hub，不把 7380 暴露到公网。

### 修复

- 提问探测的 CDP 调用最多等 4 秒。某一次调试调用不返回时，不再占住整晚的轮询，手机才能收到「待处理」。
- 详情里用户消息和代码块可以复制。上一包从桌面加入那次提交打包，这两处按钮没有进安装包。
- Codex 点发送后，输入框里暂时还留着原文，不再标成发送失败。卡片要等这条会话文件出现用户句才算开始，出现完整回复才算完成。同一句已经完成的旧会话不会被当成这一轮。还没有本轮用户句时保持绑定中。
- Codex 续聊写在同一张卡片上，回到已经绑定的那条线程，不新开聊天。选中 ChatGPT 一行时，「打开工作区」打开 Codex 的「创建项目」，不再弹出 Cursor 的文件夹选择，也不只是展开已有项目。项目列表收起时，派发会先展开再开始新聊天。同一台机器下的 Cursor 与 ChatGPT 分组标题和下面的路径分开。

### 操作员注意

- 覆盖安装桌面 **Armada.app 0.1.0**（号不变）。扩展装 **0.4.49**。空闲后会 Reload；这次对话还开着时不会立刻 Reload。iOS 仍是 TestFlight **35**，Android 仍是 **0.1.14**。其他机器拉取 `origin/master` 后自己重新打包安装，不要互传安装包。

---

## 2026-10-12 — 扩展 0.4.48 · iOS TF 35 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 多题提问每一题都有 Other，可以填写。以前多题把自由输入行滤掉，题干还会被收进上一题的 D。
- 提问条闪一下不再被标成已处理并再弹一张重复卡片。要连续 3 次确认条不在才收口；同一组题回来时打开原来的卡片。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变，包内网页和 vsix 已是这次修复）。扩展装 **0.4.48**。空闲后会 Reload；这次对话还开着时不会立刻 Reload。iOS 仍是 TestFlight **35**，Android 仍是 **0.1.14**，手机上的 Other 要等下一次 App 包。

---

## 2026-10-11 — 扩展 0.4.47 · iOS TF 35 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机派发、续聊和设置里的快捷提示词按行宽换行。TestFlight **34** 把胶囊放在表单的横向滚动里，最后一条被裁掉，滑不到。

### 操作员注意

装 iOS TestFlight **35**。扩展仍是 **0.4.47**；桌面仍是 **0.1.0**。Android **0.1.14** 本来就能滑到最后一条，这次不用重装。

---

## 2026-10-10 — 扩展 0.4.47 · iOS TF 34 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 手机详情的终态正文如果后面挂着流程图脚本，高度会被量成 0，第二段被裁切，后面的标题和表格都读不到。现在跳过这些脚本，按最后一块正文量高度。

### 操作员注意

装 iOS TestFlight **34**。扩展仍是 **0.4.47**；桌面仍是 **0.1.0**。Android **0.1.14** 还没有这次高度修复。

---

## 2026-10-08 — 扩展 0.4.47 · iOS TF 33 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 中台任务详情和手机详情里的 ` ```mermaid ` 流程图会直接画出来，不再显示那段流程图源码。图语法不合法时，中台退回显示源码。手机端离线渲染，不访问外网。

### 操作员注意

覆盖安装桌面 **Armada.app 0.1.0**（号不变，包内网页已含流程图）。装 iOS TestFlight **33**。扩展仍是 **0.4.47**；Android **0.1.14** 还没有流程图。

---

## 2026-09-28 — 扩展 0.4.47 · iOS TF 32 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 手机详情可以查看当前这条任务的对话记录：只显示你发出的话和每一折的最终正文。TestFlight **31** 没有这个入口。

### 操作员注意

装 iOS TestFlight **32**。扩展仍是 **0.4.47**；Android **0.1.14**；桌面 **0.1.0**。中台和中转须已是带 `GET /mobile/runs/:id/chat` 的版本，否则打开记录会失败。

---

## 2026-09-28 — 扩展 0.4.47 · iOS TF 31 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Mac 安装扩展后仍用 `beforeSubmitPrompt` 绑定。vsix 解包把 `armada-spool.sh` 写成不可执行时，hook 以 126 失败，任务要等 jsonl 落盘才开始。解包和复制到 `~/.cursor/hooks` 都会补上执行位。

### 操作员注意

Mac 和 Windows 都装扩展 **0.4.47**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.47` 的包装 hub。目录里没有这个包时，空闲 Reload 不会升级。桌面仍是 **0.1.0**；iOS TestFlight **31**；Android **0.1.14**。

---

## 2026-09-28 — 扩展 0.4.46 · iOS TF 31 · Android 0.1.14 · 桌面 0.1.0

### 修复

- 派发核对改读编辑器文档。桌面框读 Lexical，Agents 框读 TipTap `getText`（块分隔符 `\n`）。`innerText` 会把一个空行画成五个换行，带空行的提示词不再因此被 `VERIFY_FAIL:MISMATCH` 拒绝。对不上时原因带行号。
- 中台启动时删掉已结束任务里超过 7 天的 `run_events`，以及超过 7 天的 `audit`。进行中的任务保留。删掉很多行时再 `VACUUM`。

### 操作员注意

Mac 和 Windows 都装扩展 **0.4.46**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.46` 的包装 hub。目录里没有这个包时，空闲 Reload 不会升级。桌面仍是 **0.1.0**；iOS TestFlight **31**；Android **0.1.14**。

---

## 2026-09-26 — 扩展 0.4.45 · iOS TF 31 · Android 0.1.14 · 桌面 0.1.0

### 修复

- Windows 上带换行的提示词（含快捷提示词）已经写进输入框，但读回把每个换行显示成空行，派发在回车前被 `VERIFY_FAIL:MISMATCH` 拒绝。0.4.45 把这种段落空行折回一次再核对。Mac 上原来的单换行和正文里故意空出的一行仍按原文比对。
- 文件 `@` 菜单按文件名或路径末段全等才点。两个结果都对上时不再点第一项，任务以 `MENTION_CLICK:AMBIGUOUS` 失败。
- 注册和心跳对 9222 的探口与注入前一样重试三次。一次闪断不再把 `cdpReady` 打成 false，手机详情不再误贴「Cursor 在线但无法注入」。
- 运行中 steer 续发还没写成用户句时，上一轮完成不再把卡片收成已完成。用户句落地后继续跑；120 秒仍没落地则按原完成收口。
- 消息免打扰改为各看板本机开关。主控拨动不再写进共用 `ui-prefs`，受控看板保持自己的灰点/红点。
- Cursor 因 resume 空转把一轮打成异常后，同一条对话里的自动追问会立刻把卡片拉回运行中。只有时间戳的空用户行不会拉回；其它错误原因保持异常。
- macOS / Linux 安装扩展时直接解包到 `~/.cursor/extensions`，并改写 `extensions.json`。不再调用 `cursor --install-extension`。

### 操作员注意

Mac 和 Windows 都装扩展 **0.4.45**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.45` 的包装 hub。目录里没有这个包时，空闲 Reload 不会升级。桌面仍是 **0.1.0**；iOS TestFlight **31**；Android **0.1.14**。

---

## 2026-09-22 — 扩展 0.4.44 · iOS TF 31 · Android 0.1.14 · 桌面 0.1.0

### 新增

- 设置里的快捷提示词改成小标签：点标题编辑正文，角落的 × 删除。中台已在当前安装包里；手机要装 TestFlight **31** / Android **0.1.14**。
- 手机详情可以点开回复里的文本链接，以及中台「已编辑」文件，直接读被控工作区内容。TestFlight **30** / Android **0.1.13** 还没有这个入口。

### 修复

- 中台编辑快捷提示词时，标题不再被设置弹窗切掉上方空隙。

### 操作员注意

装 iOS TestFlight **31**，Android **0.1.14**（versionCode 15）。扩展仍是 **0.4.44**；桌面仍是 **0.1.0**。中台已 overlay，不用 Reload。

---

## 2026-09-22 — 扩展 0.4.44 · iOS TF 30 · Android 0.1.13 · 桌面 0.1.0

### 新增

- 中台任务详情和手机详情可以点开回复里的 md/txt 等文本链接，以及中台「已编辑」文件，直接读被控工作区内容。需 **armada-agent 0.4.44**。手机源码已在仓库里；当前 TestFlight **30** / Android **0.1.13** 还没有这个入口。
- 中台设置里可以「全部已读」（含已隐藏卡片）。免打扰只把未读红点改成灰点；已完成未读仍是绿点。这是看板改动，不另开扩展号，跟 **0.4.44** 同一次 overlay。

### 操作员注意

装扩展 **0.4.44**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.44` 的包装 hub；只装 vsix、看板仍是 0.4.43 时，空闲 Reload 不会升级。桌面仍是 **0.1.0**；iOS TestFlight **30**；Android **0.1.13**。

---

## 2026-09-22 — 扩展 0.4.43 · iOS TF 30 · Android 0.1.13 · 桌面 0.1.0

### 新增

- 中台派发/续聊选中的 PNG/JPEG 显示 Cursor 式 56px 圆角缩略图，点开可看大图；详情用户气泡同样出缩略图（blob 走 Header 鉴权，不把 token 写进图片 URL）。

### 修复

- 带图派发时，旁边若有一个只挂了文件引用的输入框，图片会贴进空框，计数却去数文件框，任务以 `CHIP_COUNT` 失败、正文不会提交。现在贴图、计数和回车使用同一个输入框。
- 同工作区再派一条新任务：回到原先 Desk 里的 `composer.createNew`。已打开的窗不再 `duplicateWorkspaceInNewWindow` 出 `Untitled (Workspace)`（16:28 v4），也不再因此整卡排队。注入槽仍串行；未答 Ask 仍占窗。续聊仍跟 Cursor 的 steer/queue。
- 扩展收到 `run.openWindow` 时，本窗已经打开该文件夹则直接返回，不再复制窗口。CDP 不再把 `Untitled (Workspace)` 当成注入目标。选窗也不再挑已经打开该文件夹的那一扇。

### 操作员注意

装扩展 **0.4.43**。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.43` 的包装 hub；只装 vsix、看板仍是旧号时，空闲 Reload 不会升级。桌面仍是 **0.1.0**；iOS TestFlight **30**；Android **0.1.13**。

---

## 2026-09-21 — 扩展 0.4.42 · iOS TF 30 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 仓页五列标签旁不再多一个「本列已读」胶囊。一键已读只留舰队页：机器名右侧、工作区左滑。

### 操作员注意

装 iOS TestFlight **30**。TF **29** 仓页仍会在五列旁出现「本列已读」。扩展仍是 **0.4.42**；Android 仍是 **0.1.13**；桌面仍是 **0.1.0**。

---

## 2026-09-21 — 扩展 0.4.42 · iOS TF 29 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 舰队页有未读的工作区仍用红点标出；「全部已读」旁不再叠数字角标。

### 操作员注意

装 iOS TestFlight **29**。TF **28** 去掉了数字，但工作区行没有红点。扩展仍是 **0.4.42**；Android 仍是 **0.1.13**；桌面仍是 **0.1.0**。

---

## 2026-09-21 — 扩展 0.4.42 · iOS TF 28 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 舰队页不再在「全部已读」和工作区行旁叠红色数字角标，只留一个全部已读按钮。

### 操作员注意

装 iOS TestFlight **28**。TF **27** 舰队页仍会显示红色未读数字。扩展仍是 **0.4.42**；Android 仍是 **0.1.13**；桌面仍是 **0.1.0**。

---

## 2026-09-21 — 扩展 0.4.42 · iOS TF 27 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 同仓再开一扇窗仍走 `duplicateWorkspaceInNewWindow`，不改 Cursor 启动方式、也不重开 `.code-workspace`。duplicate 出来的标题是 `Untitled (Workspace)`（16:09 v2 真机 `/json`），CDP 给这一页盖章再注入，不再 `WINDOW_TARGET_NOT_FOUND`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.42.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个包不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.42` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **27**；Android **0.1.13**。

---

## 2026-09-21 — 扩展 0.4.41 · iOS TF 27 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 空闲 Reload 的磁盘闩按窗口记：finclip 先 Reload 不再把 desk 那扇还在跑的窗一并闩死（任务收口后等了三分钟也不升）。旧文件没有 `windowIds` 时仍当整机闩，避免 10 秒连刷。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.41.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个包不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.41` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **27**；Android **0.1.13**。

---

## 2026-09-21 — 扩展 0.4.40 · iOS TF 27 · Android 0.1.13 · 桌面 0.1.0

### 修复

- 同机并排第二条新任务：peer 窗用 `cursor --new-window` 打开以文件夹命名的 `.code-workspace`（标题 `desk (Workspace)`），不再 `openFolder` 已经打开的目录（Cursor 会复用原窗，新窗从不 register）。
- 两扇同仓窗时 CDP 不再把注入打进已盖章的忙碌窗（本机「测试：你好v1 / 测试你好：v2」进了正在跑的 desk 对话，新窗 `BIND_TIMEOUT`）。只给未盖章的那一页盖章。
- `run.openWindow` 发给已是 0.4.40 的窗，不再发给仍是 0.4.38、正在跑任务因而没 Reload 的忙碌窗。
- overlay / hub 重启时，先连上的 sibling 窗不再把其它工作区的排队卡打成 `WORKSPACE_NOT_OPEN`（15:23 v1/v2 进异常）。只有本进程已经见过该工作区、随后从心跳并集里消失，才算关仓。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.40.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个包不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.40` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **27**；Android **0.1.13**。

---

## 2026-09-21 — 扩展 0.4.39 · iOS TF 27 · Android 0.1.13 · 桌面 0.1.0

### 修复

- Windows 同工作区第二条新任务不再假排队：忙碌窗改走 Cursor 的 `duplicateWorkspaceInNewWindow`，不再 `openFolder` 同一个已打开目录（Windows 会复用原窗，新窗从不 register，`r-d4aa8dc3` 一直停在排队中）。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.39.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个包不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.39` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **27**；Android **0.1.13**。

---

## 2026-09-21 — 扩展 0.4.38 · iOS TF 27 · Android 0.1.13 · 桌面 0.1.0

### 新增

- App 舰队页可按机器或工作区一键全部已读；仓内当前列（已完成、异常等）可「本列已读」，不必逐条点开。

### 操作员注意

装 iOS TestFlight **27**（或 Android **0.1.13**）。TF **26** / Android **0.1.12** 没有一键已读。扩展仍是 **0.4.38**；桌面仍是 **0.1.0**。

---

## 2026-09-21 — 扩展 0.4.38 · iOS TF 26 · Android 0.1.12 · 桌面 0.1.0

### 修复

- 同工作区再派一条新任务：不再在忙碌窗 `createNew`（Windows `r-a7cce90d` 会换掉当前对话），也不再整卡等到上一条跑完。中台让已有窗 `vscode.openFolder` 开新窗，新窗 register 后注入；注入槽空了就可以并发。续聊仍跟 Cursor 的 steer/queue。
- 注入前探 9222：闪断重试三次，减少 Windows 续聊被打成 `CDP_NOT_READY`。心跳探口仍是一次。
- 包装桌面时 `hub/web` 构建目标改为 es2022，避免 esbuild 在默认 chrome87 下无法降级 shadcn 大段解构（Windows `tauri build`）。
- overlay 不再用 ad-hoc 签名。TCC「允许访问桌面」跟证书走，点一次之后覆盖安装不再当新 App 重弹；那个系统框没法无人值守代点。第一次从 ad-hoc 换到开发证书仍要点一次。
- 某一机的单机 Reload leftover 不再把其它落后机器的「现在 / 空闲 Reload」按钮藏掉。执行仍只打那一台；看板按钮按机是否落后独立画。中台须 overlay 这份 hub，不必升 vsix。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.38.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个包不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.38` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **26**；Android **0.1.12**。

---

## 2026-09-21 — 扩展 0.4.37 · iOS TF 26 · Android 0.1.12 · 桌面 0.1.0

### 修复

- 上一轮没写完 `turn_ended` 的子代理 jsonl 不再把续发后的卡永远闩在 loading。BG_DRAIN 只计本轮 child；120s 仍开着则重放 completed（`r-b770619c`）。
- Windows 贴图：剪贴板 15s 超时会杀掉卡住的 PowerShell 再拉起，并把 `CLIPBOARD_TIMEOUT` / `CHIP_COUNT:*` 透传到看板，不再一律改写成 `IMAGE_PASTE_FAILED`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.37.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个号也不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.37` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **26**；Android **0.1.12**。

---

## 2026-09-21 — 扩展 0.4.36 · iOS TF 26 · Android 0.1.12 · 桌面 0.1.0

### 修复

- 公网 uuWAF 会把大约 10KiB 以上的 JSON 打成 HTML 500。派发 / 续发长提示词改成和发图一样的 6KiB JSON 分片，中转拼好再一次 `cmd.dispatch` / `cmd.followup`。iOS 不再把长任务误报成 HTTP 500。

### 操作员注意

装 iOS TestFlight **26**（或 Android **0.1.12**）。TF **25** 仍会把长任务一次 POST，被 WAF 打成 500。扩展仍是 **0.4.36**；桌面仍是 **0.1.0**。公网中转须先于 App 装上这版分片协议。

---

## 2026-09-20 — 扩展 0.4.36 · iOS TF 25 · Android 0.1.11 · 桌面 0.1.0

### 修复

- TestFlight 锁屏通知：Rel-M6 把 `sandboxReceipt` 误当成 APNs sandbox，token 打到 `api.sandbox.push.apple.com` 全部失败。Release 仍登记 production；中转对误标 sandbox 的 token 先打生产主机。

### 操作员注意

装 iOS TestFlight **25**。24 仍会把 device token 报成 sandbox。扩展仍是 **0.4.36**；Android **0.1.11**；桌面 **0.1.0**。

---

## 2026-09-20 — 扩展 0.4.36 · iOS TF 24 · Android 0.1.11 · 桌面 0.1.0

### 修复

- 本机 `~/.cursor/extensions` 还没有 pending 那个 vsix 时，空闲（以及「现在 Reload」）都判定 `missing` / `need-pack`，不再因为窗口空闲就 Reload Window。中台旁有包不够：没装包的 Windows / Intel 不会被 when-idle 白闪成死循环。
- 机器已经跑着 pending 号时，hub 注册不再重推 `ext.cursorReload`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.36.vsix` 再 Reload。只空闲、只点 Reload，本地没有这个号也不会升级。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.36` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **24**；Android **0.1.11**。

---

## 2026-09-20 — 扩展 0.4.35 · iOS TF 24 · Android 0.1.11 · 桌面 0.1.0

### 修复

- 空闲 Reload 在本窗刚合成 stop / 刚写完 `turn_ended` 后等 2 分钟，不再一收口就 Reload Window 把当前对话清掉。
- Reload 成功后不再清掉 `pending-reload-attempt.json`，同一条 pending 不会每 10 秒再打一次（今早 0.4.30 那种环）。
- 扩展包还不在中台旁时，看板和 App 写明「需要先打包」，不再给出点了没反应的 Reload。`POST /api/cursor-reload` 返回 409 `PACK_MISSING`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.35.vsix` 再空闲 Reload。只 Reload 不会从 0.4.34 升上去。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.35` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **24**；Android **0.1.11**。

---

## 2026-09-20 — 扩展 0.4.34 · iOS TF 24 · Android 0.1.11 · 桌面 0.1.0

### 修复

- 手机舰队只在**还落后的机器**下给出 Reload，已 Reload 的中台机不再跟整队 `needed` 一起出按钮；状态跟工作区 SSE 一起到。
- 中台看板卡片不再重复「需 Reload」；只写在侧栏机器区域。打开详情不再挡住顶栏/侧栏按钮。

### 操作员注意

装 TestFlight **24** / Android **0.1.11**（versionCode 12）。TF **23** 仍会在每台机器下重复 Reload。扩展当前是 **0.4.34**；Windows 被控须先装对应 vsix 再空闲 Reload。

---

## 2026-09-20 — 扩展 0.4.34 · iOS TF 23 · Android 0.1.10 · 桌面 0.1.0

### 修复

- 空闲 Reload 把本窗工作区里尚未 `turn_ended`、且 15 分钟内还在写的 composer jsonl 也算忙。本地 Agent 还在跑时不再调用 Reload Window，避免 Cursor 弹出「N agents are still working」。`now` 仍不回避只有 Armada pending/bind、还没有 jsonl 的注入，但同样会等这些未收口 jsonl。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.34.vsix` 再空闲 Reload。只 Reload 不会从 0.4.33 升上去（同号会被 `skipped-same-version` 跳过）。看板落后会提示「需 0.4.34」。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.34` 的包装 hub。桌面仍是 **0.1.0**；iOS TestFlight **23**；Android **0.1.10**。

---

## 2026-09-20 — 扩展 0.4.33 · iOS TF 23 · Android 0.1.10 · 桌面 0.1.0

### 修复

- 公网 uuWAF 会把大约 10KiB 以上的请求打成 HTML 500；手机发图改成 6KiB JSON 分片，中转拼好再一次 `cmd.blobPut`。HTML 500 不再误报成「关掉 Wi-Fi」。

### 操作员注意

关 Wi-Fi 解决不了。要先有新中转，再装 TestFlight **23** / Android **0.1.10**（versionCode 11）。旧包仍走整段 multipart，会被网关拦下。

---

## 2026-09-20 — 扩展 0.4.33 · iOS TF 22 · Android 0.1.9 · 桌面 0.1.0

### 修复

- Windows 窗口标题带 Untracked / Modified / 1 problem 等装饰时仍能选中工作区页：按官方 `window.title` 模板切段，只在产品名左侧全等匹配文件夹，不再跟装饰文案打地鼠。
- 连上工作区页后把 `vscode.env.sessionId` 盖到 `document.documentElement[data-armada-window-id]`；之后选页先认盖章，标题只做冷启动。
- 带图 / 文件提及选窗失败时 Hub ack 透传 `WINDOW_TARGET_*` / `NO_WS_URL` / `CDP_*`，不再一律改写成 `IMAGE_PASTE_FAILED` / `FILE_MENTION_FAILED`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.33.vsix` 再空闲 Reload。只 Reload 不会从 0.4.32 升上去（同号会被 `skipped-same-version` 跳过）。看板落后会提示「需 0.4.33」。中台须 overlay 到含 `REQUIRED_EXTENSION_VERSION=0.4.33` 的包装 hub，否则 Reload 按钮仍写旧号。桌面仍是 **0.1.0**；iOS TestFlight **22**；Android **0.1.9**（versionCode 10）。

---

## 2026-09-20 — iOS TF 22 · Android 0.1.9 · 桌面 overlay

### 新增

- 手机派发、终态续聊可发最多 4 张 PNG/JPEG（HEIC 在设备上转 JPEG，原像素、质量 0.92）；只附图也能发，空 prompt 列表标题是 `[N 张图片]`。
- 中转 `POST /mobile/blobs`；中台 `cmd.blobPut` 把图交给现网 CDP 贴芯片。运行中续聊仍只能发文字。

### 操作员注意

要用上发图，三端一起升：包装中台 overlay（号仍 **0.1.0**）、公网中转、TestFlight **22** / Android **0.1.9**（versionCode 10）。旧中转没有 `/mobile/blobs` 时，App 会藏掉相册，不会把图当纯文本发出去。

---

## 2026-09-20 — 扩展 0.4.32 · iOS TF 21 · Android 0.1.8 · 桌面 0.1.0

### 修复

- 取消 Plan 后 leftover Build 不再当 pending，也不挂到同窗下一条（Cursor 的 Created Plan transcript 卡没有关闭按钮，屏上仍可能留着 View Plan / Build）。
- 窗上有未答 Ask 时新任务排队；取消普通 Ask 会先 Skip 再停跑。
- 中转限制手机请求体体积；桌面看板 CSP 收到 `http://*:7380`，不再放行任意端口。
- 看板派发框留在视口内；五列卡片标题过长截断。
- 中转 run 快照按 `fleet` 隔离；畸形 `register` / JSON 直接 400。

### 文档

- README 换成现网桌面看板 / 任务详情 / iOS 舰队·仓列表·详情截图；顶部增加四行当前版本表。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.32.vsix` 再空闲 Reload。只 Reload 不会从 0.4.31 升上去（同号会被 `skipped-same-version` 跳过）。看板落后会提示「需 0.4.32」。App 这一轮没有新按钮。iOS 仍是 TestFlight **21**；Android **0.1.8**（versionCode 9）；桌面仍是 **0.1.0**。

---

## 2026-09-20 — 扩展 0.4.31 · iOS TF 21 · Android 0.1.8 · 桌面 0.1.0

### 新增

- Ask 卡把 Cursor **Other** 显示为选项 D，自由文本可过中台/App。
- 手机快照带 `title`、`conversationId`；`unknown` 快照带 `finalText`。
- 空闲 Reload：扩展 ≥ 0.4.27 按窗口在无 live run 时 Reload；**0.4.31** 把这次闩打进新 vsix 号（同号 0.4.30 会被 `skipped-same-version` 跳过）。

### 修复

- Ask **Skip** 点 Cursor 的 Skip 按钮，不再误点 Continue。
- Hub 进程启动不把 leftover `online` 当成掉线，避免误杀 running。
- Plan 点击按 `kind` 配对到卡，不按乱码 prompt；Build 选项 id 由 hub 下发。
- 续聊 `outcome`、按 fleet 答 Ask；列表 SSE 不再带整段正文。
- Reload 失败尝试落盘，避免同一窗口反复叠 `Reload Window`。
- 中台重启后 leftover 在线机不当 `MACHINE_OFFLINE`。

### 操作员注意

Windows 被控须 **先装** `armada-agent-0.4.31.vsix` 再空闲 Reload。只 Reload 不会从 0.4.28 升上去。iOS 装 TestFlight **21**；Android **0.1.8**（versionCode 9）。

---

## 2026-09-20 — 扩展 0.4.29 · iOS TF 20 · Android 0.1.7

### 新增

- 架构债真机验收清单（Windows CDP 写入仍等双端点通，不改生产选择器）。

### 修复

- Ask Other 自由文本过 hub / App。
- 按 `generation_id` 重取消；Plan inspect 配对到卡。
- 手机 IME：SSE 快照不再重建输入框。

---

## 2026-09 — 更早里程碑（摘要）

| 面 / 号 | 记什么 |
| --- | --- |
| 扩展 0.4.22 | 工作区文件附件；Windows `@` 等 typeahead |
| 扩展 0.4.19 | 绑定扫描窗、续聊收口 |
| 扩展 0.4.18 | 全平台合成 jsonl stop；`status: success` → completed |
| 扩展 0.4.0 | 同窗并行第二条 |
| 桌面 0.1.0 | 创建/加入舰队、代装 vsix、CDP 打开工作区；包装版仍不自己拨中转 |
| iOS TF 1–19 | 中转遥控、Keychain token、前台 SSE、APNs、语音派发 |
| Android 0.1.0–0.1.6 | 与 iOS 操作员面 parity、FCM、分组列表与系统蓝 |

更早逐条提交见 `git log`。新发版不要往这张摘要表堆细节，写进上面带日期的版本节。
