import assert from "node:assert/strict";
import test from "node:test";
import {
  cameraControlNumberIsValid, cameraHistoryEdgeIsValid, cameraModelOptions, readCameraModeOptions,
  resetCameraModelOptions, setCameraMCPTools,
} from "./camera-settings.ts";

test("an explanation tier only exposes declared model tools on its available protocols", () => {
  const model = {
    protocolsJSON: '["gemini_interactions"]',
    capabilitiesJSON: JSON.stringify({ nativeTools: [
      { key: "google.google_search", payload: { searchBudget: 3 } },
      { key: "openai.web_search" },
      { key: "google.url_context", enabled: false },
    ] }),
    controls: [
      { id: "temperature", protocols: ["gemini_interactions"] },
      { id: "frequency_penalty", protocols: ["openai_responses"] },
    ],
  };
  const catalog = [
    { toolKey: "google.google_search", protocol: "gemini_interactions", payload: { type: "google_search" } },
    { toolKey: "google.url_context", protocol: "gemini_interactions", payload: { type: "url_context" } },
    { toolKey: "openai.web_search", protocol: "openai_responses", payload: { type: "web_search" } },
  ];
  const { controls, tools } = cameraModelOptions(model, catalog);
  assert.deepEqual(controls.map(({ id }) => id), ["temperature"]);
  assert.deepEqual(tools.map(({ payload }) => payload), [{ type: "google_search", searchBudget: 3 }]);
  assert.deepEqual(cameraModelOptions({ ...model, protocolsJSON: '["chat01"]' }, catalog), { controls: [], tools: [] });
});

test("changing the explanation model clears model overrides and keeps MCP policy", () => {
  const previous = {
    controls: { reasoning: "high" },
    tools: [{ type: "code_interpreter" }],
    mcpToolIDs: [33, 45],
    searchMCPToolID: 33,
  };
  assert.deepEqual(JSON.parse(resetCameraModelOptions(JSON.stringify(previous))), { mcpToolIDs: [33, 45], searchMCPToolID: 33 });
  assert.deepEqual(JSON.parse(resetCameraModelOptions('{"mcpToolIDs":[]}')), { mcpToolIDs: [] });
  const options = readCameraModeOptions(JSON.stringify(previous));
  assert.equal(setCameraMCPTools(options, undefined).searchMCPToolID, 33);
  assert.equal(setCameraMCPTools(options, [45]).searchMCPToolID, undefined);
});

test("history size and model parameter inputs validate before saving across clients", () => {
  for (const value of ["", "1024", "2560", "4096"]) assert.ok(cameraHistoryEdgeIsValid(value));
  for (const value of ["0", "1023", "4097", "2560.5", "2e3"]) assert.ok(!cameraHistoryEdgeIsValid(value));
  const control = { integer: false, min: 0.1, max: 1, step: 0.1 };
  for (const value of ["", "0.1", "0.3", "1"]) assert.ok(cameraControlNumberIsValid(control, value));
  for (const value of ["0", "0.15", "1.1", "x"]) assert.ok(!cameraControlNumberIsValid(control, value));
});
