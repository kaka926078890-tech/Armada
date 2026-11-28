# Codex 桌面派发：还没做完的部分

> 状态：**记录。不是实施基准。**
> 日期：2026-10-14
> 已在 `origin/master`：本机 Mac 侧栏列出普通区和已有项目；看板派 Codex 文字；会话文件出现用户句才算开始，`task_complete` 才算完成；中台同一张卡片续聊；手机快照带 `chatgptThreadId`（`f9ce413`）。

这张表只记还没到操作员手里的缺口。五列看板、停止决策、Windows 选择器都不在这张表里开工。

| 项 | 现在 | 要补什么才算做完 |
| --- | --- | --- |
| 手机续聊 | Hub 和中转已带 `chatgptThreadId`。已安装的 TestFlight 35、Android 0.1.14 不读这个字段 | 下一次 iOS / Android 包 |
| 停止 | 取消只把卡片标成已取消。`planStop` 没有接到派发 | 这台 Mac 上，生成过程中点到 ChatGPT 的停止，页面停写，再把这一下接进取消 |
| 图片和文件 | 派发和续聊返回 `CHATGPT_TEXT_ONLY` | 沿用 2026-10-11 已点通的入口：聊天用文件输入，工作用最近文件，Codex 用拖放。发送前看见芯片 |
| 聊天、工作 | 驱动只会切到「Codex 构建、调试和发布」 | 同一台 Mac 上再点通模式菜单，再写进 `prepareAndSend` |
| Windows | 侧栏不加 ChatGPT 列 | 用 Windows 上的控件再点通。不能拿这台 Mac 的选择器当完成 |
| 别的机器上的 ChatGPT | 调试口只绑运行这支 hub 的 `127.0.0.1:9334` | 要另做。中转现在只能把本机这一列带给看板 |
| 手机上的监控启动、创建项目 | 只有中台侧栏 | 手机要能完成这两下，才算和中台同一轮 |

明确不做，直到上表有真机证据：把桌面端改成 TokenHub；用 `conversation_id` / `generation_id` 描述 Codex 窗口；一次发多张图。

## 2026-11-28 Windows 真机记录（部分通过）

机器：Windows 11；Codex 桌面包 `26.1120.6357.0`。

| 检查 | 观察 | 结论 |
| --- | --- | --- |
| 带参数启动 | 旧 `ChatGPT.exe` 进程仍在（无 CDP 参数）；第一次启动请求未替换它。完全退出后再次启动，主进程带 `--remote-debugging-port=9334 --remote-debugging-address=127.0.0.1` | 需要让 Armada 的 Windows 启动流程识别“进程在、端口没开”，并处理单实例旧进程；不能把第二次手动启动当作可接受流程 |
| CDP | `127.0.0.1:9334/json/version` 返回协议 1.3；监听地址仅 `127.0.0.1`。`/json/list` 有主页面 `app://-/index.html` | Windows Codex 可以在完整退出后以 CDP 启动；Armada 自己的 Windows 启动/退出流程尚未验证 |
| 主页面控件 | 项目/最近侧栏、模式按钮可读；Codex 输入框名称是“和 Codex 一起工作”，发送/停止控件可读 | Mac 当前 composer 名称集合不覆盖这个 Windows 文案；需要 Windows 控件夹具 |
| 最近记录 loading | 两个“处理中”状态挂在当前会话的项目/最近重复行上；最近列表底部另有一个间歇显示的加载项。所有可见 CDP 目标连续 15 秒没有历史/会话请求或失败 | 当前行的状态与本轮助手仍在运行相符；底部加载项的根因尚未确认，需本轮回复结束后复查 |
| 错误日志 | 只观察到 `chatgpt.com/favicon.ico` 404 和 runner iframe 的 inline-script CSP 错误 | 目前没有证据把这两条错误与最近记录加载关联 |
| 单元测试 | Codex 相关 34 项通过；`chatgptDispatch.test.ts` 现有用例明确断言 Windows 不显示 Codex 列 | 这是当前不支持行为的绿灯基线，之后需以 Windows 真机验收替换该断言 |
| 写入路径 | 尚未在 Windows Codex 发送探针并确认输入框清空 | 未过真机写路径闸门；不得实现或宣称派发可用 |

### 2026-11-29 复查

Codex 的最近列表和历史分页接口均能即时返回 3 条本地会话（历史页 `nextCursor` 为空）。原生 UI 中“处理中”图标只附着在本轮仍 active 的当前会话行，在项目区与“最近”各显示一次；之前记录的列表底部独立加载项本次未复现。暂时没有证据证明历史列表本身卡死；要判定 spinner 是否随本轮结束清除，仍需在本轮完成后观察。

输入框写入/提交仍未完成真机动作验证：本轮 CUA 对新聊天按钮的控件点击报 `coordinate input geometry is unavailable`，截图坐标点击也没有切换页面。对话中的“Cyber access programs are disabled for this API-key session.”属于 GPT Cyber/Daybreak 访问提示，与 Windows Computer Use 或本地 Codex CDP 无关；不能据此判断本机 UI 操作权限。当前能确认的阻塞只有 CUA 点击未生效。针对性测试仍为 34 pass，0 fail；测试是既有 Mac 基线，不覆盖 Windows 控件。

以上是早期检查记录；本次 2026-11-29 的派发链路真机结果已补在下节。

### 2026-11-29 Armada → Windows Codex 验收

| 能力 | 验收方法 | 结果 |
| --- | --- | --- |
| 本机目标和工作区 | Hub 读取当前 Codex 主页面控件，并以 `chatgpt:findesk` 作为目标派发 | 通过；Windows 本机可显示为 Codex 目标，工作区根映射可用 |
| 文本派发 | 通过 Armada Hub API 派发随机探针，在真实 Codex 对话中确认回包并绑定 session/thread | 通过 |
| 续聊 | 在同一 run 上调用 follow-up，再从 Codex 会话和 Hub chat 回读 | 通过；thread id 保持一致 |
| 首派附件 | Hub 上传合成文本附件，Codex 读取随机标记并回复，Hub 回读包含该标记 | 通过 |
| 续聊附件 | 同一 thread 的 follow-up 再附加独立文件，Codex 读取标记并由 Hub 回读 | 通过 |
| Windows 启动监控 | 当 CDP 端口已经开放时 monitor 不重启 Codex；端口关闭时 Windows 启动路径按应用包重新启动并轮询端口 | 端口已开时实机链路使用正常；未在本轮主动关闭 Codex 验证冷启动路径 |
| UI / 自动化回归 | 基于现场 Windows 控件记录 composer、发送按钮、添加文件按钮及文件芯片建夹具；覆盖文件拖放计划、提交步骤和 rollout 附件前缀解析 | 相关 Hub 测试通过；未验证 Armada 已连接的远端 Hub 部署 |

本次 Hub 到 Codex 的测试使用本机临时 Hub 和当前 Windows Codex；桌面 Armada 客户端目前连的是远端 Hub，未把这些本地改动部署到远端。因此，代码和本机真实 Codex 链路已验证，远端 Armada UI 上线还需将此工作树部署到其 Hub 后复验。历史列表 loading 的根因不由派发验收覆盖，仍按上面的复查结论处理。
