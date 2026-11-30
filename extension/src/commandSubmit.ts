/** Cursor 3.32 起生产包拒绝 --remote-debugging-port。这条命令不走调试口。 */
export const COMPOSER_CREATE_NEW = "composer.createNew";

export function composerCreateNewArgs(prompt: string): {
  partialState: { text: string };
  autoSubmit: true;
} {
  return { partialState: { text: prompt }, autoSubmit: true };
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
): { ok: true } {
  const pending = execute(COMPOSER_CREATE_NEW, composerCreateNewArgs(prompt));
  void Promise.resolve(pending).catch((err) => {
    onError?.(err);
  });
  return { ok: true };
}
