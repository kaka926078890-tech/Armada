package app.armada.remote

data class CursorModelParamOption(
    val value: String,
    val label: String,
)

data class CursorModelParam(
    val id: String,
    val label: String,
    val kind: String,
    val options: List<CursorModelParamOption>,
    val defaultValue: String,
)

data class CursorModelParamValue(
    val id: String,
    val value: String,
)

data class CursorModelVariant(
    val parameterValues: List<CursorModelParamValue>,
    val label: String,
    val isMaxMode: Boolean = false,
    val isDefaultNonMax: Boolean = false,
    val isDefaultMax: Boolean = false,
)

data class CursorModelDto(
    val id: String,
    val label: String,
    val params: List<CursorModelParam> = emptyList(),
    val variants: List<CursorModelVariant> = emptyList(),
)

private fun sameTriggerParams(variant: List<CursorModelParamValue>, given: List<CursorModelParamValue>): Boolean =
    variant.size == given.size && variant.all { item -> given.any { it.id == item.id && it.value == item.value } }

/** Cursor `variants.find`：参数完全相同的第一条。对不上就用默认变体。 */
fun resolveTriggerVariant(variants: List<CursorModelVariant>, parameters: List<CursorModelParamValue>): CursorModelVariant? {
    variants.firstOrNull { sameTriggerParams(it.parameterValues, parameters) }?.let { return it }
    return variants.firstOrNull { it.isDefaultNonMax }
        ?: variants.firstOrNull { !it.isMaxMode }
        ?: variants.firstOrNull()
}

fun parametersForTrigger(model: CursorModelDto, values: Map<String, String>): List<CursorModelParamValue> {
    val listed = values.map { CursorModelParamValue(it.key, it.value) }.filter { it.id.isNotBlank() && it.value.isNotBlank() }
    if (model.variants.any { sameTriggerParams(it.parameterValues, listed) }) return listed
    return model.params.map { CursorModelParamValue(it.id, values[it.id] ?: it.defaultValue) }
}

fun composerTriggerLabel(model: CursorModelDto, parameters: List<CursorModelParamValue>): String {
    val variant = resolveTriggerVariant(model.variants, parameters)
    if (!variant?.label.isNullOrBlank()) return variant.label
    return model.label.ifBlank { model.id }
}

private val modelEffortIds = setOf("reasoning_effort", "effort", "reasoning")

/** 没选模型时跟 Cursor 芯片一样：模型名，加上 Effort，Fast 打开时再带 Fast。不知道时仍是「当前模型」。 */
fun currentModelTitle(models: List<CursorModelDto>, currentId: String?, values: Map<String, String> = emptyMap()): String {
    val id = currentId?.trim().orEmpty()
    if (id.isEmpty()) return "当前模型"
    if (models.none { it.id == id }) return id
    return modelChipLabel(models, id, values)
}

fun modelChipLabel(
    models: List<CursorModelDto>,
    modelId: String,
    values: Map<String, String>,
    currentId: String? = null,
    currentValues: Map<String, String> = emptyMap(),
): String {
    val model = models.firstOrNull { it.id == modelId } ?: return currentModelTitle(models, currentId, currentValues)
    if (model.variants.isNotEmpty()) return composerTriggerLabel(model, parametersForTrigger(model, values))
    val parts = mutableListOf(model.label)
    for (param in model.params) {
        if (param.id !in modelEffortIds) continue
        val value = values[param.id] ?: param.defaultValue
        param.options.firstOrNull { it.value == value }?.label?.let { parts += it }
    }
    val fast = model.params.firstOrNull { it.id == "fast" }
    if (fast != null && (values[fast.id] ?: fast.defaultValue) == "true") {
        parts += fast.options.firstOrNull { it.value == "true" }?.label ?: "Fast"
    }
    return parts.joinToString(" ")
}

