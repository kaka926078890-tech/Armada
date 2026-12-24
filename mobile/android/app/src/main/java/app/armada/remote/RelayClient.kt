package app.armada.remote

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit

class RelayException(val code: String) : Exception(
    when (code) {
        "PAIR_INVITE" -> "这是中台链接，请粘贴 App 邀请（armada-relay://op）"
        else -> operatorMessage(code)
    },
)

class RelayClient(base: String, private val token: String) {
    val base: String = base.trimEnd('/')
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
    private val sseHttp = http.newBuilder().readTimeout(90, TimeUnit.SECONDS).build()

    companion object {
        private const val BLOB_CHUNK = WAF_JSON_CHUNK_BYTES
    }

    data class WorkspacePage(
        val hubOffline: Boolean,
        val workspaces: List<WorkspaceDto>,
        val cursorReload: CursorReloadDto?,
        val maxAttachments: Int?,
    )

    suspend fun workspaces(): WorkspacePage {
        val o = JSONObject(get("/mobile/workspaces"))
        val list = o.optJSONArray("workspaces") ?: JSONArray()
        val ws = buildList {
            for (i in 0 until list.length()) add(parseWorkspace(list.getJSONObject(i)))
        }
        val cap = o.optInt("maxAttachments", -1)
        return WorkspacePage(
            o.optBoolean("hubOffline"),
            ws,
            o.optJSONObject("cursorReload")?.let(::parseCursorReload),
            cap.takeIf { it in 1..256 },
        )
    }

    suspend fun cursorReload(): CursorReloadDto {
        return parseCursorReload(JSONObject(get("/mobile/cursor-reload")))
    }

    suspend fun setCursorReload(action: String, machineId: String? = null): CursorReloadDto {
        val body = JSONObject().put("action", action)
        if (machineId != null) body.put("machineId", machineId)
        return parseCursorReload(JSONObject(send("/mobile/cursor-reload", "POST", body.toString(), listOf(200))))
    }

    suspend fun runs(hidden: Boolean = false): List<RunDto> {
        val o = JSONObject(get(runsListPath(50, hidden)))
        val arr = o.optJSONArray("runs") ?: JSONArray()
        val all = buildList {
            for (i in 0 until arr.length()) add(parseRun(arr.getJSONObject(i)))
        }
        return if (hidden) all.filter { it.isArchived } else all.filter { !it.isArchived }
    }

    suspend fun run(id: String): RunDto = parseRun(JSONObject(get("/mobile/runs/$id")))

    suspend fun workspaceFile(runId: String, path: String): WorkspaceFileDto {
        val q = java.net.URLEncoder.encode(path, "UTF-8").replace("+", "%20")
        val o = JSONObject(get("/mobile/runs/$runId/file?path=$q"))
        return WorkspaceFileDto(
            path = o.optString("path"),
            name = o.optString("name"),
            mime = o.optString("mime"),
            text = o.optString("text"),
        )
    }

    suspend fun chat(runId: String, turns: String = "1"): ChatPageDto =
        parseChatPage(JSONObject(get("/mobile/runs/$runId/chat?turns=$turns")))

    suspend fun dispatch(workspaceId: String, prompt: String, attachmentIds: List<String> = emptyList(), model: String? = null, modelParams: List<CursorModelParamValue>? = null): RunDto {
        val body = JSONObject().put("workspaceId", workspaceId).put("prompt", prompt)
        if (attachmentIds.isNotEmpty()) body.put("attachmentIds", JSONArray(attachmentIds))
        if (!model.isNullOrBlank()) body.put("model", model)
        if (!model.isNullOrBlank() && !modelParams.isNullOrEmpty()) body.put("modelParams", modelParamsJson(modelParams))
        return parseRun(JSONObject(postPrompt("/mobile/runs", body, listOf(201))).getJSONObject("run"))
    }

