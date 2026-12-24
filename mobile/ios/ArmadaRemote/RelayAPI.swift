import Foundation

struct CursorModelParamOption: Decodable, Hashable {
    var value: String
    var label: String
}

struct CursorModelParam: Decodable, Hashable, Identifiable {
    var id: String
    var label: String
    var kind: String
    var options: [CursorModelParamOption]
    var defaultValue: String
}

struct CursorModelParamValue: Decodable, Hashable {
    var id: String
    var value: String
}

struct CursorModelVariant: Decodable, Hashable {
    var parameterValues: [CursorModelParamValue]
    var label: String
    var isMaxMode: Bool
    var isDefaultNonMax: Bool
    var isDefaultMax: Bool

    init(parameterValues: [CursorModelParamValue], label: String, isMaxMode: Bool = false, isDefaultNonMax: Bool = false, isDefaultMax: Bool = false) {
        self.parameterValues = parameterValues
        self.label = label
        self.isMaxMode = isMaxMode
        self.isDefaultNonMax = isDefaultNonMax
        self.isDefaultMax = isDefaultMax
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        parameterValues = try c.decodeIfPresent([CursorModelParamValue].self, forKey: .parameterValues) ?? []
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        isMaxMode = try c.decodeIfPresent(Bool.self, forKey: .isMaxMode) ?? false
        isDefaultNonMax = try c.decodeIfPresent(Bool.self, forKey: .isDefaultNonMax) ?? false
        isDefaultMax = try c.decodeIfPresent(Bool.self, forKey: .isDefaultMax) ?? false
    }

    private enum CodingKeys: String, CodingKey { case parameterValues, label, isMaxMode, isDefaultNonMax, isDefaultMax }
}

struct CursorModelDTO: Decodable, Hashable, Identifiable {
    var id: String
    var label: String
    var params: [CursorModelParam]
    var variants: [CursorModelVariant]

    init(id: String, label: String, params: [CursorModelParam] = [], variants: [CursorModelVariant] = []) {
        self.id = id
        self.label = label
        self.params = params
        self.variants = variants
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? id
        params = try c.decodeIfPresent([CursorModelParam].self, forKey: .params) ?? []
        variants = try c.decodeIfPresent([CursorModelVariant].self, forKey: .variants) ?? []
    }

    private enum CodingKeys: String, CodingKey { case id, label, params, variants }
}

struct WorkspaceDTO: Decodable, Identifiable, Hashable {
    var workspaceId: String
    var machineId: String
    var workspaceRoot: String
    var label: String
    var machineName: String
    var os: String
    var online: Bool
    var cdpReady: Bool
    var commandSubmit: Bool
    var commandFollowup: Bool
    var models: [CursorModelDTO]
    var currentModel: String?
    var currentModelParams: [CursorModelParamValue]
    var id: String { workspaceId }
    /// 新派发、重试。调试口通，或者这个工作区声明了不靠调试口提交。
    var canDispatch: Bool { online && (cdpReady || commandSubmit) }
    /// 续聊。窗口声明了 commandFollowup，或者调试口已经开着。
    var canFollowupInject: Bool { online && (cdpReady || commandFollowup) }
    var currentValueMap: [String: String] {
        var out: [String: String] = [:]
        for item in currentModelParams { out[item.id] = item.value }
        return out
    }

    init(workspaceId: String, machineId: String, workspaceRoot: String, label: String, machineName: String = "", os: String = "", online: Bool = true, cdpReady: Bool = false, commandSubmit: Bool = false, commandFollowup: Bool = false, models: [CursorModelDTO] = [], currentModel: String? = nil, currentModelParams: [CursorModelParamValue] = []) {
        self.workspaceId = workspaceId
        self.machineId = machineId
        self.workspaceRoot = workspaceRoot
        self.label = label
        self.machineName = machineName
        self.os = os
        self.online = online
        self.cdpReady = cdpReady
        self.commandSubmit = commandSubmit
        self.commandFollowup = commandFollowup
        self.models = models
        self.currentModel = currentModel
        self.currentModelParams = currentModelParams
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        workspaceId = try c.decode(String.self, forKey: .workspaceId)
        machineId = try c.decode(String.self, forKey: .machineId)
        workspaceRoot = try c.decode(String.self, forKey: .workspaceRoot)
        label = try c.decode(String.self, forKey: .label)
        machineName = try c.decodeIfPresent(String.self, forKey: .machineName) ?? ""
        os = try c.decodeIfPresent(String.self, forKey: .os) ?? ""
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
        cdpReady = try c.decodeIfPresent(Bool.self, forKey: .cdpReady) ?? false
        commandSubmit = try c.decodeIfPresent(Bool.self, forKey: .commandSubmit) ?? false
        commandFollowup = try c.decodeIfPresent(Bool.self, forKey: .commandFollowup) ?? false
        models = try c.decodeIfPresent([CursorModelDTO].self, forKey: .models) ?? []
        let reported = try c.decodeIfPresent(String.self, forKey: .currentModel)?.trimmingCharacters(in: .whitespacesAndNewlines)
        currentModel = (reported?.isEmpty == false) ? reported : nil
        currentModelParams = try c.decodeIfPresent([CursorModelParamValue].self, forKey: .currentModelParams) ?? []
    }

    enum CodingKeys: String, CodingKey {
        case workspaceId, machineId, workspaceRoot, label, machineName, os, online, cdpReady, commandSubmit, commandFollowup, models, currentModel, currentModelParams
    }
}

struct WorkspacesResponse: Decodable {
    var hubOffline: Bool
    var workspaces: [WorkspaceDTO]
    var cursorReload: CursorReloadDTO?
    var maxAttachments: Int?
}

