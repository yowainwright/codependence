import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  assertOutdated,
  assertUnchanged,
  config,
  createProject,
  createWorkspace,
  flatConfig,
  installPackage,
  manifest,
  runCli,
  writeFiles,
} from "./config-discovery-utils";

interface DiscoveryCase {
  name: string;
  files: Record<string, string>;
}

const workspace = createWorkspace("config discovery ");
let binDirectory: string;

before(() => {
  binDirectory = installPackage(workspace);
});

after(() => rmSync(workspace, { recursive: true, force: true }));

const yamlConfig = 'files:\n  - app/package.json\ncodependencies:\n  - lodash: "4.17.21"\n';
const packageConfig = JSON.stringify({ name: "fixture-root", codependence: JSON.parse(config) });
const pointerConfig = JSON.stringify({ codependence: "policies/dependencies.json" });
const pointerFiles = {
  "package.json": pointerConfig,
  "policies/dependencies.json": config,
  "policies/app/package.json": manifest,
  "app/package.json": manifest.replace("4.17.20", "4.17.19"),
};
const formatCases: DiscoveryCase[] = [
  { name: "extensionless JSON rc", files: { ".codependencerc": config } },
  { name: "extensionless YAML rc", files: { ".codependencerc": yamlConfig } },
  { name: "JSON rc", files: { ".codependencerc.json": config } },
  { name: "YAML rc", files: { ".codependencerc.yaml": yamlConfig } },
  { name: "YML rc", files: { ".codependencerc.yml": yamlConfig } },
  { name: "package object", files: { "package.json": packageConfig } },
  {
    name: "package pointer relative to its manifest",
    files: pointerFiles,
  },
  { name: "legacy flat rc", files: { ".codependencerc": flatConfig } },
  {
    name: "targets rc",
    files: {
      ".codependencerc":
        '{"targets":[{"manager":"npm","files":["app/package.json"],"codependencies":[{"lodash":"4.17.21"}]}]}',
    },
  },
];

