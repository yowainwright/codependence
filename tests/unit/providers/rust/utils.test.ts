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
