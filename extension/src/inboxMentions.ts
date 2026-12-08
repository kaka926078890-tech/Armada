/**
 * Cursor 把工作区文件芯片写成 `@.armada/inbox/<run>/<file>`。
 * 2026-09-28 PF39WTSM 接在提示词前面；2026-12-08 Mac composer 气泡把它放在下一行。
 * 只删这种 inbox 芯片，不删操作员自己写的 `@README.md`。
 */
const INBOX_MENTION_TOKEN = /@\.armada[/\\]inbox[/\\]\S+/g;

export function stripLeadingInboxMentions(s: string): string {
  if (!s.includes("@.armada/") && !s.includes("@.armada\\")) return s;
  const next = s.replace(INBOX_MENTION_TOKEN, "");
  if (next === s) return s;
  return next.replace(/[ \t]{2,}/g, " ").trim();
}
