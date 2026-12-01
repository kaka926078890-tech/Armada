import { describe, expect, test } from "bun:test";
import { currentModelTitle, modelChipLabel, type ModelOption } from "../src/components/ModelChoice";

const grok: ModelOption = {
  id: "grok-4.7",
  label: "Grok 4.7",
  params: [
    { id: "fast", label: "Fast", kind: "toggle", options: [{ value: "false", label: "关" }, { value: "true", label: "Fast" }], defaultValue: "true" },
    { id: "context", label: "Context", kind: "choice", options: [{ value: "256k", label: "256K" }, { value: "500k", label: "500K" }], defaultValue: "256k" },
    { id: "reasoning_effort", label: "Effort", kind: "choice", options: [{ value: "high", label: "High" }, { value: "low", label: "Low" }], defaultValue: "high" },
  ],
};

describe("modelChipLabel", () => {
  test("matches the Cursor chip: model, effort, and Fast only when it is on", () => {
    expect(modelChipLabel([grok], "", {})).toBe("当前模型");
    expect(currentModelTitle([grok], "grok-4.7", { reasoning_effort: "low", fast: "true" })).toBe("Grok 4.7 Low Fast");
    expect(modelChipLabel([grok], "", {}, "grok-4.7", { reasoning_effort: "low", fast: "true" })).toBe("Grok 4.7 Low Fast");
    expect(currentModelTitle([grok], "not-listed")).toBe("not-listed");
    expect(modelChipLabel([grok], "grok-4.7", { fast: "false", reasoning_effort: "high" })).toBe("Grok 4.7 High");
    expect(modelChipLabel([grok], "grok-4.7", { fast: "true", reasoning_effort: "high", context: "500k" })).toBe("Grok 4.7 High Fast");
    const baked: ModelOption = {
      ...grok,
      variants: [{
        parameterValues: [
          { id: "context", value: "256k" },
          { id: "reasoning_effort", value: "low" },
          { id: "fast", value: "true" },
        ],
        label: "Grok 4.7 Low Fast",
        isMaxMode: false,
        isDefaultNonMax: false,
        isDefaultMax: false,
      }],
    };
    expect(modelChipLabel([baked], "grok-4.7", { reasoning_effort: "low", fast: "true", context: "256k" })).toBe("Grok 4.7 Low Fast");
    const opus: ModelOption = {
      id: "claude-opus-4-5",
      label: "Claude Opus 4.5",
      params: [{ id: "thinking", label: "Thinking", kind: "toggle", options: [{ value: "false", label: "关" }, { value: "true", label: "开" }], defaultValue: "false" }],
      variants: [{
        parameterValues: [{ id: "thinking", value: "false" }],
        label: "Claude Opus 4.5 No Thinking",
        isMaxMode: false,
        isDefaultNonMax: true,
        isDefaultMax: false,
      }],
    };
    expect(modelChipLabel([opus], "", {}, "claude-opus-4-5", { thinking: "false" })).toBe("Claude Opus 4.5 No Thinking");
  });
});
