import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repository = fileURLToPath(new URL("../../", import.meta.url));
export const manifest = '{"name":"discovery-fixture","dependencies":{"lodash":"4.17.20"}}\n';
export const config = JSON.stringify({
  config: {
    app: {
      path: "app/package.json",
      manager: "npm",
      codependencies: [{ lodash: "4.17.21" }],
    },
  },
});
export const flatConfig = '{"files":["app/package.json"],"codependencies":[{"lodash":"4.17.21"}]}';

export const createWorkspace = (prefix: string): string => {
  const directory = join(repository, "tmp");
  mkdirSync(directory, { recursive: true });
  const template = join(directory, prefix);
  return mkdtempSync(template);
};

export const writeFiles = (root: string, files: Record<string, string>): void => {
  Object.entries(files).forEach(([name, content]) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  });
};

const runNpm = (args: string[], cwd: string): string => {
  const env = { ...process.env, NODE_OPTIONS: "" };
  const result = spawnSync("npm", args, { cwd, env, encoding: "utf8", timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

const installBinary = (root: string, binary: string): string => {
  const binDirectory = join(root, "bin");
  mkdirSync(binDirectory);
  const executable = resolve(binary);
  symlinkSync(executable, join(binDirectory, "codependence"));
  symlinkSync(executable, join(binDirectory, "cdp"));
  symlinkSync(process.execPath, join(binDirectory, "node"));
  return binDirectory;
};

export const installPackage = (root: string): string => {
  const binary = process.env.CODEPENDENCE_E2E_BINARY;
  if (binary) return installBinary(root, binary);
  const cache = join(root, "npm-cache");
  const packArgs = ["pack", "--ignore-scripts", "--json", "--pack-destination", root];
  const output = runNpm(packArgs.concat("--cache", cache), repository);
  const [packed] = JSON.parse(output);
  const archive = join(root, packed.filename);
  const prefix = join(root, "installed");
  const args = ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"];
  runNpm(args.concat("--prefix", prefix, "--cache", cache, archive), repository);
  const binDirectory = join(prefix, "node_modules", ".bin");
  symlinkSync(process.execPath, join(binDirectory, "node"));
  return binDirectory;
};

export const createProject = (root: string, files: Record<string, string>): string => {
  const directory = mkdtempSync(join(root, "project "));
  const defaults = { "package.json": '{"name":"fixture-root"}', "app/package.json": manifest };
  writeFiles(directory, Object.assign({}, defaults, files));
  return directory;
};

export const runCli = (bin: string, cwd: string, args: string[] = ["--format", "json"]) => {
  const path = `${dirname(bin)}${delimiter}${process.env.PATH ?? ""}`;
  const env = { ...process.env, PATH: path, NODE_OPTIONS: "", CI: "true", GITHUB_ACTIONS: "true" };
  const result = spawnSync(bin, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
};

export const assertOutdated = (result: ReturnType<typeof runCli>): void => {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "outdated");
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.dependencies, [
    {
      package: "lodash",
      current: "4.17.20",
      latest: "4.17.21",
      isPinned: true,
      severity: "patch",
      canAutoUpdate: true,
    },
  ]);
  assert.equal(report.summary.totalPackages, 1);
  assert.equal(report.summary.outdated, 1);
};

export const assertUnchanged = (root: string, files: Record<string, string>): void => {
  Object.entries(files).forEach(([path, expected]) => {
    const actual = readFileSync(join(root, path), "utf8");
    assert.equal(actual, expected, path);
  });
};
