import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  assertUnchanged,
  createWorkspace,
  installPackage,
  runCli,
  writeFiles,
} from "./config-discovery-utils";

const workspace = createWorkspace("yaml line endings ");
let binDirectory: string;

before(() => {
  binDirectory = installPackage(workspace);
});

after(() => rmSync(workspace, { recursive: true, force: true }));

const chart = [
  "apiVersion: v2",
  "name: api",
  "version: 1.0.0",
  "dependencies:",
  "  - name: redis",
  "    repository: https://charts.example.com",
].join("\r\n");

const cases = [
  {
    name: "Helm chart with a plain version",
    manager: "helm",
    file: "Chart.yaml",
    pins: { redis: "20.7.0" },
    content: `${chart}\r\n    version: 20.6.3 # keep\r\n`,
    expected: `${chart}\r\n    version: 20.7.0 # keep\r\n`,
  },
  {
    name: "Helm chart with a single-quoted version",
    manager: "helm",
    file: "Chart.yaml",
    pins: { redis: "20.7.0" },
    content: `${chart}\r\n    version: '20.6.3' # keep\r\n`,
    expected: `${chart}\r\n    version: '20.7.0' # keep\r\n`,
  },
  {
    name: "Helm chart with a double-quoted version",
    manager: "helm",
    file: "Chart.yaml",
    pins: { redis: "20.7.0" },
    content: `${chart}\r\n    version: "20.6.3" # keep\r\n`,
    expected: `${chart}\r\n    version: "20.7.0" # keep\r\n`,
  },
  {
    name: "Helm values",
    manager: "helm",
    file: "values.yaml",
    pins: { nginx: "1.2.4" },
    content:
      'image:\r\n  repository: nginx\r\n  tag: "1.2.3" # keep\r\n  pullPolicy: IfNotPresent\r\n',
    expected:
      'image:\r\n  repository: nginx\r\n  tag: "1.2.4" # keep\r\n  pullPolicy: IfNotPresent\r\n',
  },
  {
    name: "Kubernetes images",
    manager: "kubernetes",
    file: "k8s/deployment.yaml",
    pins: { nginx: "1.2.4" },
    content: 'spec:\r\n  containers:\r\n    - name: web\r\n      image: "nginx:1.2.3" # keep\r\n',
    expected: 'spec:\r\n  containers:\r\n    - name: web\r\n      image: "nginx:1.2.4" # keep\r\n',
  },
  {
    name: "Kustomize images",
    manager: "kustomize",
    file: "kustomization.yaml",
    pins: { nginx: "1.2.4" },
    content: 'images:\r\n  - name: nginx\r\n    newTag: "1.2.3" # keep\r\n',
    expected: 'images:\r\n  - name: nginx\r\n    newTag: "1.2.4" # keep\r\n',
  },
  {
    name: "CircleCI orbs and images",
    manager: "circleci",
    file: ".circleci/config.yml",
    pins: { "circleci/node": "7.1.1", "cimg/node": "22.12" },
    content:
      'version: 2.1\r\norbs:\r\n  node: circleci/node@7.1.0 # orb\r\njobs:\r\n  test:\r\n    docker:\r\n      - image: "cimg/node:22.11" # image\r\n',
    expected:
      'version: 2.1\r\norbs:\r\n  node: circleci/node@7.1.1 # orb\r\njobs:\r\n  test:\r\n    docker:\r\n      - image: "cimg/node:22.12" # image\r\n',
  },
  {
    name: "Helm chart with mixed line endings",
    manager: "helm",
    file: "Chart.yaml",
    pins: { redis: "20.7.0" },
    content:
      'apiVersion: v2\nname: api\r\ndependencies:\n  - name: redis\r\n    repository: https://charts.example.com\n    version: "20.6.3" # keep\r\n\n',
    expected:
      'apiVersion: v2\nname: api\r\ndependencies:\n  - name: redis\r\n    repository: https://charts.example.com\n    version: "20.7.0" # keep\r\n\n',
  },
  {
    name: "Helm chart without a final newline",
    manager: "helm",
    file: "Chart.yaml",
    pins: { redis: "20.7.0" },
    content: `${chart}\r\n    version: "20.6.3" # keep`,
    expected: `${chart}\r\n    version: "20.7.0" # keep`,
  },
];

cases.forEach(({ name, manager, file, pins, content, expected }) => {
  test(`installed CLI updates ${name} without changing line endings`, () => {
    const root = join(workspace, name);
    const targetFiles = [file];
    const codependencies = Object.entries(pins).map(([name, version]) => ({ [name]: version }));
    const targets = [{ manager, mode: "verbose", files: targetFiles, codependencies }];
    const config = JSON.stringify({ targets });
    const files = { ".codependencerc": config, [file]: content, "untouched.txt": "keep\r\n" };
    writeFiles(root, files);
    const args = ["--update", "--target", manager];
    const result = runCli(join(binDirectory, "codependence"), root, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assertUnchanged(root, { ...files, [file]: expected });
  });
});