data class WorkspaceDto(
    val workspaceId: String,
    val machineId: String,
    val workspaceRoot: String,
    val label: String,
    val machineName: String = "",
    val os: String = "",
    val online: Boolean = true,
    val cdpReady: Boolean = false,
    val commandSubmit: Boolean = false,
    val commandFollowup: Boolean = false,
    val models: List<CursorModelDto> = emptyList(),
    val currentModel: String? = null,
    val currentModelParams: List<CursorModelParamValue> = emptyList(),
) {
    val currentValueMap: Map<String, String> get() = currentModelParams.associate { it.id to it.value }
    /** 新派发、重试。调试口通，或者这个工作区声明了不靠调试口提交。 */
    val canDispatch: Boolean get() = online && (cdpReady || commandSubmit)
    /** 续聊。窗口声明了 commandFollowup，或者调试口已经开着。 */
    val canFollowupInject: Boolean get() = online && (cdpReady || commandFollowup)
}

data class CursorReloadDto(
    val needed: Boolean,
    val vsix: String? = null,
    val action: String? = null,
    val pendingMachineId: String? = null,
    val neededMachineIds: List<String>? = null,
    val notice: String? = null,
)

/** 中台没有提示时这个字段是 JSON null。org.json 会把它读成字符串 "null"。 */
fun visibleReloadNotice(notice: String?): String? {
    val text = notice?.trim().orEmpty()
    if (text.isEmpty() || text == "null") return null
    return text
}

data class PromptSnippet(
    val id: String,
    val title: String,
    val body: String,
)

data class PendingAskOption(val id: String, val label: String, val text: String, val freeform: Boolean? = null)

data class PendingAskQuestion(
    val id: String,
    val prompt: String,
    val allowMultiple: Boolean? = null,
    val options: List<PendingAskOption> = emptyList(),
)

data class PendingAskDto(
    val requestId: String,
    val questions: List<PendingAskQuestion> = emptyList(),
    val kind: String? = null,
)

data class OutboundDto(
    val id: String,
    val prompt: String,
    val expectedMode: String,
    val state: String,
    val createdAt: Long,
    val attachmentIds: List<String> = emptyList(),
)

fun outboundQueueLabel(prompt: String, attachmentCount: Int): String {
    val text = prompt.trim()
    val img = when {
        attachmentCount <= 0 -> ""
        attachmentCount == 1 -> "[图片]"
        else -> "[$attachmentCount 张图片]"
    }
    return when {
        img.isEmpty() -> text
        text.isEmpty() -> img
        else -> "$img $text"
    }
}

data class RunAttachmentDto(
    val id: String,
    val mime: String = "",
    val name: String = "",
    val size: Long = 0,
)

data class BlobDto(
    val id: String,
    val sha256: String,
    val mime: String,
    val name: String,
    val size: Long,
)

data class WorkspaceFileDto(
    val path: String,
    val name: String,
    val mime: String,
    val text: String,
)

data class ChatTurnDto(val role: String, val text: String)

sealed class ChatStepDto {
    data class Thought(val text: String) : ChatStepDto()
    data class Tool(val summary: String, val count: Int = 1) : ChatStepDto()
    data class FileEdit(val name: String) : ChatStepDto()
    data class Subagent(val title: String, val status: String, val text: String) : ChatStepDto()
}

sealed class ChatItemDto {
    data class Line(val role: String, val text: String) : ChatItemDto()
    data class Notice(val text: String) : ChatItemDto()
    data class Process(val label: String, val steps: List<ChatStepDto>) : ChatItemDto()
}

data class ChatPageDto(val turns: List<ChatTurnDto>, val items: List<ChatItemDto>?)

const val MAX_RUN_ATTACHMENTS = 4
const val MAX_BLOB_BYTES = 32 * 1024 * 1024

fun imageMagicMime(bytes: ByteArray): String? {
    if (bytes.size >= 4 &&
        bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
        bytes[2] == 0x4e.toByte() && bytes[3] == 0x47.toByte()
    ) return "image/png"
    if (bytes.size >= 3 &&
        bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte()
    ) return "image/jpeg"
    return null
}