struct CursorReloadPending: Decodable, Equatable {
    var action: String
    var vsix: String
    var machineId: String?
}

struct CursorReloadDTO: Decodable, Equatable {
    var needed: Bool
    var pending: CursorReloadPending?
    var neededMachineIds: [String]?
    var notice: String?
}

struct PendingAskOption: Decodable, Identifiable, Hashable {
    var id: String
    var label: String
    var text: String
    var freeform: Bool?
}

struct PendingAskQuestion: Decodable, Identifiable, Hashable {
    var id: String
    var prompt: String
    var allow_multiple: Bool?
    var options: [PendingAskOption]
}

struct PendingAskDTO: Decodable, Hashable {
    var request_id: String
    var questions: [PendingAskQuestion]
    var kind: String?
}

struct OutboundDTO: Decodable, Hashable, Identifiable {
    var id: String
    var prompt: String
    var expectedMode: String
    var state: String
    var createdAt: Int
    var attachmentIds: [String]?

    var queueLabel: String {
        let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = attachmentIds?.count ?? 0
        let img = n == 0 ? "" : (n == 1 ? "[图片]" : "[\(n) 张图片]")
        if img.isEmpty { return text }
        if text.isEmpty { return img }
        return "\(img) \(text)"
    }
}

struct RunAttachment: Decodable, Hashable {
    var id: String
    var mime: String?
    var name: String?
    var size: Int?
}

struct BlobDTO: Decodable {
    var id: String
    var sha256: String?
    var mime: String?
    var name: String?
    var size: Int?
}

struct WorkspaceFileDTO: Decodable {
    var path: String
    var name: String
    var mime: String
    var text: String
}

struct ChatTurnDTO: Decodable {
    var role: String
    var text: String
}

struct ChatStepDTO: Decodable {
    var kind: String
    var text: String?
    var summary: String?
    var count: Int?
    var name: String?
    var title: String?
    var status: String?
}

struct ChatItemDTO: Decodable {
    var kind: String
    var text: String?
    var label: String?
    var steps: [ChatStepDTO]?
}

struct ChatPageDTO: Decodable {
    var turns: [ChatTurnDTO]
    var items: [ChatItemDTO]?
}

func flatPrompt(_ text: String) -> String {
    text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
}

/// 和中台 `normalizePrompt` 一样：空白收成一个空格后才是同一句。
func sameOperatorSentence(_ a: String?, _ b: String?) -> Bool {
    let left = flatPrompt(a ?? "")
    let right = flatPrompt(b ?? "")
    return !left.isEmpty && left == right
}

struct RunDTO: Decodable, Identifiable, Hashable {
    var runId: String
    var machineId: String
    var workspaceRoot: String
    var prompt: String
    var status: String
    var finalText: String?
    var error: String?
    var pendingAsk: PendingAskDTO?
    var outbound: [OutboundDTO]?
    var queueMessageDefaultBehavior: String?
    var canRetry: Bool?
    var archived: Bool?
    var updatedAt: Int?
    /// 最近一条事件的时间（展示耗时用；不再据此改「已无活动」文案）。
    var activityAt: Int?
    /// 本轮开始。时长从这里算，不从中转的 updatedAt 算。
    var startedAt: Int?
    /// 本轮结束。没有时用当前时间，有了就停住。
    var endedAt: Int?
    /// 本轮最近一句思考的结尾。只在进行中有，详情最多三行。
    var progress: String?
    var readBasis: Int?
    var title: String?
    var alertPrompt: String?
    var conversationId: String?
    var chatgptThreadId: String?
    var attachments: [RunAttachment]?
    /// 长连接不带正文。为 true 时详情再拉一次全文。缺省时用 finalText 是否非空来判断。
    var hasFinalText: Bool?
    var id: String { runId }

    var reportsBody: Bool {
        if let hasFinalText { return hasFinalText }
        return !(finalText ?? "").isEmpty
    }

    var isLive: Bool {
        ["created", "queued", "dispatched", "binding", "running"].contains(status)
    }

    var isArchived: Bool { archived ?? false }

    var showsArchive: Bool {
        !isLive && !isArchived
    }

    var queuedOutbound: [OutboundDTO] {
        (outbound ?? []).filter { $0.state == "queued" || ($0.state == "injecting" && $0.expectedMode == "queue") }
    }

    var heldOutbound: [OutboundDTO] {
        (outbound ?? []).filter { $0.state == "held" }
    }

    var canFollowup: Bool {
        pendingAsk == nil && (!(conversationId ?? "").isEmpty || !(chatgptThreadId ?? "").isEmpty)
    }

    var displayTitle: String {
        let named = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !named.isEmpty { return named }
        if !prompt.isEmpty { return prompt }
        let n = attachments?.count ?? 0
        return n > 0 ? "[\(n) 张图片]" : prompt
    }

    /// 卡片主文案。有续聊就用最近一句，否则才用标题或第一句。和桌面一致。
    var cardHeadline: String {
        if !latestOperatorText.isEmpty { return latestOperatorText }
        return displayTitle
    }

    /// 主文案已经是最近一句。和它不同的第一次派发放在最初。
    var promptLines: (latest: String, original: String) {
        let headline = flatPrompt(cardHeadline)
        let originalRaw = flatPrompt(prompt)
        let original = !originalRaw.isEmpty && originalRaw != headline ? originalRaw : ""
        return ("", original)
    }

