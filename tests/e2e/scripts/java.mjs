import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";

const candidate = resolve(process.env.JAVA_PACKED_DIR);
const baseline = resolve(process.env.JAVA_BASELINE_DIR);
const checkFiles = createRequire(join(candidate, "package.json"))("codependence").checkFiles;
const registry = join(import.meta.dirname, "registry.mjs");
const metadata = "https://repo1.maven.org/maven2/g/a/maven-metadata.xml\n";
const read = (root, file) => readFileSync(join(root, file), "utf8");
const pom = (version, artifact = "a", extra = "") =>
  `<project>${extra}<dependencies><dependency><groupId>g</groupId><artifactId>${artifact}</artifactId><version>${version}</version></dependency></dependencies></project>\n`;

function fixture(config, files) {
  const root = mkdtempSync(join(candidate, "java-"));
  process.env.JAVA_REQUEST_LOG = join(root, "requests.log");
  writeFileSync(process.env.JAVA_REQUEST_LOG, "");
  writeFileSync(join(root, ".codependencerc"), JSON.stringify(config));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(root, name), content);
  }
  return root;
}

function cli(project, root, ...args) {
  const bin = join(project, "node_modules/codependence/dist/cli.js");
  const flags = ["--config", join(root, ".codependencerc"), "--format", "json"];
  const result = spawnSync(process.execPath, ["--import", registry, bin, ...flags, ...args], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout, error: result.stderr };
}

test("Java unselected preserves the v1.2.0 Python check and update", () => {
  const config = { mode: "verbose", codependencies: [{ requests: "2.32.0" }] };
  const files = { "requirements.txt": "requests==2.31.0\n", "pom.xml": pom("1.0.0") };
  const run = (project) => {
    const root = fixture(config, files);
    const preview = cli(project, root, "--update", "--dryRun");
    assert.equal(preview.status, 1, preview.error);
    assert.equal(JSON.parse(preview.output).dependencies[0].package, "requests");
    const update = cli(project, root, "--update");
    assert.equal(update.status, 0, update.error);
    assert.equal(read(root, "requests.log"), "");
    assert.equal(read(root, "pom.xml"), files["pom.xml"]);
    const requirements = read(root, "requirements.txt");
    assert.match(requirements, /requests==2\.32\.0/);
    return { preview, update, requirements };
  };
  const expected = run(baseline);
  assert.deepEqual(run(candidate), expected);
});

test("Java selected via CLI predicts one update and is idempotent", () => {
  const root = fixture({ mode: "precise" }, { "pom.xml": pom("1.0.0") });
  const args = ["--language", "java", "--update"];
  const preview = cli(candidate, root, ...args, "--dryRun");
  assert.equal(preview.status, 1, preview.error);
  const { dependencies } = JSON.parse(preview.output);
  assert.deepEqual(
    dependencies.map(({ package: name, current, latest }) => [name, current, latest]),
    [["g:a", "1.0.0", "1.0.1"]],
  );
  assert.equal(read(root, "requests.log"), metadata);
  assert.equal(read(root, "pom.xml"), pom("1.0.0"));
  assert.equal(cli(candidate, root, ...args).status, 0);
  assert.equal(read(root, "pom.xml"), pom("1.0.1"));
  const repeat = cli(candidate, root, ...args);
  assert.equal(repeat.status, 0, repeat.error);
  assert.equal(JSON.parse(repeat.output).summary.outdated, 0);
  assert.equal(read(root, "pom.xml"), pom("1.0.1"));
});

test("Java selected via the installed Node API matches the CLI edit", async () => {
  const rootDir = fixture({}, { "pom.xml": pom("1.0.0") });
  const options = { rootDir, language: "java", update: true, format: "json" };
  const preview = await checkFiles({ ...options, dryRun: true });
  assert.deepEqual(
    preview.map(({ current, latest, willUpdate }) => [current, latest, willUpdate]),
    [["1.0.0", "1.0.1", true]],
  );
  assert.equal(read(rootDir, "requests.log"), metadata);
  assert.equal(read(rootDir, "pom.xml"), pom("1.0.0"));
  await checkFiles(options);
  assert.equal(read(rootDir, "pom.xml"), pom("1.0.1"));
  const repeat = await checkFiles(options);
  assert.equal(
    repeat.some((diff) => diff.willUpdate),
    false,
  );
  assert.equal(read(rootDir, "pom.xml"), pom("1.0.1"));
});

