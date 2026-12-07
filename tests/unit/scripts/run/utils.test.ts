import assert from "node:assert/strict";
import { getCompileCacheDir } from "node:module";
import { test } from "node:test";

test("test workers disable compilation caches for accurate V8 coverage", () => {
  assert.strictEqual(process.env.NODE_DISABLE_COMPILE_CACHE, "1");
  assert.strictEqual(getCompileCacheDir(), undefined);
});
