package app.armada.remote

const val TRANSPORT_NOTICE = "连不上中转。页面上的内容可能不是最新的，下拉可以再试。"

/** 已知错误码用操作员文案。连接失败不把主机、IP 和端口露出来。 */
fun presentFailure(raw: String?): String? {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return null
    val known = operatorMessage(text)
    if (known != text) return known
    if (isRawTransport(text)) return TRANSPORT_NOTICE
    return text
}

fun isRawTransport(text: String): Boolean {
    val t = text.lowercase()
    return t.startsWith("failed to connect")
        || t.startsWith("unable to resolve host")
        || t.contains("connection refused")
        || t.contains("connection reset")
        || t.contains("connection timed out")
        || t.contains("connect timed out")
        || t.contains("network is unreachable")
        || t.contains("software caused connection abort")
        || t.contains("unexpected end of stream")
        || t.contains("ssl handshake")
        || t.contains("certificate")
        || t == "timeout"
        || t == "bad url"
        || t == "bad prompt"
        || t.startsWith("the internet connection appears to be offline")
        || t.startsWith("could not connect to the server")
        || t.startsWith("a server with the specified hostname could not be found")
        || t.startsWith("the request timed out")
        || t.startsWith("the network connection was lost")
}

fun operatorMessage(code: String): String = when (code) {
    "CONVERSATION_BUSY" -> "该对话仍在排队或绑定，结束后才能续聊"
    "NO_CONVERSATION" -> "还没有绑上 Cursor 对话，不能续聊"
    "CHATGPT_TEXT_ONLY" -> "ChatGPT 这一版只派发文字"
    "INJECT_SLOT_BUSY" -> "这台机器正在注入另一条任务，稍后再试"
    "CDP_NOT_READY" -> "Cursor 在线，但这个窗口不能提交。请安装最新 Armada 扩展，并在窗口空闲后 Reload。日常派发不需要调试口。Created Plan 的 Build 仍要本机已经开着的调试口；不要给 Cursor 加调试口参数。"
    "WORKSPACE_NOT_OPEN" -> "工作区没有打开"
    "CLOSED" -> "这条对话已关闭"
    "PROMPT_COLLISION" -> "同一工作区已有相同内容的任务"
    "HUB_OFFLINE" -> "中台离线"
    "HUB_TIMEOUT" -> "中台处理超时，请再发一次"
    "RATE_LIMIT" -> "点得太快，请稍后再发"
    "EMPTY_PROMPT" -> "写点字或加一张图"
    "NET_INTERCEPT" -> "当前网络拦截了中转。请关掉 Wi‑Fi 改用蜂窝，或换一个网络后再打开。"
    "NET_REPLACED" -> "网络把响应换掉了，请重试"
    "OUTBOUND_LIMIT" -> "待消化续发已达上限，等 Cursor 消化后再发"
    "OUTBOUND_TEXT_ONLY" -> "运行中只能发文字"
    "INVALID_STATE" -> "当前状态不能重试"
    "NOT_FOUND" -> "任务不存在"
    "INVALID" -> "推送登记失败"
    "ATTACHMENT_TOO_LARGE" -> "单张不能超过 8 MB"
    "ATTACHMENT_INVALID_MIME" -> "只支持 PNG / JPEG"
    "ATTACHMENT_COUNT" -> "附件超过当前上限"
    "ATTACHMENT_NOT_FOUND" -> "图片还没传到中台，请重试"
    "IMAGE_PASTE_DISABLED" -> "被控机关了贴图"
    "IMAGE_PASTE_FAILED" -> "图片没贴进 Cursor，请重试"
    "FOLLOWUP_NOT_STARTED" -> "续聊没有发出去。Cursor 没有开始这一轮，上一轮答复还在。"
    "FOLLOWUP_COMPOSER_UNCONFIRMED" -> "续聊没有发出去。没有确认已经打开绑定会话，所以没有发出按键。"
    "NO_ACTIVITY" -> "已经开始，但有几分钟没有新的思考、工具或回复。"
    "COMPOSER_ERROR" -> "Cursor 提交时中断了这一轮，没有生成回复。"
    "NO_ROUTE" -> "当前中转还不支持发图"
    "SNIPPET_INVALID" -> "标题和提示词都不能为空，且不要超长"
    "SNIPPET_LIMIT" -> "最多 30 条快捷提示词"
    "READ_FAIL" -> "读取快捷提示词失败"
    "WRITE_FAIL" -> "保存失败，请重试"
    "MACHINE_OFFLINE" -> "机器离线"
    "RUN_LIMIT" -> "这台机器任务数已满"
    "WINDOW_BUSY" -> "该窗口正忙"
    "ASK_INVALID_OPTION" -> "选项无效，请改选或 Skip"
    "ASK_TEXT_EMPTY" -> "先写回复，或不选选项去点上面的答案"
    "ASK_TEXT_TOO_LONG" -> "回复太长，请缩短后再发"
    "ASK_IN_FLIGHT" -> "正在提交，请稍候"
    "NO_PENDING_ASK" -> "当前没有待回答的问题"
    "ASK_MISMATCH" -> "问题已更新，请刷新后再答"
    "NO_ASSISTANT_BODY" -> "任务已完成，正文尚未生成"
    "FILE_NOT_FOUND" -> "文件不存在"
    "PATH_OUTSIDE_WORKSPACE" -> "只能查看该工作区内的文件"
    "FILE_TOO_LARGE" -> "文件太大，无法预览"
    "FILE_NOT_TEXT" -> "这不是可预览的文本"
    "FILE_READ_TIMEOUT" -> "读取超时，请确认被控机在线且已装最新扩展"
    "FILE_VIEW_UNSUPPORTED" -> "被控扩展太旧，请升级后再查看文件"
    "Agent turn stopped after repeated resume attempts made no progress" ->
        "Cursor 反复续轮没有进展，这一轮已停。切到该对话后，本机 Resume 会自己消失，生成不会继续。请在中台或 App 发一条续聊接着跑。"
    else -> code
}

