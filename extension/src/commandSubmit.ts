/** Cursor 3.32 起生产包拒绝 --remote-debugging-port。这些命令不走调试口。 */
export const COMPOSER_CREATE_NEW = "composer.createNew";
export const COMPOSER_OPEN = "composer.openComposer";
export const COMPOSER_FOCUS = "composer.focusComposer";
export const COMPOSER_ADD_FILES = "composer.addfilestocomposer";

export type CommandAttachment = {
  kind: "image" | "file";
  absPath: string;
  relPath: string;
  /** 文件提及要可 revive 的 URI。图片只靠 path。 */
  uri?: object;
};

/**
 * 新对话一次提交。partialState 进新建 composer，autoSubmit 会把
 * context.selectedImages / fileSelections 抄进这条用户消息再提交。
 * Cursor 新建对象先放 `context: Fm()`，`fileSelections` 初始是 `[]`。
 * `partialState.context` 会整份换掉这份默认值，不是按字段合并。
 * Cursor 3.32 的 `_gatherCodeSelections` 直接对 `context.selections` 做 map，缺了会在出网前抛 TypeError。
 * `composer.addfilestocomposer` 对 `fileSelections` 做 `[...D, ...T]`，没有默认 `[]`（`folderSelections` 有）。
 * 字段缺了就抛 `D is not iterable`。所以只要发出 context，这两个字段都必须是数组。
 */
export function composerModelConfig(
  modelName: string,
  params: { id: string; value: string }[] = [],
): {
  modelName: string;
  maxMode: false;
  selectedModels: [{ modelId: string; parameters: { id: string; value: string }[] }];
} {
  return {
    modelName,
    maxMode: false,
    selectedModels: [{ modelId: modelName, parameters: params }],
  };
}

export function composerCreateNewArgs(
  prompt: string,
  attachments: CommandAttachment[] = [],
  model?: string,
  modelParams: { id: string; value: string }[] = [],
): {
  partialState: {
    text: string;
    context?: {
      selections: [];
      fileSelections: { uri: object; uuid: string }[];
      selectedImages?: { uuid: string; path: string; loadedAt: number }[];
    };
  };
  autoSubmit: true;
} {
  const files = attachments.filter((a) => a.kind === "file");
  const images = attachments.filter((a) => a.kind === "image");
  const mention = files.map((f) => `@${f.relPath.replace(/\\/g, "/")}`).join(" ");
  const text = [prompt.trim(), mention].filter(Boolean).join("\n");
  const context: {
    selections: [];
    fileSelections: { uri: object; uuid: string }[];
    selectedImages?: { uuid: string; path: string; loadedAt: number }[];
  } = {
    selections: [],
    fileSelections: files.map((f) => ({
      uri: f.uri ?? { scheme: "file", path: f.absPath, fsPath: f.absPath },
      uuid: crypto.randomUUID(),
    })),
  };
  if (images.length) {
    context.selectedImages = images.map((img) => ({
      uuid: crypto.randomUUID(),
      path: img.absPath,
      loadedAt: Date.now(),
    }));
  }
  return {
    partialState: {
      text,
      ...(files.length || images.length ? { context } : {}),
      ...(model ? { modelConfig: composerModelConfig(model, modelParams) } : {}),
    },
    autoSubmit: true,
  };
}

/**
 * `composer.createNew` 带 autoSubmit 时，Thenable 会挂到这一轮对话结束。
 * 中台 30 秒收不到 run.ack 就标 DISPATCH_TIMEOUT，所以这里只把命令发出去。
 */
export function beginComposerCreateNew(
  execute: (
    command: string,
    args: ReturnType<typeof composerCreateNewArgs>,
  ) => PromiseLike<unknown>,
  prompt: string,
  onError?: (err: unknown) => void,
  attachments: CommandAttachment[] = [],
  model?: string,
  modelParams: { id: string; value: string }[] = [],
): { ok: true } {
  const pending = execute(COMPOSER_CREATE_NEW, composerCreateNewArgs(prompt, attachments, model, modelParams));
  void Promise.resolve(pending).catch((err) => {
    onError?.(err);
  });
  return { ok: true };
}
