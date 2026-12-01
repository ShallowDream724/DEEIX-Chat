import assert from "node:assert/strict";
import test from "node:test";
import { compactModelLabels } from "./compact-label.ts";

test("families reduce to versions and meaningful tiers beside an icon", () => {
  const rows = [
    [{ id: "openai/gpt-6-2-sol", name: "openai/gpt-6-2-sol" }, "6.2 Sol"],
    [{ id: "google/gemini-3.1-pro" }, "3.1 Pro"],
    [{ id: "anthropic/claude-sonnet-4-6" }, "4.6 Sonnet"],
    [{ id: "~anthropic/claude-fable-latest", name: "Anthropic: Claude Fable Latest" }, "Fable Latest"],
    [{ id: "deepseek/deepseek-v4.1-flash-1017:batch", name: "DeepSeek: DeepSeek V4.1 Flash 1017 (batch)" }, "V4.1 Flash 1017 Batch"],
    [{ id: "qwen/qwen3.8-max-0902", name: "Qwen: Qwen3.8 Max (0902)" }, "3.8 Max 0902"],
    [{ id: "meta-llama/llama-3.3-70b-instruct" }, "3.3 70B Instruct"],
    [{ id: "mistralai/mistral-medium-3-5", name: "Mistral: Mistral Medium 3.5" }, "Medium 3.5"],
    [{ id: "x-ai/grok-4.7:batch" }, "Grok 4.7 Batch"],
    [{ id: "openai/gpt-5.2" }, "GPT 5.2"],
  ];
  assert.deepEqual(compactModelLabels(rows.map(([row]) => row)), rows.map(([, label]) => label));
});

test("catalog spellings, alternative image names, snapshots and route-only qualifiers survive", () => {
  const rows = [
    [{ id: "google/gemini-3.1-flash-image", name: "Google: Nano Banana 2 (Gemini 3.1 Flash Image)" }, "Nano Banana 2"],
    [{ id: "google/gemini-3.1-flash-image-preview", name: "Google: Nano Banana 2 (Gemini 3.1 Flash Image Preview)" }, "Nano Banana 2 Preview"],
    [{ id: "google/gemini-3.1-pro-preview-customtools", name: "Google: Gemini 3.1 Pro Preview Custom Tools" }, "3.1 Pro Prev Tools"],
    [{ id: "qwen/qwen3.5-flash-02-23", name: "Qwen: Qwen3.5-Flash" }, "3.5 Flash 02-23"],
    [{ id: "openai/gpt-4o-2024-11-20", name: "OpenAI: GPT-4o (2024-11-20)" }, "GPT 4o 2024-11-20"],
    [{ id: "cohere/command-r-plus-08-2024", name: "Cohere: Command R+ (08-2024)" }, "Command R+ 08-2024"],
    [{ id: "custom/zed-128k-thinking:free", name: "Zed" }, "Zed 128K Thinking Free"],
    [{ id: "custom/zed-budget-32768", name: "Zed" }, "Zed Budget 32768"],
    [{ id: "kt/midm-k-3.0-pro", name: "KT: Mi:dm K 3.0 Pro" }, "Mi:dm K 3.0 Pro"],
  ];
  assert.deepEqual(compactModelLabels(rows.map(([row]) => row)), rows.map(([, label]) => label));
});

test("shared titles get readable route hints while aliases and existing labels retain priority", () => {
  const models = [
    { id: "a/service-red", name: "Service" },
    { id: "b/service-blue", name: "Service" },
    { id: "personal/custom", name: "Runtime Container", alias: "Service" },
    { id: "personal/favorite", alias: "Service · Red" },
    { id: "google/gemini-3.8-flash" }, { id: "qwen/qwen3.8-flash" },
    { id: "unchanged/zen", alias: "  我的助手  " },
  ];
  const labels = compactModelLabels(models);
  assert.equal(labels[1], "Service · Blue");
  assert.deepEqual(labels.slice(2), ["Service", "Service · Red", "3.8 Flash", "Qwen 3.8 Flash", "我的助手"]);
  assert.equal(new Set(labels.map(label => label.toLowerCase())).size, models.length);
  assert.deepEqual(compactModelLabels([...models].reverse()).reverse(), labels);
  const aliases = compactModelLabels([{ id: "a", alias: "My  Model" }, { id: "b", alias: "Ｍｙ Model" }]);
  assert.equal(new Set(aliases.map(label => label.normalize("NFKC").replace(/\s+/g, " ").toLowerCase())).size, 2);
});

test("long names and aliases fit a narrow chip across scripts and retain readable ends", () => {
  const ids = ["one", "two", "three"];
  const alias = "这是一个很长很长的模型应用场景中文名称甲乙丙丁";
  const labels = compactModelLabels(ids.map(id => ({ id, alias })));
  assert.equal(new Set(labels).size, 3);
  for (const label of labels) {
    const columns = Array.from(label).reduce((total, char) => total + (/\p{Script=Han}/u.test(char) ? 2 : 1), 0);
    assert.ok(columns <= 22, label);
    assert.ok(label.startsWith("这"));
  }
  assert.ok(labels[0].endsWith("丙丁"));
});
