import { homedir } from "os";
import { join } from "path";
import { plainCursorDisplayName, type TriggerVariant } from "./modelTriggerLabel";

/** Cursor 目录里的模型标识。`default` 是 Auto。 */
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const STORAGE_KEY = "src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser";

export type CursorModelParamOption = { value: string; label: string };

/** 和 Cursor 模型弹层同一层：Fast 是开关，Context / Effort 是选项。 */
export type CursorModelParam = {
  id: string;
  label: string;
  kind: "toggle" | "choice";
  options: CursorModelParamOption[];
  defaultValue: string;
};

export type CursorModelParamValue = { id: string; value: string };

export type CursorModelVariant = TriggerVariant;

export type CursorModelChoice = { id: string; label: string; params: CursorModelParam[]; variants?: CursorModelVariant[] };

const PARAM_ORDER = ["fast", "context"];

export function cursorModelId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return MODEL_ID_RE.test(id) ? id : null;
}

function plainLabel(raw: unknown, fallback: string): string {
  const text = typeof raw === "string" ? raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : "";
  return (text || fallback).slice(0, 80);
}

function paramOptions(values: unknown, toggle: boolean): CursorModelParamOption[] {
  if (!Array.isArray(values)) return [];
  const out: CursorModelParamOption[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    if (!item || typeof item !== "object") continue;
    const value = cursorModelId((item as { value?: unknown }).value);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const named = plainLabel((item as { displayName?: unknown }).displayName, "");
    const label = named || (toggle ? (value === "true" ? "开" : value === "false" ? "关" : value) : value);
    out.push({ value, label });
    if (out.length >= 20) break;
  }
  return out;
}

function paramFromDefinition(raw: unknown, variants: unknown): CursorModelParam | null {
  if (!raw || typeof raw !== "object") return null;
  const def = raw as { id?: unknown; name?: unknown; parameterType?: unknown };
  const id = cursorModelId(def.id);
  const type = def.parameterType;
  if (!id || !type || typeof type !== "object") return null;
  const typed = type as { booleanParameter?: { values?: unknown }; enumParameter?: { values?: unknown } };
  const toggle = !!typed.booleanParameter;
  const options = paramOptions(toggle ? typed.booleanParameter?.values : typed.enumParameter?.values, toggle);
  if (!options.length || (!toggle && !typed.enumParameter)) return null;
  const list = Array.isArray(variants) ? variants : [];
  const preferred = list.find((item) => !!item && typeof item === "object" && (item as { isDefaultNonMaxConfig?: unknown }).isDefaultNonMaxConfig === true) ?? list[0];
  const stored = preferred && typeof preferred === "object"
    ? (preferred as { parameters?: unknown; parameterValues?: unknown }).parameters
      ?? (preferred as { parameterValues?: unknown }).parameterValues
    : undefined;
  const hit = Array.isArray(stored)
    ? stored.find((item) => !!item && typeof item === "object" && (item as { id?: unknown }).id === id)
    : undefined;
  const storedValue = hit && typeof hit === "object" ? cursorModelId((hit as { value?: unknown }).value) : null;
  const defaultValue = storedValue && options.some((option) => option.value === storedValue)
    ? storedValue
    : options[0]!.value;
  return { id, label: plainLabel(def.name, id), kind: toggle ? "toggle" : "choice", options, defaultValue };
}

function paramsFromCatalogItem(raw: unknown): CursorModelParam[] {
  if (!raw || typeof raw !== "object") return [];
  const item = raw as { parameterDefinitions?: unknown; variants?: unknown };
  if (!Array.isArray(item.parameterDefinitions)) return [];
  const out: CursorModelParam[] = [];
  const seen = new Set<string>();
  for (const def of item.parameterDefinitions) {
    const param = paramFromDefinition(def, item.variants);
    if (!param || seen.has(param.id)) continue;
    seen.add(param.id);
    out.push(param);
    if (out.length >= 8) break;
  }
  return out.sort((a, b) => {
    const ai = PARAM_ORDER.indexOf(a.id);
    const bi = PARAM_ORDER.indexOf(b.id);
    return (ai === -1 ? PARAM_ORDER.length : ai) - (bi === -1 ? PARAM_ORDER.length : bi);
  });
}

