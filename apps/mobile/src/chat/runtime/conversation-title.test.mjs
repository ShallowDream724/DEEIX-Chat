import assert from "node:assert/strict";
import test from "node:test";
import { reconcileConversationTitle, reconcileConversationTitles } from "./conversation-title.ts";

test("a title saved during a slow GET survives while the GET still updates other fields", () => {
  const olderSave = { title: "previous title" };
  const committed = { title: "saved on App" };
  const lateRead = { title: olderSave.title, labelsJSON: '["new label"]' };
  assert.deepEqual(reconcileConversationTitle(lateRead, olderSave, committed), { ...lateRead, title: committed.title });
});

test("a GET before a local save and a later GET after that save use their server values", () => {
  const initial = { title: "original" };
  assert.equal(reconcileConversationTitle(initial, undefined, undefined), initial);
  const committed = { title: "saved on App" };
  const latest = { title: "saved on Web" };
  assert.equal(reconcileConversationTitle(latest, committed, committed), latest);
});

test("a delayed sidebar refresh preserves saved titles by conversation", () => {
  const titlesAtRequest = new Map([["a", { title: "old title" }]]);
  const latestSavedTitles = new Map([["a", { title: "edited title" }]]);
  const results = [
    { publicID: "a", title: "old title", labelsJSON: '["server label"]' },
    { publicID: "b", title: "title edited on Web", labelsJSON: "[]" },
  ];
  const [edited, unrelated] = reconcileConversationTitles(results, titlesAtRequest, latestSavedTitles);
  assert.deepEqual(edited, { ...results[0], title: "edited title" });
  assert.equal(unrelated, results[1]);
});
