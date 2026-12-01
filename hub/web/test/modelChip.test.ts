import { describe, expect, test } from "bun:test";
import { modelChipLabel, type ModelOption } from "../src/components/ModelChoice";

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
    expect(modelChipLabel([grok], "grok-4.7", { fast: "false", reasoning_effort: "high" })).toBe("Grok 4.7 High");
    expect(modelChipLabel([grok], "grok-4.7", { fast: "true", reasoning_effort: "high", context: "500k" })).toBe("Grok 4.7 High Fast");
  });
});