    suspend fun followup(runId: String, prompt: String, attachmentIds: List<String> = emptyList(), model: String? = null, modelParams: List<CursorModelParamValue>? = null): RunDto {
        val body = JSONObject().put("prompt", prompt)
        if (attachmentIds.isNotEmpty()) body.put("attachmentIds", JSONArray(attachmentIds))
        if (!model.isNullOrBlank()) body.put("model", model)
        if (!model.isNullOrBlank() && !modelParams.isNullOrEmpty()) body.put("modelParams", modelParamsJson(modelParams))
        val o = JSONObject(postPrompt("/mobile/runs/$runId/followup", body, listOf(200, 201)))
        return parseFollowupAck(parseRun(o.getJSONObject("run")), o.optNullableString("outcome")).run
    }

    private suspend fun postPrompt(path: String, body: JSONObject, ok: List<Int>): String {
        val json = body.toString()
        if (!shouldChunkJsonBody(json.toByteArray(Charsets.UTF_8).size)) {
            return send(path, "POST", json, ok)
        }
        val prompt = body.getString("prompt")
        body.remove("prompt")
        return sendPromptChunks(path, prompt, body, ok)
    }

    private suspend fun sendPromptChunks(path: String, prompt: String, extra: JSONObject, ok: List<Int>): String {
        val raw = prompt.toByteArray(Charsets.UTF_8)
        val uploadId = UUID.randomUUID().toString()
        val count = maxOf(1, (raw.size + BLOB_CHUNK - 1) / BLOB_CHUNK)
        var done: String? = null
        var i = 0
        while (i < count) {
            coroutineScope {
                val end = minOf(count, i + 4)
                val jobs = (i until end).map { index ->
                    async(Dispatchers.IO) {
                        putPromptChunk(path, uploadId, extra, raw.size, index, count, raw, ok)
                    }
                }
                jobs.forEach { job -> job.await()?.let { done = it } }
            }
            i += 4
        }
        return done ?: throw RelayException("HUB_ERROR")
    }