    /// 详情只用这句，不带上第一次派发。队列里的续聊优先。
    var latestPromptBody: String {
        let pending = (outbound ?? []).reversed().first { row in
            ["injecting", "queued", "steered", "held"].contains(row.state) && !flatPrompt(row.prompt).isEmpty
        }
        if let pending, !flatPrompt(pending.prompt).isEmpty { return pending.prompt }
        let alert = (alertPrompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !alert.isEmpty { return alertPrompt ?? alert }
        return prompt
    }

    private var latestOperatorText: String {
        let pending = (outbound ?? []).reversed().first { row in
            ["injecting", "queued", "steered", "held"].contains(row.state) && !flatPrompt(row.prompt).isEmpty
        }
        let pendingText = pending.map { flatPrompt($0.prompt) } ?? ""
        if !pendingText.isEmpty { return pendingText }
        return flatPrompt(alertPrompt ?? "")
    }

    func matchesPromptQuery(_ query: String) -> Bool {
        let q = flatPrompt(query).lowercased()
        if q.isEmpty { return true }
        var hay = [displayTitle, prompt, alertPrompt ?? ""]
        hay.append(contentsOf: (outbound ?? []).map(\.prompt))
        return hay.contains { flatPrompt($0).lowercased().contains(q) }
    }

    var showsRetry: Bool {
        canRetry ?? ["error", "unknown", "aborted"].contains(status)
    }

    var displayError: String? {
        guard let error, !error.isEmpty, error != status, error != "completed" else { return nil }
        return error
    }

    var activityTs: Int { updatedAt ?? 0 }

    var unreadBasis: Int { readBasis ?? activityTs }

    var column: BoardColumn {
        BoardColumn.column(for: status)
    }

    func workspace(from slots: [WorkspaceDTO]) -> WorkspaceDTO {
        slots.first { $0.machineId == machineId && $0.workspaceRoot == workspaceRoot }
            ?? WorkspaceDTO(
                workspaceId: "\(machineId)|\(workspaceRoot)",
                machineId: machineId,
                workspaceRoot: workspaceRoot,
                label: workspaceRoot.split { $0 == "/" || $0 == "\\" }.map(String.init).last ?? workspaceRoot
            )
    }
}

/// Plan 只认 hub `kind == "plan"`，不用 option id==build 猜形状。
func isPlanAsk(_ ask: PendingAskDTO) -> Bool {
    ask.kind == "plan"
}

func optionIdsCollide(_ options: [PendingAskOption]) -> Bool {
    var seen = Set<String>()
    for o in options {
        let id = o.id.trimmingCharacters(in: .whitespacesAndNewlines)
        if id.isEmpty { continue }
        if seen.contains(id) { return true }
        seen.insert(id)
    }
    return false
}

/// 与 hub 对齐：每题单选且题内选项 id 不重复。多题可以继续。
func continueAllowed(_ ask: PendingAskDTO) -> Bool {
    !ask.questions.isEmpty && ask.questions.allSatisfy { q in
        q.allow_multiple != true && !optionIdsCollide(q.options)
    }
}

/// 仓页必须跟 SSE 列表走；导航快照的 `cdpReady` 会过期。与 Android `liveWorkspace` 对齐。
func liveWorkspace(id: String, slots: [WorkspaceDTO], fallback: WorkspaceDTO) -> WorkspaceDTO {
    slots.first { $0.workspaceId == id } ?? fallback
}

func stampReadAt(nowMs: Double, activityTs: Int?) -> Double {
    max(nowMs, Double(activityTs ?? 0))
}

func runAllowsMarkUnread(_ run: RunDTO, readAt: [String: Double], isUnread: (RunDTO) -> Bool) -> Bool {
    if isUnread(run) { return false }
    if run.pendingAsk != nil { return true }
    return ["completed", "error", "unknown", "aborted"].contains(run.status)
}

func shouldStampOpened(unreadHold: Set<String>, runId: String) -> Bool {
    !unreadHold.contains(runId)
}

func shouldStampReadAt(seen: Double?, activityTs: Int?) -> Bool {
    guard let seen else { return true }
    return Double(activityTs ?? 0) > seen
}

enum MarkReadScope: Equatable {
    case machine(String)
    case workspace(machineId: String, workspaceRoot: String)
    case column(machineId: String, workspaceRoot: String, column: BoardColumn)
}

struct MarkAllReadResult {
    let readAt: [String: Double]
    let stampedIds: Set<String>
}

func runMatchesMarkReadScope(_ run: RunDTO, _ scope: MarkReadScope) -> Bool {
    switch scope {
    case .machine(let machineId):
        return run.machineId == machineId
    case .workspace(let machineId, let workspaceRoot):
        return run.machineId == machineId && run.workspaceRoot == workspaceRoot
    case .column(let machineId, let workspaceRoot, let column):
        return run.machineId == machineId && run.workspaceRoot == workspaceRoot && run.column == column
    }
}

/// 已完成列：未读在前。未读之间按还没看过的活动时间从新到旧（readBasis，否则 updatedAt）。已读保持传入顺序。
func sortCompletedCards(_ runs: [RunDTO], readAt: [String: Double]) -> [RunDTO] {
    var unread: [RunDTO] = []
    var seen: [RunDTO] = []
    for run in runs {
        if run.status == "completed" && runIsUnread(run, readAt: readAt) {
            unread.append(run)
        } else {
            seen.append(run)
        }
    }
    unread.sort { a, b in
        if a.unreadBasis != b.unreadBasis { return a.unreadBasis > b.unreadBasis }
        return a.runId < b.runId
    }
    return unread + seen
}

func runIsUnread(_ run: RunDTO, readAt: [String: Double]) -> Bool {
    let seen = readAt[run.runId]
    let basis = Double(run.unreadBasis)
    if run.pendingAsk != nil {
        if seen == nil { return true }
        if basis > seen! { return true }
    }
    if ["completed", "error", "unknown", "aborted"].contains(run.status) {
        return seen == nil || basis > seen!
    }
    return false
}

func unreadMatchingCount(runs: [RunDTO], readAt: [String: Double], scope: MarkReadScope) -> Int {
    runs.filter { runMatchesMarkReadScope($0, scope) && runIsUnread($0, readAt: readAt) }.count
}

func applyMarkAllRead(readAt: [String: Double], runs: [RunDTO], nowMs: Double, scope: MarkReadScope) -> MarkAllReadResult {
    var next = readAt
    var stamped = Set<String>()
    for run in runs {
        guard runMatchesMarkReadScope(run, scope), runIsUnread(run, readAt: readAt) else { continue }
        guard shouldStampReadAt(seen: next[run.runId], activityTs: run.unreadBasis) else { continue }
        next[run.runId] = stampReadAt(nowMs: nowMs, activityTs: run.unreadBasis)
        stamped.insert(run.runId)
    }
    return MarkAllReadResult(readAt: stamped.isEmpty ? readAt : next, stampedIds: stamped)
}

/// SSE / 列表会省略 `finalText`；本地已有正文时不得冲掉。与 Android `coalesceFinalText` 对齐。
func coalesceFinalText(_ incoming: RunDTO, prior: RunDTO?) -> RunDTO {
    if let text = incoming.finalText, !text.isEmpty { return incoming }
    guard let prev = prior?.finalText, !prev.isEmpty else { return incoming }
    // 终态且明确无正文（status-first 清空 / GET 空）：不得把上一折粘回来。
    if !incoming.isLive, incoming.hasFinalText == false { return incoming }
    // 长连接 strip 正文但 hasFinalText=true，或仍在跑：保留本地已有正文。
    var next = incoming
    next.finalText = prev
    return next
}

/// 忙→闲后短窗补拉详情正文。SSE 不带正文，且续聊时 hasFinalText 可能一直为 true。
let detailBodyCatchupDelaysMs: [UInt64] = [0, 200, 500, 1_000, 2_000]

func detailBodyCatchupShouldContinue(attempt: Int, previousText: String?, latestText: String?) -> Bool {
    if attempt + 1 >= detailBodyCatchupDelaysMs.count { return false }
    let prev = (previousText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let latest = (latestText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if latest.isEmpty { return true }
    return prev != latest
}

/// 中转每次 upsert 都刷新 `updatedAt`；内容没变时不得触发 `@Published`。与 Android `runContentEquals` 对齐。
func runContentEquals(_ a: RunDTO, _ b: RunDTO) -> Bool {
    var x = a
    var y = b
    x.updatedAt = nil
    y.updatedAt = nil
    if x.attachments == nil { x.attachments = [] }
    if y.attachments == nil { y.attachments = [] }
    return x == y
}

func optionalChanged(_ current: String?, _ incoming: String?) -> Bool {
    current != incoming
}

func shouldUpdateBadge(current: Int, next: Int) -> Bool {
    current != next
}

/// 运行中的正文仍是上一轮。这一轮的答复要等结束后再显示。与 Android `detailVisibleReply` 对齐。
func detailVisibleReply(isLive: Bool, finalText: String?) -> String? {
    isLive ? nil : finalText
}

/// 对话记录还没落库时，先把刚发出的那句补到末尾。空白收折后与最后一句相同就不再补。
func chatItemsWithPending(_ items: [ChatItemDTO], pending: String) -> [ChatItemDTO] {
    let text = pending.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return items }
    let lastUser = items.last { $0.kind == "user" }?.text
    if sameOperatorSentence(lastUser, text) { return items }
    return items + [ChatItemDTO(kind: "user", text: text, label: nil, steps: nil)]
}

/// 对话记录的展示列。有折叠就用它；旧中台没有 `items` 时退回用户句和终态正文。
func chatDisplayItems(_ page: ChatPageDTO, pending: String) -> [ChatItemDTO] {
    if let items = page.items, !items.isEmpty || page.turns.isEmpty {
        return chatItemsWithPending(items, pending: pending)
    }
    return chatTurnsWithPending(page.turns, pending: pending).map {
        ChatItemDTO(kind: $0.role, text: $0.text, label: nil, steps: nil)
    }
}

/// 详情只看最近一轮。上一轮的思考留在对话记录。
func detailCurrentRound(_ items: [ChatItemDTO]) -> [ChatItemDTO] {
    guard let start = items.lastIndex(where: { $0.kind == "user" }), start > 0 else { return items }
    return Array(items[start...])
}

/// 详情页只展开思考折叠，不把整段对话搬进来。
func detailProcessFolds(_ page: ChatPageDTO, pending: String) -> [ChatItemDTO] {
    detailCurrentRound(chatDisplayItems(page, pending: pending)).filter { item in
        item.kind == "process" && !(item.steps ?? []).isEmpty
    }
}

func chatTurnsWithPending(_ turns: [ChatTurnDTO], pending: String) -> [ChatTurnDTO] {
    let text = pending.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return turns }
    let lastUser = turns.last { $0.role == "user" }?.text
    if sameOperatorSentence(lastUser, text) { return turns }
    return turns + [ChatTurnDTO(role: "user", text: text)]
}

/// 由忙入闲，或正文从无到有，详情再 GET /:id。与 Android `detailShouldReload` 对齐。
func detailShouldReload(local: RunDTO?, streamed: RunDTO) -> Bool {
    guard let local, local.runId == streamed.runId else { return false }
    if local.isLive && !streamed.isLive { return true }
    return streamed.reportsBody && !local.reportsBody
}

/// 长连接上的工作区帧不带模型目录。空目录留着上一份。
func mergeWorkspaceModels(prior: [WorkspaceDTO], incoming: [WorkspaceDTO]) -> [WorkspaceDTO] {
    // 重复 id 留最后一份。uniqueKeysWithValues 会直接崩掉整条长连接。
    var old: [String: WorkspaceDTO] = [:]
    for item in prior { old[item.workspaceId] = item }
    return incoming.map { next in
        if !next.models.isEmpty { return next }
        guard let kept = old[next.workspaceId]?.models, !kept.isEmpty else { return next }
        var copy = next
        copy.models = kept
        return copy
    }
}

enum BoardColumn: String, CaseIterable, Identifiable {
    case waiting, running, completed, cancelled, error
    var id: String { rawValue }
    var title: String {
        switch self {
        case .waiting: return "待回车"
        case .running: return "运行中"
        case .completed: return "已完成"
        case .cancelled: return "已取消"
        case .error: return "异常"
        }
    }
    static func column(for status: String) -> BoardColumn {
        switch status {
        case "created", "queued", "dispatched", "binding": return .waiting
        case "running": return .running
        case "completed": return .completed
        case "cancelled", "aborted": return .cancelled
        default: return .error
        }
    }
}

struct DispatchResponse: Decodable {
    var run: RunDTO
}

struct FollowupResponse: Decodable {
    var run: RunDTO
    var outcome: String?
}

struct ReadOp {
    var op: String
    var runId: String
    var at: Double?
    var baseSeq: Double
}

func localStampsToUpload(local: [String: Double], server: [String: Double], baseSeq: Double) -> [ReadOp] {
    local.compactMap { id, at in
        let seen = server[id]
        if seen == nil || at > seen! { return ReadOp(op: "stamp", runId: id, at: at, baseSeq: baseSeq) }
        return nil
    }
}

func applyPendingReads(server: [String: Double], pending: [ReadOp]) -> [String: Double] {
    var next = server
    var last: [String: ReadOp] = [:]
    var order: [String] = []
    for op in pending {
        if last[op.runId] == nil { order.append(op.runId) }
        last[op.runId] = op
    }
    for id in order {
        guard let op = last[id] else { continue }
        if op.op == "clear" { next.removeValue(forKey: id) }
        else if let at = op.at { next[id] = max(next[id] ?? 0, at) }
    }
    return next
}

struct ReadRunsResponse: Decodable {
    var seq: Double
    var readRuns: [String: Double]
}

struct StreamFrame: Decodable {
    var type: String
    var hubOffline: Bool?
    var workspaces: [WorkspaceDTO]?
    var run: RunDTO?
    var cursorReload: CursorReloadDTO?
    var maxAttachments: Int?
    var seq: Double?
}

struct EmptyJSON: Decodable {}

struct PromptSnippet: Codable, Equatable, Identifiable {
    var id: String
    var title: String
    var body: String
}

private struct PromptSnippetsResponse: Codable {
    var snippets: [PromptSnippet]
}

struct ErrorBody: Decodable {
    var error: String?
}

enum RelayAPIError: LocalizedError {
    case http(Int, String)
    case pairInvite
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .http(_, let msg): return Self.operatorMessage(msg)
        case .pairInvite: return "这是中台链接，请粘贴 App 邀请（armada-relay://op）"
        case .transport(let msg): return msg
        }
    }

    static let transportNotice = "连不上中转。页面上的内容可能不是最新的，下拉可以再试。"

    /// 已知错误码用操作员文案。连接失败不把主机、IP 和端口露出来。
    static func presentFailure(_ raw: String?) -> String? {
        let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if text.isEmpty { return nil }
        let known = operatorMessage(text)
        if known != text { return known }
        if isRawTransport(text) { return transportNotice }
        return text
    }

    static func presentFailure(_ error: URLError) -> String? {
        if error.code == .cancelled { return nil }
        switch error.code {
        case .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
             .timedOut, .networkConnectionLost, .secureConnectionFailed, .cannotLoadFromNetwork,
             .internationalRoamingOff, .dataNotAllowed:
            return transportNotice
        default:
            return presentFailure(error.localizedDescription)
        }
    }

    static func isRawTransport(_ text: String) -> Bool {
        let t = text.lowercased()
        return t.hasPrefix("failed to connect")
            || t.hasPrefix("unable to resolve host")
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
            || t.hasPrefix("the internet connection appears to be offline")
            || t.hasPrefix("could not connect to the server")
            || t.hasPrefix("a server with the specified hostname could not be found")
            || t.hasPrefix("the request timed out")
            || t.hasPrefix("the network connection was lost")
    }

    static func operatorMessage(_ code: String) -> String {
        switch code {
        case "CONVERSATION_BUSY": return "该对话仍在排队或绑定，结束后才能续聊"
        case "NO_CONVERSATION": return "还没有绑上 Cursor 对话，不能续聊"
        case "CHATGPT_TEXT_ONLY": return "ChatGPT 这一版只派发文字"
        case "INJECT_SLOT_BUSY": return "这台机器正在注入另一条任务，稍后再试"
        case "CDP_NOT_READY": return "Cursor 在线，但这个窗口不能提交。请安装最新 Armada 扩展，并在窗口空闲后 Reload。日常派发不需要调试口。Created Plan 的 Build 仍要本机已经开着的调试口；不要给 Cursor 加调试口参数。"
        case "WORKSPACE_NOT_OPEN": return "工作区没有打开"
        case "CLOSED": return "这条对话已关闭"
        case "PROMPT_COLLISION": return "同一工作区已有相同内容的任务"
        case "HUB_OFFLINE": return "中台离线"
        case "HUB_TIMEOUT": return "中台处理超时，请再发一次"
        case "RATE_LIMIT": return "点得太快，请稍后再发"
        case "EMPTY_PROMPT": return "写点字或加一张图"
        case "NET_INTERCEPT": return "当前网络拦截了中转。请关掉 Wi‑Fi 改用蜂窝，或换一个网络后再打开。"
        case "NET_REPLACED": return "网络把响应换掉了，请重试"
        case "OUTBOUND_LIMIT": return "待消化续发已达上限，等 Cursor 消化后再发"
        case "OUTBOUND_TEXT_ONLY": return "运行中只能发文字"
        case "INVALID_STATE": return "当前状态不能重试"
        case "NOT_FOUND": return "任务不存在"
        case "INVALID": return "推送登记失败"
        case "ATTACHMENT_TOO_LARGE": return "单张不能超过 8 MB"
        case "ATTACHMENT_INVALID_MIME": return "只支持 PNG / JPEG"
        case "ATTACHMENT_COUNT": return "附件超过当前上限"
        case "ATTACHMENT_NOT_FOUND": return "图片还没传到中台，请重试"
        case "IMAGE_PASTE_DISABLED": return "被控机关了贴图"
        case "IMAGE_PASTE_FAILED": return "图片没贴进 Cursor，请重试"
        case "FOLLOWUP_NOT_STARTED": return "续聊没有发出去。Cursor 没有开始这一轮，上一轮答复还在。"
        case "FOLLOWUP_COMPOSER_UNCONFIRMED": return "续聊没有发出去。没有确认已经打开绑定会话，所以没有发出按键。"
        case "NO_ACTIVITY": return "已经开始，但有几分钟没有新的思考、工具或回复。"
        case "COMPOSER_ERROR": return "Cursor 提交时中断了这一轮，没有生成回复。"
        case "NO_ROUTE": return "当前中转还不支持发图"
        case "SNIPPET_INVALID": return "标题和提示词都不能为空，且不要超长"
        case "SNIPPET_LIMIT": return "最多 30 条快捷提示词"
        case "READ_FAIL": return "读取快捷提示词失败"
        case "WRITE_FAIL": return "保存失败，请重试"
        case "MACHINE_OFFLINE": return "机器离线"
        case "RUN_LIMIT": return "这台机器任务数已满"
        case "WINDOW_BUSY": return "该窗口正忙"
        case "ASK_INVALID_OPTION": return "选项无效，请改选或 Skip"
        case "ASK_TEXT_EMPTY": return "先写回复，或不选选项去点上面的答案"
        case "ASK_TEXT_TOO_LONG": return "回复太长，请缩短后再发"
        case "ASK_IN_FLIGHT": return "正在提交，请稍候"
        case "NO_PENDING_ASK": return "当前没有待回答的问题"
        case "ASK_MISMATCH": return "问题已更新，请刷新后再答"
        case "NO_ASSISTANT_BODY": return "任务已完成，正文尚未生成"
        case "FILE_NOT_FOUND": return "文件不存在"
        case "PATH_OUTSIDE_WORKSPACE": return "只能查看该工作区内的文件"
        case "FILE_TOO_LARGE": return "文件太大，无法预览"
        case "FILE_NOT_TEXT": return "这不是可预览的文本"
        case "FILE_READ_TIMEOUT": return "读取超时，请确认被控机在线且已装最新扩展"
        case "FILE_VIEW_UNSUPPORTED": return "被控扩展太旧，请升级后再查看文件"
        case "Agent turn stopped after repeated resume attempts made no progress":
            return "Cursor 反复续轮没有进展，这一轮已停。切到该对话后，本机 Resume 会自己消失，生成不会继续。请在中台或 App 发一条续聊接着跑。"
        default: return code
        }
    }

    /// Keep in sync with desktop-core/src/relayHttpError.ts
    static func classify(status: Int, data: Data) -> RelayAPIError {
        if let err = try? JSONDecoder().decode(ErrorBody.self, from: data), let code = err.error, !code.isEmpty {
            if status == 403 && code == "OPERATOR_REQUIRED" { return .pairInvite }
            return .http(status, code)
        }
        if status == 403 {
            return .http(status, "NET_INTERCEPT")
        }
        return .http(status, "HTTP \(status)")
    }

    /// Keep in sync with desktop-core blobChunkDecision. 201 is relay; 200 + blob id is a rewritten 201.
    static func blobChunkDecision(status: Int, data: Data) -> BlobChunkDecision {
        if status == 202 { return .pending }
        if status == 404 { return .fail("NO_ROUTE") }
        if status == 200 || status == 201 {
            if completedBlobId(data) != nil { return .accept }
            if status == 200 {
                if case .http(_, let msg) = classify(status: status, data: data) {
                    return msg == "HTTP 200" ? .replaced : .fail(msg)
                }
                return .replaced
            }
            return .accept
        }
        return .passthrough
    }

    private static func completedBlobId(_ data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let blob = obj["blob"] as? [String: Any],
              let id = blob["id"] as? String,
              !id.isEmpty else { return nil }
        return id
    }
}

