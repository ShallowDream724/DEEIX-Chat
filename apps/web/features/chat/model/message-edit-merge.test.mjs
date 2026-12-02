import assert from "node:assert/strict";
import test from "node:test";
import { preserveMessageEdit } from "./message-edit-merge.ts";

test("a late message page retains a committed edit and independent fields from the page", () => {
  const saved = { content: "my edit", editedAt: "2026-12-02T07:00:00.123456Z", status: "success" };
  const latePage = { content: "previous text", editedAt: "2026-12-02T15:00:00.123455+08:00", status: "interrupted" };
  assert.deepEqual(preserveMessageEdit(latePage, saved), { ...saved, status: latePage.status });
  assert.deepEqual(preserveMessageEdit({ content: "original", status: "success" }, saved), saved);
});

test("later server edits and a mutation arriving after the page both advance the message", () => {
  const existing = { content: "my edit", editedAt: "2026-12-02T07:00:00.123456Z" };
  const editedOnApp = { content: "remote edit", editedAt: "2026-12-02T07:00:00.123457Z" };
  assert.equal(preserveMessageEdit(editedOnApp, existing), editedOnApp);
  assert.equal(preserveMessageEdit(existing, { content: "original" }), existing);
});
