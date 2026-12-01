/**
 * Cursor 桌面 Composer 按钮的文案。
 * `ModelPickerTrigger` 的 `Bzt`：先按参数找到变体，再用
 * `displayNameOutsidePicker`，没有才退回 `displayName`。
 * 变体对不上时用 `Nzt` 的默认变体。多选时的 ` + N` 这里没有。
 */

export type TriggerParam = { id: string; value: string };

export type TriggerVariant = {
  parameterValues: TriggerParam[];
  /** 已经去掉 HTML 和零宽字符的 displayNameOutsidePicker。 */
  label: string;
  isMaxMode: boolean;
  isDefaultNonMax: boolean;
  isDefaultMax: boolean;
};

export function plainCursorDisplayName(raw: string): string {
  return raw.replace(/<[^>]*>/g, " ").replace(/[\u200B\uFEFF]/g, "").replace(/\s+/g, " ").trim();
}

function sameParams(variant: TriggerParam[], given: TriggerParam[]): boolean {
  return variant.length === given.length && variant.every((item) => given.some((other) => other.id === item.id && other.value === item.value));
}

/** 和 `variants.find(EGn)` 一样，取目录里第一条参数完全相同的变体。 */
export function resolveTriggerVariant(variants: TriggerVariant[], parameters: TriggerParam[], maxMode = false): TriggerVariant | undefined {
  const exact = variants.find((variant) => sameParams(variant.parameterValues, parameters));
  if (exact) return exact;
  return variants.find((variant) => maxMode ? variant.isDefaultMax : variant.isDefaultNonMax)
    ?? variants.find((variant) => maxMode ? variant.isMaxMode : !variant.isMaxMode)
    ?? variants[0];
}

export function composerTriggerLabel(
  model: { id: string; label: string; variants?: TriggerVariant[] },
  parameters: TriggerParam[],
  maxMode = false,
): string {
  const variant = resolveTriggerVariant(model.variants ?? [], parameters, maxMode);
  if (variant?.label) return variant.label;
  return model.label.trim() || model.id;
}

/** 参数本身已经是某一条变体时直接用。否则用目录默认值补齐后再对。 */
export function parametersForTrigger(
  model: { params?: { id: string; defaultValue: string }[]; variants?: TriggerVariant[] },
  values: Record<string, string>,
): TriggerParam[] {
  const listed = Object.entries(values).flatMap(([id, value]) => id && value ? [{ id, value }] : []);
  if ((model.variants ?? []).some((variant) => sameParams(variant.parameterValues, listed))) return listed;
  return (model.params ?? []).map((param) => ({ id: param.id, value: values[param.id] ?? param.defaultValue }));
}
