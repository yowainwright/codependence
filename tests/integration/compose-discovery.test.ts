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

const workspace = createWorkspace("compose discovery ");
let binDirectory: string;
before(() => {
  binDirectory = installPackage(workspace);
});
after(() => rmSync(workspace, { recursive: true, force: true }));

const original = 'services:\r\n  web:\r\n    image: "nginx:1.27" # keep\r\n';
const updated = 'services:\r\n  web:\r\n    image: "nginx:1.28" # keep\r\n';
const policy = JSON.stringify({
  targets: [{ manager: "compose", mode: "verbose", codependencies: [{ nginx: "1.28" }] }],
});
const modes = [
  { name: "check", args: [], status: 1, expected: original },
  { name: "dry run", args: ["--update", "--dryRun"], status: 1, expected: original },
  { name: "update", args: ["--update"], status: 0, expected: updated },
];

const registerComposeModes = (file: string): void => {
  modes.forEach(({ name, args, status, expected }) => {
    test(`installed CLI ${name} discovers ${file} and reports its service image`, () => {
      const files = { ".codependencerc": policy, [file]: original };
      const root = createProject(workspace, files);
      const result = runCli(join(binDirectory, "codependence"), root, [
        "--format",
        "json",
        "--target",
        "compose",
        ...args,
      ]);
      assert.strictEqual(result.status, status, result.stderr);
      assert.strictEqual(result.stderr, "");
      const report = JSON.parse(result.stdout);
      assert.strictEqual(report.dependencies[0].package, "nginx");
      assertUnchanged(root, { ...files, [file]: expected, "app/package.json": manifest });
    });
  });
};

["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"].forEach(
  registerComposeModes,
);
