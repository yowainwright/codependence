import { after, afterEach, beforeEach, describe, test, mock } from "node:test";
import assert from "node:assert/strict";
import { assertCalledWith } from "../../../helpers/assertions";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { configureBinaryHost } from "../../../../src/cli/utils";
import { RustProvider } from "../../../../src/providers/rust";
import { exec } from "../../../../src/utils/process";

const execMock = mock.fn<typeof exec>();
const runExecMock = async (command: string, args: string[]): Promise<string> =>
  JSON.stringify(await execMock(command, args));
const restoreBinaryHost = configureBinaryHost(
  runExecMock,
  () => "{}",
  () => Promise.resolve(""),
);

after(restoreBinaryHost);

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("RustProvider", () => {
  const tmpDir = join(import.meta.dirname, ".tmp-rust-test");
  const cargoPath = join(tmpDir, "Cargo.toml");

  afterEach(() => {
    execMock.mock.restore();
    execMock.mock.resetCalls();
  });

  beforeEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
  });

  test("should expose provider metadata", () => {
    const provider = new RustProvider({ isTesting: true });

    assert.strictEqual(provider.language, "rust");
    assert.deepStrictEqual(provider.capabilities, {
      supportsLatestResolution: true,
      supportsPreciseMode: true,
      versionStrategy: "semver",
    });
    assert.strictEqual(provider.validatePackageName("serde_json"), true);
    assert.strictEqual(provider.validatePackageName("serde json"), false);
  });

  test("should read latest version from cargo search output", async () => {
    execMock.mock.mockImplementation(() => ({
      stdout: 'other = "2.0.0"\nserde = "1.0.210"',
      stderr: "",
    }));

    const provider = new RustProvider({ isTesting: true });

    const version = await provider.getLatestVersion("serde");

    assert.strictEqual(version, "1.0.210");
    assertCalledWith(execMock, "cargo", [
      "search",
      "serde",
      "--limit",
      "1",
      "--registry=crates-io",
    ]);
  });

  test("should read latest version for normalized cargo package names", async () => {
    execMock.mock.mockImplementation(() => ({
      stdout: 'serde_json = "1.0.145"',
      stderr: "",
    }));

    const provider = new RustProvider({ isTesting: true });

    const version = await provider.getLatestVersion("serde-json");

    assert.strictEqual(version, "1.0.145");
  });

  test("should return empty latest version for unmatched cargo output", async () => {
    execMock.mock.mockImplementation(() => ({
      stdout: 'not a result\nother = "2.0.0"',
      stderr: "",
    }));

    const provider = new RustProvider({ isTesting: true });

    const version = await provider.getLatestVersion("serde");

    assert.strictEqual(version, "");
  });

  test("should read Cargo.toml dependency sections", () => {
    const content = `[package]
name = "demo"

[dependencies]
serde = "1.0.190"
tokio = { version = "1.32.0", features = ["full"] }
serde_json_renamed = { package = "serde_json", version = "1.0.100" }
broken = { version = "1.0.0, features = ["full"] }
local = { path = "../local" }

[dev-dependencies]
pretty_assertions = "1.4.0"

[target.'cfg(unix)'.dependencies]
nix = "0.27.1"
`;
    writeFileSync(cargoPath, content);

    const provider = new RustProvider();
    const manifest = provider.readManifest(cargoPath);

    assert.deepStrictEqual(manifest.dependencies, {
      serde: "1.0.190",
      tokio: "1.32.0",
      serde_json: "1.0.100",
      nix: "0.27.1",
    });
    assert.deepStrictEqual(manifest.devDependencies, {
      pretty_assertions: "1.4.0",
    });
  });

  test("should update Cargo.toml dependency versions in place", () => {
    const content = `[dependencies]
serde = "1.0.190"
tokio = { version = "1.32.0", features = ["full"] }
serde_json_renamed = { package = "serde_json", version = "1.0.100" }
local = { path = "../local" }

[dev-dependencies]
pretty_assertions = "1.4.0"
`;
    writeFileSync(cargoPath, content);

    const provider = new RustProvider();
    provider.writeManifest(cargoPath, {
      filePath: cargoPath,
      dependencies: {
        serde: "1.0.200",
        tokio: "1.35.0",
        serde_json: "1.0.145",
        local: "9.9.9",
      },
      devDependencies: {
        pretty_assertions: "1.4.1",
      },
    });

    const updated = readFileSync(cargoPath, "utf8");

    assert.match(updated, /serde = "1\.0\.200"/);
    assert.match(updated, /version = "1\.35\.0"/);
    assert.match(
      updated,
      /serde_json_renamed = \{ package = "serde_json", version = "1\.0\.145" \}/,
    );
    assert.match(updated, /local = \{ path = "\.\.\/local" \}/);
    assert.match(updated, /pretty_assertions = "1\.4\.1"/);
  });

  test("should read Cargo.toml detailed dependency tables", () => {
    const content = `[dependencies.serde]
version = "1.0.190"
features = ["derive"]

[dependencies.renamed]
version = "1.0.100"
package = "serde_json"

[dependencies.local]
version = "0.1.0"
path = "../local"

[dev-dependencies.pretty_assertions]
version = "1.4.0"

[target.'cfg(unix)'.dependencies.nix]
version = "0.27.1"

[workspace.dependencies.tokio]
version = "1.32.0"
`;
    writeFileSync(cargoPath, content);

    const provider = new RustProvider();
    const manifest = provider.readManifest(cargoPath);

    assert.deepStrictEqual(manifest.dependencies, {
      serde: "1.0.190",
      serde_json: "1.0.100",
      nix: "0.27.1",
      tokio: "1.32.0",
    });
    assert.deepStrictEqual(manifest.devDependencies, {
      pretty_assertions: "1.4.0",
    });
  });

  test("should update Cargo.toml detailed dependency table versions in place", () => {
    const content = `[dependencies.serde]
version = "1.0.190"
features = ["derive"]

[dependencies.local]
version = "0.1.0"
path = "../local"
`;
    writeFileSync(cargoPath, content);

    const provider = new RustProvider();
    provider.writeManifest(cargoPath, {
      filePath: cargoPath,
      dependencies: {
        serde: "1.0.200",
        local: "9.9.9",
      },
      devDependencies: {},
    });

    const updated = readFileSync(cargoPath, "utf8");

    assert.match(updated, /\[dependencies\.serde\]\nversion = "1\.0\.200"/);
    assert.match(updated, /\[dependencies\.local\]\nversion = "0\.1\.0"/);
  });

  test("should end detailed tables at commented headers and read quoted fields", () => {
    const content = `[dependencies.serde]
version = "1.0.190"

[package] # metadata
name = "demo"
version = "9.9.9"

[dependencies.local]
"version" = "0.1.0"
"path" = "../local"

[target."cfg(target_feature = \\"sse4.2\\")".dependencies.nix]
"version" = "0.27.1"
"package" = "nix"
`;
    writeFileSync(cargoPath, content);

    const provider = new RustProvider();
    const manifest = provider.readManifest(cargoPath);

    assert.deepStrictEqual(manifest.dependencies, {
      serde: "1.0.190",
      nix: "0.27.1",
    });
    assert.deepStrictEqual(manifest.devDependencies, {});

    provider.writeManifest(cargoPath, {
      filePath: cargoPath,
      dependencies: { serde: "1.0.200", nix: "0.28.0" },
      devDependencies: {},
    });
    const updated = readFileSync(cargoPath, "utf8");
    assert.match(updated, /\[package\] # metadata\nname = "demo"\nversion = "9\.9\.9"/);
    assert.match(updated, /"version" = "0\.28\.0"/);
  });
});
