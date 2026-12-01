import { describe, expect, test } from "bun:test";
import { composerSurfaceModel, composerSurfaceSelection, cursorModelId, parseModelChoices, parseModelParamValues, resolveModelParams, selectableModels } from "../src/cursorModels";
import { composerTriggerLabel } from "../src/modelTriggerLabel";

describe("selectableModels", () => {
  test("keeps default-on models and ones the user turned on", () => {
    const models = selectableModels({
      availableDefaultModels2: [
        { name: "default", clientDisplayName: "Auto", defaultOn: true },
        { name: "grok-4.7", clientDisplayName: "Grok 4.7", defaultOn: true },
        { name: "composer-2.5", clientDisplayName: "Composer 2.5", defaultOn: false },
        { name: "kimi-k3", clientDisplayName: "Kimi K3", defaultOn: false },
        { name: "hidden", clientDisplayName: "Hidden", defaultOn: false },
        { name: "cmdk-only", clientDisplayName: "Cmd K", defaultOn: true, onlySupportsCmdK: true },
        { name: "long", clientDisplayName: "Long", defaultOn: true, isLongContextOnly: true },
        { name: "off", clientDisplayName: "Off", defaultOn: true },
      ],
      aiSettings: {
        modelOverrideEnabled: ["composer-2.5"],
        modelOverrideDisabled: ["off"],
      },
    });
    expect(models).toEqual([
      { id: "default", label: "Auto", params: [] },
      { id: "grok-4.7", label: "Grok 4.7", params: [] },
      { id: "composer-2.5", label: "Composer 2.5", params: [] },
    ]);
  });

  test("reads Fast, Context and Effort from the catalog default variant", () => {
    const [grok] = selectableModels({
      availableDefaultModels2: [{
        name: "grok-4.7",
        clientDisplayName: "Grok 4.7",
        defaultOn: true,
        parameterDefinitions: [
          {
            id: "context",
            name: "Context",
            parameterType: { enumParameter: { values: [
              { value: "256k", displayName: "256K" },
              { value: "500k", displayName: "500K" },
            ] } },
          },
          {
            id: "reasoning_effort",
            name: "Effort",
            parameterType: { enumParameter: { values: [
              { value: "low", displayName: "Low" },
              { value: "high", displayName: "High" },
            ] } },
          },
          {
            id: "fast",
            name: "Fast",
            parameterType: { booleanParameter: { values: [{ value: "false" }, { value: "true", displayName: "Fast" }] } },
          },
        ],
        variants: [
          { parameters: [
            { id: "context", value: "256k" },
            { id: "reasoning_effort", value: "high" },
            { id: "fast", value: "true" },
          ], isDefaultNonMaxConfig: true },
        ],
      }],
    });
    expect(grok?.params.map((param) => param.id)).toEqual(["fast", "context", "reasoning_effort"]);
    expect(grok?.params.map((param) => param.defaultValue)).toEqual(["true", "256k", "high"]);
    expect(grok?.params[0]).toMatchObject({ kind: "toggle", label: "Fast" });
    expect(resolveModelParams(grok!, undefined)).toEqual([
      { id: "fast", value: "true" },
      { id: "context", value: "256k" },
      { id: "reasoning_effort", value: "high" },
    ]);
    expect(resolveModelParams(grok!, [{ id: "fast", value: "false" }])).toEqual([
      { id: "fast", value: "false" },
      { id: "context", value: "256k" },
      { id: "reasoning_effort", value: "high" },
    ]);
    expect(resolveModelParams(grok!, [{ id: "fast", value: "nope" }])).toBeNull();
    expect(parseModelParamValues([{ id: "fast", value: "false" }])).toEqual([{ id: "fast", value: "false" }]);
    expect(parseModelParamValues([{ id: "fast", value: "false" }, { id: "fast", value: "true" }])).toBeNull();
  });

  test("rejects a model id that is not a catalog slug", () => {
    expect(cursorModelId("grok-4.7")).toBe("grok-4.7");
    expect(cursorModelId(" default ")).toBe("default");
    expect(cursorModelId("../x")).toBeNull();
    expect(cursorModelId("")).toBeNull();
  });

  test("parseModelChoices drops duplicates and bad ids", () => {
    expect(parseModelChoices([
      { id: "grok-4.7", label: "Grok 4.7" },
      { id: "grok-4.7", label: "again" },
      { id: "no spaces", label: "Bad" },
      { id: "default" },
    ])).toEqual([
      { id: "grok-4.7", label: "Grok 4.7", params: [] },
      { id: "default", label: "default", params: [] },
    ]);
  });

  test("composer trigger uses the catalog variant name, not a rebuilt suffix", () => {
    const [grok, opus] = selectableModels({
      availableDefaultModels2: [
        {
          name: "grok-4.7",
          clientDisplayName: "Grok 4.7",
          inputboxShortModelName: "Grok 4.7",
          defaultOn: true,
          variants: [
            {
              parameterValues: [{ id: "context", value: "256k" }, { id: "reasoning_effort", value: "low" }, { id: "fast", value: "true" }],
              displayNameOutsidePicker: "Grok 4.7 <span style=\"color: var(--cursor-text-tertiary);\"> Low Fast\u200b\u200b</span>",
              isMaxMode: false,
            },
            {
              parameterValues: [{ id: "context", value: "500k" }, { id: "reasoning_effort", value: "low" }, { id: "fast", value: "true" }],
              displayNameOutsidePicker: "Grok 4.7 <span style=\"color: var(--cursor-text-tertiary);\"> Low Fast\u200b\u200b</span>",
              isMaxMode: true,
            },
          ],
        },
        {
          name: "claude-opus-4-5",
          clientDisplayName: "Claude Opus 4.5",
          defaultOn: true,
          variants: [{
            parameterValues: [{ id: "thinking", value: "false" }],
            displayNameOutsidePicker: "Claude Opus 4.5 <span style=\"color: var(--cursor-text-tertiary);\">No Thinking</span>",
            isDefaultNonMaxConfig: true,
          }],
        },
      ],
    });
    expect(composerTriggerLabel(grok!, [
      { id: "fast", value: "true" },
      { id: "reasoning_effort", value: "low" },
      { id: "context", value: "256k" },
    ])).toBe("Grok 4.7 Low Fast");
    expect(composerTriggerLabel(opus!, [{ id: "thinking", value: "false" }])).toBe("Claude Opus 4.5 No Thinking");
    expect(composerTriggerLabel(opus!, [])).toBe("Claude Opus 4.5 No Thinking");
    const reported = parseModelChoices([{ id: "grok-4.7", label: "Grok 4.7", params: [], variants: grok?.variants }]);
    expect(reported[0]?.variants?.[0]?.label).toBe("Grok 4.7 Low Fast");
  });

  test("composerSurfaceModel reads the composer surface", () => {
    expect(composerSurfaceModel({
      aiSettings: { modelConfig: { composer: { modelName: "grok-4.7" } } },
    })).toBe("grok-4.7");
    expect(composerSurfaceModel({})).toBeNull();
    expect(composerSurfaceSelection({
      aiSettings: { modelConfig: { composer: {
        modelName: "grok-4.7",
        selectedModels: [{ modelId: "grok-4.7", parameters: [{ id: "fast", value: true }] }],
      } } },
    })?.params).toEqual([{ id: "fast", value: "true" }]);
    expect(composerSurfaceSelection({
      aiSettings: { modelConfig: { composer: {
        modelName: "grok-4.7",
        selectedModels: [{ modelId: "grok-4.7", parameters: [
          { id: "context", value: "256k" },
          { id: "reasoning_effort", value: "low" },
          { id: "fast", value: "true" },
        ] }],
      } } },
    })).toEqual({
      id: "grok-4.7",
      params: [
        { id: "context", value: "256k" },
        { id: "reasoning_effort", value: "low" },
        { id: "fast", value: "true" },
      ],
    });
  });
});