formatCases.forEach(({ name, files }) => {
  test(`installed CLI discovers ${name} from its working directory`, () => {
    const root = createProject(workspace, files);
    const bin = join(binDirectory, "codependence");
    const result = runCli(bin, root);
    assertOutdated(result);
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

const parentCases = formatCases.filter(({ name }) =>
  [
    "extensionless JSON rc",
    "JSON rc",
    "package object",
    "package pointer relative to its manifest",
  ].includes(name),
);
parentCases.forEach(({ name, files }) => {
  test(`installed CLI finds parent ${name} through a package without a config field`, () => {
    const root = createProject(workspace, files);
    const cwd = join(root, "packages", "child");
    writeFiles(cwd, { "package.json": '{"name":"child"}' });
    const result = runCli(join(binDirectory, "codependence"), cwd);
    assertOutdated(result);
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

const otherVersion = config.replace("4.17.21", "4.17.22");
const precedenceCases: DiscoveryCase[] = [
  {
    name: "package object before rc",
    files: { "package.json": packageConfig, ".codependencerc": otherVersion },
  },
  {
    name: "package pointer before rc",
    files: { ...pointerFiles, ".codependencerc": otherVersion },
  },
  {
    name: "rc before JSON rc",
    files: { ".codependencerc": config, ".codependencerc.json": otherVersion },
  },
  {
    name: "JSON rc before YAML rc",
    files: { ".codependencerc.json": config, ".codependencerc.yaml": otherVersion },
  },
  {
    name: "YAML rc before YML rc",
    files: { ".codependencerc.yaml": config, ".codependencerc.yml": otherVersion },
  },
  {
    name: "valid rc before malformed lower priority rc",
    files: { ".codependencerc": config, ".codependencerc.json": "{" },
  },
  {
    name: "valid package object before malformed rc",
    files: { "package.json": packageConfig, ".codependencerc": "{" },
  },
  {
    name: "valid rc despite malformed package JSON",
    files: { "package.json": "{", ".codependencerc": config },
  },
];

precedenceCases.forEach(({ name, files }) => {
  test(`installed CLI selects ${name}`, () => {
    const root = createProject(workspace, files);
    const result = runCli(join(binDirectory, "codependence"), root);
    assertOutdated(result);
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

const invalidCases: (DiscoveryCase & { error: RegExp })[] = [
  { name: "malformed rc", files: { ".codependencerc": "{" }, error: /Failed to load config/ },
  { name: "empty rc", files: { ".codependencerc": "" }, error: /Failed to load config/ },
  { name: "whitespace rc", files: { ".codependencerc": " \n\t" }, error: /Failed to load config/ },
  { name: "array rc", files: { ".codependencerc": "[]" }, error: /Failed to load config/ },
  { name: "scalar rc", files: { ".codependencerc": "true" }, error: /Failed to load config/ },
  {
    name: "malformed package JSON without rc",
    files: { "package.json": "{" },
    error: /package.json is not valid JSON/,
  },
  {
    name: "missing package pointer despite valid rc",
    files: { "package.json": '{"codependence":"missing.json"}', ".codependencerc": config },
    error: /referenced config does not exist/,
  },
  {
    name: "empty pointed config despite valid rc",
    files: {
      "package.json": pointerConfig,
      "policies/dependencies.json": "",
      ".codependencerc": config,
    },
    error: /Failed to load config/,
  },
  {
    name: "invalid discovered policy",
    files: { ".codependencerc": '{"codependencies":true}' },
    error: /Invalid configuration/,
  },
];

invalidCases.forEach(({ name, files, error }) => {
  test(`installed CLI rejects ${name} before an update writes files`, () => {
    const root = createProject(workspace, files);
    const result = runCli(join(binDirectory, "codependence"), root, ["--update"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, error);
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

["codependence", "cdp"].forEach((name) => {
  test(`installed ${name} explicit config bypasses malformed discovered rc`, () => {
    const files = { ".codependencerc": "{", "policy.json": config };
    const root = createProject(workspace, files);
    const args = ["--config", "policy.json", "--format", "json"];
    assertOutdated(runCli(join(binDirectory, name), root, args));
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });

  test(`installed ${name} missing explicit config never falls back to valid rc`, () => {
    const files = { ".codependencerc": config };
    const root = createProject(workspace, files);
    const result = runCli(join(binDirectory, name), root, ["--config", "missing.json", "--update"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Config file not found/);
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

test("installed CLI leaves dependencies unchanged with an empty codependencies list", () => {
  const files = { ".codependencerc": '{"files":["app/package.json"],"codependencies":[]}' };
  const root = createProject(workspace, files);
  const result = runCli(join(binDirectory, "codependence"), root, ["--update", "--format", "json"]);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).dependencies, []);
  assertUnchanged(root, { "app/package.json": manifest, ...files });
});

test("installed CLI accepts an explicit config relative to the working directory", () => {
  const files = { ".codependencerc": config };
  const root = createProject(workspace, files);
  const cwd = join(root, "shell");
  mkdirSync(cwd);
  const args = ["--config", "../.codependencerc", "--format", "json"];
  assertOutdated(runCli(join(binDirectory, "codependence"), cwd, args));
  assertUnchanged(root, { "app/package.json": manifest, ...files });
});

["relative", "absolute"].forEach((kind) => {
  test(`installed CLI starts discovery at a ${kind} search path`, () => {
    const files = { ".codependencerc": config };
    const root = createProject(workspace, files);
    const cwd = join(root, "shell");
    mkdirSync(cwd);
    const searchPath = kind === "relative" ? ".." : root;
    const args = ["--searchPath", searchPath, "--format", "json"];
    assertOutdated(runCli(join(binDirectory, "codependence"), cwd, args));
    assertUnchanged(root, { "app/package.json": manifest, ...files });
  });
});

test("installed CLI uses the nearest config instead of a different ancestor policy", () => {
  const root = createProject(workspace, { ".codependencerc": otherVersion });
  const child = join(root, "child");
  writeFiles(child, { ".codependencerc": config, "app/package.json": manifest });
  assertOutdated(runCli(join(binDirectory, "codependence"), child));
  assertUnchanged(root, { ".codependencerc": otherVersion, "app/package.json": manifest });
  assertUnchanged(child, { ".codependencerc": config, "app/package.json": manifest });
});

test("installed CLI does not hide malformed nearest config behind a valid ancestor", () => {
  const root = createProject(workspace, { ".codependencerc": config });
  const child = join(root, "child");
  writeFiles(child, { ".codependencerc": "{" });
  const result = runCli(join(binDirectory, "codependence"), child, ["--update"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Failed to load config/);
  assertUnchanged(root, { ".codependencerc": config, "app/package.json": manifest });
});

test("installed CLI discovers a symlinked rc", () => {
  const files = { "policy.json": config };
  const root = createProject(workspace, files);
  symlinkSync("policy.json", join(root, ".codependencerc"));
  assertOutdated(runCli(join(binDirectory, "codependence"), root));
  assertUnchanged(root, { "app/package.json": manifest, ...files });
});
