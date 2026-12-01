import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { attachmentPickMessage, mergeAttachmentFiles, uploadErrorMessage, MAX_CONSOLE_ATTACHMENTS } from "../attachments";
import { AttachFilesButton, AttachmentList } from "./ConsoleFilePicker";
import { queueComposerCaretRestore, shouldRefocusComposerAfterSend, shouldRestoreComposerFocus } from "../composerFocus";
import { DISPATCH_SEND_PLACEHOLDER, endFollowupSend, isDispatchSendChord, tryBeginFollowupSend } from "../followupSend";
import { CDP_NOT_READY_COPY, workspaceAllowsCommandSubmit } from "../boardState";
import { appendSnippetBody } from "../promptSnippets";
import type { PromptSnippet } from "../uiPrefs";
import type { Machine } from "../types";
import { ModelChoice, selectedModelParams } from "./ModelChoice";
import { PromptSnippetBar } from "./PromptSnippetBar";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { UI_TYPE } from "../ui";

const ERR: Record<string, string> = {
  RUN_LIMIT: "已达该机或该工作区并行上限",
  PROMPT_COLLISION: "相同提示词已在该工作区执行或排队",
  WINDOW_BUSY: "该窗口暂不支持并行（扩展需 ≥ 0.4.0 或已关闭同窗并行）",
  INJECT_SLOT_BUSY: "正在向该机注入另一条任务，请稍后再续聊",
  CONVERSATION_BUSY: "该对话仍在排队、绑定或等待回答选择题",
  WORKSPACE_NOT_OPEN: "工作区未打开",
  MACHINE_OFFLINE: "机器离线",
  CDP_NOT_READY: CDP_NOT_READY_COPY,
  INVALID: "这个模型当前不可用",
};

function parseWorkspaces(raw: string | undefined): { workspaces: string[]; parseFailed: boolean } {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) return { workspaces: [], parseFailed: true };
    return {
      workspaces: parsed.filter((w): w is string => typeof w === "string"),
      parseFailed: false,
    };
  } catch {
    return { workspaces: [], parseFailed: true };
  }
}

