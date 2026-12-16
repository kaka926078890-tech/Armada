package app.armada.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class BoardLogicTest {
    private fun run(id: String, archived: Boolean) =
        RunDto(id, "m", "/p", "p", "completed", archived = archived)

    @Test
    fun hideIsOptimisticThenStreamCannotUnhide() {
        val start = BoardLists(listOf(run("r1", false)), emptyList(), emptySet(), emptySet())
        val hidden = applyLocalArchive(start, "r1", archived = true)
        assertEquals(0, hidden.runs.size)
        assertEquals(true, hidden.hidden.single().archived)
        val ignored = applyStreamRun(hidden, run("r1", archived = false))
        assertEquals(0, ignored.runs.size)
        assertTrue("r1" in ignored.pendingArchive)
    }

    @Test
    fun revertPutsRunBackOnFailure() {
        val start = BoardLists(listOf(run("r1", false)), emptyList(), emptySet(), emptySet())
        val hidden = applyLocalArchive(start, "r1", archived = true)
        val back = revertLocalArchive(hidden, "r1")
        assertEquals(1, back.runs.size)
        assertEquals(false, back.runs.single().archived)
        assertTrue(back.pendingArchive.isEmpty())
    }

    @Test
    fun applyStreamRunUpdatesExistingInPlace() {
        val a = run("a", false).copy(status = "running")
        val b = run("b", false).copy(status = "queued")
        val start = BoardLists(listOf(a, b), emptyList(), emptySet(), emptySet())
        val next = applyStreamRun(start, b.copy(status = "dispatched"))
        assertEquals(listOf("a", "b"), next.runs.map { it.runId })
        assertEquals("dispatched", next.runs[1].status)
    }

    @Test
    fun applyStreamRunInsertsUnknownAtFront() {
        val a = run("a", false)
        val start = BoardLists(listOf(a), emptyList(), emptySet(), emptySet())
        val next = applyStreamRun(start, run("b", false))
        assertEquals(listOf("b", "a"), next.runs.map { it.runId })
    }

    @Test
    fun applyStreamRunSkipsUpdatedAtOnly() {
        val first = run("r1", false).copy(status = "running", updatedAt = 1)
        val start = BoardLists(listOf(first), emptyList(), emptySet(), emptySet())
        val next = applyStreamRun(start, first.copy(updatedAt = 99))
        assertTrue(next === start)
        assertEquals(1, next.runs.single().updatedAt)
    }

    @Test
    fun adoptFetchedListsReturnsSameInstanceWhenOnlyUpdatedAtChanges() {
        val first = run("r1", false).copy(status = "running", updatedAt = 1)
        val hid = run("h1", true).copy(updatedAt = 2)
        val start = BoardLists(listOf(first), listOf(hid), emptySet(), emptySet())
        val next = adoptFetchedLists(
            start,
            listOf(first.copy(updatedAt = 99)),
            listOf(hid.copy(updatedAt = 100)),
        )
        assertTrue(next === start)
        assertTrue(next.runs === start.runs)
        assertTrue(next.hidden === start.hidden)
        assertEquals(1, next.runs.single().updatedAt)
        assertEquals(2, next.hidden.single().updatedAt)
    }

    @Test
    fun adoptFetchedListsAdoptsStatusChange() {
        val first = run("r1", false).copy(status = "running", updatedAt = 1)
        val start = BoardLists(listOf(first), emptyList(), emptySet(), emptySet())
        val next = adoptFetchedLists(start, listOf(first.copy(status = "completed", updatedAt = 2)), emptyList())
        assertFalse(next === start)
        assertEquals("completed", next.runs.single().status)
        assertEquals(2, next.runs.single().updatedAt)
    }

    @Test
    fun adoptFetchedListsKeepsRunIdentityWhenOnlyHiddenChanges() {
        val live = run("a", false).copy(status = "running", updatedAt = 1)
        val hid = run("b", true).copy(status = "error", updatedAt = 1)
        val start = BoardLists(listOf(live), listOf(hid), emptySet(), emptySet())
        val next = adoptFetchedLists(
            start,
            listOf(live.copy(updatedAt = 50)),
            listOf(hid.copy(status = "completed", updatedAt = 2)),
        )
        assertTrue(next.runs === start.runs)
        assertFalse(next.hidden === start.hidden)
        assertEquals("completed", next.hidden.single().status)
        assertEquals(1, next.runs.single().updatedAt)
    }

    @Test
    fun adoptFetchedListsClearsPendingWithoutReplacingUnchangedLists() {
        val hidden = run("r1", true).copy(updatedAt = 1)
        val start = BoardLists(emptyList(), listOf(hidden), setOf("r1"), emptySet())
        val next = adoptFetchedLists(start, emptyList(), listOf(hidden.copy(updatedAt = 99)))
        assertFalse(next === start)
        assertTrue(next.runs === start.runs)
        assertTrue(next.hidden === start.hidden)
        assertTrue(next.pendingArchive.isEmpty())
        assertEquals(1, next.hidden.single().updatedAt)
    }

    @Test
    fun applyStreamRunFollowupKeepsBodyUntilNewFinalText() {
        val start = BoardLists(
            listOf(run("r1", false).copy(status = "completed", finalText = "上一折", hasFinalText = true)),
            emptyList(),
            emptySet(),
            emptySet(),
        )
        val live = applyStreamRun(start, run("r1", false).copy(status = "running", finalText = null, prompt = "续聊"))
        assertEquals("上一折", live.runs.single().finalText)
        assertEquals("running", live.runs.single().status)
        assertEquals("续聊", live.runs.single().prompt)
        val cleared = applyStreamRun(
            live,
            run("r1", false).copy(status = "completed", finalText = null, hasFinalText = false, prompt = "续聊"),
        )
        assertEquals(null, cleared.runs.single().finalText)
        assertFalse(cleared.runs.single().hasFinalText)
        val done = applyStreamRun(
            cleared,
            run("r1", false).copy(status = "completed", finalText = "新正文", hasFinalText = true, prompt = "续聊"),
        )
        assertEquals("新正文", done.runs.single().finalText)
    }

    @Test
    fun adoptFetchedListsKeepsNewerLocalSnapshot() {
        val local = run("r1", false).copy(status = "dispatched", prompt = "续聊句", updatedAt = 20, activityAt = 20)
        val stale = run("r1", false).copy(status = "completed", prompt = "原任务", updatedAt = 10, activityAt = 10)
        val start = BoardLists(listOf(local), emptyList(), emptySet(), emptySet())
        val next = adoptFetchedLists(start, listOf(stale), emptyList())
        assertEquals("dispatched", next.runs.single().status)
        assertEquals("续聊句", next.runs.single().prompt)
        assertEquals(20L, next.runs.single().updatedAt)
    }

    @Test
    fun adoptFetchedListsKeepsLocalWhenActivityAtIsNewer() {
        val local = run("r1", false).copy(status = "running", updatedAt = 1, activityAt = 30)
        val stale = run("r1", false).copy(status = "completed", updatedAt = 5, activityAt = null)
        val start = BoardLists(listOf(local), emptyList(), emptySet(), emptySet())
        val next = adoptFetchedLists(start, listOf(stale), emptyList())
        assertEquals("running", next.runs.single().status)
        assertEquals(30L, next.runs.single().activityAt)
    }

    @Test
    fun preferFresherRunStillAdoptsNewerIncoming() {
        val local = run("r1", false).copy(status = "running", updatedAt = 1)
        val incoming = run("r1", false).copy(status = "completed", updatedAt = 2, finalText = "终态")
        val next = preferFresherRun(local, incoming)
        assertEquals("completed", next.status)
        assertEquals("终态", next.finalText)
    }

    @Test
    fun followupAllowsImagesWhenTargetIdleOrMissing() {
        assertTrue(followupAllowsImages(null))
        assertTrue(followupAllowsImages(run("r1", false).copy(status = "completed")))
        assertTrue(followupAllowsImages(run("r1", false).copy(status = "error")))
        assertFalse(followupAllowsImages(run("r1", false).copy(status = "running")))
        assertFalse(followupAllowsImages(run("r1", false).copy(status = "dispatched")))
        assertFalse(followupAllowsImages(run("r1", false).copy(status = "binding")))
    }
}