fun detailUserPrompt(cardPrompt: String, turns: List<ChatTurnDto>): String {
    val last = turns.lastOrNull { it.role == "user" }?.text?.trim().orEmpty()
    return if (last.isNotEmpty()) last else cardPrompt
}

/** 详情里单独露出的续聊。和派发相同就不重复。 */
fun detailFollowupPrompt(dispatch: String, turns: List<ChatTurnDto>): String {
    val last = turns.lastOrNull { it.role == "user" }?.text?.trim().orEmpty()
    if (last.isEmpty() || flatPrompt(last) == flatPrompt(dispatch)) return ""
    return last
}

fun runDisplayTitle(title: String?, prompt: String, attachmentCount: Int): String {
    val named = title?.trim().orEmpty()
    if (named.isNotEmpty()) return named
    if (prompt.isNotEmpty()) return prompt
    if (attachmentCount > 0) return "[$attachmentCount 张图片]"
    return prompt
}

fun flatPrompt(text: String?): String = text.orEmpty().replace(Regex("\\s+"), " ").trim()

/** 和中台 `normalizePrompt` 一样：空白收成一个空格后才是同一句。 */
fun sameOperatorSentence(a: String?, b: String?): Boolean {
    val left = flatPrompt(a)
    val right = flatPrompt(b)
    return left.isNotEmpty() && left == right
}

data class CardPromptLines(val latest: String, val original: String)

private val PENDING_OUTBOUND = setOf("injecting", "queued", "steered", "held")

private fun latestOperatorPrompt(alertPrompt: String?, outbound: List<OutboundDto>?): String {
    val pending = outbound.orEmpty().asReversed().firstOrNull {
        it.state in PENDING_OUTBOUND && flatPrompt(it.prompt).isNotEmpty()
    }
    return flatPrompt(pending?.prompt).ifEmpty { flatPrompt(alertPrompt) }
}

/** 卡片主文案。有续聊就用最近一句，否则才用标题或第一句。和桌面一致。 */
fun runCardHeadline(
    title: String?,
    prompt: String,
    alertPrompt: String?,
    outbound: List<OutboundDto>?,
    attachmentCount: Int,
): String {
    val latest = latestOperatorPrompt(alertPrompt, outbound)
    if (latest.isNotEmpty()) return latest
    return runDisplayTitle(title, prompt, attachmentCount)
}

/** 主文案已经是最近一句。和它不同的第一次派发放在最初。 */
fun cardPromptLines(
    title: String?,
    prompt: String,
    alertPrompt: String?,
    outbound: List<OutboundDto>?,
    attachmentCount: Int,
): CardPromptLines {
    val headline = flatPrompt(runCardHeadline(title, prompt, alertPrompt, outbound, attachmentCount))
    val originalRaw = flatPrompt(prompt)
    val original = if (originalRaw.isNotEmpty() && originalRaw != headline) originalRaw else ""
    return CardPromptLines("", original)
}

/** 详情只用这句，不带上第一次派发。队列里的续聊优先。 */
fun runLatestPromptBody(alertPrompt: String?, prompt: String, outbound: List<OutboundDto>?): String {
    val pending = outbound.orEmpty().asReversed().firstOrNull {
        it.state in PENDING_OUTBOUND && flatPrompt(it.prompt).isNotEmpty()
    }
    if (pending != null && flatPrompt(pending.prompt).isNotEmpty()) return pending.prompt
    val alert = alertPrompt?.trim().orEmpty()
    if (alert.isNotEmpty()) return alert
    return prompt
}

fun runMatchesPromptQuery(run: RunDto, query: String): Boolean {
    val q = flatPrompt(query).lowercase()
    if (q.isEmpty()) return true
    val hay = buildList {
        add(run.displayTitle)
        add(run.prompt)
        add(run.alertPrompt.orEmpty())
        run.outbound.orEmpty().forEach { add(it.prompt) }
    }
    return hay.any { flatPrompt(it).lowercase().contains(q) }
}

fun canAcceptMoreAttachments(current: Int, adding: Int, max: Int = MAX_RUN_ATTACHMENTS): Boolean {
    return adding > 0 && current + adding <= max
}