function variantFromRecord(raw: unknown, plain: boolean): CursorModelVariant | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as {
    parameterValues?: unknown;
    parameters?: unknown;
    displayNameOutsidePicker?: unknown;
    displayName?: unknown;
    label?: unknown;
    isMaxMode?: unknown;
    isDefaultNonMaxConfig?: unknown;
    isDefaultMaxConfig?: unknown;
    isDefaultNonMax?: unknown;
    isDefaultMax?: unknown;
  };
  const params = parseModelParamValues(rec.parameterValues ?? rec.parameters);
  if (!params) return null;
  const source = typeof rec.displayNameOutsidePicker === "string"
    ? rec.displayNameOutsidePicker
    : typeof rec.displayName === "string"
      ? rec.displayName
      : typeof rec.label === "string" ? rec.label : "";
  const label = (plain ? plainCursorDisplayName(source) : source.trim()).slice(0, 120);
  if (!label) return null;
  return {
    parameterValues: params,
    label,
    isMaxMode: rec.isMaxMode === true,
    isDefaultNonMax: rec.isDefaultNonMaxConfig === true || rec.isDefaultNonMax === true,
    isDefaultMax: rec.isDefaultMaxConfig === true || rec.isDefaultMax === true,
  };
}

function variantsFromCatalogItem(raw: unknown): CursorModelVariant[] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as { variants?: unknown }).variants;
  if (!Array.isArray(list)) return [];
  const out: CursorModelVariant[] = [];
  for (const item of list) {
    const variant = variantFromRecord(item, true);
    if (!variant) continue;
    out.push(variant);
    if (out.length >= 32) break;
  }
  return out;
}

function parseReportedVariants(raw: unknown): CursorModelVariant[] {
  if (!Array.isArray(raw)) return [];
  const out: CursorModelVariant[] = [];
  for (const item of raw) {
    const variant = variantFromRecord(item, true);
    if (!variant) continue;
    out.push(variant);
    if (out.length >= 32) break;
  }
  return out;
}

function parseOneParam(raw: unknown): CursorModelParam | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as { id?: unknown; label?: unknown; kind?: unknown; options?: unknown; defaultValue?: unknown };
  const id = cursorModelId(rec.id);
  if (!id || (rec.kind !== "toggle" && rec.kind !== "choice")) return null;
  if (!Array.isArray(rec.options)) return null;
  const options: CursorModelParamOption[] = [];
  const seen = new Set<string>();
  for (const option of rec.options) {
    if (!option || typeof option !== "object") continue;
    const value = cursorModelId((option as { value?: unknown }).value);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = plainLabel((option as { label?: unknown }).label, value);
    options.push({ value, label });
    if (options.length >= 20) break;
  }
  if (!options.length) return null;
  const fallback = options[0]!.value;
  const requested = cursorModelId(rec.defaultValue);
  return {
    id,
    label: plainLabel(rec.label, id),
    kind: rec.kind,
    options,
    defaultValue: requested && options.some((option) => option.value === requested) ? requested : fallback,
  };
}

export function parseModelChoices(raw: unknown): CursorModelChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: CursorModelChoice[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { id?: unknown; label?: unknown; params?: unknown };
    const id = cursorModelId(rec.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim().slice(0, 80) : id;
    const variants = parseReportedVariants((rec as { variants?: unknown }).variants);
    const params: CursorModelParam[] = [];
    const paramIds = new Set<string>();
    if (Array.isArray(rec.params)) {
      for (const param of rec.params) {
        const parsed = parseOneParam(param);
        if (!parsed || paramIds.has(parsed.id)) continue;
        paramIds.add(parsed.id);
        params.push(parsed);
        if (params.length >= 8) break;
      }
    }
    out.push({ id, label, params, ...(variants.length ? { variants } : {}) });
    if (out.length >= 80) break;
  }
  return out;
}

