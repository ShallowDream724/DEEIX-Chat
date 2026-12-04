import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { effortStrength, orderEffortOptions } from "./effort-levels";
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
const { controlValue, controlValueLabel, effortStrength, orderEffortOptions, savedPayload, selectedControls, temporaryPayload } =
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
  assert.equal(controlValueLabel({ ...control, options: [{ value: "max", label: "最大" }] }, "max"), "最大");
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
