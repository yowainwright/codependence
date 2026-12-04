import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import {
  assertUnchanged,
  createProject,
  createWorkspace,
  installPackage,
  manifest,
  runCli,
} from "./config-discovery-utils";

const workspace = createWorkspace("actions discovery ");
let binDirectory: string;

before(() => {
  binDirectory = installPackage(workspace);
});

after(() => rmSync(workspace, { recursive: true, force: true }));

const currentSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const latestSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const executeCli = promisify(execFile);
const workflowPath = ".github/workflows/ci.yml";
const workflow = `# keep this comment\nname: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@${currentSha}\n`;
const updatedWorkflow = `# keep this comment\nname: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@${latestSha}\n`;
const nodeTarget = {
  manager: "npm",
  files: ["app/package.json"],
  codependencies: [{ lodash: "4.17.21" }],
};
const actionsTarget = {
  manager: "github-actions",
  files: [workflowPath],
  codependencies: [{ "actions/checkout": latestSha }],
};
const config = JSON.stringify({
  config: {
    node: { manager: "npm", path: "app/package.json", codependencies: [{ lodash: "4.17.21" }] },
    actions: {
      manager: "github-actions",
      path: workflowPath,
      codependencies: [{ "actions/checkout": latestSha }],
    },
  },
});
const targetsConfig = JSON.stringify({ targets: [nodeTarget, actionsTarget] });
const yamlConfig = `config:\n  actions:\n    manager: github-actions\n    path: .github/workflows/ci.yml\n    codependencies:\n      - actions/checkout: ${latestSha}\n`;
const formatCases = [
  { name: "config dictionary", path: ".codependencerc", content: config },
  { name: "JSON rc", path: ".codependencerc.json", content: config },
  { name: "targets array", path: ".codependencerc", content: targetsConfig },
  { name: "YAML rc", path: ".codependencerc.yml", content: yamlConfig },
  {
    name: "package object",
    path: "package.json",
    content: JSON.stringify({ codependence: JSON.parse(config) }),
  },
  { name: "package pointer", path: "policy.json", content: config },
];
const modes = [
  { name: "check", args: ["--target", "github-actions"], status: 1, expected: workflow },
  {
    name: "update",
    args: ["--update", "--target", "github-actions"],
    status: 0,
    expected: updatedWorkflow,
  },
  {
    name: "dry run",
    args: ["--update", "--target", "github-actions", "--dryRun"],
    status: 1,
    expected: workflow,
  },
];

const filesFor = (path: string, content: string): Record<string, string> => {
  const files = { [path]: content, [workflowPath]: workflow };
  if (path !== "policy.json") return files;
  return { ...files, "package.json": '{"codependence":"policy.json"}' };
};

const registerDiscoveryModes = ({ name, path, content }: (typeof formatCases)[number]): void => {
  modes.forEach(({ name: mode, args, status, expected }) => {
    test(`installed CLI ${mode} discovers GitHub Actions from ${name}`, () => {
      const files = filesFor(path, content);
      const root = createProject(workspace, files);
      const result = runCli(join(binDirectory, "codependence"), root, args);
      assert.equal(result.status, status, result.stderr);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /actions\/checkout/);
      assertUnchanged(root, { ...files, [workflowPath]: expected, "app/package.json": manifest });
    });
  });
};

formatCases.forEach(registerDiscoveryModes);

formatCases.forEach(({ name, path, content }) => {
  test(`installed CLI updates GitHub Actions from explicit ${name}`, () => {
    const files = filesFor(path, content);
    const root = createProject(workspace, files);
    const args = ["--update", "--target", "github-actions", "--config", path];
    const result = runCli(join(binDirectory, "codependence"), root, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assertUnchanged(root, {
      ...files,
      [workflowPath]: updatedWorkflow,
      "app/package.json": manifest,
    });
  });
});

["codependence", "cdp"].forEach((name) => {
  test(`installed ${name} updates only the selected GitHub Actions target from a child directory`, () => {
    const files = filesFor(".codependencerc", config);
    const root = createProject(workspace, files);
    const cwd = join(root, "child");
    mkdirSync(cwd);
    const result = runCli(join(binDirectory, name), cwd, [
      "--update",
      "--target",
      "github-actions",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assertUnchanged(root, {
      ...files,
      [workflowPath]: updatedWorkflow,
      "app/package.json": manifest,
    });
  });
});

test("installed CLI rejects an unknown target before updating either manifest", () => {
  const files = filesFor(".codependencerc", config);
  const root = createProject(workspace, files);
  const result = runCli(join(binDirectory, "codependence"), root, ["--update", "--target", "go"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown target manager/);
  assertUnchanged(root, { ...files, "app/package.json": manifest });
});

test("installed CLI discovers a precise GitHub Actions policy without a root package.json", () => {
  const files = [".github/workflows/*.yml", ".github/workflows/*.yaml"];
  const target = { ...actionsTarget, files, mode: "precise" };
  const policy = JSON.stringify({ targets: [target] });
  const goManifest = "module example.com/discovery\n\ngo 1.26.0\n";
  const projectFiles = { ...filesFor(".codependencerc", policy), "go.mod": goManifest };
  const root = createProject(workspace, projectFiles);
  const packagePath = join(root, "package.json");
  rmSync(packagePath);
  const result = runCli(join(binDirectory, "codependence"), root, [
    "--update",
    "--target",
    "github-actions",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(existsSync(packagePath), false);
  assertUnchanged(root, {
    ...projectFiles,
    [workflowPath]: workflow,
    "app/package.json": manifest,
  });
});

const serveGitHubApi = (request: IncomingMessage, response: ServerResponse): void => {
  response.setHeader("Content-Type", "application/json");
  if (request.url?.endsWith("/commits/pinned")) {
    response.statusCode = 422;
    response.end('{"message":"No commit found for SHA: pinned"}');
    return;
  }
  if (request.url?.endsWith("/releases/latest")) {
    response.end('{"tag_name":"v2.0.0"}');
    return;
  }
  assert.ok(request.url?.endsWith("/commits/v2.0.0"));
  const body = JSON.stringify({ sha: latestSha });
  response.end(body);
};

test("installed CLI preserves an ordinary SHA comment when falling back to releases", async () => {
  const target = { manager: "github-actions", files: [workflowPath], mode: "precise" };
  const policy = JSON.stringify({ targets: [target] });
  const content = `steps:\n  - uses: owner/action@${currentSha} # pinned\n`;
  const files = { ".codependencerc": policy, [workflowPath]: content };
  const root = createProject(workspace, files);
  const server = createServer(serveGitHubApi);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const apiUrl = `http://127.0.0.1:${address.port}`;
    const env = { ...process.env, NODE_OPTIONS: "", GITHUB_API_URL: apiUrl };
    await executeCli(
      join(binDirectory, "codependence"),
      ["--update", "--target", "github-actions"],
      {
        cwd: root,
        env,
        timeout: 10_000,
      },
    );
    const expected = `steps:\n  - uses: owner/action@${latestSha} # pinned\n`;
    assertUnchanged(root, { ...files, [workflowPath]: expected, "app/package.json": manifest });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