enum class BoardColumn(val title: String) {
    Waiting("待回车"),
    Running("运行中"),
    Completed("已完成"),
    Cancelled("已取消"),
    Error("异常");

    companion object {
        fun column(status: String): BoardColumn = when (status) {
            "created", "queued", "dispatched", "binding" -> Waiting
            "running" -> Running
            "completed" -> Completed
            "cancelled", "aborted" -> Cancelled
            else -> Error
        }
    }
}

data class RunDto(
    val runId: String,
    val machineId: String,
    val workspaceRoot: String,
    val prompt: String,
    val status: String,
    val finalText: String? = null,
    val error: String? = null,
    val pendingAsk: PendingAskDto? = null,
    val outbound: List<OutboundDto>? = null,
    val queueMessageDefaultBehavior: String? = null,
    val canRetry: Boolean? = null,
    val archived: Boolean? = null,
    val updatedAt: Long? = null,
    /** 最近一条事件的时间（展示耗时用；不再据此改「已无活动」文案）。 */
    val activityAt: Long? = null,
    /** 本轮开始。时长从这里算，不从中转的 updatedAt 算。 */
    val startedAt: Long? = null,
    /** 本轮结束。没有时用当前时间，有了就停住。 */
    val endedAt: Long? = null,
    /** 本轮最近一句思考的结尾。只在进行中有，详情最多三行。 */
    val progress: String? = null,
    val readBasis: Long? = null,
    val title: String? = null,
    val conversationId: String? = null,
    val chatgptThreadId: String? = null,
    val attachments: List<RunAttachmentDto> = emptyList(),
    val alertPrompt: String? = null,
    /** 长连接不带正文。为 true 时详情再拉一次全文。 */
    val hasFinalText: Boolean = false,
) {
    val isLive: Boolean
        get() = status in setOf("created", "queued", "dispatched", "binding", "running")
    val isArchived: Boolean get() = archived == true
    val showsArchive: Boolean get() = !isLive && !isArchived
    val queuedOutbound: List<OutboundDto>
        get() = (outbound ?: emptyList()).filter { it.state == "queued" || (it.state == "injecting" && it.expectedMode == "queue") }
    val heldOutbound: List<OutboundDto>
        get() = (outbound ?: emptyList()).filter { it.state == "held" }
    val canFollowup: Boolean get() = pendingAsk == null && (!conversationId.isNullOrBlank() || !chatgptThreadId.isNullOrBlank())
    val displayTitle: String get() = runDisplayTitle(title, prompt, attachments.size)
    val cardHeadline: String get() = runCardHeadline(title, prompt, alertPrompt, outbound, attachments.size)
    val promptLines: CardPromptLines get() = cardPromptLines(title, prompt, alertPrompt, outbound, attachments.size)
    val latestPromptBody: String get() = runLatestPromptBody(alertPrompt, prompt, outbound)
    val showsRetry: Boolean
        get() = canRetry ?: (status in setOf("error", "unknown", "aborted"))
    val displayError: String?
        get() {
            val e = error ?: return null
            if (e.isEmpty() || e == status || e == "completed") return null
            return e
        }
    val activityTs: Long get() = updatedAt ?: 0
    val column: BoardColumn get() = BoardColumn.column(status)
}

data class FollowupAck(val run: RunDto, val outcome: String?)

fun followupOutcomeOrNull(raw: String?): String? =
    if (raw == "queued" || raw == "injected") raw else null

fun parseFollowupAck(run: RunDto, outcome: String?): FollowupAck =
    FollowupAck(run, followupOutcomeOrNull(outcome))

fun isPlanAsk(ask: PendingAskDto): Boolean = ask.kind == "plan"

fun optionIdsCollide(options: List<PendingAskOption>): Boolean {
    val seen = HashSet<String>()
    for (o in options) {
        val id = o.id.trim()
        if (id.isEmpty()) continue
        if (!seen.add(id)) return true
    }
    return false
}

