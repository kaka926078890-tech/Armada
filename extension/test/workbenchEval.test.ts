import { describe, expect, test } from "bun:test";
import { evaluateInWorkbench, isWorkbenchUrl, workbenchEvalAvailable } from "../src/workbenchEval";

describe("workbench eval", () => {
  test("a workbench page url is recognized", () => {
    expect(isWorkbenchUrl("vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html")).toBe(true);
    expect(isWorkbenchUrl("https://example.com")).toBe(false);
  });

  test("without a workbench page handle the ask page is unreachable", async () => {
    expect(workbenchEvalAvailable()).toBe(false);
    await expect(evaluateInWorkbench("1+1")).rejects.toThrow("ASK_PAGE_UNREACHABLE");
  });
});
