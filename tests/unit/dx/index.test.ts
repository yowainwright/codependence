import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getTerminalWidth, visibleLength, truncate, radio, select } from "../../../src/dx";

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("DX Utilities", () => {
  describe("Prompt exports", () => {
    it("should export a single-choice radio prompt", () => {
      assert.strictEqual(typeof radio, "function");
    });

    it("should export a multi-choice select prompt", () => {
      assert.strictEqual(typeof select, "function");
    });
  });

  // eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
  describe("Format Utilities", () => {
    it("should get terminal width", () => {
      const width = getTerminalWidth();
      assert.strictEqual(typeof width, "number");
      assert.ok(width > 0);
    });

    it("should calculate visible length without ANSI codes", () => {
      assert.strictEqual(visibleLength("hello"), 5);
      assert.strictEqual(visibleLength("\x1b[31mhello\x1b[0m"), 5);
      assert.strictEqual(visibleLength("\x1b[1;32mtest\x1b[0m"), 4);
    });

    it("should truncate long strings", () => {
      assert.strictEqual(truncate("hello world", 8), "hello...");
      assert.strictEqual(truncate("short", 10), "short");
    });

    it("should handle truncate edge cases", () => {
      assert.strictEqual(truncate("test", 3), "...");
      assert.strictEqual(truncate("test", 2), "..");
      assert.strictEqual(truncate("test", 1), ".");
    });

    it("should strip ANSI styling before truncating colored text", () => {
      const value = "\x1b[1;31mabc\x1b[0m\x1b[38;2;20;30;40mdefghijk\x1b[0m";
      assert.strictEqual(truncate(value, 6), "abc...");
      assert.strictEqual(truncate(value, 8), "abcde...");
      assert.strictEqual(truncate(value, 3), "...");
      assert.strictEqual(truncate(value, 0), "");
    });

    it("should preserve ANSI styling when colored text fits", () => {
      const value = "\x1b[31mhello\x1b[0m";
      assert.strictEqual(truncate(value, 5), value);
      assert.strictEqual(truncate(value, 10), value);
    });
  });
});
