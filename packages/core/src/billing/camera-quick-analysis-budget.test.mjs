import assert from "node:assert/strict";
import test from "node:test";
import { formatCameraQuickAnalysisBudget, parseCameraQuickAnalysisBudget } from "./camera-quick-analysis-budget.ts";

test("blank and explicit zero remove the additional daily limit", () => {
  for (const value of ["", "0", " 0.00 "]) assert.equal(parseCameraQuickAnalysisBudget(value), "0");
  assert.equal(formatCameraQuickAnalysisBudget("0"), "");
});

test("converts USD to and from the API integer without rounding", () => {
  const amounts = [
    ["0.000000001", "1"],
    ["12.345678901", "12345678901"],
    ["9223372036.854775807", "9223372036854775807"],
  ];
  for (const [display, stored] of amounts) {
    assert.equal(parseCameraQuickAnalysisBudget(display), stored);
    assert.equal(formatCameraQuickAnalysisBudget(stored), display);
  }
  assert.equal(parseCameraQuickAnalysisBudget(".25"), "250000000");
  assert.equal(parseCameraQuickAnalysisBudget("12."), "12000000000");
});

test("rejects invalid input, excess precision and amounts above the API range", () => {
  for (const value of ["-1", ".", "1,000", "1e2", "0.0000000001", "9223372036.854775808", "10000000000"]) {
    assert.equal(parseCameraQuickAnalysisBudget(value), null, value);
  }
});