fun continueAllowed(ask: PendingAskDto): Boolean {
    if (ask.questions.isEmpty()) return false
    return ask.questions.all { q -> q.allowMultiple != true && !optionIdsCollide(q.options) }
}

fun askOptionBody(label: String, text: String): String {
    val L = label.trim()
    val t = text.trim()
    if (t.isEmpty() || t == L) return ""
    if (L.isEmpty()) return t
    return t.replace(Regex("^${Regex.escape(L)}(?:\\s*[：:]\\s*|\\s+)"), "").trim()
}

fun visibleAskOptions(options: List<PendingAskOption>): List<PendingAskOption> {
    if (options.any { it.freeform == true }) return options
    val used = options.map { it.label.trim().uppercase() }.filter { it.isNotEmpty() }.toSet()
    var letter = "D"
    for (i in 0 until 26) {
        val c = ('A' + i).toString()
        if (c !in used) {
            letter = c
            break
        }
    }
    return options + PendingAskOption("__freeform__", letter, "Other...", true)
}

fun isFreeformAskOption(options: List<PendingAskOption>, picked: String?): Boolean {
    if (picked.isNullOrBlank()) return false
    return options.firstOrNull { it.id == picked }?.freeform == true || picked == "__freeform__"
}

fun coalesceFinalText(incoming: RunDto, prior: RunDto?): RunDto {
    if (!incoming.finalText.isNullOrEmpty()) return incoming
    val prev = prior?.finalText
    if (prev.isNullOrEmpty()) return incoming
    // 终态且明确无正文（status-first 清空 / GET 空）：不得把上一折粘回来。
    if (!incoming.isLive && !incoming.hasFinalText) return incoming
    // 长连接 strip 正文但 hasFinalText=true，或仍在跑：保留本地已有正文。
    return incoming.copy(finalText = prev)
}

/** 忙→闲后短窗补拉详情正文。SSE 不带正文，且续聊时 hasFinalText 可能一直为 true。 */
val DETAIL_BODY_CATCHUP_DELAYS_MS: LongArray = longArrayOf(0L, 200L, 500L, 1_000L, 2_000L)

fun detailBodyCatchupShouldContinue(attempt: Int, previousText: String?, latestText: String?): Boolean {
    if (attempt + 1 >= DETAIL_BODY_CATCHUP_DELAYS_MS.size) return false
    val prev = previousText?.trim().orEmpty()
    val latest = latestText?.trim().orEmpty()
    if (latest.isEmpty()) return true
    return prev != latest
}

/** 中转每次 upsert 都刷新 updatedAt；内容没变时不得当新快照，否则 App 整树重绘、输入法组合态被拆。 */
fun runContentEquals(a: RunDto, b: RunDto): Boolean = a.copy(updatedAt = null) == b.copy(updatedAt = null)

fun optionalChanged(current: String?, incoming: String?): Boolean = current != incoming

fun shouldUpdateBadge(current: Int, next: Int): Boolean = current != next

fun runFreshnessTs(run: RunDto): Long = maxOf(run.updatedAt ?: 0L, run.activityAt ?: 0L)

/** 全量刷新可能带回更早拍到的列表。同一条 run 本地 updatedAt/activityAt 更新时保留本地。 */
fun preferFresherRun(local: RunDto?, incoming: RunDto): RunDto {
    if (local == null) return incoming
    return if (runFreshnessTs(local) > runFreshnessTs(incoming)) {
        coalesceFinalText(local, incoming)
    } else {
        coalesceFinalText(incoming, local)
    }
}

fun keepListBodies(incoming: List<RunDto>, prior: List<RunDto>): List<RunDto> {
    val old = prior.associateBy { it.runId }
    return incoming.map { r -> preferFresherRun(old[r.runId], r) }
}

/** 目标任务还在跑时，续聊只能发文字，不要先选图再等中台拒绝。 */
fun followupAllowsImages(target: RunDto?): Boolean = target == null || !target.isLive

