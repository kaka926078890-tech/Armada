import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { composerTriggerLabel, parametersForTrigger } from "../../../../extension/src/modelTriggerLabel";
import type { Machine } from "../types";

export type ModelOption = NonNullable<Machine["models"]>[number];
type ModelParam = NonNullable<ModelOption["params"]>[number];

const EFFORT_IDS = new Set(["reasoning_effort", "effort", "reasoning"]);

function paramRecord(params?: { id: string; value: string }[] | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const param of params ?? []) out[param.id] = param.value;
  return out;
}

/** 没选模型时跟 Cursor 芯片一样：模型名，加上 Effort，Fast 打开时再带 Fast。不知道时仍是「当前模型」。 */
export function currentModelTitle(
  models: ModelOption[],
  currentId?: string | null,
  values: Record<string, string> = {},
): string {
  const id = currentId?.trim() ?? "";
  if (!id) return "当前模型";
  if (!models.some((item) => item.id === id)) return id;
  return modelChipLabel(models, id, values);
}

export function selectedModelParams(
  models: ModelOption[],
  modelId: string,
  values: Record<string, string>,
): { id: string; value: string }[] | undefined {
  const model = models.find((item) => item.id === modelId);
  if (!model?.params?.length) return undefined;
  return model.params.map((param) => ({
    id: param.id,
    value: values[param.id] ?? param.defaultValue,
  }));
}

