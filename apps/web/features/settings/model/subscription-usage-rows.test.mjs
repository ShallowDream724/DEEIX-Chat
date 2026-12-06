import assert from "node:assert/strict";
import test from "node:test";
import { describeUsageAttribution } from "@deeix/core/billing/usage-attribution";
import { buildUsageLogDisplayRows } from "./subscription-usage-rows.ts";

function ledger(id, time, snapshot, conversationID = "chat-1") {
  return { id, conversationID, createdAt: time, usageDate: time, pricingSnapshotJSON: JSON.stringify(snapshot), inputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
}

test("ASR/TTS standalone ledgers retain separate rows even next to a chat with zero tokens", () => {
  const chat = ledger(1, "2026-11-14T10:00:00Z", { pricing_mode: "token", input_billed_nanousd: 200 });
  const asr = ledger(2, "2026-11-14T10:00:01Z", { pricing_mode: "metered", service_items: [{ service_code: "deepseek.asr", billed_nanousd: 30 }] });
  const tts = ledger(3, "2026-11-14T10:00:02Z", { pricing_mode: "metered", service_items: [{ service_code: "deepseek.tts", billed_nanousd: 40 }] });
  assert.deepEqual(buildUsageLogDisplayRows([chat, asr, tts]), [chat, asr, tts].map((item) => ({ item, baseServiceItems: [] })));
  assert.equal(buildUsageLogDisplayRows([asr]).length, 1);
});

test("legacy base services still merge into the nearest chat, never into closer metered rows", () => {
  const chat = ledger(1, "2026-11-14T10:00:00Z", { pricing_mode: "token", input_billed_nanousd: 200 });
  const service = { service_code: "title", billed_nanousd: 10 };
  const base = ledger(2, "2026-11-14T10:00:02Z", { service_items: [service] });
  const asr = ledger(3, "2026-11-14T10:00:02Z", { pricing_mode: "metered", service_items: [{ service_code: "deepseek.asr", billed_nanousd: 30 }] });
  assert.deepEqual(buildUsageLogDisplayRows([chat, base, asr]), [
    { item: chat, baseServiceItems: [service] },
    { item: asr, baseServiceItems: [] },
  ]);
});

test("camera operations retain their own rows while legacy base services still merge into chat", () => {
  const chat = ledger(1, "2026-11-14T10:00:00Z", { input_billed_nanousd: 200 });
  const service = { service_code: "title", billed_nanousd: 10 };
  const base = ledger(2, "2026-11-14T10:00:02Z", { service_items: [service] });
  const camera = { ...ledger(3, base.usageDate, { service_items: [{ service_code: "web_search", billed_nanousd: 40 }] }), source: "camera_search", operation: "quick_analysis", fundingSource: "balance_only" };
  const explanation = { ...ledger(4, base.usageDate, { input_billed_nanousd: 100 }), source: "camera_search", operation: "explanation" };
  const followUp = { ...ledger(5, base.usageDate, { output_billed_nanousd: 80 }), source: "camera_search", operation: "follow_up" };
  assert.deepEqual(buildUsageLogDisplayRows([chat, base, camera, explanation, followUp]), [
    { item: chat, baseServiceItems: [service] },
    ...[camera, explanation, followUp].map((item) => ({ item, baseServiceItems: [] })),
  ]);
  assert.deepEqual([chat, camera, explanation, followUp].map(describeUsageAttribution), [
    { cameraSearch: false, cameraOperation: undefined, balanceOnly: false },
    { cameraSearch: true, cameraOperation: "quick_analysis", balanceOnly: true },
    { cameraSearch: true, cameraOperation: "explanation", balanceOnly: false },
    { cameraSearch: true, cameraOperation: "follow_up", balanceOnly: false },
  ]);
});
