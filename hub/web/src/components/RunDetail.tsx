import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { api, getToken } from "../api";
import type { Machine, RunEvent } from "../types";
import { workspaceFolderName, cardHeadline, runDisplayName, cardPromptLines, canRetryRun, CDP_NOT_READY_COPY, resumeStallCopy, terminalReasonCopy, workspaceAllowsCommandSubmit, type RunRow } from "../boardState";
import ChatThread from "./ChatThread";
import FilePreview from "./FilePreview";
import { eventsToChat, mergePendingAsk, mergeOutboundChat, outboundUserText, heldOutbound, queuedOutbound, stampOutboundImages, userMessageCaption, INITIAL_VISIBLE_TURNS, initialHiddenPrefixTurns, recentTurnsWindow, stampFallbackImageIds } from "../chatView";
import { collectEventPages, mergeEvents, createForwardGate, EVENT_PAGE_SIZE, hasOlderEvents, olderEventsQuery, shouldLoadOlder, prependPreserveScroll, stickAfterContentResize } from "../loadEvents";
import { attachmentPickMessage, mergeAttachmentFiles, parseRunAttachmentIds, uploadErrorMessage, MAX_CONSOLE_ATTACHMENTS } from "../attachments";
import { AttachFilesButton, AttachmentList } from "./ConsoleFilePicker";
import { HubImageRow } from "./ImageThumb";
import { endFollowupSend, isFollowupSendEnter, tryBeginFollowupSend } from "../followupSend";
import { rejectedFollowupDraft, settleFollowupComposer, shouldRestoreHubWindow } from "../followupDraft";
import { FOLLOWUP_TRANSPORT_MISS, followupLandedAfterTransportError, isFollowupTransportError } from "../followupTransport";
import { queueComposerCaretRestore, releaseFieldForTextSelection, shouldRefocusComposerAfterSend, shouldRestoreComposerFocus, takeSelectablePointerBlur } from "../composerFocus";
import { requestDesktop } from "../desktopBridge";
import { WIDTH_KEY, type PromptSnippet } from "../uiPrefs";
import { appendSnippetBody } from "../promptSnippets";
import { ModelChoice, selectedModelParams } from "./ModelChoice";
import { PromptSnippetBar } from "./PromptSnippetBar";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { parseStoredWidth, pxFromRatio, ratioFromPx } from "../detailWidth";
import { UI_META, UI_TYPE } from "../ui";

let widthPatchTimer: ReturnType<typeof setTimeout> | null = null;

function viewportWidth(): number {
  return typeof window === "undefined" ? 1440 : window.innerWidth;
}

function loadDetailRatio(): number {
  try {
    return parseStoredWidth(localStorage.getItem(WIDTH_KEY), viewportWidth()).ratio;
  } catch {
    return parseStoredWidth(null, viewportWidth()).ratio;
  }
}

function persistDetailRatio(ratio: number): void {
  try { localStorage.setItem(WIDTH_KEY, String(ratio)); } catch { /* ignore */ }
  if (widthPatchTimer) clearTimeout(widthPatchTimer);
  widthPatchTimer = setTimeout(() => {
    widthPatchTimer = null;
    void api.putUiPrefs({ detailWidth: ratio }).catch(() => {});
  }, 200);
}

