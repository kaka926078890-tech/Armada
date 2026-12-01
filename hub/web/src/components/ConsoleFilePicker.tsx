import { CONSOLE_ACCEPT, attachmentPickMessage, displayAttachmentName, isConsoleImage, mergeAttachmentFiles, MAX_CONSOLE_ATTACHMENTS } from "../attachments";
import { UI_META } from "../ui";
import { LocalImageChip } from "./ImageThumb";
import { Button } from "./ui/button";

function PaperclipIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 17.9 8.76l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AttachFilesButton({
  files,
  onFiles,
  onRejected,
  maxAttachments = MAX_CONSOLE_ATTACHMENTS,
}: {
  files: File[];
  onFiles: (next: File[]) => void;
  onRejected?: (message: string) => void;
  maxAttachments?: number;
}) {
  return (
    <label aria-label="添加文件" title="添加文件" className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
      <PaperclipIcon />
      <input
        type="file"
        accept={CONSOLE_ACCEPT}
        multiple
        className="sr-only"
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          const { files: next, rejected, unsupported } = mergeAttachmentFiles(files, picked, maxAttachments);
          onFiles(next);
          const message = attachmentPickMessage(rejected, unsupported, maxAttachments);
          if (message) onRejected?.(message);
          e.target.value = "";
        }}
      />
    </label>
  );
}

export function AttachmentList({
  files,
  onFiles,
}: {
  files: File[];
  onFiles: (next: File[]) => void;
}) {
  const images = files.map((f, i) => ({ f, i })).filter(({ f }) => isConsoleImage(f));
  const others = files.map((f, i) => ({ f, i })).filter(({ f }) => !isConsoleImage(f));
  if (!images.length && !others.length) return null;
  return (
    <div className="min-w-0 w-full flex flex-col gap-1.5">
      {images.length > 0 && (
        <ul className="flex min-w-0 w-full flex-wrap gap-2">
          {images.map(({ f, i }) => (
            <li key={`${f.name}-${i}`}>
              <LocalImageChip file={f} onRemove={() => onFiles(files.filter((_, j) => j !== i))} />
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <ul className={`${UI_META} text-muted-foreground flex min-w-0 w-full flex-col gap-1`}>
          {others.map(({ f, i }) => {
            const name = f.name || "附件";
            return (
              <li key={`${name}-${i}`} className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 flex-1 truncate" title={name}>{displayAttachmentName(name)}</span>
                <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => onFiles(files.filter((_, j) => j !== i))}>
                  移除
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ConsoleFilePicker({
  files,
  onFiles,
  onRejected,
  maxAttachments = MAX_CONSOLE_ATTACHMENTS,
}: {
  files: File[];
  onFiles: (next: File[]) => void;
  onRejected?: (message: string) => void;
  maxAttachments?: number;
}) {
  return (
    <div className="min-w-0 w-full flex flex-col gap-1.5">
      <AttachmentList files={files} onFiles={onFiles} />
      <AttachFilesButton files={files} onFiles={onFiles} onRejected={onRejected} maxAttachments={maxAttachments} />
    </div>
  );
}