/** 芯片文案跟 Cursor 的 ModelPickerTrigger 一样：用变体的 displayNameOutsidePicker。没有变体时才拼 Effort 和 Fast。 */
export function modelChipLabel(
  models: ModelOption[],
  modelId: string,
  values: Record<string, string>,
  currentId?: string | null,
  currentValues: Record<string, string> = {},
): string {
  const model = models.find((item) => item.id === modelId);
  if (!model) return currentModelTitle(models, currentId, currentValues);
  if (model.variants?.length) return composerTriggerLabel(model, parametersForTrigger(model, values));
  const parts = [model.label];
  for (const param of model.params ?? []) {
    if (!EFFORT_IDS.has(param.id)) continue;
    const value = values[param.id] ?? param.defaultValue;
    const label = param.options.find((option) => option.value === value)?.label;
    if (label) parts.push(label);
  }
  const fast = (model.params ?? []).find((param) => param.id === "fast");
  if (fast && (values[fast.id] ?? fast.defaultValue) === "true") {
    parts.push(fast.options.find((option) => option.value === "true")?.label || "Fast");
  }
  return parts.join(" ");
}

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronDown() {
  return (
    <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function rowClass(extra = "") {
  return `flex h-9 w-full items-center justify-between gap-3 rounded-md px-2 text-left text-[13px] hover:bg-muted ${extra}`;
}

let menuActedAt = 0;
function press(event: { preventDefault: () => void; stopPropagation: () => void }, run: () => void) {
  event.preventDefault();
  event.stopPropagation();
  const now = Date.now();
  if (now - menuActedAt < 350) return;
  menuActedAt = now;
  run();
}

export function ModelChoice({
  models,
  modelId,
  values,
  currentModel,
  currentModelParams,
  onModel,
  onValue,
}: {
  models: ModelOption[];
  modelId: string;
  values: Record<string, string>;
  currentModel?: string | null;
  currentModelParams?: { id: string; value: string }[] | null;
  onModel: (id: string) => void;
  onValue: (id: string, value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<"root" | "model" | string>("root");
  const [box, setBox] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const model = models.find((item) => item.id === modelId);
  const params = model?.params ?? [];

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!models.length) return null;

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const above = rect.top > 240;
    setBox({ left: rect.left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  };

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setPanel("root");
    place();
    setOpen(true);
  };

  const using = currentModelTitle(models, currentModel, paramRecord(currentModelParams));
  const paramValue = (param: ModelParam) => values[param.id] ?? param.defaultValue;
  const paramLabel = (param: ModelParam) => param.options.find((option) => option.value === paramValue(param))?.label ?? paramValue(param);

  const menu = open && box && typeof document !== "undefined" ? createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="模型"
      data-model-menu=""
      className="pointer-events-auto fixed z-[80] w-60 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      style={box.above
        ? { left: box.left, top: box.top, transform: "translateY(-100%)" }
        : { left: box.left, top: box.top }}
    >
      {panel === "root" ? (
        <>
          {params.map((param) => param.kind === "toggle" ? (
            <div key={param.id} className={rowClass()}>
              <span>{param.label}</span>
              <button
                type="button"
                role="switch"
                aria-label={param.label}
                aria-checked={paramValue(param) === "true"}
                onPointerDown={(event) => press(event, () => onValue(param.id, paramValue(param) === "true" ? "false" : "true"))}
                onClick={(event) => press(event, () => onValue(param.id, paramValue(param) === "true" ? "false" : "true"))}
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${paramValue(param) === "true" ? "bg-foreground" : "bg-muted-foreground/30"}`}
              >
                <span className={`absolute top-0.5 size-4 rounded-full bg-background shadow ${paramValue(param) === "true" ? "left-4" : "left-0.5"}`} />
              </button>
            </div>
          ) : (
            <button key={param.id} type="button" className={rowClass()} onPointerDown={(event) => press(event, () => setPanel(param.id))} onClick={(event) => press(event, () => setPanel(param.id))}>
              <span>{param.label}</span>
              <span className="flex items-center gap-1 text-muted-foreground">
                {paramLabel(param)}
                <Chevron />
              </span>
            </button>
          ))}
          {params.length > 0 && <div className="my-1 h-px bg-border" />}
          <button type="button" className={rowClass()} onPointerDown={(event) => press(event, () => setPanel("model"))} onClick={(event) => press(event, () => setPanel("model"))}>
            <span>Model</span>
            <span className="flex items-center gap-1 text-muted-foreground">
              {model?.label ?? using}
              <Chevron />
            </span>
          </button>
        </>
      ) : (
        <OptionList
          title={panel === "model" ? "Model" : params.find((param) => param.id === panel)?.label ?? "选项"}
          options={panel === "model"
            ? [{ value: "", label: using }, ...models.map((item) => ({ value: item.id, label: item.label }))]
            : (params.find((param) => param.id === panel)?.options ?? [])}
          selected={panel === "model" ? modelId : (params.find((param) => param.id === panel) ? paramValue(params.find((param) => param.id === panel)!) : "")}
          onBack={() => setPanel("root")}
          onPick={(value) => {
            if (panel === "model") {
              onModel(value);
              setPanel("root");
              if (!value) setOpen(false);
              return;
            }
            onValue(panel, value);
            setPanel("root");
          }}
        />
      )}
    </div>,
    document.body,
  ) : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="inline-flex h-7 max-w-[16rem] items-center gap-1 rounded-full border border-border bg-background px-2.5 text-[13px] text-foreground hover:bg-muted"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="模型"
        onClick={toggle}
      >
        <span className="truncate">{modelChipLabel(models, modelId, values, currentModel, paramRecord(currentModelParams))}</span>
        <ChevronDown />
      </button>
      {menu}
    </>
  );
}

function OptionList({
  title,
  options,
  selected,
  onBack,
  onPick,
}: {
  title: string;
  options: { value: string; label: string }[];
  selected: string;
  onBack: () => void;
  onPick: (value: string) => void;
}) {
  return (
    <div className="max-h-64 overflow-y-auto">
      <button type="button" className={rowClass("text-muted-foreground")} onPointerDown={(event) => press(event, onBack)} onClick={(event) => press(event, onBack)}>
        <span className="flex items-center gap-1"><span className="rotate-180"><Chevron /></span>{title}</span>
      </button>
      {options.map((option) => (
        <button key={option.value || "current"} type="button" className={rowClass()} onPointerDown={(event) => press(event, () => onPick(option.value))} onClick={(event) => press(event, () => onPick(option.value))}>
          <span className="truncate">{option.label}</span>
          {option.value === selected ? <Check /> : <span className="size-3.5" />}
        </button>
      ))}
    </div>
  );
}
