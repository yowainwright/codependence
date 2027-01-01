import assert from "node:assert/strict";
import { test } from "node:test";
import { parseManifest, updateManifest } from "../../../../src/providers/rust/utils";

const cargoPath = "Cargo.toml";

const detailedTables = [
  ["dependencies.serde", "dependencies"],
  ["dev-dependencies.serde", "devDependencies"],
  ["build-dependencies.serde", "devDependencies"],
  ["workspace.dependencies.serde", "dependencies"],
  ["target.'cfg(unix)'.dependencies.serde", "dependencies"],
  ["target.'cfg(unix)'.dev-dependencies.serde", "devDependencies"],
  ["target.'cfg(unix)'.build-dependencies.serde", "devDependencies"],
  [String.raw`target."cfg(target_feature = \"sse4.2\")".dependencies.serde`, "dependencies"],
] as const;

for (const [table, section] of detailedTables) {
  const title = `reads and updates [${table}] while preserving the rest of the manifest`;
  test(title, () => {
    const content = `[package]
name = "demo"
version = "0.1.0"

[${table}] # keep this comment
version  =  "1.0.190" # and this one
features = ["derive"]
`;

    const manifest = parseManifest(cargoPath, content);
    const expected = { dependencies: {}, devDependencies: {}, [section]: { serde: "1.0.190" } };
    assert.deepStrictEqual(manifest, { filePath: cargoPath, ...expected });

    const next = { serde: "1.0.200" };
    const actual = updateManifest(content, { ...manifest, [section]: next });
    const updated = content.replace('"1.0.190"', '"1.0.200"');
    assert.strictEqual(actual, updated);
  });
}

const packageLine = `"package" = 'serde'`;
const versionLine = `"version" = '1.0.190' # keep literal quotes`;
const aliasCases = [
  ["package before version", [packageLine, versionLine]],
  ["package after version", [versionLine, packageLine]],
] as const;

for (const [order, fields] of aliasCases) {
  const title = `reads and updates a renamed dependency with ${order}`;
  test(title, () => {
    const lines = ["[dependencies.'renamed']", ...fields, ""];
    const content = lines.join("\n");

    const manifest = parseManifest(cargoPath, content);
    assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

    const actual = updateManifest(content, { ...manifest, dependencies: { serde: "1.0.200" } });
    const expected = content.replace("'1.0.190'", "'1.0.200'");
    assert.strictEqual(actual, expected);
  });
}

const skippedCases = [
  ["path dependency with a version", `version = "1.0.0"\n"path" = '../local'`],
  [
    "dependency with an escaped path key",
    String.raw`"p\u0061th" = '../local'` + '\nversion = "1.0.0"',
  ],
  ["Git dependency with a version", `'git' = "https://example.com/repo"\nversion = "1.0.0"`],
  ["inherited workspace dependency", `workspace = true\nfeatures = ["derive"]`],
] as const;

for (const [source, fields] of skippedCases) {
  const title = `leaves a detailed ${source} untouched`;
  test(title, () => {
    const content = `[dependencies.skipped]\n${fields}\n\n[dependencies.serde]\nversion = "1.0.190"\n`;

    const manifest = parseManifest(cargoPath, content);
    assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

    const dependencies = { serde: "1.0.200", skipped: "9.9.9" };
    const actual = updateManifest(content, { ...manifest, dependencies });
    const expected = content.replace('"1.0.190"', '"1.0.200"');
    assert.strictEqual(actual, expected);
  });
}

const multilineCases = [
  ["basic description with LF", '"""', "\n"],
  ["literal description with CRLF", "'''", "\r\n"],
] as const;

for (const [scenario, delimiter, newline] of multilineCases) {
  const title = `preserves a multiline ${scenario} and the package version`;
  test(title, () => {
    const lines = [
      "[package] # package metadata",
      'name = "demo" # triple quotes in a comment: """',
      `description = ${delimiter}`,
      "[dependencies.serde]",
      'version = "1.0.90"',
      "[dependencies.example]",
      'version = "1.0.0"',
      delimiter,
      'version = "0.1.0"',
      "",
      "[dependencies.serde] # real dependency",
      `version = '1.0.190' # preserve this comment`,
      "",
    ];
    const content = lines.join(newline);

    const manifest = parseManifest(cargoPath, content);
    assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

    const dependencies = { serde: "1.0.200", example: "9.9.9" };
    const actual = updateManifest(content, { ...manifest, dependencies });
    const expected = content.replace("'1.0.190'", "'1.0.200'");
    assert.strictEqual(actual, expected);
  });
}

test("leaves Cargo metadata after a nested TOML array untouched", () => {
  const content = `[dependencies]
serde = "1.0.190"
[package.metadata.some-tool]
items = [
  ["dependencies"]
]
serde = "0.1.0"
`;
  const manifest = parseManifest(cargoPath, content);
  assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

  const next = { ...manifest, dependencies: { serde: "1.0.200" } };
  assert.strictEqual(updateManifest(content, next), content.replace("1.0.190", "1.0.200"));
});

test("reads triple-quoted Cargo package names and rewrites only the version value", () => {
  const content = `[dependencies.renamed]
package = """serde"""
version = '''
1.0.190''' # keep the opening newline and delimiters
`;
  const manifest = parseManifest(cargoPath, content);
  assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

  const next = { ...manifest, dependencies: { serde: "1.0.200" } };
  assert.strictEqual(updateManifest(content, next), content.replace("1.0.190", "1.0.200"));
});

test("preserves repeated Cargo requirements when writing a parsed manifest", () => {
  const content = `[dependencies]
log = "0.4.20"
old_itoa = { package = "itoa", version = "0.4" }
[dependencies.itoa]
version = "1.0.9"
`;
  const manifest = parseManifest(cargoPath, content);
  const dependencies = { ...manifest.dependencies, log: "0.4.21" };
  const actual = updateManifest(content, { ...manifest, dependencies });
  assert.strictEqual(actual, content.replace("0.4.20", "0.4.21"));
});

test("updates Cargo aliases by name and preserves compound inline requirements", () => {
  const content = `[dependencies]
unchanged = "1"
compound = { version = ">=1, <2" }
[dependencies.renamed]
package = "serde"
version = "1.0.190"
`;
  const next = { filePath: cargoPath, dependencies: { renamed: "1.0.200", compound: "2" } };
  assert.strictEqual(updateManifest(content, next), content.replace("1.0.190", "1.0.200"));
});

test("decodes a continued Cargo version and keeps the surrounding CRLF and quotes", () => {
  const continuation = "1.0.\\\r\n   190";
  const content = `[dependencies.serde]\r\nversion = """\r\n${continuation}""" # keep\r\n`;
  const manifest = parseManifest(cargoPath, content);
  assert.deepStrictEqual(manifest.dependencies, { serde: "1.0.190" });

  const next = { ...manifest, dependencies: { serde: "1.0.200" } };
  assert.strictEqual(updateManifest(content, next), content.replace(continuation, "1.0.200"));
});
