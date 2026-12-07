package app.armada.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class OperatorMessagesTest {
    @Test
    fun copiesIosSentences() {
        assertEquals("工作区没有打开", operatorMessage("WORKSPACE_NOT_OPEN"))
        assertEquals("Cursor 在线，但这个窗口不能提交。请安装最新 Armada 扩展，并在窗口空闲后 Reload。日常派发不需要调试口。Created Plan 的 Build 仍要本机已经开着的调试口；不要给 Cursor 加调试口参数。", operatorMessage("CDP_NOT_READY"))
        assertEquals("当前网络拦截了中转。请关掉 Wi‑Fi 改用蜂窝，或换一个网络后再打开。", operatorMessage("NET_INTERCEPT"))
        assertEquals(
            "连不上中转。页面上的内容可能不是最新的，下拉可以再试。",
            presentFailure("Failed to connect to armada.finogeeks.club/113.105.90.181:443"),
        )
        assertEquals("工作区没有打开", presentFailure("WORKSPACE_NOT_OPEN"))
        assertEquals("标题不能为空", presentFailure("标题不能为空"))
        assertEquals("运行中不能隐藏", hideError("INVALID_STATE"))
    }

    @Test
    fun snippetErrorsMatchIos() {
        assertEquals("标题和提示词都不能为空，且不要超长", operatorMessage("SNIPPET_INVALID"))
        assertEquals("最多 30 条快捷提示词", operatorMessage("SNIPPET_LIMIT"))
        assertEquals("读取快捷提示词失败", operatorMessage("READ_FAIL"))
        assertEquals("保存失败，请重试", operatorMessage("WRITE_FAIL"))
        assertEquals("推送登记失败", operatorMessage("INVALID"))
    }

    @Test
    fun askAndEmptyBodyMatchDesktop() {
        assertEquals("选项无效，请改选或 Skip", operatorMessage("ASK_INVALID_OPTION"))
        assertEquals("正在提交，请稍候", operatorMessage("ASK_IN_FLIGHT"))
        assertEquals("当前没有待回答的问题", operatorMessage("NO_PENDING_ASK"))
        assertEquals("问题已更新，请刷新后再答", operatorMessage("ASK_MISMATCH"))
        assertEquals("任务已完成，正文尚未生成", operatorMessage("NO_ASSISTANT_BODY"))
        assertEquals("文件不存在", operatorMessage("FILE_NOT_FOUND"))
        assertEquals("只能查看该工作区内的文件", operatorMessage("PATH_OUTSIDE_WORKSPACE"))
        assertEquals("文件太大，无法预览", operatorMessage("FILE_TOO_LARGE"))
        assertEquals("这不是可预览的文本", operatorMessage("FILE_NOT_TEXT"))
        assertEquals("读取超时，请确认被控机在线且已装最新扩展", operatorMessage("FILE_READ_TIMEOUT"))
        assertEquals("被控扩展太旧，请升级后再查看文件", operatorMessage("FILE_VIEW_UNSUPPORTED"))
        assertEquals(
            "Cursor 反复续轮没有进展，这一轮已停。切到该对话后，本机 Resume 会自己消失，生成不会继续。请在中台或 App 发一条续聊接着跑。",
            operatorMessage("Agent turn stopped after repeated resume attempts made no progress"),
        )
        assertEquals("先写回复，或不选选项去点上面的答案", operatorMessage("ASK_TEXT_EMPTY"))
        assertEquals("回复太长，请缩短后再发", operatorMessage("ASK_TEXT_TOO_LONG"))
        assertEquals("写点字或加一张图", operatorMessage("EMPTY_PROMPT"))
        assertEquals("运行中只能发文字", operatorMessage("OUTBOUND_TEXT_ONLY"))
        assertEquals("ChatGPT 这一版只派发文字", operatorMessage("CHATGPT_TEXT_ONLY"))
        assertEquals("单张不能超过 8 MB", operatorMessage("ATTACHMENT_TOO_LARGE"))
        assertEquals("只支持 PNG / JPEG", operatorMessage("ATTACHMENT_INVALID_MIME"))
        assertEquals("附件超过当前上限", operatorMessage("ATTACHMENT_COUNT"))
        assertEquals("图片还没传到中台，请重试", operatorMessage("ATTACHMENT_NOT_FOUND"))
        assertEquals("被控机关了贴图", operatorMessage("IMAGE_PASTE_DISABLED"))
        assertEquals("图片没贴进 Cursor，请重试", operatorMessage("IMAGE_PASTE_FAILED"))
    }

    @Test
    fun appendsSnippetBodyLikeIos() {
        assertEquals("提示", appendSnippetBody("", "提示 \n"))
        assertEquals("已有\n提示", appendSnippetBody("已有", "提示 \n"))
        assertEquals("已有\n提示", appendSnippetBody("已有\n", "提示 \n"))
    }

    @Test
    fun blob200WithIdIsDoneBare200IsReplaced() {
        val body = """{"blob":{"sha256":"abc","id":"abc","mime":"image/jpeg","name":"a.jpg","size":3}}"""
        assertEquals(BlobChunkDecision.Done("abc"), blobChunkDecision(201, body))
        assertEquals(BlobChunkDecision.Done("abc"), blobChunkDecision(200, body))
        assertEquals(BlobChunkDecision.Done("sha256hex"), blobChunkDecision(200, """{"blob":{"name":"a.jpg","id":"sha256hex"}}"""))
        assertEquals(BlobChunkDecision.Fail("NET_REPLACED"), blobChunkDecision(200, "<html>uuWAF</html>"))
        assertEquals(BlobChunkDecision.Fail("NET_REPLACED"), blobChunkDecision(200, """{"ok":true}"""))
        assertEquals(BlobChunkDecision.Fail("NET_REPLACED"), blobChunkDecision(200, """{"blob":{"id":""}}"""))
        assertEquals(BlobChunkDecision.Fail("RATE_LIMIT"), blobChunkDecision(200, """{"error":"RATE_LIMIT"}"""))
        assertEquals(BlobChunkDecision.Pending, blobChunkDecision(202, body))
        assertEquals(BlobChunkDecision.Fail("NO_ROUTE"), blobChunkDecision(404, ""))
        assertEquals(BlobChunkDecision.Decode, blobChunkDecision(201, """{"ok":true}"""))
        assertEquals(BlobChunkDecision.Fail("INVALID"), blobChunkDecision(400, """{"error":"INVALID"}"""))
        assertEquals("网络把响应换掉了，请重试", operatorMessage("NET_REPLACED"))
    }

    @Test
    fun html403IsNetIntercept() {
        assertEquals("NET_INTERCEPT", classifyHttp(403, "<html>blocked</html>"))
        assertEquals("PAIR_INVITE", classifyHttp(403, """{"error":"OPERATOR_REQUIRED"}"""))
        assertEquals("HUB_OFFLINE", classifyHttp(503, """{"error":"HUB_OFFLINE"}"""))
        assertEquals("HTTP 500", classifyHttp(500, "<html>uuWAF</html>"))
    }

    @Test
    fun longPromptJsonCrossesWafChunkGate() {
        assertEquals(6 * 1024, WAF_JSON_CHUNK_BYTES)
        assertFalse(shouldChunkJsonBody(100))
        assertFalse(shouldChunkJsonBody(WAF_JSON_CHUNK_BYTES))
        assertTrue(shouldChunkJsonBody(WAF_JSON_CHUNK_BYTES + 1))
        val longJson = """{"workspaceId":"m-1|/ws","prompt":"${"派".repeat(4000)}"}"""
        assertTrue(shouldChunkJsonBody(longJson.toByteArray(Charsets.UTF_8).size))
    }

    @Test
    fun hiddenListUsesViewHiddenNotArchived() {
        val path = runsListPath(50, hidden = true)
        assertTrue(path.contains("view=hidden"))
        assertFalse(path.contains("archived=1"))
        assertFalse(runsListPath(50, hidden = false).contains("archived"))
    }
}
