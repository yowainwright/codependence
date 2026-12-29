import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { parseSemver, isWithinLevel } from "../../../src/manifest";

test("parseSemver => strips prefix and parses", () => {
  assert.deepStrictEqual(parseSemver("^1.2.3"), [1, 2, 3]);
});

test("parseSemver => handles no prefix", () => {
  assert.deepStrictEqual(parseSemver("1.2.3"), [1, 2, 3]);
});

test("parseSemver => handles tilde prefix", () => {
  assert.deepStrictEqual(parseSemver("~1.2.3"), [1, 2, 3]);
});

test("parseSemver => handles equality prefix", () => {
  assert.deepStrictEqual(parseSemver("==1.2.3"), [1, 2, 3]);
});

test("parseSemver => handles partial version", () => {
  assert.deepStrictEqual(parseSemver("1.2"), [1, 2, 0]);
});

test("isWithinLevel => major always returns true", () => {
  assert.strictEqual(isWithinLevel("1.0.0", "5.0.0", "major"), true);
});

test("isWithinLevel => minor allows same major", () => {
  assert.strictEqual(isWithinLevel("1.0.0", "1.5.0", "minor"), true);
});

test("isWithinLevel => minor rejects different major", () => {
  assert.strictEqual(isWithinLevel("1.0.0", "2.0.0", "minor"), false);
});

test("isWithinLevel => patch allows same minor", () => {
  assert.strictEqual(isWithinLevel("1.2.0", "1.2.5", "patch"), true);
});

test("isWithinLevel => patch rejects different minor", () => {
  assert.strictEqual(isWithinLevel("1.2.0", "1.3.0", "patch"), false);
});

test("isWithinLevel => patch rejects different major", () => {
  assert.strictEqual(isWithinLevel("1.2.0", "2.2.0", "patch"), false);
});

test("isWithinLevel => handles prefixed versions", () => {
  assert.strictEqual(isWithinLevel("^1.0.0", "1.5.0", "minor"), true);
  assert.strictEqual(isWithinLevel("~1.0.0", "2.0.0", "minor"), false);
  assert.strictEqual(isWithinLevel("~> 5.8.0", "!= 5.8.1", "patch"), true);
  assert.strictEqual(isWithinLevel("!=5.8.0", "!=6.8.1", "minor"), false);
});

test("update levels respect version boundaries across supported prefixes", () => {
  const segment = fc.nat({ max: 1000 });
  const version = fc.tuple(segment, segment, segment);
  const prefix = fc.constantFrom("", "^", "~", "~> ", "!= ");
  const policy = fc.property(version, prefix, prefix, ([major, minor, patch], from, to) => {
    const current = `${from}${major}.${minor}.${patch}`;
    const nextPatch = `${to}${major}.${minor}.${patch + 1}`;
    const nextMinor = `${to}${major}.${minor + 1}.0`;
    const nextMajor = `${to}${major + 1}.0.0`;

    assert.equal(isWithinLevel(current, nextPatch, "patch"), true);
    assert.equal(isWithinLevel(current, nextMinor, "patch"), false);
    assert.equal(isWithinLevel(current, nextMinor, "minor"), true);
    assert.equal(isWithinLevel(current, nextMajor, "minor"), false);
  });
  fc.assert(policy);
});