/** 运行中的正文仍是上一轮。这一轮的答复要等结束后再显示。 */
fun detailVisibleReply(isLive: Boolean, finalText: String?): String? = if (isLive) null else finalText

/** 对话记录还没落库时，先把刚发出的那句补到末尾。空白收折后与最后一句相同就不再补。 */
fun chatItemsWithPending(items: List<ChatItemDto>, pending: String): List<ChatItemDto> {
    val text = pending.trim()
    if (text.isEmpty()) return items
    val lastUser = items.lastOrNull { it is ChatItemDto.Line && it.role == "user" } as? ChatItemDto.Line
    if (sameOperatorSentence(lastUser?.text, text)) return items
    return items + ChatItemDto.Line("user", text)
}

/** 对话记录的展示列。有折叠就用它；旧中台没有 `items` 时退回用户句和终态正文。 */
fun chatDisplayItems(page: ChatPageDto, pending: String): List<ChatItemDto> {
    val items = page.items
    if (items != null && (items.isNotEmpty() || page.turns.isEmpty())) return chatItemsWithPending(items, pending)
    return chatTurnsWithPending(page.turns, pending).map { ChatItemDto.Line(it.role, it.text) }
}

/** 详情只看最近一轮。上一轮的思考留在对话记录。 */
fun detailCurrentRound(items: List<ChatItemDto>): List<ChatItemDto> {
    val start = items.indexOfLast { it is ChatItemDto.Line && it.role == "user" }
    if (start <= 0) return items
    return items.subList(start, items.size)
}

fun detailProcessFolds(page: ChatPageDto, pending: String): List<ChatItemDto.Process> =
    detailCurrentRound(chatDisplayItems(page, pending))
        .filterIsInstance<ChatItemDto.Process>()
        .filter { it.steps.isNotEmpty() }

fun chatTurnsWithPending(turns: List<ChatTurnDto>, pending: String): List<ChatTurnDto> {
    val text = pending.trim()
    if (text.isEmpty()) return turns
    val lastUser = turns.lastOrNull { it.role == "user" }?.text
    if (sameOperatorSentence(lastUser, text)) return turns
    return turns + ChatTurnDto("user", text)
}

/** 由忙入闲，或正文从无到有，详情再 GET /:id。SSE 不带正文。 */
fun detailShouldReload(local: RunDto?, streamed: RunDto): Boolean {
    if (local == null || local.runId != streamed.runId) return false
    if (local.isLive && !streamed.isLive) return true
    return streamed.hasFinalText && !local.hasFinalText
}

/** 长连接上的工作区帧不带模型目录。空目录留着上一份，避免芯片退回原始 id。 */
fun mergeWorkspaceModels(prior: List<WorkspaceDto>, incoming: List<WorkspaceDto>): List<WorkspaceDto> {
    if (prior.isEmpty()) return incoming
    val old = prior.associateBy { it.workspaceId }
    return incoming.map { next ->
        if (next.models.isNotEmpty()) next
        else {
            val kept = old[next.workspaceId]?.models
            if (kept.isNullOrEmpty()) next else next.copy(models = kept)
        }
    }
}

fun unreadBasis(run: RunDto): Long = run.readBasis ?: run.activityTs

data class ReadOp(val op: String, val runId: String, val at: Double?, val baseSeq: Long)

fun localStampsToUpload(local: Map<String, Double>, server: Map<String, Double>, baseSeq: Long): List<ReadOp> {
    return local.mapNotNull { (id, at) ->
        val seen = server[id]
        if (seen == null || at > seen) ReadOp("stamp", id, at, baseSeq) else null
    }
}

fun applyPendingReads(server: Map<String, Double>, pending: List<ReadOp>): Map<String, Double> {
    val next = server.toMutableMap()
    val last = linkedMapOf<String, ReadOp>()
    for (op in pending) last[op.runId] = op
    for (op in last.values) {
        if (op.op == "clear") next.remove(op.runId)
        else if (op.at != null) next[op.runId] = maxOf(next[op.runId] ?: 0.0, op.at)
    }
    return next
}