    private fun putPromptChunk(
        path: String, uploadId: String, extra: JSONObject,
        totalSize: Int, index: Int, count: Int, bytes: ByteArray, ok: List<Int>,
    ): String? {
        val start = index * BLOB_CHUNK
        val slice = bytes.copyOfRange(start, minOf(bytes.size, start + BLOB_CHUNK))
        val body = JSONObject(extra.toString())
            .put("uploadId", uploadId)
            .put("totalSize", totalSize)
            .put("index", index)
            .put("count", count)
            .put("data", Base64.getEncoder().encodeToString(slice))
        val req = Request.Builder()
            .url("$base$path")
            .header("Authorization", "Bearer $token")
            .post(body.toString().toRequestBody(jsonType))
            .build()
        http.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (resp.code == 202) return null
            if (resp.code !in ok) throw RelayException(classifyHttp(resp.code, text))
            return text
        }
    }

    suspend fun uploadBlob(bytes: ByteArray, mime: String, name: String): BlobDto {
        val uploadId = UUID.randomUUID().toString()
        val count = maxOf(1, (bytes.size + BLOB_CHUNK - 1) / BLOB_CHUNK)
        var done: BlobDto? = null
        var i = 0
        while (i < count) {
            coroutineScope {
                val end = minOf(count, i + 4)
                val jobs = (i until end).map { index ->
                    async(Dispatchers.IO) {
                        putBlobChunk(uploadId, name, mime, bytes.size, index, count, bytes)
                    }
                }
                jobs.forEach { job -> job.await()?.let { done = it } }
            }
            i += 4
        }
        return done ?: throw RelayException("HUB_ERROR")
    }

    private fun putBlobChunk(
        uploadId: String, name: String, mime: String, totalSize: Int,
        index: Int, count: Int, bytes: ByteArray,
    ): BlobDto? {
        val start = index * BLOB_CHUNK
        val slice = bytes.copyOfRange(start, minOf(bytes.size, start + BLOB_CHUNK))
        val body = JSONObject()
            .put("uploadId", uploadId)
            .put("name", name)
            .put("mime", mime)
            .put("totalSize", totalSize)
            .put("index", index)
            .put("count", count)
            .put("data", Base64.getEncoder().encodeToString(slice))
        val req = Request.Builder()
            .url("$base/mobile/blobs")
            .header("Authorization", "Bearer $token")
            .post(body.toString().toRequestBody(jsonType))
            .build()
        http.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            return when (val decision = blobChunkDecision(resp.code, text)) {
                is BlobChunkDecision.Pending -> null
                is BlobChunkDecision.Fail -> throw RelayException(decision.code)
                is BlobChunkDecision.Done, BlobChunkDecision.Decode ->
                    parseBlob(JSONObject(text).getJSONObject("blob"))
            }
        }
    }

    suspend fun retry(runId: String): RunDto =
        parseRun(JSONObject(send("/mobile/runs/$runId/retry", "POST", "{}", listOf(200))).getJSONObject("run"))

    suspend fun archive(runId: String): RunDto =
        parseRun(JSONObject(send("/mobile/runs/$runId/archive", "POST", "{}", listOf(200))).getJSONObject("run"))

    suspend fun unarchive(runId: String): RunDto =
        parseRun(JSONObject(send("/mobile/runs/$runId/unarchive", "POST", "{}", listOf(200))).getJSONObject("run"))

    suspend fun answer(runId: String, body: JSONObject) {
        send("/mobile/runs/$runId/answer", "POST", body.toString(), listOf(202, 200), allowEmpty = true)
    }

    suspend fun cancel(runId: String) {
        send("/mobile/runs/$runId/cancel", "POST", "{}", listOf(200), allowEmpty = true)
    }

    suspend fun registerPushToken(fcm: String) {
        val body = JSONObject().put("token", fcm).put("environment", "production").put("platform", "fcm")
        send("/mobile/push-token", "POST", body.toString(), listOf(204), allowEmpty = true)
    }

    suspend fun deletePushToken(fcm: String) {
        val body = JSONObject().put("token", fcm)
        send("/mobile/push-token", "DELETE", body.toString(), listOf(204), allowEmpty = true)
    }

    suspend fun readRuns(): JSONObject = JSONObject(get("/mobile/read-runs"))

    suspend fun postReadRuns(baseSeq: Long, ops: org.json.JSONArray): JSONObject =
        JSONObject(send("/mobile/read-runs", "POST", org.json.JSONObject().put("baseSeq", baseSeq).put("ops", ops).toString(), listOf(200)))

    suspend fun promptSnippets(): List<PromptSnippet> =
        parsePromptSnippets(JSONObject(get("/mobile/prompt-snippets")))

    suspend fun putPromptSnippets(snippets: List<PromptSnippet>): List<PromptSnippet> {
        val items = JSONArray()
        snippets.forEach { snippet ->
            items.put(
                JSONObject()
                    .put("id", snippet.id)
                    .put("title", snippet.title)
                    .put("body", snippet.body),
            )
        }
        val body = JSONObject().put("snippets", items)
        return parsePromptSnippets(JSONObject(send("/mobile/prompt-snippets", "PUT", body.toString(), listOf(200))))
    }

    fun stream(onFrame: (JSONObject) -> Unit, onDone: (Throwable?) -> Unit): EventSource {
        val req = Request.Builder()
            .url("$base/mobile/stream")
            .header("Authorization", "Bearer $token")
            .header("Accept", "text/event-stream")
            .get()
            .build()
        return EventSources.createFactory(sseHttp).newEventSource(req, object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                if (data.isBlank()) return
                runCatching { onFrame(JSONObject(data)) }
            }
            override fun onClosed(eventSource: EventSource) { onDone(null) }
            override fun onFailure(eventSource: EventSource, t: Throwable?, response: okhttp3.Response?) {
                onDone(t ?: Exception("sse ${response?.code ?: 0}"))
            }
        })
    }

    private suspend fun get(path: String): String = send(path, "GET", null, listOf(200))

    private suspend fun send(path: String, method: String, body: String?, ok: List<Int>, allowEmpty: Boolean = false): String =
        withContext(Dispatchers.IO) {
            val b = Request.Builder().url(base + path).header("Authorization", "Bearer $token")
            if (body != null) {
                b.method(method, body.toRequestBody(jsonType)).header("Content-Type", "application/json")
            } else {
                b.method(method, null)
            }
            http.newCall(b.build()).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (resp.code !in ok) throw RelayException(classifyHttp(resp.code, text))
                if (text.isBlank() && allowEmpty) "{}" else text
            }
        }
}

