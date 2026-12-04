import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { effortStrength, orderEffortOptions } from "./effort-levels";
      export { adminReasoningLabel, reasoningLevels } from "../admin/admin-model-capability-data";
      export { controlValue, controlValueLabel, selectedControls } from "./composer-model";
      export { savedPayload, temporaryPayload } from "../chat/runtime/request";
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { adminReasoningLabel, controlValue, controlValueLabel, effortStrength, orderEffortOptions, reasoningLevels, savedPayload, selectedControls, temporaryPayload } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

test("known levels only change visual order and keep their names and request values", () => {
  const custom = { value: "Provider/Deep", label: "深度模式" };
  const source = [{ value: "max" }, custom, { value: "xhigh" }, { value: "high" }, { value: "auto" }];
  const options = orderEffortOptions(source);
  assert.deepEqual(options.map(({ value }) => value), ["auto", "Provider/Deep", "high", "xhigh", "max"]);
  assert.deepEqual(source.map(({ value }) => value), ["max", "Provider/Deep", "xhigh", "high", "auto"]);
  assert.equal(options[1], custom);

  const control = { id: "reasoning", kind: "reasoning", type: "select", default: "xhigh", options };
  assert.equal(controlValue(control, {}), "xhigh");
  assert.equal(controlValueLabel(control, null), "默认");
  for (const [value, label] of [["auto", "自动"], ["Provider/Deep", "深度模式"], ["high", "高"], ["xhigh", "极高"], ["max", "Max"]]) {
    assert.equal(controlValueLabel(control, value), label);
    const controls = selectedControls([control], { reasoning: value });
    assert.equal(controlValue(control, controls), value);
    const input = { content: "question", controls, temporaryAttachments: [] };
    assert.equal(savedPayload(input, "model", "run", { parent: "" }).controls.reasoning, value);
    assert.equal(temporaryPayload(input, "model", "session", "run", [], new Map()).payload.controls.reasoning, value);
  }
});

test("administrator level names match both Web locales while the native chat uses its own labels", async () => {
  for (const locale of ["zh-CN", "en-US"]) {
    const file = new URL(`../../../web/i18n/messages/${locale}/common.json`, import.meta.url);
    const { reasoningEffort } = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(reasoningLevels.map(adminReasoningLabel), reasoningLevels.map(value => reasoningEffort.levels[value]));
  }
  const options = reasoningLevels.map(value => ({ value, label: adminReasoningLabel(value) }));
  const control = { kind: "reasoning", options };
  assert.deepEqual(reasoningLevels.map(value => controlValueLabel(control, value)),
    ["关闭", "最小", "低", "中", "高", "极高", "Max", "Ultra"]);
  assert.equal(controlValueLabel(control, "off"), "关闭");
});

test("High, XHigh and Max retain distinct strengths across models", () => {
  const complete = ["auto", "high", "xhigh", "max", "ultra"].map((value) => ({ value }));
  const strengths = complete.map((option, index) => {
    const strength = effortStrength(complete, index);
    assert.equal(effortStrength([option], 0), strength);
    return strength;
  });
  assert.equal(strengths[0], 0);
  assert.ok(strengths.every((strength, index) => index === 0 || strength > strengths[index - 1]));

  const custom = [{ value: "high" }, { value: "Provider/Deep" }, { value: "max" }];
  const strength = effortStrength(custom, 1);
  assert.ok(strength > strengths[1] && strength < strengths[3]);
  assert.equal(effortStrength(complete, -1), 0);
});
