import { describe, expect, test } from "bun:test";
import { composerSurfaceModel, cursorModelId, parseModelChoices, selectableModels } from "../src/cursorModels";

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
      { id: "default", label: "Auto" },
      { id: "grok-4.7", label: "Grok 4.7" },
      { id: "composer-2.5", label: "Composer 2.5" },
    ]);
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
      { id: "grok-4.7", label: "Grok 4.7" },
      { id: "default", label: "default" },
    ]);
  });

  test("composerSurfaceModel reads the composer surface", () => {
    expect(composerSurfaceModel({
      aiSettings: { modelConfig: { composer: { modelName: "grok-4.7" } } },
    })).toBe("grok-4.7");
    expect(composerSurfaceModel({})).toBeNull();
  });
});