private fun parsePromptSnippets(o: JSONObject): List<PromptSnippet> {
    val snippets = o.optJSONArray("snippets") ?: JSONArray()
    return buildList {
        for (i in 0 until snippets.length()) {
            val snippet = snippets.getJSONObject(i)
            add(PromptSnippet(snippet.getString("id"), snippet.getString("title"), snippet.getString("body")))
        }
    }
}

fun parseWorkspace(o: JSONObject) = WorkspaceDto(
    workspaceId = o.getString("workspaceId"),
    machineId = o.getString("machineId"),
    workspaceRoot = o.getString("workspaceRoot"),
    label = o.getString("label"),
    machineName = o.optString("machineName"),
    os = o.optString("os"),
    online = if (o.has("online")) o.optBoolean("online") else true,
    cdpReady = o.optBoolean("cdpReady"),
    commandSubmit = o.optBoolean("commandSubmit"),
    commandFollowup = o.optBoolean("commandFollowup"),
    models = parseCursorModels(o.optJSONArray("models")),
                    currentModel = o.optString("currentModel").trim().takeUnless { it.isEmpty() || it == "null" },
                    currentModelParams = o.optJSONArray("currentModelParams")?.let { arr ->
                        (0 until arr.length()).mapNotNull { i ->
                            val item = arr.optJSONObject(i) ?: return@mapNotNull null
                            val id = item.optString("id").trim()
                            val value = item.optString("value")
                            if (id.isEmpty() || value == "null") null else CursorModelParamValue(id, value)
                        }
                    }.orEmpty(),
                )

private fun modelParamsJson(params: List<CursorModelParamValue>): JSONArray {
    val arr = JSONArray()
    for (param in params) arr.put(JSONObject().put("id", param.id).put("value", param.value))
    return arr
}

private fun parseCursorModels(raw: JSONArray?): List<CursorModelDto> {
    if (raw == null) return emptyList()
    return buildList {
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            val id = item.optString("id")
            if (id.isBlank()) continue
            val label = item.optString("label").ifBlank { id }
            add(CursorModelDto(id, label, parseCursorModelParams(item.optJSONArray("params")), parseCursorModelVariants(item.optJSONArray("variants"))))
        }
    }
}

private fun parseCursorModelVariants(raw: JSONArray?): List<CursorModelVariant> {
    if (raw == null) return emptyList()
    return buildList {
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            val label = item.optString("label").trim()
            if (label.isEmpty()) continue
            val params = item.optJSONArray("parameterValues")?.let { arr ->
                (0 until arr.length()).mapNotNull { n ->
                    val param = arr.optJSONObject(n) ?: return@mapNotNull null
                    val id = param.optString("id").trim()
                    val value = param.optString("value")
                    if (id.isEmpty() || value.isEmpty() || value == "null") null else CursorModelParamValue(id, value)
                }
            }.orEmpty()
            add(CursorModelVariant(params, label, item.optBoolean("isMaxMode"), item.optBoolean("isDefaultNonMax"), item.optBoolean("isDefaultMax")))
        }
    }
}