export function DispatchModal({
  machines, preset, presetLabel, activeOnWorkspace, onClose, onDone,
  snippets = [], saveSnippets, reloadSnippets,
  maxAttachments = MAX_CONSOLE_ATTACHMENTS,
}: {
  machines: Machine[];
  preset?: { machineId: string; workspaceRoot: string };
  presetLabel?: string;
  activeOnWorkspace: number;
  onClose: () => void;
  onDone: () => void;
  snippets?: PromptSnippet[];
  saveSnippets?: (next: PromptSnippet[]) => Promise<void>;
  reloadSnippets?: () => void;
  maxAttachments?: number;
}) {
  const online = machines.filter((m) => m.status === "online");
  const [machineId, setMachineId] = useState(preset?.machineId ?? online[0]?.id ?? "");
  const [workspace, setWorkspace] = useState(preset?.workspaceRoot ?? "");
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [modelId, setModelId] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const sendingLock = useRef(false);
  useEffect(() => { reloadSnippets?.(); }, [reloadSnippets]);
  const raw = machineId ? online.find((m) => m.id === machineId)?.open_workspaces : undefined;
  const { workspaces, parseFailed } = machineId ? parseWorkspaces(raw) : { workspaces: [] as string[], parseFailed: false };
  const locked = !!preset;
  const selectedMachine = machineId ? online.find((m) => m.id === machineId) : undefined;
  const chatgpt = workspace.startsWith("chatgpt:") && workspace !== "chatgpt:monitor";
  const gptReady = !!selectedMachine?.chatgpt_workspaces?.some((item) => item.root === workspace && item.ready);
  const cdpReady = selectedMachine?.cdp_ready === true;
  const textReady = chatgpt ? gptReady : cdpReady || workspaceAllowsCommandSubmit(selectedMachine?.command_submit_workspaces, workspace);
  const injectReady = chatgpt ? gptReady : textReady;
  const canDispatch = !!machineId && !!workspace && (!!prompt.trim() || files.length > 0) && !sending && injectReady;
  const models = chatgpt ? [] : (selectedMachine?.models ?? []);
  const pickedModel = models.some((item) => item.id === modelId) ? modelId : "";

  const submitDispatch = () => {
    const text = promptRef.current?.value ?? prompt;
    if (!machineId || !workspace || (!text.trim() && files.length === 0)) return;
    if (!injectReady) return;
    if (!tryBeginFollowupSend(sendingLock)) return;
    setSending(true);
    setError("");
    void (async () => {
      try {
        const ids: string[] = [];
        for (const f of files) {
          const r = await api.uploadBlob(f);
          if (r.error || !r.blob) { setError(uploadErrorMessage(r.error) ?? r.error ?? "上传失败"); return; }
          ids.push(r.blob.id);
        }
        const r = await api.dispatch(machineId, workspace, text.trim(), ids, pickedModel || undefined, selectedModelParams(models, pickedModel, paramValues));
        if (r.error) setError(ERR[r.error] ?? r.error); else onDone();
      } catch (err) { setError(String(err)); }
      finally {
        endFollowupSend(sendingLock);
        setSending(false);
      }
    })();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[32rem] min-w-0 gap-3 max-h-[min(90dvh,calc(100vh-2rem))] overflow-x-hidden overflow-y-auto" showCloseButton={false} onClick={(e) => e.stopPropagation()}
        onPointerDownOutside={(event) => {
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && target.closest("[data-model-menu]")) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && target.closest("[data-model-menu]")) event.preventDefault();
        }}>
        <DialogHeader>
          <DialogTitle className={UI_TYPE}>派发任务</DialogTitle>
        </DialogHeader>
        {locked ? (
          <div className={`${UI_TYPE} text-foreground px-3 h-8 flex items-center rounded-lg bg-muted border border-border`}>
            当前工作区：{presetLabel ?? workspace}
          </div>
        ) : (
          <>
            <select value={machineId} onChange={(e) => { setMachineId(e.target.value); setWorkspace(""); }}
              className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none focus-visible:border-ring">
              {online.map((m) => <option key={m.id} value={m.id}>{m.name}({m.os})</option>)}
            </select>
            <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}
              className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none focus-visible:border-ring">
              <option value="">选择工作区…</option>
              {workspaces.map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
            {parseFailed && <div className={`${UI_TYPE} text-destructive`}>工作区列表解析失败，无法选择</div>}
          </>
        )}
        {activeOnWorkspace > 0 && (
          <div className={`${UI_TYPE} text-amber-600 dark:text-amber-300`}>
            该工作区已有 {activeOnWorkspace} 个任务在跑或排队，并行可能争用同一批文件。
          </div>
        )}
        {chatgpt && (
          <div className={`${UI_TYPE} text-muted-foreground`}>模式：Codex</div>
        )}
        {selectedMachine && !textReady && !chatgpt && (
          <div className={`${UI_TYPE} text-destructive`}>{CDP_NOT_READY_COPY}</div>
        )}
        {chatgpt && !injectReady && (
          <div className={`${UI_TYPE} text-destructive`}>ChatGPT 调试口没开，不能派发。</div>
        )}
        <PromptSnippetBar
          snippets={snippets}
          onAppend={(body) => {
            const el = promptRef.current;
            const next = appendSnippetBody(el?.value ?? prompt, body);
            if (el) el.value = next;
            setPrompt(next);
          }}
          onAdd={async (title, body) => {
            if (!saveSnippets) return;
            await saveSnippets([...snippets, { id: crypto.randomUUID(), title, body }]);
          }}
        />
        <div className="rounded-xl border border-input bg-background focus-within:border-ring">
          {files.length > 0 && (
            <div className="px-2 pt-2">
              <AttachmentList files={files} onFiles={setFiles} />
            </div>
          )}
          <Textarea ref={promptRef} defaultValue="" onChange={(e) => setPrompt(e.target.value)} rows={8}
            placeholder={DISPATCH_SEND_PLACEHOLDER}
            className="composer-input w-full min-h-[8rem] max-h-[min(12rem,40vh)] overflow-x-hidden overflow-y-auto resize-none field-sizing-fixed border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:ring-0"
            style={{ fieldSizing: "fixed" }}
            onBlur={(e) => {
              const el = e.currentTarget;
              queueComposerCaretRestore(el, (active) => (
                sendingLock.current
                  ? shouldRefocusComposerAfterSend(active, null)
                  : shouldRestoreComposerFocus(active)
              ));
            }}
            onKeyDown={(e) => {
              if (!isDispatchSendChord(e)) return;
              e.preventDefault();
              e.nativeEvent.preventDefault();
              submitDispatch();
            }}
            onPaste={(e) => {
              const items = [...e.clipboardData.files];
              if (!items.length) return;
              const { files: next, rejected, unsupported } = mergeAttachmentFiles(files, items, maxAttachments);
              if (next.length === files.length && rejected === 0 && unsupported === 0) return;
              e.preventDefault();
              setFiles(next);
              const message = attachmentPickMessage(rejected, unsupported, maxAttachments);
              if (message) setError(message);
            }} />
          <div className="flex items-center justify-between gap-2 px-2 pb-2">
            <ModelChoice
              models={models}
              modelId={pickedModel}
              currentModel={selectedMachine?.current_model}
              currentModelParams={selectedMachine?.current_model_params}
              values={paramValues}
              onModel={(id) => { setModelId(id); setParamValues({}); }}
              onValue={(id, value) => setParamValues((cur) => ({ ...cur, [id]: value }))}
            />
            <AttachFilesButton files={files} onFiles={setFiles} maxAttachments={maxAttachments} onRejected={setError} />
          </div>
        </div>
        {error && <div className={`${UI_TYPE} text-destructive`}>{error}</div>}
        <DialogFooter className="mx-0 mb-0">
          <Button type="button" variant="outline" onClick={onClose}>取消</Button>
          <Button type="button" data-armada-send="" disabled={!canDispatch} onMouseDown={(e) => e.preventDefault()} onClick={() => submitDispatch()}>
            {sending ? "派发中…" : "派发"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
