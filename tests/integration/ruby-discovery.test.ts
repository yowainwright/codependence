import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  assertUnchanged,
  createProject,
  createWorkspace,
  installPackage,
  manifest,
  runCli,
} from "./config-discovery-utils";

const workspace = createWorkspace("ruby discovery ");
let binDirectory: string;
before(() => {
  binDirectory = installPackage(workspace);
});
after(() => rmSync(workspace, { recursive: true, force: true }));

const original = 'source "file:///unused-codependence-source"\ngem "rack", %q{~> 1.4} # keep\n';
const updated = original.replace("~> 1.4", "~> 1.5");
const policy = JSON.stringify({
  targets: [
    {
      manager: "bundler",
      mode: "verbose",
      lockfile: false,
      codependencies: [{ rack: "1.5.3" }],
    },
  ],
});
const modes = [
  { name: "check", args: [], status: 1, expected: original },
  { name: "dry run", args: ["--update", "--dryRun"], status: 1, expected: original },
  { name: "update", args: ["--update"], status: 0, expected: updated },
];

modes.forEach(({ name, args, status, expected }) => {
  test(`installed CLI Ruby ${name} honors the Bundler target policy`, () => {
    const files = { ".codependencerc": policy, Gemfile: original };
    const root = createProject(workspace, files);
    const result = runCli(join(binDirectory, "codependence"), root, [
      "--format",
      "json",
      "--target",
      "bundler",
      ...args,
    ]);
    assert.strictEqual(result.status, status, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.strictEqual(report.dependencies[0].package, "rack");
    assert.strictEqual(report.dependencies[0].latest, "1.5.3");
    assertUnchanged(root, { ...files, Gemfile: expected, "app/package.json": manifest });
  });
});