private fun parseCursorModelParams(raw: JSONArray?): List<CursorModelParam> {
    if (raw == null) return emptyList()
    return buildList {
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            val id = item.optString("id")
            val kind = item.optString("kind")
            if (id.isBlank() || (kind != "toggle" && kind != "choice")) continue
            val options = buildList {
                val arr = item.optJSONArray("options") ?: JSONArray()
                for (n in 0 until arr.length()) {
                    val option = arr.optJSONObject(n) ?: continue
                    val value = option.optString("value")
                    if (value.isBlank()) continue
                    add(CursorModelParamOption(value, option.optString("label").ifBlank { value }))
                }
            }
            if (options.isEmpty()) continue
            val fallback = options.first().value
            val requested = item.optString("defaultValue")
            add(CursorModelParam(
                id = id,
                label = item.optString("label").ifBlank { id },
                kind = kind,
                options = options,
                defaultValue = if (options.any { it.value == requested }) requested else fallback,
            ))
        }
    }
}

fun parseCursorReload(o: JSONObject): CursorReloadDto {
    val pending = o.optJSONObject("pending")
    val ids = o.optJSONArray("neededMachineIds")
    return CursorReloadDto(
        needed = o.optBoolean("needed"),
        vsix = pending?.optString("vsix")?.ifBlank { null },
        action = pending?.optString("action")?.ifBlank { null },
        pendingMachineId = pending?.optString("machineId")?.ifBlank { null },
        neededMachineIds = ids?.let { arr ->
            buildList {
                for (i in 0 until arr.length()) {
                    val id = arr.optString(i)
                    if (id.isNotBlank()) add(id)
                }
            }
        },
        notice = visibleReloadNotice(o.optString("notice")),
    )
}

fun parseRun(o: JSONObject) = RunDto(
    runId = o.getString("runId"),
    machineId = o.getString("machineId"),
    workspaceRoot = o.getString("workspaceRoot"),
    prompt = o.getString("prompt"),
    status = o.getString("status"),
    finalText = o.optNullableString("finalText"),
    error = o.optNullableString("error"),
    pendingAsk = o.optJSONObject("pendingAsk")?.let(::parseAsk),
    outbound = o.optJSONArray("outbound")?.let { arr ->
        buildList { for (i in 0 until arr.length()) add(parseOutbound(arr.getJSONObject(i))) }
    },
    queueMessageDefaultBehavior = o.optNullableString("queueMessageDefaultBehavior"),
    canRetry = if (o.has("canRetry")) o.optBoolean("canRetry") else null,
    archived = if (o.has("archived")) o.optBoolean("archived") else null,
    updatedAt = if (o.has("updatedAt")) o.optLong("updatedAt") else null,
    activityAt = if (o.has("activityAt")) o.optLong("activityAt") else null,
    startedAt = if (o.has("startedAt")) o.optLong("startedAt") else null,
    endedAt = if (o.has("endedAt")) o.optLong("endedAt") else null,
    progress = o.optNullableString("progress"),
    readBasis = if (o.has("readBasis")) o.optLong("readBasis") else null,
    title = o.optNullableString("title"),
    alertPrompt = o.optNullableString("alertPrompt"),
    conversationId = o.optNullableString("conversationId"),
    chatgptThreadId = o.optNullableString("chatgptThreadId"),
    attachments = o.optJSONArray("attachments")?.let { arr ->
        buildList { for (i in 0 until arr.length()) add(parseAttachment(arr.getJSONObject(i))) }
    } ?: emptyList(),
    hasFinalText = if (o.has("hasFinalText")) o.optBoolean("hasFinalText") else !o.optNullableString("finalText").isNullOrEmpty(),
)

private fun parseAttachment(o: JSONObject) = RunAttachmentDto(
    id = o.optString("id"),
    mime = o.optString("mime"),
    name = o.optString("name"),
    size = o.optLong("size"),
)

private fun parseBlob(o: JSONObject) = BlobDto(
    id = o.getString("id"),
    sha256 = o.optString("sha256").ifBlank { o.getString("id") },
    mime = o.optString("mime"),
    name = o.optString("name"),
    size = o.optLong("size"),
)

