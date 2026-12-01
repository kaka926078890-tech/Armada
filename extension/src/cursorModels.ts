import { homedir } from "os";
import { join } from "path";

/** Cursor 目录里的模型标识。`default` 是 Auto。 */
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const STORAGE_KEY = "src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser";

export type CursorModelChoice = { id: string; label: string };

export function cursorModelId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return MODEL_ID_RE.test(id) ? id : null;
}

export function parseModelChoices(raw: unknown): CursorModelChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: CursorModelChoice[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { id?: unknown; label?: unknown };
    const id = cursorModelId(rec.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim().slice(0, 80) : id;
    out.push({ id, label });
    if (out.length >= 80) break;
  }
  return out;
}

/** 和 Cursor 模型选择器同一条过滤：默认打开的，加上用户手动打开的，去掉关掉的和只给 Cmd+K 的。 */
export function selectableModels(storage: unknown): CursorModelChoice[] {
  if (!storage || typeof storage !== "object") return [];
  const root = storage as {
    availableDefaultModels2?: unknown;
    aiSettings?: { modelOverrideEnabled?: unknown; modelOverrideDisabled?: unknown };
  };
  const catalog = Array.isArray(root.availableDefaultModels2) ? root.availableDefaultModels2 : [];
  const ai = root.aiSettings && typeof root.aiSettings === "object" ? root.aiSettings : {};
  const enabled = Array.isArray(ai.modelOverrideEnabled)
    ? ai.modelOverrideEnabled.filter((x): x is string => typeof x === "string")
    : [];
  const disabled = new Set(
    Array.isArray(ai.modelOverrideDisabled)
      ? ai.modelOverrideDisabled.filter((x): x is string => typeof x === "string")
      : [],
  );
  const out: CursorModelChoice[] = [];
  const seen = new Set<string>();
  for (const item of catalog) {
    if (!item || typeof item !== "object") continue;
    const m = item as {
      name?: unknown;
      clientDisplayName?: unknown;
      defaultOn?: unknown;
      isLongContextOnly?: unknown;
      onlySupportsCmdK?: unknown;
    };
    const id = cursorModelId(m.name);
    if (!id || seen.has(id) || disabled.has(id)) continue;
    if (m.isLongContextOnly === true || m.onlySupportsCmdK === true) continue;
    if (m.defaultOn !== true && !enabled.includes(id)) continue;
    seen.add(id);
    const label = typeof m.clientDisplayName === "string" && m.clientDisplayName.trim()
      ? m.clientDisplayName.trim()
      : id;
    out.push({ id, label });
  }
  return out;
}

export function composerSurfaceModel(storage: unknown): string | null {
  if (!storage || typeof storage !== "object") return null;
  const composer = (storage as { aiSettings?: { modelConfig?: { composer?: { modelName?: unknown } } } })
    .aiSettings?.modelConfig?.composer;
  return cursorModelId(composer?.modelName);
}

export function cursorStateDbPath(
  home = homedir(),
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === "win32") {
    const root = env.APPDATA || join(home, "AppData", "Roaming");
    return join(root, "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  const root = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(root, "Cursor", "User", "globalStorage", "state.vscdb");
}

export function readCursorUserStorage(dbPath: string): unknown | null {
  try {
    const { DatabaseSync } = require("node:sqlite") as {
      DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
        prepare: (sql: string) => { get: (...args: unknown[]) => { value?: string } | undefined };
        close: () => void;
      };
    };
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(STORAGE_KEY);
      if (!row?.value || typeof row.value !== "string") return null;
      return JSON.parse(row.value) as unknown;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export function readCursorModelCatalog(dbPath = cursorStateDbPath()): {
  models: CursorModelChoice[];
  current: string | null;
} {
  const storage = readCursorUserStorage(dbPath);
  return { models: selectableModels(storage), current: composerSurfaceModel(storage) };
}
