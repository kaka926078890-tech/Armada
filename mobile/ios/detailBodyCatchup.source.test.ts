import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const api = readFileSync(join(import.meta.dir, "ArmadaRemote/RelayAPI.swift"), "utf8");
const screens = readFileSync(join(import.meta.dir, "ArmadaRemote/Screens.swift"), "utf8");

test("iOS refuses to glue prior body when terminal hasFinalText is false", () => {
  expect(api).toMatch(/if !incoming\.isLive, incoming\.hasFinalText == false \{ return incoming \}/);
  expect(api).toMatch(/detailBodyCatchupShouldContinue/);
  expect(api).toMatch(/detailBodyCatchupDelaysMs/);
});

test("iOS detail starts body catchup on reload edges", () => {
  expect(screens).toMatch(/refreshDetailBodyCatchup/);
  expect(screens).toMatch(/bodyCatchupTask/);
  expect(screens).toMatch(/detailShouldReload\(local: local, streamed: next\)/);
});