/** 请求里的参数列表。缺字段由调用方决定；给出的数组不合法时返回 null。 */
export function parseModelParamValues(raw: unknown): CursorModelParamValue[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CursorModelParamValue[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const id = cursorModelId((item as { id?: unknown }).id);
    const value = cursorModelId((item as { value?: unknown }).value);
    if (!id || !value || seen.has(id)) return null;
    seen.add(id);
    out.push({ id, value });
    if (out.length > 8) return null;
  }
  return out;
}

/**
 * 用这台 Cursor 报上来的定义补齐没选的层。
 * 未传参数时用该模型的默认档。多出来的层或非法值返回 null。
 */
export function resolveModelParams(
  model: CursorModelChoice,
  provided: CursorModelParamValue[] | undefined,
): CursorModelParamValue[] | null {
  const allowed = new Map(model.params.map((param) => [param.id, new Set(param.options.map((option) => option.value))]));
  const chosen = new Map<string, string>();
  for (const item of provided ?? []) {
    const values = allowed.get(item.id);
    if (!values || !values.has(item.value) || chosen.has(item.id)) return null;
    chosen.set(item.id, item.value);
  }
  return model.params.map((param) => ({ id: param.id, value: chosen.get(param.id) ?? param.defaultValue }));
}

/** 消息里带了参数就用那一组；没带则用这台 Cursor 上该模型的默认档。 */
export function modelParamsForSend(
  modelId: string,
  raw: unknown,
  catalog: CursorModelChoice[],
): CursorModelParamValue[] {
  if (raw !== undefined) {
    const parsed = parseModelParamValues(raw);
    if (parsed) return parsed;
  }
  const model = catalog.find((item) => item.id === modelId);
  return model ? model.params.map((param) => ({ id: param.id, value: param.defaultValue })) : [];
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
    const named = m as { clientDisplayName?: unknown; inputboxShortModelName?: unknown };
    const shortName = typeof named.inputboxShortModelName === "string" ? named.inputboxShortModelName.trim() : "";
    const clientName = typeof named.clientDisplayName === "string" ? named.clientDisplayName.trim() : "";
    const label = shortName || clientName || id;
    const variants = variantsFromCatalogItem(item);
    out.push({ id, label, params: paramsFromCatalogItem(item), ...(variants.length ? { variants } : {}) });
  }
  return out;
}

function composerConfig(storage: unknown): { modelName?: unknown; selectedModels?: unknown } | null {
  if (!storage || typeof storage !== "object") return null;
  const composer = (storage as { aiSettings?: { modelConfig?: { composer?: { modelName?: unknown; selectedModels?: unknown } } } })
    .aiSettings?.modelConfig?.composer;
  return composer && typeof composer === "object" ? composer : null;
}

export function composerSurfaceModel(storage: unknown): string | null {
  return cursorModelId(composerConfig(storage)?.modelName);
}

/** Composer 芯片正在用的模型和参数。参数跟 Cursor 弹层里选中的那一组。 */
export function composerSurfaceSelection(storage: unknown): { id: string; params: CursorModelParamValue[] } | null {
  const id = composerSurfaceModel(storage);
  if (!id) return null;
  const selected = composerConfig(storage)?.selectedModels;
  const list = Array.isArray(selected) ? selected : [];
  const hit = list.find((item) => !!item && typeof item === "object" && cursorModelId((item as { modelId?: unknown }).modelId) === id) ?? list[0];
  const raw = hit && typeof hit === "object" ? (hit as { parameters?: unknown }).parameters : undefined;
  return { id, params: composerParamValues(raw) };
}

function composerParamValues(raw: unknown): CursorModelParamValue[] {
  if (!Array.isArray(raw)) return [];
  const normalized = raw.map((item) => {
    if (!item || typeof item !== "object" || typeof (item as { value?: unknown }).value !== "boolean") return item;
    const value = (item as { value: boolean }).value;
    return { ...(item as object), value: value ? "true" : "false" };
  });
  return parseModelParamValues(normalized) ?? [];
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
  currentParams: CursorModelParamValue[];
} {
  const storage = readCursorUserStorage(dbPath);
  const selection = composerSurfaceSelection(storage);
  return { models: selectableModels(storage), current: selection?.id ?? null, currentParams: selection?.params ?? [] };
}
