import type { Machine } from "../types";

export type ModelOption = NonNullable<Machine["models"]>[number];

const fieldClass = "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none focus-visible:border-ring";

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

export function ModelChoice({
  models,
  modelId,
  values,
  onModel,
  onValue,
}: {
  models: ModelOption[];
  modelId: string;
  values: Record<string, string>;
  onModel: (id: string) => void;
  onValue: (id: string, value: string) => void;
}) {
  if (!models.length) return null;
  const model = models.find((item) => item.id === modelId);
  return (
    <div className="flex flex-col gap-2">
      <select value={modelId} onChange={(e) => onModel(e.target.value)} className={fieldClass} aria-label="模型">
        <option value="">当前模型</option>
        {models.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      {(model?.params ?? []).map((param) => {
        const value = values[param.id] ?? param.defaultValue;
        if (param.kind === "toggle") {
          return (
            <label key={param.id} className="flex h-8 items-center justify-between rounded-lg border border-input bg-background px-2.5 text-[13px]">
              <span>{param.label}</span>
              <input
                type="checkbox"
                role="switch"
                aria-label={param.label}
                checked={value === "true"}
                onChange={(e) => onValue(param.id, e.target.checked ? "true" : "false")}
              />
            </label>
          );
        }
        return (
          <label key={param.id} className="flex items-center gap-2 text-[13px]">
            <span className="w-16 shrink-0 text-muted-foreground">{param.label}</span>
            <select
              aria-label={param.label}
              value={value}
              onChange={(e) => onValue(param.id, e.target.value)}
              className={fieldClass}
            >
              {param.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        );
      })}
    </div>
  );
}
