import assert from "node:assert/strict";
import { test } from "node:test";
import {
  maskTomlMultilineStrings,
  readTomlAssignment,
  readTomlString,
} from "../../../src/providers/toml";

test("reads a quoted dotted TOML assignment at an absolute offset", () => {
  const line = '  tool."package-name" =   "1.2.3" # keep';
  const offset = 12;
  const valueOffset = offset + line.indexOf('"1.2.3"');
  assert.deepStrictEqual(readTomlAssignment(line, offset), {
    key: 'tool."package-name"',
    value: '"1.2.3" # keep',
    valueOffset,
  });
});

for (const quote of ['"', "'"]) {
  const style = quote === '"' ? "basic" : "literal";
  const title = `returns only the value range of a ${style} string`;
  test(title, () => {
    const prefix = "  version = ";
    const value = "1.2.3";
    const line = `${prefix}${quote}${value}${quote} # keep`;
    const offset = 12;
    const start = offset + prefix.length + 1;
    const end = start + value.length;
    const assignment = readTomlAssignment(line, offset);
    assert.deepStrictEqual(readTomlString(assignment), { key: "version", value, start, end });
  });
}

test("ignores comments, section headers, and non-string assignments", () => {
  assert.strictEqual(readTomlAssignment('# version = "1.2.3"'), null);
  assert.strictEqual(readTomlAssignment("[dependencies]"), null);
  assert.strictEqual(readTomlString(readTomlAssignment("version = 42")), null);
  assert.strictEqual(readTomlString(null), null);
});

const multilineStrings = [
  ["basic", '"""', [String.raw`Keep \""" and 🦀 inside the string`, "[dependencies.fake]"], "\n"],
  ["literal", "'''", ["[dependencies.fake]", 'version = "1.2.3"'], "\r\n"],
] as const;

for (const [style, delimiter, body, newline] of multilineStrings) {
  const title = `masks a multiline ${style} string while preserving offsets and line endings`;
  test(title, () => {
    const prefix = "description = ";
    const suffix = `${newline}[dependencies.real]${newline}version = '1.2.3'`;
    const lines = [delimiter, ...body, delimiter];
    const multiline = lines.join(newline);
    const maskedLines = lines.map((line) => " ".repeat(line.length));
    const masked = maskedLines.join(newline);
    const input = prefix + multiline + suffix;
    const expected = prefix + masked + suffix;
    assert.strictEqual(maskTomlMultilineStrings(input), expected);
  });
}

test("ignores triple quotes inside single-line strings and comments", () => {
  const lines = [
    `example = '"""' # ignore '''`,
    `example2 = "'''" # ignore """`,
    'version = "1.2.3"',
    "",
  ];
  const content = lines.join("\n");
  assert.strictEqual(maskTomlMultilineStrings(content), content);
});
