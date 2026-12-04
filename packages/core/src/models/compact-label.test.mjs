import assert from "node:assert/strict";
import test from "node:test";
import { compactModelLabels } from "./compact-label.ts";

test("families reduce to versions and meaningful tiers beside an icon", () => {
  const rows = [
    [{ id: "openai/gpt-6-2-sol", name: "openai/gpt-6-2-sol" }, "6.2 Sol"],
    [{ id: "GPT-6.2 Astra", name: "GPT-6.2 Astra" }, "6.2 Astra"],
    [{ id: "gpt-6-2-sol" }, "6.2 Sol"],
    [{ id: "deployment-1", name: "Gemini 3.1 Pro" }, "3.1 Pro"],
    [{ id: "google/gemini-3.1-pro" }, "3.1 Pro"],
    [{ id: "anthropic/claude-sonnet-4-6" }, "4.6 Sonnet"],
    [{ id: "~anthropic/claude-fable-latest", name: "Anthropic: Claude Fable Latest" }, "Fable Latest"],
    [{ id: "deepseek/deepseek-v4.1-flash-1017:batch", name: "DeepSeek: DeepSeek V4.1 Flash 1017 (batch)" }, "V4.1 Flash 1017 Batch"],
    [{ id: "qwen/qwen3.8-max-0902", name: "Qwen: Qwen3.8 Max (0902)" }, "3.8 Max 0902"],
    [{ id: "meta-llama/llama-3.3-70b-instruct" }, "3.3 70B Inst"],
    [{ id: "mistralai/mistral-medium-3-5", name: "Mistral: Mistral Medium 3.5" }, "Medium 3.5"],
    [{ id: "x-ai/grok-4.7:batch" }, "Grok 4.7 Batch"],
    [{ id: "openai/gpt-5.2" }, "GPT 5.2"],
  ];
  for (const [row, label] of rows) assert.deepEqual(compactModelLabels([row]), [label], row.id);
});

test("catalog spellings, alternative image names, snapshots and route-only qualifiers survive", () => {
  const rows = [
    [{ id: "google/gemini-3.1-flash-image", name: "Google: Nano Banana 2 (Gemini 3.1 Flash Image)" }, "Nano Banana 2"],
    [{ id: "google/gemini-3.1-flash-image-preview", name: "Google: Nano Banana 2 (Gemini 3.1 Flash Image Preview)" }, "Nano Banana 2 Prev"],
    [{ id: "google/gemini-3.1-pro-preview-customtools", name: "Google: Gemini 3.1 Pro Preview Custom Tools" }, "3.1 Pro Prev Tools"],
    [{ id: "qwen/qwen3.5-flash-02-23", name: "Qwen: Qwen3.5-Flash" }, "3.5 Flash 02-23"],
    [{ id: "qwen/qwen3.5-plus-02-15", name: "Qwen: Qwen3.5 Plus 2026-02-15" }, "3.5 Plus 2026-02-15"],
    [{ id: "openai/gpt-4o-2024-11-20", name: "OpenAI: GPT-4o (2024-11-20)" }, "GPT 4o 2024-11-20"],
    [{ id: "cohere/command-r-plus-08-2024", name: "Cohere: Command R+ (08-2024)" }, "Command R+ 08-2024"],
    [{ id: "kt/midm-k-3.0-pro", name: "KT: Mi:dm K 3.0 Pro" }, "Mi:dm K 3.0 Pro"],
    [{ id: "thinkingmachines/inkling-small:batch", name: "Thinking Machines: Inkling Small" }, "Inkling Small Batch"],
    [{ id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "NVIDIA: Nemotron 3 Nano Omni (free)" }, "Nemotron 3 Nano Omni Free Rsn"],
    [{ id: "z-ai/glm-5.3-flashx-legal", name: "Z.ai: GLM 5.3 FlashX Legal" }, "GLM 5.3 FlashX Legal"],
  ];
  assert.deepEqual(compactModelLabels(rows.map(([row]) => row)), rows.map(([, label]) => label));
});

test("custom names retain their original words and punctuation over route qualifiers", () => {
  const models = [
    { id: "custom/zed-budget-32768:free", name: " Team: Zed (Research) – a very long model name… " },
    { id: "my-org/draft-2026-12-01", name: "My Org: Draft, Phase II" },
    { id: "openai/gpt-6.2-sol:batch", name: "OpenAI: Internal deployment" },
    { id: "gateway/gpt-6.2-astra:batch", name: "GPT 团队自定义" },
    { id: "gateway/proxy-2026-12-01:batch", name: "Gemini 3.1 Pro" },
    { id: "google/gemini-3.1-pro-preview", name: "这是一个很长很长的模型应用场景中文名称甲乙丙丁" },
    { id: "custom/zed-128k-thinking:free" },
    { id: "local/runs/A [dev]" },
  ];
  assert.deepEqual(compactModelLabels(models), [
    "Team: Zed (Research) – a very long model name…",
    "My Org: Draft, Phase II",
    "OpenAI: Internal deployment",
    "GPT 团队自定义",
    "3.1 Pro",
    "这是一个很长很长的模型应用场景中文名称甲乙丙丁",
    "Zed 128K Think Free",
    "local/runs/A [dev]",
  ]);
});

test("shared titles get route hints without taking another natural label", () => {
  const models = [
    { id: "a/service-red", name: "Service" },
    { id: "b/service-blue", name: "Service" },
    { id: "personal/custom", name: "Service" },
    { id: "personal/favorite", name: "Service b" },
    { id: "google/gemini-3.8-flash" }, { id: "qwen/qwen3.8-flash" },
    { id: "personal/flash", name: "3.8 Flash" },
    { id: "a/service-red", name: "Service" },
  ];
  const labels = compactModelLabels(models);
  assert.deepEqual(labels, [
    "Service", "Service b/service-blue", "Service personal", "Service b",
    "Gemini 3.8 Flash", "Qwen 3.8 Flash", "3.8 Flash", "Service",
  ]);
  assert.deepEqual(compactModelLabels([...models].reverse()).reverse(), labels);
});