private fun parseAsk(o: JSONObject): PendingAskDto {
    val qs = o.optJSONArray("questions") ?: JSONArray()
    return PendingAskDto(
        requestId = o.getString("request_id"),
        questions = buildList {
            for (i in 0 until qs.length()) {
                val q = qs.getJSONObject(i)
                val opts = q.optJSONArray("options") ?: JSONArray()
                add(
                    PendingAskQuestion(
                        id = q.getString("id"),
                        prompt = q.getString("prompt"),
                        allowMultiple = if (q.has("allow_multiple")) q.optBoolean("allow_multiple") else null,
                        options = buildList {
                            for (j in 0 until opts.length()) {
                                val op = opts.getJSONObject(j)
                                add(PendingAskOption(
                                    op.getString("id"),
                                    op.optString("label"),
                                    op.optString("text"),
                                    if (op.has("freeform")) op.optBoolean("freeform") else null,
                                ))
                            }
                        },
                    ),
                )
            }
        },
        kind = o.optString("kind").takeIf { it == "plan" },
    )
}

private fun parseOutbound(o: JSONObject) = OutboundDto(
    id = o.getString("id"),
    prompt = o.optString("prompt"),
    expectedMode = o.optString("expectedMode"),
    state = o.optString("state"),
    createdAt = o.optLong("createdAt"),
    attachmentIds = o.optJSONArray("attachmentIds")?.let { arr ->
        buildList {
            for (i in 0 until arr.length()) {
                val id = arr.optString(i)
                if (id.isNotBlank()) add(id)
            }
        }
    } ?: emptyList(),
)

private fun parseChatPage(o: JSONObject): ChatPageDto {
    val turns = buildList {
        val arr = o.optJSONArray("turns") ?: JSONArray()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val role = item.optString("role")
            val text = item.optString("text")
            if ((role == "user" || role == "assistant") && text.isNotBlank()) add(ChatTurnDto(role, text))
        }
    }
    if (!o.has("items")) return ChatPageDto(turns, null)
    val items = buildList {
        val arr = o.optJSONArray("items") ?: JSONArray()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            when (item.optString("kind")) {
                "user", "assistant" -> {
                    val text = item.optString("text")
                    if (text.isNotBlank()) add(ChatItemDto.Line(item.optString("kind"), text))
                }
                "notice" -> {
                    val text = item.optString("text").trim()
                    if (text.isNotEmpty()) add(ChatItemDto.Notice(text))
                }
                "process" -> {
                    val label = item.optString("label").trim()
                    val steps = parseChatSteps(item.optJSONArray("steps"))
                    if (label.isNotEmpty() && steps.isNotEmpty()) add(ChatItemDto.Process(label, steps))
                }
            }
        }
    }
    return ChatPageDto(turns, items)
}

private fun parseChatSteps(arr: JSONArray?): List<ChatStepDto> {
    if (arr == null) return emptyList()
    return buildList {
        for (i in 0 until arr.length()) {
            val step = arr.optJSONObject(i) ?: continue
            when (step.optString("kind")) {
                "thought" -> step.optString("text").trim().takeIf { it.isNotEmpty() }?.let { add(ChatStepDto.Thought(it)) }
                "tool" -> step.optString("summary").trim().takeIf { it.isNotEmpty() }?.let {
                    add(ChatStepDto.Tool(it, step.optInt("count", 1).coerceAtLeast(1)))
                }
                "file" -> step.optString("name").trim().takeIf { it.isNotEmpty() }?.let { add(ChatStepDto.FileEdit(it)) }
                "subagent" -> {
                    val status = step.optString("status").trim()
                    if (status.isNotEmpty()) add(ChatStepDto.Subagent(step.optString("title").trim(), status, step.optString("text").trim()))
                }
            }
        }
    }
}

private fun JSONObject.optNullableString(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val v = optString(key)
    return v.ifEmpty { null }
}