function DrawerShell({ children }: { children: ReactNode }) {
  const [ratio, setRatio] = useState(loadDetailRatio);
  const [vw, setVw] = useState(viewportWidth);
  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const width = pxFromRatio(ratio, vw);
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => {
    const onResize = () => setVw(viewportWidth());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, w: widthRef.current };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    setRatio(ratioFromPx(d.w + (d.x - e.clientX), viewportWidth()));
  };
  const onPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    persistDetailRatio(ratioFromPx(widthRef.current, viewportWidth()));
  };

  return (
    <aside
      className="h-full min-h-0 shrink-0 overflow-clip border-l border-border flex flex-col bg-background shadow-2xl relative max-w-full"
      style={{ width, maxWidth: "100%" }}
      onPointerDownCapture={(e) => {
        const node = e.target instanceof Node ? e.target : null;
        const target = node instanceof Element ? node : node?.parentElement ?? null;
        const active = document.activeElement;
        releaseFieldForTextSelection(active instanceof HTMLElement ? active : null, target);
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整详情宽度"
        title="拖动调整宽度"
        className="absolute inset-y-0 left-0 w-2 z-10 cursor-ew-resize bg-border/40 hover:bg-primary/60 active:bg-primary/80"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      {children}
    </aside>
  );
}

export default function RunDetail({
  runId, onClose, onChanged, onHide, machines = [],
  snippets = [], saveSnippets, reloadSnippets,
  maxAttachments = MAX_CONSOLE_ATTACHMENTS,
}: {
  runId: string; onClose: () => void; onChanged: () => void; onHide: (id: string) => void; machines?: Machine[];
  snippets?: PromptSnippet[];
  saveSnippets?: (next: PromptSnippet[]) => Promise<void>;
  reloadSnippets?: () => void;
  maxAttachments?: number;
}) {
  const [run, setRun] = useState<RunRow | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [followup, setFollowup] = useState("");
  const [followupFiles, setFollowupFiles] = useState<File[]>([]);
  const [followupError, setFollowupError] = useState("");
  const [modelId, setModelId] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [cancelError, setCancelError] = useState("");
  const [retryError, setRetryError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [missing, setMissing] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [titleError, setTitleError] = useState("");
  const [askError, setAskError] = useState("");
  const [askFailSeq, setAskFailSeq] = useState(0);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [hiddenPrefixTurns, setHiddenPrefixTurns] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const heightRef = useRef(0);
  const jumpedRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const followupRef = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);
  const [awaitingInject, setAwaitingInject] = useState(false);
  const sendEpoch = useRef(0);
  const sendAfterSeq = useRef(0);
  const sentPromptRef = useRef("");
  const outboundAfterRef = useRef(0);
  const sawDispatchedRef = useRef(false);
  const restoreHubRef = useRef(false);
  const appliedRejectSeq = useRef(0);
  const seqRef = useRef(0);
  const tailReady = useRef(false);
  const windowInited = useRef<string | null>(null);
  const loadingOlderRef = useRef(false);
  const preserveRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const eventsRef = useRef<RunEvent[]>([]);
  const hiddenPrefixRef = useRef(0);

  useEffect(() => { reloadSnippets?.(); }, [runId, reloadSnippets]);

  const [draftRunId, setDraftRunId] = useState(runId);
  if (draftRunId !== runId) {
    setDraftRunId(runId);
    setAwaitingInject(false);
    sawDispatchedRef.current = false;
    appliedRejectSeq.current = 0;
  }

  useEffect(() => {
    jumpedRef.current = null;
    stickRef.current = true;
    let aborted = false;
    setRun(null);
    setEvents([]);
    setFollowupError("");
    setCancelError("");
    setLoadError("");
    setMissing(false);
    setEditingTitle(false);
    setTitleError("");
    setFilePath(null);
    setHiddenPrefixTurns(0);
    setLoadingOlder(false);
    sendingRef.current = false;
    setSending(false);
    sendEpoch.current += 1;
    seqRef.current = 0;
    tailReady.current = false;
    windowInited.current = null;
    loadingOlderRef.current = false;
    preserveRef.current = null;
    eventsRef.current = [];
    hiddenPrefixRef.current = 0;

    api.run(runId).then((r) => {
      if (aborted) return;
      if (r?.error) { setMissing(true); setRun(null); return; }
      setRun(r);
    }).catch(() => { if (!aborted) setLoadError("任务详情加载失败（hub 不可达）"); });

    const applyEvents = (incoming: RunEvent[], mode: "replace" | "merge") => {
      if (mode === "replace") {
        seqRef.current = incoming.at(-1)?.seq ?? 0;
        eventsRef.current = incoming;
        setEvents(incoming);
        return;
      }
      setEvents((prev) => {
        const next = mergeEvents(prev, incoming);
        seqRef.current = next.at(-1)?.seq ?? 0;
        eventsRef.current = next;
        return next;
      });
    };

    const fetchForward = createForwardGate(() =>
      collectEventPages(
        (after) => api.events(runId, { afterSeq: after, limit: EVENT_PAGE_SIZE }) as Promise<RunEvent[]>,
        seqRef.current,
        EVENT_PAGE_SIZE,
      )
        .then((evs) => {
          if (aborted || !Array.isArray(evs) || evs.length === 0) return;
          applyEvents(evs, "merge");
        })
        .catch(() => { if (!aborted) setLoadError("事件加载失败（hub 不可达）"); }),
    );

    api.events(runId, { fromEnd: true, limit: EVENT_PAGE_SIZE })
      .then((evs) => {
        if (aborted) return;
        const list = Array.isArray(evs) ? evs as RunEvent[] : [];
        applyEvents(list, "replace");
        if (windowInited.current !== runId) {
          const hidden = initialHiddenPrefixTurns(eventsToChat(list));
          windowInited.current = runId;
          hiddenPrefixRef.current = hidden;
          setHiddenPrefixTurns(hidden);
        }
        tailReady.current = true;
        if (seqRef.current > 0) fetchForward();
      })
      .catch(() => { if (!aborted) setLoadError("事件加载失败（hub 不可达）"); });

    const es = new EventSource(api.streamUrl(runId));
    es.onmessage = (e) => {
      if (aborted) return;
      let data: { type?: string; state?: string };
      try { data = JSON.parse(e.data); } catch { return; }
      if (data.type === "run.ask" && data.state === "submit_failed") {
        setAskError("提交失败，请到本机点 Continue / Skip");
        setAskFailSeq((n) => n + 1);
      }
      if (data.type === "run.event") {
        if (!tailReady.current) return;
        fetchForward();
      }
      if (data.type === "run.status" || data.type === "run.archived" || data.type === "run.outbound") {
        api.run(runId).then((r) => {
          if (aborted) return;
          if (r?.error) { setMissing(true); setRun(null); return; }
          setRun(r);
        });
        onChanged();
      }
    };
    return () => { aborted = true; es.close(); };
  }, [runId, onChanged]);

  const loadOlder = useCallback(() => {
    const el = scrollRef.current;
    if (el) preserveRef.current = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
    if (hiddenPrefixRef.current > 0) {
      const next = Math.max(0, hiddenPrefixRef.current - INITIAL_VISIBLE_TURNS);
      hiddenPrefixRef.current = next;
      setHiddenPrefixTurns(next);
      return;
    }
    const q = olderEventsQuery(eventsRef.current);
    if (!q || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    void api.events(runId, { beforeSeq: q.beforeSeq, limit: EVENT_PAGE_SIZE })
      .then((evs) => {
        if (!Array.isArray(evs) || evs.length === 0) return;
        const next = mergeEvents(eventsRef.current, evs as RunEvent[]);
        eventsRef.current = next;
        seqRef.current = next.at(-1)?.seq ?? seqRef.current;
        setEvents(next);
      })
      .catch(() => setLoadError("事件加载失败（hub 不可达）"))
      .finally(() => {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      });
  }, [runId]);

  const pinToEnd = useCallback((el: HTMLDivElement) => {
    const max = el.scrollHeight - el.clientHeight;
    if (max - el.scrollTop > 1) el.scrollTop = el.scrollHeight;
    heightRef.current = el.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (preserveRef.current) {
      el.scrollTop = prependPreserveScroll(preserveRef.current, el.scrollHeight);
      preserveRef.current = null;
      heightRef.current = el.scrollHeight;
      return;
    }
    if (events.length === 0) {
      heightRef.current = el.scrollHeight;
      return;
    }
    if (jumpedRef.current !== runId) {
      jumpedRef.current = runId;
      pinToEnd(el);
      return;
    }
    if (stickRef.current) pinToEnd(el);
    else heightRef.current = el.scrollHeight;
  }, [events, runId, hiddenPrefixTurns, pinToEnd]);

  useEffect(() => {
    const content = contentRef.current;
    const el = scrollRef.current;
    if (!content || !el) return;
    const ro = new ResizeObserver(() => {
      if (preserveRef.current) return;
      const stuck = stickAfterContentResize({
        wasStuck: stickRef.current,
        prevScrollHeight: heightRef.current,
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
      });
      stickRef.current = stuck;
      if (stuck) pinToEnd(el);
      else heightRef.current = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [run?.id, filePath, pinToEnd]);

  const chatgptFollow = !!run?.chatgpt_thread_id && !run.conversation_id;
  const machine = run ? machines.find((m) => m.id === run.machine_id) : undefined;
  const commandHere = !!run && workspaceAllowsCommandSubmit(machine?.command_submit_workspaces, run.workspace_root);
  const followHere = !!run && workspaceAllowsCommandSubmit(machine?.command_followup_workspaces, run.workspace_root);
  const retryReady = run ? (chatgptFollow || machine?.cdp_ready === true || commandHere) : false;
  const followReady = run ? (chatgptFollow || machine?.cdp_ready === true || followHere) : false;
  const models = chatgptFollow ? [] : (machine?.models ?? []);
  const pickedModel = models.some((item) => item.id === modelId) ? modelId : "";

  const sendFollowup = useCallback((e?: FormEvent) => {
    e?.preventDefault();
    if (!run || (!followup.trim() && followupFiles.length === 0)) return;
    if (!followReady) {
      setFollowupError(CDP_NOT_READY_COPY);
      return;
    }
    if (!tryBeginFollowupSend(sendingRef)) return;
    setSending(true);
    setFollowupError("");
    const epoch = sendEpoch.current;
    const sentAt = Date.now();
    const startedBefore = run.started_at ?? null;
    const acceptSend = (next?: RunRow) => {
      if (next) setRun(next);
      sentPromptRef.current = followup.trim();
      sendAfterSeq.current = seqRef.current;
      outboundAfterRef.current = Math.max(0, ...(run.outbound ?? []).map((row) => row.created_at));
      sawDispatchedRef.current = false;
      setAwaitingInject(true);
      onChanged();
    };
    void (async () => {
      try {
        const ids: string[] = [];
        if (chatgptFollow && followupFiles.length > 0) {
          setFollowupError("Codex 续聊这一轮只发文字。");
          return;
        }
        for (const f of followupFiles) {
          const r = await api.uploadBlob(f);
          if (r.error || !r.blob) { setFollowupError(uploadErrorMessage(r.error) ?? r.error ?? "上传失败"); return; }
          ids.push(r.blob.id);
        }
        const r = await api.followup(run.id, followup.trim(), ids, pickedModel || undefined, selectedModelParams(models, pickedModel, paramValues));
        if (r?.error) {
          setFollowupError(r.error === "INJECT_SLOT_BUSY"
            ? "正在把另一条任务打进 Composer，几秒后再发即可；对方跑着不影响续聊。"
            : r.error === "CONVERSATION_BUSY"
              ? (run.pending_ask ? (run.pending_ask.kind === "plan" ? "请先点上方 Build。" : "请先回答上方选择题，续聊暂不可用。") : "该对话仍在排队或绑定，结束后才能续聊。")
              : r.error === "OUTBOUND_TEXT_ONLY"
                ? "运行中续发暂只支持纯文本。"
                  : r.error === "OUTBOUND_LIMIT"
                  ? "待消化续发已达上限，等 Cursor 消化后再发。"
                  : r.error === "INVALID" ? "这个模型当前不可用"
                  : r.error === "CDP_NOT_READY" ? CDP_NOT_READY_COPY
                  : r.error === "WORKSPACE_NOT_OPEN" ? "工作区没有打开。"
                  : r.error);
          return;
        }
        acceptSend(r?.run);
      } catch (err) {
        if (!isFollowupTransportError(err)) {
          setFollowupError(String(err));
          return;
        }
        let landed = false;
        try {
          const latest = await api.run(run.id) as RunRow & { error?: string };
          landed = !latest?.error && followupLandedAfterTransportError({
            prompt: followup.trim(),
            sentAt,
            before: { startedAt: startedBefore },
            after: { startedAt: latest?.started_at, outbound: latest?.outbound },
          });
          if (landed) acceptSend(latest);
        } catch { landed = false; }
        if (!landed) setFollowupError(FOLLOWUP_TRANSPORT_MISS);
      }
      finally {
        if (sendEpoch.current === epoch) {
          endFollowupSend(sendingRef);
          setSending(false);
          const box = followupRef.current;
          if (box) {
            queueComposerCaretRestore(box, (active) => shouldRefocusComposerAfterSend(active, null));
          }
        }
      }
    })();
  }, [followup, followupFiles, followReady, models, onChanged, paramValues, pickedModel, run]);

  useEffect(() => {
    if (events.some((ev) => ev.run_id !== runId)) return;
    const pending = rejectedFollowupDraft(events);
    if (!pending || pending.seq <= appliedRejectSeq.current) return;
    appliedRejectSeq.current = pending.seq;
    setFollowup((cur) => (cur.trim() ? cur : pending.prompt));
  }, [events, runId]);

  useEffect(() => {
    if (!awaitingInject || draftRunId !== runId) {
      restoreHubRef.current = false;
      return;
    }
    if (events.some((ev) => ev.run_id !== runId)) return;
    const next = settleFollowupComposer({
      awaiting: true,
      sawDispatched: sawDispatchedRef.current,
      status: run?.status,
      sent: sentPromptRef.current,
      draft: followup,
      afterSeq: sendAfterSeq.current,
      events,
      outbound: (run?.outbound ?? []).filter((row) => row.created_at > outboundAfterRef.current),
    });
    sawDispatchedRef.current = next.sawDispatched;
    if (shouldRestoreHubWindow(true, next.awaiting) && !restoreHubRef.current) {
      restoreHubRef.current = true;
      requestDesktop("raise");
    }
    if (!next.awaiting) setAwaitingInject(false);
    if (next.draft !== followup) setFollowup(next.draft);
    if (next.clearFiles) setFollowupFiles([]);
  }, [awaitingInject, draftRunId, events, followup, run?.outbound, run?.status, runId]);

  if (missing) {
    return (
      <DrawerShell>
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <span className={`${UI_TYPE} text-destructive`}>任务不存在或已删除</span>
          <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" onClick={onClose} aria-label="关闭">✕</Button>
        </div>
      </DrawerShell>
    );
  }

  if (loadError && !run) {
    return (
      <DrawerShell>
        <div className={`px-3 py-2 ${UI_TYPE} text-destructive bg-destructive/10 border-b border-destructive/30`}>{loadError}</div>
        <Button type="button" variant="ghost" size="icon-sm" className="m-3 self-end" onClick={onClose} aria-label="关闭">✕</Button>
      </DrawerShell>
    );
  }

  if (!run) {
    return (
      <DrawerShell>
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border">
          <span className={`${UI_TYPE} text-muted-foreground`}>加载中…</span>
          <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" onClick={onClose} aria-label="关闭">✕</Button>
        </div>
      </DrawerShell>
    );
  }
  const active = ["dispatched", "binding", "running"].includes(run.status);
  const STATUS: Record<string, string> = {
    created: "已创建", queued: "排队中",
    dispatched: "已派发", binding: "绑定中", running: "运行中",
    completed: "已完成", cancelled: "已取消", aborted: "已中止", error: "异常", unknown: "未知",
  };
  const chatAll = stampFallbackImageIds(
    mergePendingAsk(mergeOutboundChat(
      stampOutboundImages(eventsToChat(events), run.image_donors),
      run.outbound,
    ), run.pending_ask),
    parseRunAttachmentIds(run.attachments),
  );
  const queued = queuedOutbound(run.outbound);
  const held = heldOutbound(run.outbound);
  const chat = recentTurnsWindow(chatAll, hiddenPrefixTurns);
  const hasOlder = hiddenPrefixTurns > 0 || hasOlderEvents(events);
  const titleText = cardHeadline(run) || "图片";
  const promptLines = cardPromptLines(run);
  const commitTitle = () => {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (!next || next === runDisplayName(run)) return;
    setTitleError("");
    api.renameRun(run.id, next).then((r) => {
      if (r?.error) { setTitleError(r.error); return; }
      if (r?.run) setRun(r.run);
      onChanged();
    }).catch((err) => setTitleError(String(err)));
  };
  return (
    <DrawerShell>
      {loadError && (
        <div className="px-3 py-1.5 text-[12px] text-destructive bg-destructive/10 border-b border-destructive/30">{loadError}</div>
      )}
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border">
        {editingTitle ? (
          <Input
            autoFocus
            className="min-w-0 flex-1"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commitTitle(); }
              if (e.key === "Escape") setEditingTitle(false);
            }}
          />
        ) : (
          <button
            type="button"
            className="min-w-0 flex-1 overflow-hidden text-left hover:text-primary"
            title={`${titleText}（点击修改标题）`}
            onClick={() => { setTitleDraft(runDisplayName(run)); setEditingTitle(true); }}
          >
            <span className={`block w-full truncate font-medium ${UI_TYPE}`}>{titleText}</span>
          </button>
        )}
        {run.status === "running" ? (
          <span
            className="size-3 shrink-0 rounded-full border-[1.5px] border-sky-500/30 border-t-sky-400 animate-spin"
            role="img"
            aria-label="任务执行中"
            title="任务执行中"
          />
        ) : null}
        <span className={`text-[12px] shrink-0 ${active ? "text-sky-400" : "text-muted-foreground"}`}>{STATUS[run.status] ?? run.status}</span>
        <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" onClick={onClose} aria-label="关闭">✕</Button>
      </div>
      <div data-armada-copy="" className={`px-4 py-2 ${UI_META} text-muted-foreground border-b border-border`}>
        <div className="truncate" title={run.workspace_root}>{workspaceFolderName(run.workspace_root)}</div>
        {promptLines.original ? (
          <div className="mt-1 break-words line-clamp-2" title={promptLines.original}>最初 {promptLines.original}</div>
        ) : null}
        {titleError && <div className="mt-1 text-destructive">{titleError}</div>}
        {!followReady && <div className="mt-1 text-destructive">{CDP_NOT_READY_COPY}</div>}
        {resumeStallCopy(run.end_reason) && (
          <div className="mt-1 text-amber-600 dark:text-amber-400" role="status">{resumeStallCopy(run.end_reason)}</div>
        )}
        {terminalReasonCopy(run.end_reason) && (
          <div className="mt-1 text-muted-foreground" role="status">{terminalReasonCopy(run.end_reason)}</div>
        )}
        <div className="mt-2 flex gap-2 flex-wrap">
          {active && <Button variant="destructive" onClick={() => {
            setCancelError("");
            api.cancel(run.id).then((r) => {
              if (r?.error) { setCancelError(r.error); return; }
              onChanged();
            }).catch((err) => setCancelError(String(err)));
          }}>取消</Button>}
          {["error", "unknown"].includes(run.status) && <Button variant="outline" onClick={() => api.close(run.id).then(onChanged)}>人工关闭</Button>}
          {canRetryRun(run) && <Button variant="secondary" disabled={!retryReady} onClick={() => {
            setRetryError("");
            api.retry(run.id).then((r) => {
              if (r?.error) {
                setRetryError(r.error === "INJECT_SLOT_BUSY"
                  ? "正在把另一条任务打进 Composer，几秒后再试。"
                  : r.error === "CDP_NOT_READY" ? CDP_NOT_READY_COPY
                  : r.error === "WORKSPACE_NOT_OPEN" ? "工作区没有打开。"
                  : r.error === "MACHINE_OFFLINE" ? "机器离线。"
                  : r.error === "PROMPT_COLLISION" ? "同一工作区已有相同内容的任务。"
                  : r.error === "RUN_LIMIT" ? "这台机器任务数已满。"
                  : r.error === "WINDOW_BUSY" ? "该窗口正忙。"
                  : r.error);
                return;
              }
              if (r?.run) setRun(r.run);
              onChanged();
            }).catch((err) => setRetryError(String(err)));
          }}>重试</Button>}
          {run.archived_at
            ? <Button variant="outline" onClick={() => { api.unarchive(run.id).then((res) => { if (res?.run) setRun(res.run); onChanged(); }); }}>取消隐藏</Button>
            : ["dispatched", "binding", "running", "created"].includes(run.status) ? null
            : <Button variant="outline" onClick={() => onHide(run.id)}>隐藏</Button>}
          <Button variant="outline" onClick={() => {
            void (async () => {
              const r = await fetch("/api/audit/export", { headers: { authorization: `Bearer ${getToken()}` } });
              if (!r.ok) return;
              const blob = await r.blob();
              const href = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = href;
              a.download = "armada-audit.jsonl";
              a.click();
              URL.revokeObjectURL(href);
            })();
          }}>导出审计</Button>
        </div>
        {cancelError && <div className={`mt-2 text-destructive ${UI_TYPE}`}>{cancelError}</div>}
        {retryError && <div className={`mt-2 text-destructive ${UI_TYPE}`}>{retryError}</div>}
        {askError && <div className={`mt-2 text-destructive ${UI_TYPE}`}>{askError}</div>}
      </div>
      {filePath ? (
        <FilePreview
          runId={run.id}
          path={filePath}
          onBack={() => setFilePath(null)}
          onOpenFile={setFilePath}
        />
      ) : (
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          stickRef.current = stickAfterContentResize({
            wasStuck: stickRef.current,
            prevScrollHeight: heightRef.current,
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
            clientHeight: el.clientHeight,
          });
          if (shouldLoadOlder({
            scrollTop: el.scrollTop,
            hasOlder: hiddenPrefixRef.current > 0 || hasOlderEvents(eventsRef.current),
            loading: loadingOlderRef.current,
          })) loadOlder();
        }}
        data-armada-copy=""
        className="flex-1 min-h-0 min-w-0 w-full select-text overflow-x-clip overflow-y-auto px-4 py-4 [scrollbar-gutter:stable]"
      >
        <div ref={contentRef} className="min-w-0 max-w-full">
        {hasOlder && (
          <button
            type="button"
            disabled={loadingOlder}
            onClick={loadOlder}
            className={`w-full mb-3 h-8 ${UI_META} text-muted-foreground hover:text-foreground disabled:opacity-40`}
          >
            {loadingOlder ? "加载更早对话…" : "加载更早对话"}
          </button>
        )}
        <ChatThread
          blocks={chat}
          onOpenFile={setFilePath}
          askFailSeq={askFailSeq}
          onAnswerAsk={run.pending_ask ? async (body) => {
            setAskError("");
            const r = await api.answerAsk(run.id, body);
            if (r?.error) {
              setAskError(r.error === "ASK_IN_FLIGHT" ? "正在提交，请稍候"
                : r.error === "ASK_INVALID_OPTION" ? "选项无效，请改选或 Skip"
                : r.error === "ASK_TEXT_EMPTY" ? "先写回复，或不选选项去点上面的答案"
                : r.error === "ASK_TEXT_TOO_LONG" ? "回复太长，请缩短后再发"
                : "提交失败，请到本机点 Continue / Skip");
              return false;
            }
            if (r?.run) setRun(r.run);
            onChanged();
            return true;
          } : undefined}
        />
        {held.length > 0 && (
          <div className="mt-3 rounded-lg border border-border bg-card/60 px-3 py-2" aria-label="Waiting to inject">
            <div className={`${UI_META} text-muted-foreground mb-1`}>等待打进 Composer</div>
            <div className="flex flex-col gap-1.5">
              {held.map((q) => {
                const ids = q.attachment_ids ?? [];
                const caption = userMessageCaption(outboundUserText(q.prompt, ids.length), ids);
                return (
                  <div key={q.id} className={`${UI_TYPE} text-foreground leading-relaxed`}>
                    {ids.length ? <div className={caption ? "mb-1.5" : undefined}><HubImageRow ids={ids} /></div> : null}
                    {caption}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {queued.length > 0 && (
          <div className="mt-3 rounded-lg border border-border bg-card/60 px-3 py-2" aria-label="Queued messages">
            <div className={`${UI_META} text-muted-foreground mb-1`}>
              {queued.length} 条还在排队
            </div>
            <div className="flex flex-col gap-1.5">
              {queued.map((q) => {
                const ids = q.attachment_ids ?? [];
                const caption = userMessageCaption(outboundUserText(q.prompt, ids.length), ids);
                return (
                  <div key={q.id} className={`${UI_TYPE} text-foreground leading-relaxed`}>
                    {ids.length ? <div className={caption ? "mb-1.5" : undefined}><HubImageRow ids={ids} /></div> : null}
                    {caption}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        </div>
      </div>
      )}
      {run.conversation_id || chatgptFollow ? (
        <div className="shrink-0 p-3 border-t border-border flex flex-col gap-2">
          <PromptSnippetBar
            snippets={snippets}
            onAppend={(body) => setFollowup(appendSnippetBody(followup, body))}
            onAdd={async (title, body) => {
              if (!saveSnippets) return;
              await saveSnippets([...snippets, { id: crypto.randomUUID(), title, body }]);
            }}
          />
          <form className="flex flex-col gap-2" onSubmit={sendFollowup}>
          {followupError ? (
            <div className={`${UI_TYPE} text-destructive`} role="alert">{followupError}</div>
          ) : null}
          <div className="rounded-xl border border-input bg-background focus-within:border-ring">
            {followupFiles.length > 0 && (
              <div className="px-2 pt-2">
                <AttachmentList files={followupFiles} onFiles={setFollowupFiles} />
              </div>
            )}
            <Textarea
              ref={followupRef}
              value={followup}
              onChange={(e) => setFollowup(e.target.value)}
              onBlur={(e) => {
                const el = e.currentTarget;
                const selecting = takeSelectablePointerBlur();
                queueComposerCaretRestore(el, (active) => {
                  if (selecting) return false;
                  return sendingRef.current
                    ? shouldRefocusComposerAfterSend(active, null)
                    : shouldRestoreComposerFocus(active);
                });
              }}
              onPaste={(e) => {
                const items = [...e.clipboardData.files];
                if (!items.length) return;
                const { files: next, rejected, unsupported } = mergeAttachmentFiles(followupFiles, items, maxAttachments);
                if (next.length === followupFiles.length && rejected === 0 && unsupported === 0) return;
                e.preventDefault();
                setFollowupFiles(next);
                const message = attachmentPickMessage(rejected, unsupported, maxAttachments);
                if (message) setFollowupError(message);
              }}
              onKeyDown={(e) => {
                if (!isFollowupSendEnter(e)) return;
                e.preventDefault();
                sendFollowup();
              }}
              rows={3}
              placeholder={run.pending_ask ? (run.pending_ask.kind === "plan" ? "请先点上方 Build…" : "请先回答上方选择题…") : "接着说。Enter 发送，Shift+Enter 换行"}
              className="composer-input followup-input min-w-0 w-full min-h-[4.5rem] max-h-48 overflow-x-hidden overflow-y-auto resize-none border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:ring-0"
            />
            <div className="flex items-center justify-between gap-2 px-2 pb-2">
              <ModelChoice
                models={models}
                modelId={pickedModel}
                currentModel={machine?.current_model}
                currentModelParams={machine?.current_model_params}
                values={paramValues}
                onModel={(id) => { setModelId(id); setParamValues({}); }}
                onValue={(id, value) => setParamValues((cur) => ({ ...cur, [id]: value }))}
              />
              <div className="flex items-center gap-1">
                <AttachFilesButton files={followupFiles} onFiles={setFollowupFiles} maxAttachments={maxAttachments} onRejected={setFollowupError} />
                <Button type="button" data-armada-send="" disabled={!followReady || sending || awaitingInject || (!followup.trim() && followupFiles.length === 0)} className="shrink-0" onMouseDown={(e) => e.preventDefault()} onClick={() => sendFollowup()}>发送</Button>
              </div>
            </div>
          </div>
        </form>
        </div>
      ) : null}
    </DrawerShell>
  );
}
