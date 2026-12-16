package app.armada.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ModelsTest {
    private fun run(
        status: String,
        archived: Boolean? = false,
        ask: PendingAskDto? = null,
        finalText: String? = null,
        conversationId: String? = null,
        title: String? = null,
    ) = RunDto(
        "r1", "m1", "/proj", "do it", status, finalText,
        pendingAsk = ask, archived = archived, updatedAt = 10,
        title = title, conversationId = conversationId,
    )

    @Test
    fun currentModelTitleUsesTheReportedName() {
        val grok = CursorModelDto(
            "grok-4.7",
            "Grok 4.7",
            listOf(
                CursorModelParam("fast", "Fast", "toggle", listOf(CursorModelParamOption("true", "Fast")), "true"),
                CursorModelParam("reasoning_effort", "Effort", "choice", listOf(CursorModelParamOption("low", "Low"), CursorModelParamOption("high", "High")), "high"),
            ),
        )
        assertEquals("当前模型", currentModelTitle(listOf(grok), null))
        assertEquals("当前模型", currentModelTitle(listOf(grok), "  "))
        assertEquals("Grok 4.7 Low Fast", currentModelTitle(listOf(grok), "grok-4.7", mapOf("reasoning_effort" to "low", "fast" to "true")))
        assertEquals("composer-2.5", currentModelTitle(listOf(grok), "composer-2.5"))
        assertEquals("Grok 4.7 Low Fast", modelChipLabel(listOf(grok), "", emptyMap(), "grok-4.7", mapOf("reasoning_effort" to "low", "fast" to "true")))
        val baked = grok.copy(variants = listOf(CursorModelVariant(
            listOf(CursorModelParamValue("thinking", "false")),
            "Claude Opus 4.5 No Thinking",
            isDefaultNonMax = true,
        )))
        assertEquals("Claude Opus 4.5 No Thinking", composerTriggerLabel(baked, listOf(CursorModelParamValue("thinking", "false"))))
        assertEquals("Claude Opus 4.5 No Thinking", modelChipLabel(listOf(baked), "", emptyMap(), baked.id, mapOf("thinking" to "false")))
    }

    @Test
    fun reloadNoticeHidesJsonNull() {
        assertEquals(null, visibleReloadNotice(null))
        assertEquals(null, visibleReloadNotice(""))
        assertEquals(null, visibleReloadNotice("  "))
        assertEquals(null, visibleReloadNotice("null"))
        assertEquals("扩展包还没有", visibleReloadNotice(" 扩展包还没有 "))
    }

    @Test
    fun columnsMatchIos() {
        assertEquals(BoardColumn.Waiting, BoardColumn.column("queued"))
        assertEquals(BoardColumn.Running, BoardColumn.column("running"))
        assertEquals(BoardColumn.Completed, BoardColumn.column("completed"))
        assertEquals(BoardColumn.Cancelled, BoardColumn.column("aborted"))
        assertEquals(BoardColumn.Error, BoardColumn.column("unknown"))
    }

    @Test
    fun followupAndArchiveGates() {
        val live = run("running", conversationId = "cid-1")
        assertTrue(live.isLive)
        assertTrue(live.canFollowup)
        assertFalse(live.showsArchive)
        assertFalse(run("running").canFollowup)
        assertFalse(run("completed").canFollowup)
        assertTrue(run("completed").copy(chatgptThreadId = "thread-1").canFollowup)
        assertFalse(run("completed", ask = PendingAskDto("q", emptyList())).copy(chatgptThreadId = "thread-1").canFollowup)
        val done = run("completed")
        assertTrue(done.showsArchive)
        val asking = run("running", ask = PendingAskDto("q", emptyList()), conversationId = "cid-1")
        assertFalse(asking.canFollowup)
        assertEquals("短标题", run("running", title = "短标题").displayTitle)
        assertEquals("do it", run("running").displayTitle)
        assertEquals("[2 张图片]", run("dispatched").copy(prompt = "", attachments = listOf(
            RunAttachmentDto("a"),
            RunAttachmentDto("b"),
        )).displayTitle)
        val followed = run("completed", title = "短标题").copy(prompt = "最初这句", alertPrompt = "最近这句")
        assertEquals("最近这句", followed.cardHeadline)
        assertEquals("", followed.promptLines.latest)
        assertEquals("最初这句", followed.promptLines.original)
        assertEquals("最近这句", followed.latestPromptBody)
        assertEquals("", run("completed").copy(alertPrompt = "do it").promptLines.latest)
        assertEquals("do it", run("completed").copy(alertPrompt = "do it").latestPromptBody)
        val queued = run("running").copy(
            prompt = "派发这句",
            alertPrompt = "上一句",
            outbound = listOf(OutboundDto("o", "刚派发的这句", "queue", "queued", 2)),
        )
        assertEquals("刚派发的这句", queued.cardHeadline)
        assertEquals("派发这句", queued.promptLines.original)
        assertEquals("刚派发的这句", queued.latestPromptBody)
        assertTrue(runMatchesPromptQuery(followed, "短标"))
        assertTrue(runMatchesPromptQuery(followed, "最初"))
        assertTrue(runMatchesPromptQuery(followed, "最近这"))
        assertFalse(runMatchesPromptQuery(followed, "没有"))
        assertTrue(canAcceptMoreAttachments(3, 1))
        assertFalse(canAcceptMoreAttachments(4, 1))
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47)
        val jpeg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte())
        assertEquals("image/png", imageMagicMime(png))
        assertEquals("image/jpeg", imageMagicMime(jpeg))
        assertEquals(null, imageMagicMime(byteArrayOf(0x00, 0x01)))
    }

    @Test
    fun askOptionBodyDropsDuplicatedLetter() {
        assertEquals("芯片只显示 A/B/C", askOptionBody("A", "A：芯片只显示 A/B/C"))
        assertEquals("甲", askOptionBody("A", "A 甲"))
        assertEquals("甲", askOptionBody("A", "甲"))
        assertEquals("", askOptionBody("A", "A"))
        assertEquals("Other...", askOptionBody("D", "Other..."))
    }

    @Test
    fun visibleAskOptionsSynthesizesDWhenCdpOmittedOther() {
        val abc = listOf(
            PendingAskOption("a", "A", "甲"),
            PendingAskOption("b", "B", "乙"),
            PendingAskOption("c", "C", "丙"),
        )
        val rows = visibleAskOptions(abc)
        assertEquals("__freeform__", rows.last().id)
        assertEquals("D", rows.last().label)
        assertEquals(true, rows.last().freeform)
        val withD = visibleAskOptions(abc + PendingAskOption("d", "D", "Other...", true))
        assertEquals("d", withD.last().id)
        assertTrue(isFreeformAskOption(withD, "d"))
        assertFalse(isFreeformAskOption(withD, "a"))
    }

    @Test
    fun planAskIsKindPlanOnly() {
        val buildWithoutKind = PendingAskDto(
            "rid",
            listOf(PendingAskQuestion("q", "Created Plan", options = listOf(PendingAskOption("build", "Build", "Build")))),
        )
        assertFalse(isPlanAsk(buildWithoutKind))
        val planOtherId = PendingAskDto(
            "rid",
            listOf(PendingAskQuestion("q", "Created Plan", options = listOf(PendingAskOption("go", "Go", "Go")))),
            kind = "plan",
        )
        assertTrue(isPlanAsk(planOtherId))
        val normal = PendingAskDto(
            "rid",
            listOf(
                PendingAskQuestion(
                    "q",
                    "pick",
                    options = listOf(PendingAskOption("a", "A", "one"), PendingAskOption("b", "B", "two")),
                ),
            ),
        )
        assertFalse(isPlanAsk(normal))
    }

    @Test
    fun continueAllowedMatchesHubShape() {
        val one = PendingAskDto(
            "rid",
            listOf(PendingAskQuestion("q", "pick", options = listOf(PendingAskOption("a", "A", "one")))),
        )
        assertTrue(continueAllowed(one))
        val two = PendingAskDto(
            "rid",
            listOf(
                PendingAskQuestion("q1", "one", options = listOf(PendingAskOption("a", "A", "a"))),
                PendingAskQuestion("q2", "two", options = listOf(PendingAskOption("b", "B", "b"))),
            ),
        )
        assertTrue(continueAllowed(two))
        val multi = PendingAskDto(
            "rid",
            listOf(
                PendingAskQuestion(
                    "q",
                    "pick",
                    allowMultiple = true,
                    options = listOf(PendingAskOption("a", "A", "one"), PendingAskOption("b", "B", "two")),
                ),
            ),
        )
        assertFalse(continueAllowed(multi))
        val collided = PendingAskDto(
            "rid",
            listOf(
                PendingAskQuestion(
                    "q",
                    "Questions",
                    options = listOf(
                        PendingAskOption("a", "A", "第一题"),
                        PendingAskOption("a", "A", "第二题"),
                    ),
                ),
            ),
        )
        assertFalse(continueAllowed(collided))
    }

    @Test
    fun detailUserPromptUsesLastUserTurn() {
        val turns = listOf(
            ChatTurnDto("user", "帮我启动一下工作区GuoSen这个Demo的演示"),
            ChatTurnDto("assistant", "好"),
            ChatTurnDto("user", "  现在这个是客户返回的真实的接口数据？  "),
            ChatTurnDto("assistant", "是。"),
        )
        assertEquals(
            "现在这个是客户返回的真实的接口数据？",
            detailUserPrompt("帮我启动一下工作区GuoSen这个Demo的演示", turns),
        )
        assertEquals("第一句", detailUserPrompt("第一句", emptyList()))
        assertEquals("第一句", detailUserPrompt("第一句", listOf(ChatTurnDto("user", "  "))))
        assertEquals(
            "现在这个是客户返回的真实的接口数据？",
            detailFollowupPrompt("帮我启动一下工作区GuoSen这个Demo的演示", turns),
        )
        assertEquals("", detailFollowupPrompt("第一句", listOf(ChatTurnDto("user", "第一句\n"))))
        assertEquals("", detailFollowupPrompt("第一句", emptyList()))
    }

    @Test
    fun keepListBodiesRetainsLocalFinalText() {
        val prior = listOf(run("completed", finalText = "FULL"))
        val incoming = listOf(run("completed", finalText = null).copy(hasFinalText = true))
        assertEquals("FULL", keepListBodies(incoming, prior).single().finalText)
    }

    @Test
    fun coalesceFinalTextKeepsPriorWhenIncomingNull() {
        val prior = run("completed", finalText = "上一折")
        val incoming = run("running", finalText = null)
        assertEquals("上一折", coalesceFinalText(incoming, prior).finalText)
        assertEquals("running", coalesceFinalText(incoming, prior).status)
    }

    @Test
    fun coalesceFinalTextPrefersIncomingBody() {
        val prior = run("running", finalText = "上一折")
        val incoming = run("completed", finalText = "新正文")
        assertEquals("新正文", coalesceFinalText(incoming, prior).finalText)
    }

    @Test
    fun coalesceFinalTextDoesNotGluePriorWhenTerminalDeniesBody() {
        val prior = run("completed", finalText = "上一折").copy(hasFinalText = true)
        val cleared = run("completed", finalText = null).copy(hasFinalText = false)
        assertEquals(null, coalesceFinalText(cleared, prior).finalText)
        val stripped = run("completed", finalText = null).copy(hasFinalText = true)
        assertEquals("上一折", coalesceFinalText(stripped, prior).finalText)
    }

    @Test
    fun detailBodyCatchupContinuesWhileEmptyOrChanging() {
        assertTrue(detailBodyCatchupShouldContinue(0, null, null))
        assertTrue(detailBodyCatchupShouldContinue(0, null, ""))
        assertTrue(detailBodyCatchupShouldContinue(1, "", "新正文"))
        assertFalse(detailBodyCatchupShouldContinue(2, "新正文", "新正文"))
        assertTrue(detailBodyCatchupShouldContinue(2, "旧", "新"))
        assertFalse(detailBodyCatchupShouldContinue(DETAIL_BODY_CATCHUP_DELAYS_MS.lastIndex, "", ""))
    }

    @Test
    fun followupShowsTheNewSentenceBeforeTheReply() {
        assertEquals(null, detailVisibleReply(true, "上一轮答复"))
        assertEquals("这一轮答复", detailVisibleReply(false, "这一轮答复"))
        val pending = chatTurnsWithPending(listOf(ChatTurnDto("user", "上一句"), ChatTurnDto("assistant", "上一轮答复")), "这一句")
        assertEquals("这一句", pending.last().text)
        assertEquals(3, pending.size)
        val settled = chatTurnsWithPending(pending, "这一句")
        assertEquals(3, settled.size)
        val folded = chatItemsWithPending(
            listOf(ChatItemDto.Line("user", "上一句"), ChatItemDto.Process("思考过程 · 1 步", listOf(ChatStepDto.Thought("想一下")))),
            "这一句",
        )
        assertEquals("这一句", (folded.last() as ChatItemDto.Line).text)
        assertEquals(3, chatItemsWithPending(folded, "这一句").size)
        val page = ChatPageDto(
            listOf(ChatTurnDto("user", "上一句")),
            listOf(
                ChatItemDto.Line("user", "上一句"),
                ChatItemDto.Process("思考过程 · 1 步", listOf(ChatStepDto.Thought("想一下"))),
                ChatItemDto.Line("assistant", "上一轮答复"),
            ),
        )
        val folds = detailProcessFolds(page, "")
        assertEquals(1, folds.size)
        assertEquals("想一下", (folds.single().steps.single() as ChatStepDto.Thought).text)
        assertTrue(detailProcessFolds(page, "这一句").isEmpty())
        assertTrue(detailProcessFolds(ChatPageDto(listOf(ChatTurnDto("assistant", "答")), null), "").isEmpty())
        val history = listOf(
            ChatItemDto.Line("user", "上一句"),
            ChatItemDto.Process("思考过程 · 1 步", listOf(ChatStepDto.Thought("上一轮"))),
            ChatItemDto.Line("assistant", "上一答"),
            ChatItemDto.Line("user", "这一句"),
            ChatItemDto.Process("思考过程 · 1 步", listOf(ChatStepDto.Thought("这一轮"))),
        )
        val round = detailCurrentRound(history)
        assertEquals("这一句", (round.first() as ChatItemDto.Line).text)
        assertEquals("这一轮", ((round[1] as ChatItemDto.Process).steps.single() as ChatStepDto.Thought).text)
        assertEquals(3, detailCurrentRound(history.take(3)).size)
        val sent = detailCurrentRound(chatItemsWithPending(history.take(3), "这一句"))
        assertEquals("这一句", (sent.first() as ChatItemDto.Line).text)
        assertTrue(sent.none { it is ChatItemDto.Process && (it.steps.single() as ChatStepDto.Thought).text == "上一轮" })
    }

    @Test
    fun landedPromptKeepsTheRoundWhenAlertCollapsesWhitespace() {
        val spoken = "只查 finogeeks 和 Geeksfino：\n\ngh search commits"
        val alert = "只查 finogeeks 和 Geeksfino： gh search commits"
        val items = listOf(
            ChatItemDto.Line("user", spoken),
            ChatItemDto.Process("思考过程 · run_terminal_command_v2", listOf(ChatStepDto.Thought("查提交"))),
            ChatItemDto.Line("assistant", "共 20 笔提交"),
        )
        val shown = chatItemsWithPending(items, alert)
        assertEquals(3, shown.size)
        val round = detailCurrentRound(shown)
        assertEquals(3, round.size)
        assertTrue(round[1] is ChatItemDto.Process)
        assertEquals("共 20 笔提交", (round[2] as ChatItemDto.Line).text)
        val turns = chatTurnsWithPending(
            listOf(ChatTurnDto("user", spoken), ChatTurnDto("assistant", "共 20 笔提交")),
            alert,
        )
        assertEquals(2, turns.size)
    }

    @Test
    fun detailShouldReloadWhenLiveBecomesTerminal() {
        assertTrue(detailShouldReload(run("running", finalText = "旧"), run("completed", finalText = "新")))
        assertTrue(detailShouldReload(run("running", finalText = "旧"), run("completed", finalText = null)))
        assertFalse(detailShouldReload(run("completed", finalText = "旧"), run("running", finalText = null)))
        assertFalse(detailShouldReload(run("completed", finalText = "旧"), run("completed", finalText = "旧")))
        assertFalse(detailShouldReload(null, run("completed", finalText = "新")))
        assertTrue(detailShouldReload(run("completed"), run("completed").copy(hasFinalText = true)))
        assertFalse(detailShouldReload(run("completed", finalText = "正文").copy(hasFinalText = true), run("completed").copy(hasFinalText = true)))
    }

    @Test
    fun streamWorkspaceKeepsCatalogWhenFrameOmitsIt() {
        val catalog = listOf(CursorModelDto("grok-4.7", "Grok 4.7", emptyList()))
        val prior = WorkspaceDto("w", "m", "/p", "p", models = catalog, currentModel = "grok-4.7")
        val incoming = prior.copy(models = emptyList(), currentModel = "grok-4.6")
        val merged = mergeWorkspaceModels(listOf(prior), listOf(incoming))
        assertEquals(catalog, merged.single().models)
        assertEquals("grok-4.6", merged.single().currentModel)
        val replaced = mergeWorkspaceModels(listOf(prior), listOf(incoming.copy(models = listOf(CursorModelDto("a", "A", emptyList())))))
        assertEquals("a", replaced.single().models.single().id)
    }

    @Test
    fun unreadAskAndCompleted() {
        val ask = run("running", ask = PendingAskDto("q"))
        assertTrue(isUnread(ask, emptyMap()))
        assertFalse(isUnread(ask, mapOf("r1" to 20.0)))
        val done = run("completed")
        assertTrue(isUnread(done, emptyMap()))
        assertFalse(isUnread(done, mapOf("r1" to 20.0)))
        val basis = done.copy(readBasis = 30, updatedAt = 10)
        assertTrue(isUnread(basis, mapOf("r1" to 20.0)))
        assertFalse(isUnread(basis, mapOf("r1" to 30.0)))
        val uploaded = localStampsToUpload(mapOf("a" to 5.0, "b" to 1.0), mapOf("a" to 5.0, "c" to 9.0), 4)
        assertEquals(listOf(ReadOp("stamp", "b", 1.0, 4)), uploaded)
        val pending = applyPendingReads(mapOf("a" to 5.0, "c" to 9.0), listOf(ReadOp("clear", "c", null, 4)))
        assertEquals(mapOf("a" to 5.0), pending)
    }

    @Test
    fun stampReadAtCoversActivityEvenIfClockIsBehind() {
        assertEquals(20.0, stampReadAt(5.0, 20))
        assertEquals(21.0, stampReadAt(21.0, 20))
        assertEquals(9.0, stampReadAt(9.0, null))
    }

    @Test
    fun shouldStampReadAtOnlyWhenActivityAdvancesPastSeen() {
        assertTrue(shouldStampReadAt(null, 10))
        assertTrue(shouldStampReadAt(null, null))
        assertFalse(shouldStampReadAt(20.0, 10))
        assertFalse(shouldStampReadAt(20.0, 20))
        assertFalse(shouldStampReadAt(20.0, null))
        assertTrue(shouldStampReadAt(20.0, 21))
    }

    @Test
    fun shouldStampReadAtSkipsUpdatedAtOnlyAfterWallClockStamp() {
        val seen = stampReadAt(1000.0, 20)
        assertFalse(shouldStampReadAt(seen, 20))
        assertFalse(shouldStampReadAt(seen, 99))
        assertTrue(shouldStampReadAt(seen, 1001))
    }

    @Test
    fun watchingCompleteWithoutRestampStaysUnread() {
        val done = run("completed").copy(updatedAt = 20)
        assertTrue(isUnread(done, mapOf("r1" to 5.0)))
    }

    @Test
    fun watchingCompleteRestampClearsUnread() {
        val done = run("completed").copy(updatedAt = 20)
        val seen = stampReadAt(5.0, done.activityTs)
        assertFalse(isUnread(done, mapOf("r1" to seen)))
    }

    @Test
    fun canMarkUnreadOnlyWhenReadAndAlertable() {
        val done = run("completed")
        assertFalse(canMarkUnread(done, emptyMap()))
        assertTrue(canMarkUnread(done, mapOf("r1" to 20.0)))
        val live = run("running")
        assertFalse(canMarkUnread(live, mapOf("r1" to 20.0)))
        val cancelled = run("cancelled")
        assertFalse(canMarkUnread(cancelled, mapOf("r1" to 20.0)))
        val ask = run("running", ask = PendingAskDto("q"))
        assertTrue(canMarkUnread(ask, mapOf("r1" to 20.0)))
        assertFalse(canMarkUnread(ask, emptyMap()))
    }

    @Test
    fun markUnreadRemovesStampSoItCountsAgain() {
        val done = run("completed").copy(updatedAt = 10)
        val after = readAtAfterMarkUnread(mapOf("r1" to 20.0, "r2" to 3.0), "r1")
        assertTrue(isUnread(done, after))
        assertEquals(setOf("r2"), after.keys)
        assertFalse(shouldStampOpened(setOf("r1"), "r1"))
        assertTrue(shouldStampOpened(emptySet(), "r1"))
    }

    @Test
    fun missingCdpReadyIsNotInjectable() {
        val omitted = WorkspaceDto("w", "m", "/p", "p")
        assertFalse(omitted.cdpReady)
        assertFalse(omitted.canDispatch)
        assertFalse(omitted.canFollowupInject)
        val ready = omitted.copy(cdpReady = true)
        assertTrue(ready.canDispatch)
        assertTrue(ready.canFollowupInject)
        assertFalse(ready.copy(online = false).canDispatch)
        val command = omitted.copy(commandSubmit = true, commandFollowup = true)
        assertTrue(command.canDispatch)
        assertTrue(command.canFollowupInject)
        val macWithoutPort = omitted.copy(commandSubmit = true)
        assertTrue(macWithoutPort.canDispatch)
        assertFalse(macWithoutPort.canFollowupInject)
    }

    @Test
    fun runContentEqualsIgnoresUpdatedAtOnly() {
        val a = run("running").copy(updatedAt = 1)
        val b = run("running").copy(updatedAt = 99)
        assertTrue(runContentEquals(a, b))
        assertFalse(runContentEquals(a, b.copy(status = "completed")))
        assertFalse(runContentEquals(a, b.copy(prompt = "other")))
        assertFalse(runContentEquals(a, b.copy(finalText = "x")))
        assertFalse(runContentEquals(a, b.copy(attachments = listOf(RunAttachmentDto("a")))))
    }

    @Test
    fun optionalChangedAndBadgeSkipNoops() {
        assertFalse(optionalChanged(null, null))
        assertFalse(optionalChanged("e", "e"))
        assertTrue(optionalChanged("e", null))
        assertTrue(optionalChanged(null, "e"))
        assertFalse(shouldUpdateBadge(0, 0))
        assertTrue(shouldUpdateBadge(0, 2))
    }

    @Test
    fun followupAckReadsExplicitOutcomeNotHttpStatus() {
        assertEquals("queued", followupOutcomeOrNull("queued"))
        assertEquals("injected", followupOutcomeOrNull("injected"))
        assertEquals(null, followupOutcomeOrNull("201"))
        assertEquals(null, followupOutcomeOrNull(""))
        assertEquals(null, followupOutcomeOrNull(null))
        val queued = parseFollowupAck(
            run("running", conversationId = "cid-1"),
            "queued",
        )
        assertEquals("queued", queued.outcome)
        assertEquals("r1", queued.run.runId)
        val injected = parseFollowupAck(run("dispatched", conversationId = "cid-1"), "injected")
        assertEquals("injected", injected.outcome)
        val unknown = parseFollowupAck(run("dispatched"), "201")
        assertEquals(null, unknown.outcome)
    }

    @Test
    fun markAllReadScopesMachineWorkspaceAndColumn() {
        fun task(
            id: String,
            status: String,
            machineId: String = "m1",
            root: String = "/a",
            ask: PendingAskDto? = null,
            updatedAt: Long = 10,
        ) = RunDto(id, machineId, root, "p", status, pendingAsk = ask, updatedAt = updatedAt)

        val doneA = task("done-a", "completed")
        val doneB = task("done-b", "completed", root = "/b")
        val errA = task("err-a", "error")
        val otherMachine = task("done-m2", "completed", machineId = "m2")
        val askA = task("ask-a", "running", ask = PendingAskDto("q"))
        val liveA = task("live-a", "running")
        val abortedA = task("aborted-a", "aborted")
        val already = task("seen-a", "completed")
        val rows = listOf(doneA, doneB, errA, otherMachine, askA, liveA, abortedA, already)
        val seen = mapOf("seen-a" to 20.0)

        val none = applyMarkAllRead(seen, emptyList(), 50.0, MarkReadScope.Machine("m1"))
        assertTrue(none.readAt === seen)
        assertTrue(none.stampedIds.isEmpty())
        assertEquals(0, unreadMatchingCount(emptyList(), seen, MarkReadScope.Machine("m1")))

        val machine = applyMarkAllRead(seen, rows, 50.0, MarkReadScope.Machine("m1"))
        assertEquals(setOf("done-a", "done-b", "err-a", "ask-a", "aborted-a"), machine.stampedIds)
        assertEquals(50.0, machine.readAt["done-a"])
        assertEquals(20.0, machine.readAt["seen-a"])
        assertEquals(null, machine.readAt["done-m2"])
        assertEquals(null, machine.readAt["live-a"])
        assertFalse(isUnread(doneA, machine.readAt))
        assertTrue(isUnread(otherMachine, machine.readAt))
        assertEquals(0, unreadMatchingCount(rows, machine.readAt, MarkReadScope.Machine("m1")))
        assertEquals(1, unreadMatchingCount(rows, machine.readAt, MarkReadScope.Machine("m2")))

        val workspace = applyMarkAllRead(seen, rows, 50.0, MarkReadScope.Workspace("m1", "/a"))
        assertEquals(setOf("done-a", "err-a", "ask-a", "aborted-a"), workspace.stampedIds)
        assertTrue(isUnread(doneB, workspace.readAt))

        val completed = applyMarkAllRead(seen, rows, 50.0, MarkReadScope.Column("m1", "/a", BoardColumn.Completed))
        assertEquals(setOf("done-a"), completed.stampedIds)
        assertTrue(isUnread(errA, completed.readAt))
        assertTrue(isUnread(askA, completed.readAt))

        val errorCol = applyMarkAllRead(seen, rows, 50.0, MarkReadScope.Column("m1", "/a", BoardColumn.Error))
        assertEquals(setOf("err-a"), errorCol.stampedIds)
        assertTrue(isUnread(doneA, errorCol.readAt))

        val runningCol = applyMarkAllRead(seen, rows, 50.0, MarkReadScope.Column("m1", "/a", BoardColumn.Running))
        assertEquals(setOf("ask-a"), runningCol.stampedIds)

        val cancelledCol = applyMarkAllRead(seen, rows, 9.0, MarkReadScope.Column("m1", "/a", BoardColumn.Cancelled))
        assertEquals(setOf("aborted-a"), cancelledCol.stampedIds)
        assertEquals(10.0, cancelledCol.readAt["aborted-a"])
    }

    @Test
    fun liveWorkspacePrefersSessionSlotOverStaleSnapshot() {
        val stale = WorkspaceDto("w", "m", "/p", "p", online = true, cdpReady = false)
        val live = stale.copy(cdpReady = true)
        assertTrue(liveWorkspace("w", listOf(live), stale)!!.canDispatch)
        assertFalse(liveWorkspace("w", emptyList(), stale)!!.canDispatch)
        assertEquals(null, liveWorkspace("missing", listOf(live)))
    }

    @Test
    fun completedColumnPutsUnreadFirstByUnviewedEvent() {
        fun card(id: String, basis: Long, updatedAt: Long = basis) =
            RunDto(id, "m1", "/a", "p", "completed", updatedAt = updatedAt, readBasis = basis)
        val seen = card("seen", 900)
        val oldUnread = card("old-unread", 100)
        val tieB = card("tie-b", 200)
        val tieA = card("tie-a", 200)
        val again = card("again", 250)
        val readAt = mapOf("seen" to 900.0, "again" to 150.0)
        val sorted = sortCompletedCards(listOf(seen, oldUnread, tieB, again, tieA)) { isUnread(it, readAt) }
        assertEquals(listOf("again", "tie-a", "tie-b", "old-unread", "seen"), sorted.map { it.runId })
        val kept = sortCompletedCards(listOf(oldUnread, seen), { false })
        assertEquals(listOf("old-unread", "seen"), kept.map { it.runId })
    }

    @Test
    fun outboundQueueLabelKeepsImageOnlyRows() {
        assertEquals("看图", outboundQueueLabel("看图", 0))
        assertEquals("[图片]", outboundQueueLabel("", 1))
        assertEquals("[图片] 看图", outboundQueueLabel("看图", 1))
        assertEquals("[2 张图片]", outboundQueueLabel("  ", 2))
    }
}
