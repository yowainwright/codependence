import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readYamlFieldLine,
  readYamlImageLine,
  readScalarRange,
  isSafeImageVersion,
  updateScalarLine,
  updateYamlImageLine,
} from "../../../../src/providers/infra/utils";

test("quoted scalar ranges reject unfinished escaped and doubled-quote values", () => {
  assert.strictEqual(readScalarRange('"echo \\"launch\\"'), null);
  assert.strictEqual(readScalarRange("'echo ''launch''"), null);
});

test("image tags accept 128 characters and reject 129 characters", () => {
  assert.strictEqual(isSafeImageVersion("a".repeat(128)), true);
  assert.strictEqual(isSafeImageVersion("a".repeat(129)), false);
});

test("reads a YAML field from a CRLF line", () => {
  const field = readYamlFieldLine('  - version: "1.2.3" # keep\r');
  assert.deepEqual(field, {
    indent: 2,
    key: "version",
    listItem: true,
    raw: '"1.2.3" # keep\r',
  });
});

test("reads a tagged image from a CRLF line", () => {
  const image = readYamlImageLine('  - image: "nginx:1.2.3" # keep\r');
  assert.deepEqual(image, { name: "nginx", version: "1.2.3" });
});

const scalars = [
  { name: "plain", before: "  tag: 1.2.3 # keep", after: "  tag: 1.2.4 # keep" },
  { name: "single-quoted", before: "  tag: '1.2.3' # keep", after: "  tag: '1.2.4' # keep" },
  { name: "double-quoted", before: '  tag: "1.2.3" # keep', after: '  tag: "1.2.4" # keep' },
];

scalars.forEach(({ name, before, after }) => {
  test(`updates ${name} scalars while preserving LF and CRLF bytes`, () => {
    assert.equal(updateScalarLine(before, "1.2.4"), after);
    assert.equal(updateScalarLine(`${before}\r`, "1.2.4"), `${after}\r`);
  });
});

const images = [
  { name: "plain", before: "- image: nginx:1.2.3 # keep", after: "- image: nginx:1.2.4 # keep" },
  {
    name: "single-quoted",
    before: "- image: 'nginx:1.2.3' # keep",
    after: "- image: 'nginx:1.2.4' # keep",
  },
  {
    name: "double-quoted",
    before: '- image: "nginx:1.2.3" # keep',
    after: '- image: "nginx:1.2.4" # keep',
  },
];

images.forEach(({ name, before, after }) => {
  test(`updates ${name} images while preserving LF and CRLF bytes`, () => {
    const pins = Object.freeze({ nginx: "1.2.4" });
    assert.equal(updateYamlImageLine(before, pins), after);
    assert.equal(updateYamlImageLine(`${before}\r`, pins), `${after}\r`);
  });
});

test("resolves a CRLF image by its original version", () => {
  const before = '- image: "nginx:1.2.3" # keep\r';
  const pins = { nginx: "9.0.0" };
  const resolved = { nginx: { "1.2.3": "1.2.4" } };
  assert.equal(updateYamlImageLine(before, pins, resolved), '- image: "nginx:1.2.4" # keep\r');
});

test("keeps a CRLF image line unchanged when its pin is absent", () => {
  const line = '- image: "nginx:1.2.3" # keep\r';
  assert.equal(updateYamlImageLine(line, { redis: "7.2.5" }), line);
});

test("keeps CRLF digest references unchanged", () => {
  const line = "image: nginx@sha256:aaaaaaaa # keep\r";
  assert.equal(readYamlImageLine(line), null);
  assert.equal(updateYamlImageLine(line, { nginx: "1.2.4" }), line);
});

test("keeps CRLF template references unchanged", () => {
  const line = 'image: "{{ .Values.image }}" # keep\r';
  assert.equal(readYamlImageLine(line), null);
  assert.equal(updateYamlImageLine(line, { nginx: "1.2.4" }), line);
});

test("rejects embedded carriage returns in YAML field values", () => {
  assert.equal(readYamlFieldLine("version: 1.2\r.3"), null);
});

test("rejects multiline image values", () => {
  assert.equal(readYamlImageLine("image: nginx:1.2.3\ninjected: value"), null);
});
