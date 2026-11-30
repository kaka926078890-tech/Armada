import {
  boardTargets, codexComposer, composerFocus, inNormalArea, listWorkspaces, openWorkspace,
  parseChatgptRoot, planCodexMode, planSend, sendButtonName, type ChatgptControl,
} from "./chatgptDesktop";

export type ChatgptPoint = { x: number; y: number };

export type ChatgptPage = {
  controls(): Promise<ChatgptControl[]>;
  pointer(x: number, y: number): Promise<void>;
  move(x: number, y: number): Promise<void>;
  clickName(name: string): Promise<void>;
  insertText(text: string): Promise<void>;
  dragFiles(files: string[]): Promise<void>;
  composerText(): Promise<string>;
  visibleConversation(): Promise<string>;
  clickThread(sidebarThreadId: string): Promise<void>;
  projectCreateHover(): Promise<ChatgptPoint | null>;
  projectCreateClick(): Promise<ChatgptPoint | null>;
  close(): void;
};

async function ensureCodex(page: ChatgptPage, controls: ChatgptControl[]): Promise<ChatgptControl[]> {
  const mode = planCodexMode(controls);
  if (!mode) return controls;
  await page.pointer(mode.pointer.x, mode.pointer.y);
  await page.clickName(mode.item);
  const next = await page.controls();
  if (!codexComposer(next)) throw new Error("CHATGPT_MODE_FAILED");
  return next;
}

async function ensureTarget(page: ChatgptPage, controls: ChatgptControl[], project: string | null): Promise<ChatgptControl[]> {
  if (project === null) {
    if (inNormalArea(controls)) return controls;
    let current = controls;
    if (!current.some((control) => control.w > 0 && control.h > 0 && control.name === "不在项目中工作")) {
      const any = listWorkspaces(current).find((item) => item.kind === "project");
      if (!any || any.kind !== "project") throw new Error("CHATGPT_NORMAL_MISSING");
      await page.clickName(openWorkspace(current, any.name).name);
      current = await page.controls();
    }
    await page.clickName(openWorkspace(current, null).name);
    return page.controls();
  }
  let opened = controls;
  try {
    openWorkspace(opened, project);
  } catch {
    await page.clickName(project);
    opened = await page.controls();
  }
  await page.clickName(openWorkspace(opened, project).name);
  return page.controls();
}

function fileName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

async function attachFiles(page: ChatgptPage, files: string[]): Promise<void> {
  if (!files.length) return;
  await page.dragFiles(files);
  const expected = files.map(fileName);
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const controls = await page.controls();
    if (expected.every((name) => controls.some((control) => control.kind === "button" && control.name === name && control.w > 0 && control.h > 0))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("CHATGPT_ATTACHMENT_MISSING");
}

/** 切到 Codex，打开目标，把文字放进输入框并点发送或排队。点下去不算成功；会话文件里出现用户句才算发出。 */
export async function prepareAndSend(page: ChatgptPage, root: string, text: string, files: string[] = []): Promise<void> {
  const target = parseChatgptRoot(root);
  if (!target) throw new Error("CHATGPT_ROOT");
  let controls = await ensureCodex(page, await page.controls());
  controls = await ensureTarget(page, controls, target.project);
  await attachFiles(page, files);
  const focus = composerFocus(controls);
  await page.pointer(focus.x, focus.y);
  if (text) await page.insertText(text);
  controls = await page.controls();
  planSend(controls, text);
  await page.clickName(sendButtonName(controls));
}

/** 回到已绑定的侧栏线程再发送。已经停在这条会话上就不再点侧栏。 */
export async function prepareFollowup(page: ChatgptPage, sessionId: string, sidebarThreadId: string | null, text: string, files: string[] = []): Promise<void> {
  if ((await page.visibleConversation()) !== sessionId) {
    if (!sidebarThreadId) throw new Error("CHATGPT_THREAD_MISSING");
    await page.clickThread(sidebarThreadId);
    if ((await page.visibleConversation()) !== sessionId) throw new Error("CHATGPT_THREAD_MISSING");
  }
  let controls = await ensureCodex(page, await page.controls());
  await attachFiles(page, files);
  const focus = composerFocus(controls);
  await page.pointer(focus.x, focus.y);
  if (text) await page.insertText(text);
  controls = await page.controls();
  planSend(controls, text);
  await page.clickName(sendButtonName(controls));
}

/** 「添加新项目」平时收在「项目」标题里。先移到标题上，再点开「创建项目」。 */
export async function openCreateProject(page: ChatgptPage): Promise<void> {
  const hover = await page.projectCreateHover();
  if (!hover) throw new Error("CHATGPT_PROJECT_CREATE_MISSING");
  await page.move(hover.x, hover.y);
  const click = await page.projectCreateClick();
  if (!click) throw new Error("CHATGPT_PROJECT_CREATE_MISSING");
  await page.pointer(click.x, click.y);
}

export function targetRoots(controls: ChatgptControl[]): string[] {
  return boardTargets(controls).map((item) => item.root);
}