enum BlobChunkDecision {
    case pending
    case accept
    case replaced
    case fail(String)
    case passthrough
}

actor RelayAPI {
    var base: String
    var token: String

    init(base: String, token: String) {
        self.base = base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.token = token
    }

    func workspaces() async throws -> WorkspacesResponse {
        try await get("/mobile/workspaces")
    }

    func cursorReload() async throws -> CursorReloadDTO {
        try await get("/mobile/cursor-reload")
    }

    func setCursorReload(action: String, machineId: String? = nil) async throws -> CursorReloadDTO {
        var body: [String: String] = ["action": action]
        if let machineId { body["machineId"] = machineId }
        return try await send("/mobile/cursor-reload", method: "POST", body: encode(body), ok: [200])
    }

    func runs(limit: Int = 50, archived: Bool = false) async throws -> [RunDTO] {
        struct Wrap: Decodable { var runs: [RunDTO] }
        let q = archived ? "&view=hidden" : ""
        let w: Wrap = try await get("/mobile/runs?limit=\(limit)\(q)")
        return archived ? w.runs.filter(\.isArchived) : w.runs.filter { !$0.isArchived }
    }

    func run(id: String) async throws -> RunDTO {
        try await get("/mobile/runs/\(id)")
    }

    func workspaceFile(runId: String, path: String) async throws -> WorkspaceFileDTO {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let q = path.addingPercentEncoding(withAllowedCharacters: allowed) ?? path
        return try await get("/mobile/runs/\(runId)/file?path=\(q)")
    }

    func chat(runId: String, turns: String = "1") async throws -> ChatPageDTO {
        let page: ChatPageDTO = try await get("/mobile/runs/\(runId)/chat?turns=\(turns)")
        let turns = page.turns.filter { ($0.role == "user" || $0.role == "assistant") && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return ChatPageDTO(turns: turns, items: page.items)
    }

    func dispatch(workspaceId: String, prompt: String, attachmentIds: [String] = [], model: String? = nil, modelParams: [[String: String]]? = nil) async throws -> RunDTO {
        var extra: [String: Any] = ["workspaceId": workspaceId]
        if !attachmentIds.isEmpty { extra["attachmentIds"] = attachmentIds }
        if let model, !model.isEmpty { extra["model"] = model }
        if let model, !model.isEmpty, let modelParams, !modelParams.isEmpty { extra["modelParams"] = modelParams }
        let wrap: DispatchResponse = try await postPrompt("/mobile/runs", prompt: prompt, extra: extra, ok: [201])
        return wrap.run
    }

    func followup(runId: String, prompt: String, attachmentIds: [String] = [], model: String? = nil, modelParams: [[String: String]]? = nil) async throws -> RunDTO {
        var extra: [String: Any] = [:]
        if !attachmentIds.isEmpty { extra["attachmentIds"] = attachmentIds }
        if let model, !model.isEmpty { extra["model"] = model }
        if let model, !model.isEmpty, let modelParams, !modelParams.isEmpty { extra["modelParams"] = modelParams }
        let wrap: FollowupResponse = try await postPrompt("/mobile/runs/\(runId)/followup", prompt: prompt, extra: extra, ok: [200, 201])
        return wrap.run
    }

    /// Public uuWAF 500s HTML above ~10KiB; JSON chunk bodies stay under that.
    private static let wafJsonChunkBytes = 6 * 1024
    private static let blobChunkBytes = wafJsonChunkBytes

    private func postPrompt<T: Decodable>(_ path: String, prompt: String, extra: [String: Any], ok: [Int]) async throws -> T {
        var obj = extra
        obj["prompt"] = prompt
        let body = try JSONSerialization.data(withJSONObject: obj)
        if body.count <= Self.wafJsonChunkBytes {
            return try await send(path, method: "POST", body: body, ok: ok)
        }
        return try await sendPromptChunks(path, prompt: prompt, extra: extra, ok: ok)
    }

    private func sendPromptChunks<T: Decodable>(_ path: String, prompt: String, extra: [String: Any], ok: [Int]) async throws -> T {
        guard let raw = prompt.data(using: .utf8) else { throw RelayAPIError.transport("bad prompt") }
        let uploadId = UUID().uuidString
        let chunk = Self.wafJsonChunkBytes
        let count = max(1, (raw.count + chunk - 1) / chunk)
        var done: T?
        var i = 0
        while i < count {
            try await withThrowingTaskGroup(of: T?.self) { group in
                let end = min(count, i + 4)
                for index in i..<end {
                    group.addTask {
                        let start = index * chunk
                        let slice = raw.subdata(in: start ..< min(raw.count, start + chunk))
                        return try await self.putPromptChunk(
                            path: path, uploadId: uploadId, extra: extra,
                            totalSize: raw.count, index: index, count: count, slice: slice, ok: ok
                        )
                    }
                }
                for try await item in group {
                    if let item { done = item }
                }
            }
            i += 4
        }
        guard let done else { throw RelayAPIError.http(500, "HUB_ERROR") }
        return done
    }

    private func putPromptChunk<T: Decodable>(
        path: String, uploadId: String, extra: [String: Any],
        totalSize: Int, index: Int, count: Int, slice: Data, ok: [Int]
    ) async throws -> T? {
        var obj = extra
        obj["uploadId"] = uploadId
        obj["totalSize"] = totalSize
        obj["index"] = index
        obj["count"] = count
        obj["data"] = slice.base64EncodedString()
        guard let url = URL(string: base + path) else { throw RelayAPIError.transport("bad url") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: obj)
        let (respData, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 202 { return nil }
        if !ok.contains(code) { throw RelayAPIError.classify(status: code, data: respData) }
        return try JSONDecoder().decode(T.self, from: respData)
    }

    func uploadBlob(data: Data, mime: String, name: String) async throws -> BlobDTO {
        let uploadId = UUID().uuidString
        let chunk = Self.blobChunkBytes
        let count = max(1, (data.count + chunk - 1) / chunk)
        var done: BlobDTO?
        var i = 0
        while i < count {
            try await withThrowingTaskGroup(of: BlobDTO?.self) { group in
                let end = min(count, i + 4)
                for index in i..<end {
                    group.addTask {
                        let start = index * chunk
                        let slice = data.subdata(in: start ..< min(data.count, start + chunk))
                        return try await self.putBlobChunk(
                            uploadId: uploadId, name: name, mime: mime, totalSize: data.count,
                            index: index, count: count, slice: slice
                        )
                    }
                }
                for try await blob in group {
                    if let blob { done = blob }
                }
            }
            i += 4
        }
        guard let blob = done else { throw RelayAPIError.http(500, "HUB_ERROR") }
        return blob
    }

    private func putBlobChunk(
        uploadId: String, name: String, mime: String, totalSize: Int,
        index: Int, count: Int, slice: Data
    ) async throws -> BlobDTO? {
        let obj: [String: Any] = [
            "uploadId": uploadId,
            "name": name,
            "mime": mime,
            "totalSize": totalSize,
            "index": index,
            "count": count,
            "data": slice.base64EncodedString(),
        ]
        guard let url = URL(string: base + "/mobile/blobs") else { throw RelayAPIError.transport("bad url") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: obj)
        let (respData, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        switch RelayAPIError.blobChunkDecision(status: code, data: respData) {
        case .pending:
            return nil
        case .replaced:
            throw RelayAPIError.http(code, "NET_REPLACED")
        case .fail(let reason):
            throw RelayAPIError.http(code, reason)
        case .passthrough:
            throw RelayAPIError.classify(status: code, data: respData)
        case .accept:
            struct Wrap: Decodable { var blob: BlobDTO }
            return try JSONDecoder().decode(Wrap.self, from: respData).blob
        }
    }

    func retry(runId: String) async throws -> RunDTO {
        let wrap: DispatchResponse = try await send("/mobile/runs/\(runId)/retry", method: "POST", body: Data("{}".utf8), ok: [200])
        return wrap.run
    }

    func archive(runId: String) async throws -> RunDTO {
        let wrap: DispatchResponse = try await send("/mobile/runs/\(runId)/archive", method: "POST", body: Data("{}".utf8), ok: [200])
        return wrap.run
    }

    func unarchive(runId: String) async throws -> RunDTO {
        let wrap: DispatchResponse = try await send("/mobile/runs/\(runId)/unarchive", method: "POST", body: Data("{}".utf8), ok: [200])
        return wrap.run
    }

    func answer(runId: String, body: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: body)
        let _: EmptyJSON = try await send("/mobile/runs/\(runId)/answer", method: "POST", body: data, ok: [202, 200], allowEmpty: true)
    }

    func cancel(runId: String) async throws {
        let _: EmptyJSON = try await send("/mobile/runs/\(runId)/cancel", method: "POST", body: Data("{}".utf8), ok: [200], allowEmpty: true)
    }

    /// Rel-M6: Xcode Debug tokens are APNs sandbox. TestFlight and App Store use
    /// production (`aps-environment=production`) even when the receipt file is `sandboxReceipt`.
    static func apnsPushEnvironment() -> String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func registerPushToken(_ token: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "token": token,
            "environment": Self.apnsPushEnvironment(),
        ])
        let _: EmptyJSON = try await send("/mobile/push-token", method: "POST", body: body, ok: [204], allowEmpty: true)
    }

    func deletePushToken(_ token: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["token": token])
        let _: EmptyJSON = try await send("/mobile/push-token", method: "DELETE", body: body, ok: [204], allowEmpty: true)
    }

    func readRuns() async throws -> ReadRunsResponse {
        try await get("/mobile/read-runs")
    }

    func postReadRuns(baseSeq: Double, ops: [ReadOp]) async throws -> ReadRunsResponse {
        let payload: [[String: Any]] = ops.map { op in
            var row: [String: Any] = ["op": op.op, "runId": op.runId]
            if let at = op.at { row["at"] = at }
            return row
        }
        let body = try JSONSerialization.data(withJSONObject: ["baseSeq": baseSeq, "ops": payload])
        return try await send("/mobile/read-runs", method: "POST", body: body, ok: [200])
    }

    func promptSnippets() async throws -> [PromptSnippet] {
        let wrap: PromptSnippetsResponse = try await get("/mobile/prompt-snippets")
        return wrap.snippets
    }

    func putPromptSnippets(_ snippets: [PromptSnippet]) async throws -> [PromptSnippet] {
        let body = try JSONEncoder().encode(PromptSnippetsResponse(snippets: snippets))
        let wrap: PromptSnippetsResponse = try await send("/mobile/prompt-snippets", method: "PUT", body: body, ok: [200])
        return wrap.snippets
    }

    func streamEvents() -> AsyncThrowingStream<StreamFrame, Error> {
        let base = self.base
        let token = self.token
        return AsyncThrowingStream { continuation in
            let work = Task {
                do {
                    guard let url = URL(string: base + "/mobile/stream") else {
                        throw RelayAPIError.transport("bad url")
                    }
                    var req = URLRequest(url: url)
                    req.httpMethod = "GET"
                    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    req.timeoutInterval = 90
                    let (bytes, resp) = try await URLSession.shared.bytes(for: req)
                    let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                    if code != 200 {
                        throw RelayAPIError.http(code, code == 404 ? "NO_STREAM" : "HTTP \(code)")
                    }
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        if line.hasPrefix(":") { continue }
                        guard line.hasPrefix("data:") else { continue }
                        let raw = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                        guard let data = raw.data(using: .utf8) else { continue }
                        continuation.yield(try JSONDecoder().decode(StreamFrame.self, from: data))
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in work.cancel() }
        }
    }

    private func get<T: Decodable>(_ path: String) async throws -> T {
        try await send(path, method: "GET", body: nil, ok: [200])
    }

    private func send<T: Decodable>(_ path: String, method: String, body: Data?, ok: [Int], allowEmpty: Bool = false) async throws -> T {
        guard let url = URL(string: base + path) else { throw RelayAPIError.transport("bad url") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if !ok.contains(code) {
            throw RelayAPIError.classify(status: code, data: data)
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            if allowEmpty { return try JSONDecoder().decode(T.self, from: Data("{}".utf8)) }
            throw error
        }
    }

    private func encode(_ body: [String: String]) throws -> Data {
        try JSONEncoder().encode(body)
    }
}
