# Changelog

Armada 按 **面** 发版：扩展、桌面、iOS、Android 可以不同号。README 顶部「当前版本」表只反映此刻要装的号；本文件按日期记下每个号修了什么、新了什么。

格式：[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。版本号来源见 skill `armada-release-docs`。

未打新号就合进 `master` 的改动先写在 **Unreleased**；下次升号时整段搬进对应版本。

---

## Unreleased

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