fun stampReadAt(nowMs: Double, activityTs: Long?): Double {
    return maxOf(nowMs, (activityTs ?: 0L).toDouble())
}

fun shouldStampReadAt(seen: Double?, activityTs: Long?): Boolean {
    if (seen == null) return true
    return (activityTs ?: 0L).toDouble() > seen
}

/**
 * 已完成列：未读在前。未读之间按还没看过的活动时间从新到旧（readBasis，否则 updatedAt）。
 * 已读保持传入顺序。
 */
fun sortCompletedCards(runs: List<RunDto>, isUnread: (RunDto) -> Boolean): List<RunDto> {
    val unread = ArrayList<RunDto>()
    val read = ArrayList<RunDto>()
    for (run in runs) {
        if (run.status == "completed" && isUnread(run)) unread.add(run) else read.add(run)
    }
    unread.sortWith(compareByDescending<RunDto> { unreadBasis(it) }.thenBy { it.runId })
    return unread + read
}

fun isUnread(run: RunDto, readAt: Map<String, Double>): Boolean {
    val seen = readAt[run.runId]
    val basis = unreadBasis(run).toDouble()
    if (run.pendingAsk != null) {
        if (seen == null) return true
        if (basis > seen) return true
    }
    if (run.status in setOf("completed", "error", "unknown", "aborted")) {
        return seen == null || basis > seen
    }
    return false
}

fun canMarkUnread(run: RunDto, readAt: Map<String, Double>): Boolean {
    if (isUnread(run, readAt)) return false
    if (run.pendingAsk != null) return true
    return run.status in setOf("completed", "error", "unknown", "aborted")
}

fun readAtAfterMarkUnread(readAt: Map<String, Double>, runId: String): Map<String, Double> {
    return readAt - runId
}

fun shouldStampOpened(unreadHold: Set<String>, runId: String): Boolean {
    return runId !in unreadHold
}

sealed class MarkReadScope {
    data class Machine(val machineId: String) : MarkReadScope()
    data class Workspace(val machineId: String, val workspaceRoot: String) : MarkReadScope()
    data class Column(val machineId: String, val workspaceRoot: String, val column: BoardColumn) : MarkReadScope()
}

data class MarkAllReadResult(
    val readAt: Map<String, Double>,
    val stampedIds: Set<String>,
)

fun runMatchesMarkReadScope(run: RunDto, scope: MarkReadScope): Boolean = when (scope) {
    is MarkReadScope.Machine -> run.machineId == scope.machineId
    is MarkReadScope.Workspace -> run.machineId == scope.machineId && run.workspaceRoot == scope.workspaceRoot
    is MarkReadScope.Column ->
        run.machineId == scope.machineId &&
            run.workspaceRoot == scope.workspaceRoot &&
            run.column == scope.column
}

fun unreadMatchingCount(runs: List<RunDto>, readAt: Map<String, Double>, scope: MarkReadScope): Int {
    return runs.count { runMatchesMarkReadScope(it, scope) && isUnread(it, readAt) }
}

fun applyMarkAllRead(
    readAt: Map<String, Double>,
    runs: List<RunDto>,
    nowMs: Double,
    scope: MarkReadScope,
): MarkAllReadResult {
    val next = readAt.toMutableMap()
    val stamped = mutableSetOf<String>()
    for (run in runs) {
        if (!runMatchesMarkReadScope(run, scope) || !isUnread(run, readAt)) continue
        if (!shouldStampReadAt(next[run.runId], unreadBasis(run))) continue
        next[run.runId] = stampReadAt(nowMs, unreadBasis(run))
        stamped.add(run.runId)
    }
    return MarkAllReadResult(if (stamped.isEmpty()) readAt else next, stamped)
}

/** 仓页必须跟 SSE 列表走；导航快照的 cdpReady 会过期。 */
fun liveWorkspace(id: String, slots: List<WorkspaceDto>, fallback: WorkspaceDto? = null): WorkspaceDto? {
    return slots.firstOrNull { it.workspaceId == id } ?: fallback
}
