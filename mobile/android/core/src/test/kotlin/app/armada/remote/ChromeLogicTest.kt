package app.armada.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ChromeLogicTest {
    private fun run(status: String, unreadAsk: Boolean = false) = RunDto(
        "r1",
        "m",
        "/p",
        "p",
        status,
        pendingAsk = if (unreadAsk) PendingAskDto("q") else null,
    )

    @Test
    fun rowChromeMatchesIos() {
        assertEquals(RowChrome.Red, runRowChrome(run("running", unreadAsk = true), unread = false))
        assertEquals(RowChrome.Green, runRowChrome(run("completed"), unread = true))
        assertEquals(RowChrome.Red, runRowChrome(run("error"), unread = true))
        assertEquals(RowChrome.None, runRowChrome(run("completed"), unread = false))
        assertEquals(RowChrome.None, runRowChrome(run("cancelled"), unread = true))
    }

    @Test
    fun statusTintMatchesIos() {
        assertEquals("green", statusTint("completed"))
        assertEquals("blue", statusTint("running"))
        assertEquals("blue", statusTint("queued"))
        assertEquals("red", statusTint("error"))
        assertEquals("gray", statusTint("cancelled"))
        assertEquals("orange", statusTint("other"))
    }

    @Test
    fun promptHeightCapsAt180AndReplyDoesNotFold() {
        assertEquals(24f, detailPromptShownHeight(10f))
        assertEquals(80f, detailPromptShownHeight(80f))
        assertEquals(180f, detailPromptShownHeight(400f))
        assertEquals(80f, detailReplyShownHeight(10f))
        assertEquals(400f, detailReplyShownHeight(400f))
        assertEquals(8_000f, detailReplyShownHeight(8_000f))
        assertTrue(detailReplyShownHeight(400f) > DETAIL_PROMPT_MAX_HEIGHT)
    }

    @Test
    fun markdownToggleLabelIsExpandNotShowMore() {
        assertEquals("展开", markdownToggleLabel(false))
        assertEquals("收起", markdownToggleLabel(true))
        assertEquals(MARKDOWN_EXPAND_LABEL, markdownToggleLabel(false))
        assertEquals(MARKDOWN_COLLAPSE_LABEL, markdownToggleLabel(true))
    }

    @Test
    fun markdownStaysCollapsedUntilExpandedAndCapsForSafety() {
        assertFalse(markdownOverflows(120f, DETAIL_PROMPT_MAX_HEIGHT))
        assertTrue(markdownOverflows(240f, DETAIL_PROMPT_MAX_HEIGHT))
        assertEquals(180f, markdownShownHeight(2_000f, expanded = false, collapsedCap = 180f))
        assertEquals(900f, markdownShownHeight(900f, expanded = true, collapsedCap = 180f))
        assertEquals(1_200f, markdownShownHeight(8_000f, expanded = true, collapsedCap = 180f, safeMax = 1_200f))
        assertFalse(markdownInternalScroll(180f, 180f))
        assertTrue(markdownInternalScroll(2_000f, 180f))
        assertEquals(CHAT_TURN_MAX_HEIGHT, markdownShownHeight(600f, expanded = false, collapsedCap = CHAT_TURN_MAX_HEIGHT))
    }

    @Test
    fun markdownSafeMaxRespectsDensityAndScreen() {
        assertEquals(minOf(MARKDOWN_SAFE_MAX_HEIGHT, MARKDOWN_TEXTURE_BUDGET_PX / 3f), markdownSafeMaxHeight(3f))
        assertEquals(minOf(MARKDOWN_SAFE_MAX_HEIGHT, MARKDOWN_TEXTURE_BUDGET_PX / 4f), markdownSafeMaxHeight(4f))
        assertEquals(minOf(MARKDOWN_SAFE_MAX_HEIGHT, MARKDOWN_TEXTURE_BUDGET_PX / 2f, 600f * 0.85f), markdownSafeMaxHeight(2f, screenHeight = 600f))
        assertEquals(MARKDOWN_SAFE_MAX_HEIGHT, markdownSafeMaxHeight(1f))
    }

    @Test
    fun columnAlertIsRedChromeOnly() {
        val ask = run("running", unreadAsk = true)
        val done = run("completed")
        assertTrue(columnHasAlert(listOf(ask, done), BoardColumn.Running) { false })
        assertFalse(columnHasAlert(listOf(ask, done), BoardColumn.Completed) { it.runId == "r1" && it.status == "completed" })
    }

    @Test
    fun archiveChipDoesNotStaySelectedWithHiddenView() {
        assertTrue(archiveChipSelected(showingArchived = false, columnSelected = true))
        assertFalse(archiveChipSelected(showingArchived = true, columnSelected = true))
        assertFalse(archiveChipSelected(showingArchived = false, columnSelected = false))
    }

    @Test
    fun boardCardElapsedIsCompact() {
        assertEquals("12s", boardCardElapsed(1_000L, 13_000L))
        assertEquals("3m", boardCardElapsed(1_000L, 181_000L))
        assertEquals("2h", boardCardElapsed(1_000L, 7_201_000L))
        assertEquals(null, boardCardElapsed(null, 10_000L))
        assertEquals(null, boardCardElapsed(0L, 10_000L))
        assertEquals("12s", boardCardClock(1_000L, 13_000L, "running", false, 13_000L))
        assertEquals("已无活动 2m", boardCardClock(1_000L, 1_000L, "running", false, 121_000L))
        assertEquals("2m", boardCardClock(1_000L, 1_000L, "running", true, 121_000L))
        assertEquals("8s", boardCardClock(1_000L, 1_000L, "completed", false, 9_000L))
        assertEquals("12s", boardCardClock(9_000L, 13_000L, "running", false, 13_000L, startedAt = 1_000L))
        assertEquals("4s", boardCardClock(9_000L, 5_000L, "completed", false, 20_000L, startedAt = 1_000L, endedAt = 5_000L))
    }

    @Test
    fun unreadBadgeTextMatchesIos() {
        assertEquals(null, unreadBadgeText(0))
        assertEquals("1", unreadBadgeText(1))
        assertEquals("99+", unreadBadgeText(100))
    }

    @Test
    fun fleetBoxesCursorAndChatGptTogether() {
        val slots = listOf("/ws/a", "chatgpt:", "chatgpt:desk")
        val both = fleetClusters(slots) { it }
        assertEquals(listOf("Cursor", "ChatGPT"), both.map { it.label })
        assertTrue(both.all { it.boxed })
        assertEquals(FleetTone.Cursor, both[0].tone)
        assertEquals(FleetTone.ChatGpt, both[1].tone)
        assertEquals(listOf("chatgpt:", "chatgpt:desk"), both[1].slots)
        val cursorOnly = fleetClusters(listOf("/ws/a")) { it }
        assertEquals(1, cursorOnly.size)
        assertFalse(cursorOnly[0].boxed)
        assertTrue(fleetClusters(emptyList<String>()) { it }.isEmpty())
    }

    @Test
    fun paletteMatchesHubTokens() {
        val light = iosPaletteArgb(false)
        val dark = iosPaletteArgb(true)
        assertEquals(0xFF171717L, light.accent)
        assertEquals(0xFFE5E5E5L, dark.accent)
        assertEquals(0xFFFAFAFAL, light.onAccent)
        assertEquals(0xFF171717L, dark.onAccent)
        assertEquals(0xFF34D399L, light.green)
        assertEquals(0xFF34D399L, dark.green)
        assertEquals(0xFFDC2626L, light.red)
        assertEquals(0xFFF87171L, dark.red)
        assertEquals(0xFF38BDF8L, dark.blue)
        assertEquals(0xFFD9973AL, light.orange)
        assertEquals(0xFFF1B467L, dark.orange)
        assertEquals(0xFF737373L, light.gray)
        assertEquals(0xFFA3A3A3L, dark.gray)
        assertEquals(0xFFFFFFFFL, light.page)
        assertEquals(0xFF0A0A0AL, dark.page)
        assertEquals(0xFFF5F5F5L, light.secondary)
        assertEquals(0xFF262626L, dark.secondary)
        assertEquals(0xFFFFFFFFL, light.cell)
        assertEquals(0xFF171717L, dark.cell)
        assertEquals(0xFF599CE7L, dark.ask)
        assertEquals(0xFF3B82C4L, light.ask)
        assertEquals(0x1AFFFFFFL, dark.border)
        assertEquals(0xFFE5E5E5L, light.border)
    }

    @Test
    fun showJumpToBottomWhenLatestIsNotFullyVisible() {
        assertFalse(showJumpToBottom(0, 800, null, null, null))
        assertFalse(showJumpToBottom(5, 0, null, null, null))
        assertTrue(showJumpToBottom(10, 800, lastVisibleIndex = 3, lastVisibleOffset = 0, lastVisibleSize = 200))
        assertFalse(showJumpToBottom(4, 800, lastVisibleIndex = 3, lastVisibleOffset = 600, lastVisibleSize = 200))
        assertTrue(showJumpToBottom(4, 800, lastVisibleIndex = 3, lastVisibleOffset = 700, lastVisibleSize = 200))
        assertFalse(showJumpToBottom(1, 800, lastVisibleIndex = 0, lastVisibleOffset = 0, lastVisibleSize = 400))
        assertFalse(showJumpToBottom(3, 800, lastVisibleIndex = 2, lastVisibleOffset = 799, lastVisibleSize = 1, slop = 1))
        assertTrue(showJumpToBottom(3, 800, lastVisibleIndex = 2, lastVisibleOffset = 702, lastVisibleSize = 100, slop = 1))
    }
}