fun appendSnippetBody(current: String, body: String): String {
    val trimmedEnd = body.trimEnd()
    if (current.isEmpty()) return trimmedEnd
    return if (current.endsWith("\n")) current + trimmedEnd else "$current\n$trimmedEnd"
}

fun hideError(code: String): String =
    if (code == "INVALID_STATE") "运行中不能隐藏" else operatorMessage(code)

sealed class BlobChunkDecision {
    data object Pending : BlobChunkDecision()
    data class Done(val id: String) : BlobChunkDecision()
    data object Decode : BlobChunkDecision()
    data class Fail(val code: String) : BlobChunkDecision()
}

/** Keep in sync with desktop-core blobChunkDecision. 201 is relay; 200 + blob id is a rewritten 201. */
fun blobChunkDecision(status: Int, body: String): BlobChunkDecision {
    if (status == 202) return BlobChunkDecision.Pending
    if (status == 404) return BlobChunkDecision.Fail("NO_ROUTE")
    if (status == 200 || status == 201) {
        val id = completedBlobId(body)
        if (id != null) return BlobChunkDecision.Done(id)
        if (status == 200) {
            val code = classifyHttp(status, body)
            return BlobChunkDecision.Fail(if (code == "HTTP 200") "NET_REPLACED" else code)
        }
        return BlobChunkDecision.Decode
    }
    return BlobChunkDecision.Fail(classifyHttp(status, body))
}

private fun completedBlobId(body: String): String? {
    val inner = Regex("\"blob\"\\s*:\\s*\\{([^{}]*)\\}").find(body)?.groupValues?.get(1) ?: return null
    val id = Regex("\"id\"\\s*:\\s*\"([^\"]*)\"").find(inner)?.groupValues?.get(1) ?: return null
    return id.ifEmpty { null }
}

fun classifyHttp(status: Int, body: String): String {
    val code = Regex("\"error\"\\s*:\\s*\"([^\"]+)\"").find(body)?.groupValues?.get(1)
    if (!code.isNullOrEmpty()) {
        if (status == 403 && code == "OPERATOR_REQUIRED") return "PAIR_INVITE"
        return code
    }
    if (status == 403) return "NET_INTERCEPT"
    return "HTTP $status"
}

fun runsListPath(limit: Int = 50, hidden: Boolean = false): String {
    val q = if (hidden) "&view=hidden" else ""
    return "/mobile/runs?limit=$limit$q"
}
