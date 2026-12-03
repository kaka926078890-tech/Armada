# Windows：别的窗口占着前台时，续聊锁定不到 Cursor

- 日期：2026-12-03
- 状态：**只记录，暂不改代码。** 不是实施基准。
- 触发：PF39WTSM 今早同一条续聊连拒 4 次，关掉多出来的窗口后下一次成功。

## 真机

机器 `PF39WTSM`（`m-44ff077a-eb79-4b54-aa16-112d1749b5b1`）。窗口是昨天下午 14:27 起的那一扇 Cursor，扩展日志 `4-Armada.log`。

| 时间 | 结果 |
| --- | --- |
| 08:35:13 | `r-4e327f06-b14b-4bbb-8224-1ca706377a53` 续聊拒绝，`FOCUS_LOST` |
| 08:35:37 | 同一条再拒，`FOCUS_LOST` |
| 08:36:21 | 同一条再拒，`FOCUS_LOST` |
| 08:36:39 | 同一条再拒，`FOCUS_LOST` |
| 09:02:23 | 同一条续聊接受。日志 `followup keys ... ok=true` |

续聊原文是「处理一下opencode和存在的已知问题」。扩展原文是 `key send failed: FOCUS_LOST`，大约 1 秒返回。Hub 从 12 月 2 日 18:00 到 12 月 3 日 09:10，Windows 上只有这 4 次派发失败。

## 原因

助手在扩展启动时记下 Cursor 主窗口句柄。续聊前 `Focus` 调用 `SetForegroundWindow`，80 毫秒后前台仍不是这个句柄，就回 `FOCUS`。扩展收成 `FOCUS_LOST`，粘贴和回车都不发。

这次句柄是有的。找不到窗口才会回 `NOHWND`。前台是另一扇程序，Windows 不允许后台的 `armada-win.exe` 把 Cursor 拉到前面。当时没有人在这台电脑上操作。

那扇窗口来自同一条对话昨晚的启动，不是今早派发新开的：

```bash
bun run start:local -- --force-build -- -- --remote-debugging-port=9223
```

工作目录 `findesk-standard`。23:52:15 打出 `DevTools listening on ws://127.0.0.1:9223/devtools/browser/f1c120d8-e21c-43d0-b605-5c205f7507a9`。23:52:40 打出 `Showing main window`。同一秒拉起 `chrome-devtools-mcp`，接在这个调试口上。进程留到第二天早上。应用启动时不再自动打开 DevTools 面板；占前台的是这次带调试口拉起的 Electron 窗口。

关掉这扇窗口之后，09:02 的按键才进了 Cursor。

## 暂不改

`FOCUS_LOST` 是故意的：确认不了 Cursor 在前台，就不把续聊打进当时最前面的程序。重试在那扇窗口还在时会继续失败。先不改拉前台，也不改成抢不到前台仍粘贴。
