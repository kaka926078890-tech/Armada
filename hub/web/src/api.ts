import type { PromptSnippet } from "./uiPrefs";

export function blobNameFromDisposition(header: string | null): string {
  if (!header) return "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try { return decodeURIComponent(star[1].trim()); } catch { /* plain filename below */ }
  }
  const plain = /filename="([^"]*)"/i.exec(header);
  return plain?.[1]?.trim() ?? "";
}

export function getToken(): string { return localStorage.getItem("armada.token") ?? ""; }
export function setToken(t: string): void { localStorage.setItem("armada.token", t); }
export function clearToken(): void { localStorage.removeItem("armada.token"); }

async function req(path: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(path, { ...init, cache: "no-store", headers: { "content-type": "application/json", authorization: `Bearer ${getToken()}`, ...(init?.headers ?? {}) } });
  if (r.status === 401) { window.dispatchEvent(new Event("armada:unauthorized")); throw new Error("unauthorized"); }
  return r;
}

export const api = {
  machines: () => req("/api/machines").then((r) => r.json()),
  runs: (opts?: { archived?: boolean }) =>
    req(`/api/runs${opts?.archived ? "?archived=1" : ""}`).then((r) => r.json()),
  run: (id: string) => req(`/api/runs/${id}`).then((r) => r.json()),
  events: (id: string, opts?: { afterSeq?: number; beforeSeq?: number; fromEnd?: boolean; limit?: number }) => {
    const p = new URLSearchParams();
    p.set("limit", String(opts?.limit ?? 500));
    if (opts?.fromEnd) p.set("fromEnd", "1");
    if (opts?.beforeSeq != null) p.set("beforeSeq", String(opts.beforeSeq));
    else if (opts?.afterSeq != null) p.set("afterSeq", String(opts.afterSeq));
    return req(`/api/runs/${id}/events?${p}`).then((r) => r.json());
  },
  thread: (id: string, opts?: { turns?: number; beforeSeq?: number }) => {
    const p = new URLSearchParams();
    p.set("turns", String(opts?.turns ?? 1));
    if (opts?.beforeSeq != null) p.set("beforeSeq", String(opts.beforeSeq));
    return req(`/api/runs/${id}/thread?${p}`).then((r) => r.json()) as Promise<{
      events: unknown[];
      hasOlder: boolean;
      oldestSeq: number | null;
    }>;
  },
  monitorChatgpt: () =>
    req("/api/chatgpt/monitor", { method: "POST", body: "{}" }).then((r) => r.json()),
  openChatgpt: (root: string) =>
    req("/api/chatgpt/open", { method: "POST", body: JSON.stringify({ root }) }).then((r) => r.json()),
  createChatgptProject: () =>
    req("/api/chatgpt/open", { method: "POST", body: JSON.stringify({ action: "create" }) }).then((r) => r.json()),
  dispatch: (machineId: string, workspaceRoot: string, prompt: string, attachmentIds: string[] = [], model?: string, modelParams?: { id: string; value: string }[]) =>
    req("/api/runs", { method: "POST", body: JSON.stringify({ machineId, workspaceRoot, prompt, attachmentIds, ...(model ? { model, ...(modelParams?.length ? { modelParams } : {}) } : {}) }) }).then((r) => r.json()),
  followup: (id: string, prompt: string, attachmentIds: string[] = [], model?: string, modelParams?: { id: string; value: string }[]) =>
    req(`/api/runs/${id}/followup`, { method: "POST", body: JSON.stringify({ prompt, attachmentIds, ...(model ? { model, ...(modelParams?.length ? { modelParams } : {}) } : {}) }) }).then((r) => r.json()),
  retry: (id: string) =>
    req(`/api/runs/${id}/retry`, { method: "POST" }).then((r) => r.json()),
  answerAsk: (id: string, body: { request_id: string; action: "continue" | "skip" | "freeform"; answers?: { question_id: string; option_ids: string[]; text?: string }[]; text?: string }) =>
    req(`/api/runs/${id}/answer-ask`, { method: "POST", body: JSON.stringify(body) }).then(async (r) => {
      const j = await r.json();
      return { ...j, httpStatus: r.status };
    }),
  renameRun: (id: string, title: string) =>
    req(`/api/runs/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }).then((r) => r.json()),
  uploadBlob: async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/blobs", { method: "POST", body: fd, headers: { authorization: `Bearer ${getToken()}` } });
    if (r.status === 401) { window.dispatchEvent(new Event("armada:unauthorized")); throw new Error("unauthorized"); }
    return r.json() as Promise<{ blob?: { id: string; sha256: string; mime: string; name: string; size: number }; error?: string }>;
  },
  getBlob: async (id: string) => {
    const r = await fetch(`/api/blobs/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (r.status === 401) { window.dispatchEvent(new Event("armada:unauthorized")); throw new Error("unauthorized"); }
    if (!r.ok) throw new Error("ATTACHMENT_NOT_FOUND");
    const blob = await r.blob();
    return { blob, name: blobNameFromDisposition(r.headers.get("content-disposition")) };
  },
  cancel: (id: string) => req(`/api/runs/${id}/cancel`, { method: "POST" }).then((r) => r.json()),
  close: (id: string) => req(`/api/runs/${id}/close`, { method: "POST" }).then((r) => r.json()),
  archive: (id: string) => req(`/api/runs/${id}/archive`, { method: "POST" }).then((r) => r.json()),
  unarchive: (id: string) => req(`/api/runs/${id}/unarchive`, { method: "POST" }).then((r) => r.json()),
  renameMachine: (id: string, displayName: string) =>
    req(`/api/machines/${id}`, { method: "PATCH", body: JSON.stringify({ displayName }) }).then((r) => r.json()),
  getUiPrefs: () => req("/api/ui-prefs").then(async (r) => {
    if (r.status === 503) throw new Error("READ_FAIL");
    if (!r.ok) throw new Error(`ui-prefs ${r.status}`);
    return r.json();
  }),
  putUiPrefs: (partial: Record<string, unknown>) =>
    req("/api/ui-prefs", { method: "PUT", body: JSON.stringify(partial) }).then(async (r) => {
      if (!r.ok) throw new Error(`ui-prefs put ${r.status}`);
      return r.json();
    }),
  getReadRuns: () => req("/api/read-runs").then(async (r) => {
    if (!r.ok) throw new Error(`read-runs ${r.status}`);
    return r.json() as Promise<{ seq: number; readRuns: Record<string, number> }>;
  }),
  postReadRuns: (body: { baseSeq: number; ops: { op: "stamp" | "clear"; runId: string; at?: number }[] }) =>
    req("/api/read-runs", { method: "POST", body: JSON.stringify(body) }).then(async (r) => {
      if (!r.ok) throw new Error(`read-runs post ${r.status}`);
      return r.json() as Promise<{ seq: number; readRuns: Record<string, number> }>;
    }),
  getPromptSnippets: () => req("/api/prompt-snippets").then(async (r) => {
    if (r.status === 503) throw new Error("READ_FAIL");
    if (!r.ok) throw new Error(`prompt-snippets ${r.status}`);
    return r.json() as Promise<{ snippets: PromptSnippet[] }>;
  }),
  putPromptSnippets: (snippets: PromptSnippet[]) =>
    req("/api/prompt-snippets", { method: "PUT", body: JSON.stringify({ snippets }) }).then(async (r) => {
      const j = await r.json().catch(() => ({})) as { error?: string; snippets?: PromptSnippet[] };
      if (!r.ok) throw new Error(j.error ?? `prompt-snippets put ${r.status}`);
      return j as { snippets: PromptSnippet[] };
    }),
  getCursorReload: () => req("/api/cursor-reload").then((r) => r.json()) as Promise<{
    pending: { action: "now" | "when-idle"; vsix: string; setAt: number; notBefore: number; machineId?: string } | null;
    needed: boolean;
    neededMachineIds?: string[];
    required?: string;
    packPresent?: boolean;
    notice?: string | null;
  }>,
  postCursorReload: (action: "now" | "when-idle" | "skip", machineId?: string) =>
    req("/api/cursor-reload", { method: "POST", body: JSON.stringify({ action, ...(machineId ? { machineId } : {}) }) }).then(async (r) => {
      const j = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? `cursor-reload ${r.status}`);
      return j as {
        pending: { action: "now" | "when-idle"; vsix: string; machineId?: string } | null;
        needed: boolean;
        neededMachineIds?: string[];
        required?: string;
        notice?: string | null;
      };
    }),
  streamUrl: (id: string) => `/api/runs/${id}/stream?token=${encodeURIComponent(getToken())}`,
  workspaceFile: async (runId: string, path: string) => {
    const r = await req(`/api/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(path)}`);
    const j = await r.json().catch(() => ({})) as { error?: string; path?: string; name?: string; mime?: string; text?: string };
    if (!r.ok) return { error: j.error ?? `HTTP ${r.status}` };
    return { path: j.path ?? path, name: j.name ?? "", mime: j.mime ?? "text/plain", text: j.text ?? "" };
  },
};