test("Inherited property conflict protects both POMs in dry run and update", () => {
  const target = { manager: "maven", mode: "verbose", codependencies: [{ "g:a": "2" }] };
  const coordinates = "<groupId>g</groupId><artifactId>parent</artifactId><version>1</version>";
  const parent = pom(
    "${lib.version}",
    "a",
    coordinates + "<properties><lib.version>1</lib.version></properties>",
  );
  const child = pom("${lib.version}", "excluded", "<parent>" + coordinates + "</parent>");
  const root = fixture({ targets: [target] }, { "pom.xml": parent });
  mkdirSync(join(root, "child"));
  writeFileSync(join(root, "child/pom.xml"), child);
  for (const flags of [["--dryRun"], []]) {
    const result = cli(candidate, root, "--update", ...flags);
    assert.equal(result.status, 2, result.error);
    assert.match(result.error, /lib\.version/);
    assert.equal(read(root, "pom.xml"), parent);
    assert.equal(read(root, "child/pom.xml"), child);
  }
});

test("Maven Central failure is distinct from outdated dependencies", () => {
  const root = fixture({ mode: "precise" }, { "pom.xml": pom("1.0.0") });
  process.env.JAVA_METADATA_STATUS = "503";
  const result = cli(candidate, root, "--language", "java", "--update");
  delete process.env.JAVA_METADATA_STATUS;
  assert.equal(result.status, 2);
  assert.match(result.error, /503/);
  assert.equal(read(root, "pom.xml"), pom("1.0.0"));
});

test("legacy CLI and API file selection matches v1.2.0 even when a POM matches", async () => {
  const codependencies = [{ lodash: "4.17.21" }];
  const pkg = '{"name":"fixture","dependencies":{"lodash":"4.17.20"}}';
  const rootDir = fixture({ codependencies }, { "package.json": pkg, "pom.xml": pom("1") });
  const file = "packages/target/package.json";
  mkdirSync(join(rootDir, "packages/target"), { recursive: true });
  const run = async (project, files) => {
    const installed = createRequire(join(project, "package.json"))("codependence");
    writeFileSync(join(rootDir, file), pkg);
    const result = cli(project, rootDir, "--update", "--files", ...files);
    const output = read(rootDir, file);
    writeFileSync(join(rootDir, file), pkg);
    const options = { rootDir, files, update: true, format: "json", codependencies };
    const diffs = await installed.checkFiles(options).catch((error) => error.message);
    assert.equal(read(rootDir, "requests.log"), "");
    assert.equal(read(rootDir, "pom.xml"), pom("1"));
    return { result, output, diffs, updated: read(rootDir, file) };
  };
  const expected = await run(baseline, [file]);
  assert.equal(expected.result.status, 0, expected.result.error);
  assert.match(expected.updated, /4\.17\.21/);
  assert.deepEqual(await run(candidate, [file]), expected);
  const mixed = [file, "pom.xml"];
  const legacy = await run(baseline, mixed);
  assert.deepEqual(await run(candidate, mixed), legacy);
});

test("explicit npm, Maven and Gradle targets are isolated", () => {
  const npm = {
    manager: "npm",
    mode: "verbose",
    lockfile: false,
    codependencies: [{ lodash: "4.17.21" }],
  };
  const targets = [
    npm,
    { manager: "maven", mode: "precise" },
    { manager: "gradle", mode: "precise" },
  ];
  const pkg = '{"name":"fixture","dependencies":{"lodash":"4.17.20"}}';
  const script = 'dependencies { implementation("g:a:1.0.0") }';
  const files = {
    "package.json": pkg,
    "pom.xml": pom("1.0.0"),
    "build.gradle": script,
    "gradle.lockfile": "g:a:1.0.0",
  };
  const root = fixture({ targets }, files);
  const run = (manager) => {
    const result = cli(candidate, root, "--target", manager, "--update");
    assert.equal(result.status, 0, result.error);
    return JSON.parse(result.output).dependencies.map((dep) => dep.package);
  };
  assert.deepEqual(run("npm"), ["lodash"]);
  assert.equal(read(root, "requests.log"), "");
  assert.equal(read(root, "pom.xml"), files["pom.xml"]);
  assert.match(read(root, "package.json"), /4\.17\.21/);
  assert.deepEqual(run("maven"), ["g:a"]);
  assert.equal(read(root, "pom.xml"), pom("1.0.1"));
  assert.equal(read(root, "build.gradle"), script);
  assert.deepEqual(run("gradle"), ["g:a"]);
  assert.equal(read(root, "build.gradle"), script.replace("1.0.0", "1.0.1"));
  assert.equal(read(root, "gradle.lockfile"), files["gradle.lockfile"]);
});

test("mixed Java managers fail before a registry request", () => {
  const script = 'implementation("g:a:1.0.0")';
  const root = fixture({ mode: "precise" }, { "pom.xml": pom("1.0.0"), "build.gradle": script });
  const result = cli(candidate, root, "--language", "java", "--update");
  assert.equal(result.status, 2);
  assert.match(result.error, /separate maven and gradle targets/);
  assert.equal(read(root, "requests.log"), "");
  assert.equal(read(root, "pom.xml"), pom("1.0.0"));
  assert.equal(read(root, "build.gradle"), script);
});
