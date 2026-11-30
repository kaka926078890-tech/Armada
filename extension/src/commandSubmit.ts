/** Cursor 3.32 起生产包拒绝 --remote-debugging-port。这条命令不走调试口。 */
export const COMPOSER_CREATE_NEW = "composer.createNew";

export function composerCreateNewArgs(prompt: string): {
  partialState: { text: string };
  autoSubmit: true;
} {
  return { partialState: { text: prompt }, autoSubmit: true };
}
