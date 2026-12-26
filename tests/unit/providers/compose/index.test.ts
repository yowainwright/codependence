import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as providers from "../../../../src/providers";
import { checkFiles } from "../../../../src/manifest";
import { assertRejects, assertThrows } from "../../../helpers/assertions";

const root = join(import.meta.dirname, ".tmp-compose");
const path = join(root, "compose.yaml");
const content = [
  'version: "3.9"',
  "image: unrelated:1",
  "services:",
  "  web:",
  '    image: "registry.example:5000/team/web:1.2" # retain this',
  "    environment:",
  "      image: unrelated:2",
  '      "QUOTED_IMAGE": unrelated:5',
  "    command: |",
  "      image: unrelated:3",
  "  worker:",
  "    image: 'registry.example:5000/team/web:1.2-alpine'",
  "  builder:",
  "    build: .",
  "x-custom:",
  "  image: unrelated:4",
  "",
].join("\r\n");

const sequenceScalars = ["|", ">-", "|2", "!!str |", "&script |"];
const flowCollections = [
  '    environment: [MESSAGE=use a 6 " screen]',
  "    environment: [MESSAGE=use a 6 ' screen]",
  '    environment: [MESSAGE=some:" screen, MESSAGE=foo:#bar]',
  '    environment: [\n      MESSAGE=use a 6\n      " screen\n    ]',
  '    environment: [&message "MESSAGE=[literal]", !<tag:yaml.org,2002:str> "OTHER=]literal", ! "BARE=[]"]',
  '    x-meta: {"image":"redis:1","note":"[literal]"}',
  '    x-meta: { ? "key]" : "value[" }',
  "    environment: [\n      FOO=bar,\n      BAR=baz#value\n    ]",
  "    environment:\n      [\n        FOO=bar,\n        BAR=baz\n      ]",
  "    environment: [ # ] remains a comment\n      FOO=bar\n    ]",
  "    command: [\n      \"image: redis:1\", # ] remains a comment\n      \"echo \\\"[literal]\\\"\",\n      'echo ''[literal]''',\n      don't\n    ]",
  '    x-meta: {\n      payload: [\n        {image: redis:1},\n        "[literal]"\n      ]\n    }',
  "    x-meta: &metadata {\n      image: redis:1\n    }",
  "    x-meta: !!map {image: redis:1} # retain this",
];
const malformedFlows = [
  { body: "    environment: [FOO=bar}", reason: "mismatched flow delimiter" },
  { body: "    environment: [\n      FOO=bar", reason: "unterminated flow collection" },
  {
    body: '    command: [\n      "echo\n      image: redis:1\n    ]',
    reason: "multiline quoted scalars",
  },
];

const composeProvider = () => {
  const Provider = providers.ComposeProvider;
  assert.ok(Provider, "Compose provider must be registered");
  return new Provider();
};

beforeEach(() => {
  rmSync(root, { force: true, recursive: true });
  mkdirSync(root, { recursive: true });
  writeFileSync(path, content);
});
after(() => rmSync(root, { force: true, recursive: true }));

test("extracts only service image tags and preserves repeated image versions", () => {
  const manifest = composeProvider().readManifest(path);
  assert.deepStrictEqual(manifest.dependencies, { "registry.example:5000/team/web": "1.2-alpine" });
  assert.deepStrictEqual(manifest.dependencyVersions, {
    "registry.example:5000/team/web": ["1.2", "1.2-alpine"],
  });
});

test("keeps each Compose declaration independent of the legacy version maps", () => {
  const { deps, manifest } = composeProvider().readPackageFile(path);
  const depName = "registry.example:5000/team/web";
  const registryUrls = ["https://registry.example:5000"];
  const source = { depName, datasource: "docker", packageName: "team/web", registryUrls };
  manifest.dependencies[depName] = "changed";
  manifest.dependencyVersions[depName] = [];
  assert.deepEqual(deps, [
    { ...source, currentValue: "1.2", lineNumber: 5 },
    { ...source, currentValue: "1.2-alpine", lineNumber: 12 },
  ]);
  assert.ok(Object.isFrozen(deps));
  assert.ok(Object.isFrozen(deps[0]));
  assert.ok(Object.isFrozen(deps[0].registryUrls));
});

test("a dotted image name without a slash retains its Docker Hub repository", () => {
  writeFileSync(path, "services:\n  web:\n    image: my.app:1\n");
  const { deps } = composeProvider().readPackageFile(path);
  assert.equal(deps[0].packageName, "library/my.app");
  assert.deepEqual(deps[0].registryUrls, ["https://registry-1.docker.io"]);
});

test("an unrelated chart leaves repeated Compose image reporting unchanged", async () => {
  writeFileSync(join(root, "Chart.yaml"), "name: web\nversion: 1.0.0\n");
  const preview = await checkFiles({
    rootDir: root,
    files: ["Chart.yaml", "compose.yaml"],
    codependencies: [{ "registry.example:5000/team/web": "1.4" }],
    dryRun: true,
    silent: true,
    format: "json",
  });
  assert.equal(preview?.length, 1);
  assert.equal(readFileSync(path, "utf8"), content);
});

test("writing a parsed Compose manifest preserves its bytes and distinct tags", () => {
  const provider = composeProvider();
  provider.writeManifest(path, provider.readManifest(path));
  assert.strictEqual(readFileSync(path, "utf8"), content);
});

test("preserves YAML document markers and service mapping comments during updates", () => {
  const original = "---\nservices: # retain this\n  web:\n    image: nginx:1\n...\n";
  writeFileSync(path, original);
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  assert.deepStrictEqual(parsed.dependencies, { nginx: "1" });
  provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2" } });
  assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
});

test("partial dependency selections preserve unmatched service images", () => {
  const original = "services:\n  web:\n    image: nginx:1\n  cache:\n    image: redis:7\n";
  writeFileSync(path, original);
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2" } });
  assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
});

flowCollections.forEach((body) => {
  test(`preserves unrelated flow collections during service image updates: ${body}`, () => {
    const original = `services:\n  web:\n    image: nginx:1\n${body}\n  worker:\n    image: alpine:3\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    const parsed = provider.readManifest(path);
    assert.deepStrictEqual(parsed.dependencies, { nginx: "1", alpine: "3" });
    provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2", redis: "2" } });
    assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
  });
});

malformedFlows.forEach(({ body, reason }) => {
  test(`rejects unsafe flow collections before writing: ${reason}`, () => {
    const original = `services:\n  web:\n    image: nginx:1\n${body}\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    const manifest = { filePath: path, dependencies: { nginx: "2" } };
    assertThrows(() => provider.writeManifest(path, manifest), reason);
    assert.strictEqual(readFileSync(path, "utf8"), original);
  });
});

test("a pin equal to the last declaration still updates earlier declarations", async () => {
  await checkFiles({
    rootDir: root,
    files: ["compose.yaml"],
    language: "compose",
    update: true,
    mode: "verbose",
    codependencies: [{ "registry.example:5000/team/web": "1.2-alpine" }],
    silent: true,
  });
  const expected = content.replace('web:1.2"', 'web:1.2-alpine"');
  assert.strictEqual(readFileSync(path, "utf8"), expected);
});

const unsupportedDocuments = [
  '"services":\n  web:\n    image: nginx:1.2\n',
  "services:\n\tweb:\n\t  image: nginx:1.2\n",
];
unsupportedDocuments.forEach((original) => {
  test(`rejects ambiguous Compose documents: ${original}`, () => {
    writeFileSync(path, original);
    const provider = composeProvider();
    assertThrows(() => provider.readManifest(path), "Unsupported Compose");
    assert.strictEqual(readFileSync(path, "utf8"), original);
  });
});

test("targeted writes preserve quotes, comments, CRLF and unrelated image fields", () => {
  const provider = composeProvider();
  const manifest = provider.readManifest(path);
  manifest.resolvedDependencyVersions = {
    "registry.example:5000/team/web": { "1.2": "1.3", "1.2-alpine": "1.3-alpine" },
  };
  provider.writeManifest(path, manifest);
  const expected = content
    .replace('web:1.2"', 'web:1.3"')
    .replace("web:1.2-alpine'", "web:1.3-alpine'");
  assert.strictEqual(readFileSync(path, "utf8"), expected);
});

const unsupportedServices = [
  "  web:\n    image:",
  "  web:\n    image: nginx:${TAG}",
  "  web:\n    image: nginx:$TAG",
  "  web:\n    image: nginx@sha256:" + "a".repeat(64),
  "  web:\n    image: *image",
  "  web: &web\n    image: nginx:1.2",
  "  web:\n    <<: *web\n    image: nginx:1.2",
  "  web: { image: nginx:1.2 }",
  '  web:\n    image: "nginx:1.2" invalid',
  "  web:\n    image: nginx:1.2\n    image: nginx:1.3",
];
unsupportedServices.forEach((service) => {
  test(`rejects unsupported Compose syntax before writes: ${service}`, async () => {
    const original = `services:\n${service}\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    assertThrows(() => provider.readManifest(path), "Unsupported Compose");
    const update = checkFiles({
      rootDir: root,
      files: ["compose.yaml"],
      language: "compose",
      update: true,
      mode: "verbose",
      codependencies: [{ nginx: "1.4" }],
      silent: true,
    });
    await assertRejects(update, "Unsupported Compose");
    assert.strictEqual(readFileSync(path, "utf8"), original);
  });
});

test("explicit policy reports a dry run and updates every selected occurrence", async () => {
  const options = {
    rootDir: root,
    files: ["compose.yaml"],
    language: "compose",
    lockfile: true,
    mode: "verbose",
    codependencies: [{ "registry.example:5000/team/web": "1.4" }],
    silent: true,
    format: "json",
  } as const;
  const preview = await checkFiles({
    ...options,
    files: ["compose.yaml"],
    update: true,
    dryRun: true,
  });
  assert.strictEqual(preview?.length, 1);
  assert.strictEqual(readFileSync(path, "utf8"), content);
  await checkFiles({ ...options, files: ["compose.yaml"], update: true });
  const expected = content.replace('web:1.2"', 'web:1.4"').replace("web:1.2-alpine'", "web:1.4'");
  assert.strictEqual(readFileSync(path, "utf8"), expected);
});

test("rejects latest lookup and precise mode for initial Compose support", async () => {
  const provider = composeProvider();
  await assertRejects(provider.getLatestVersion("nginx"), "requires explicit version pins");
  const update = checkFiles({
    rootDir: root,
    files: ["compose.yaml"],
    language: "compose",
    mode: "precise",
    silent: true,
  });
  await assertRejects(update, "precise");
  assert.strictEqual(readFileSync(path, "utf8"), content);
});

test("indentless command sequences remain unchanged in build-only services", () => {
  const original = "services:\n  runner:\n    build: .\n    command:\n    - image:redis:1\n";
  writeFileSync(path, original);
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  assert.deepStrictEqual(parsed.dependencies, {});
  provider.writeManifest(path, { ...parsed, dependencies: { redis: "2" } });
  assert.strictEqual(readFileSync(path, "utf8"), original);
});

test("updates service images without rejecting block scalars in command lists", () => {
  const original =
    "services:\n  web:\n    image: nginx:1\n    command:\n    - /bin/sh\n    - -c\n    - |\n      echo hello\n";
  writeFileSync(path, original);
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  assert.deepStrictEqual(parsed.dependencies, { nginx: "1" });
  provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2" } });
  assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
});

sequenceScalars.forEach((scalar) => {
  test(`preserves image-like command text in sequence scalars: ${scalar}`, () => {
    const original = `services:\n  runner:\n    build: .\n    command:\n    - ${scalar}\n      image: redis:1\n  web:\n    image: nginx:1\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    const parsed = provider.readManifest(path);
    assert.deepStrictEqual(parsed.dependencies, { nginx: "1" });
    provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2", redis: "2" } });
    assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
  });
});

const multilineCommands = [
  '"echo \\"launch\\"',
  "'echo ''launch''",
  '!!str "echo \\"launch\\"',
  '&command "echo \\"launch\\"',
];
multilineCommands.forEach((command) => {
  test(`rejects multiline command scalars before considering image-like text: ${command}`, () => {
    const original = `services:\n  runner:\n    build: .\n    command: ${command}\n    image: redis:1 # end"\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    assertThrows(() => provider.readManifest(path), "multiline quoted scalars");
    assert.strictEqual(readFileSync(path, "utf8"), original);
  });
  test(`rejects multiline quoted scalars in command lists: ${command}`, () => {
    const original = `services:\n  runner:\n    build: .\n    command:\n    - ${command}\n      image: redis:1 # end"\n`;
    writeFileSync(path, original);
    const provider = composeProvider();
    assertThrows(() => provider.readManifest(path), "multiline quoted scalars");
    assert.strictEqual(readFileSync(path, "utf8"), original);
  });
});

test("ordinary ports and repeated volume-list fields do not block service image updates", () => {
  const original =
    'services:\n  web:\n    image: nginx:1\n    ports:\n      - "8080:80"\n    volumes:\n      - type: bind\n        source: ./one\n        target: /one\n      - type: bind\n        source: ./two\n        target: /two\n';
  writeFileSync(path, original);
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  assert.deepStrictEqual(parsed.dependencies, { nginx: "1" });
  provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2" } });
  assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
});

const documentPrefixes = ["\uFEFF", "  "];
documentPrefixes.forEach((prefix) => {
  test(`preserves document prefix while updating pinned images: ${JSON.stringify(prefix)}`, () => {
    const body = "services:\n  web:\n    image: nginx:1\n";
    const original = prefix === "  " ? body.replace(/^(.+)/gm, "  $1") : prefix + body;
    writeFileSync(path, original);
    const provider = composeProvider();
    const parsed = provider.readManifest(path);
    assert.deepStrictEqual(parsed.dependencies, { nginx: "1" });
    provider.writeManifest(path, { ...parsed, dependencies: { nginx: "2" } });
    assert.strictEqual(readFileSync(path, "utf8"), original.replace("nginx:1", "nginx:2"));
  });
});

test("valid image names matching Object prototype properties can be checked and updated", async () => {
  writeFileSync(path, "services:\n  web:\n    image: constructor:1\n");
  await checkFiles({
    rootDir: root,
    files: ["compose.yaml"],
    language: "compose",
    mode: "verbose",
    codependencies: [{ constructor: "2" }],
    update: true,
    silent: true,
  });
  assert.strictEqual(readFileSync(path, "utf8"), "services:\n  web:\n    image: constructor:2\n");
});

test("rejects an overlength target tag before writing the Compose file", () => {
  const provider = composeProvider();
  const parsed = provider.readManifest(path);
  const dependencies = { "registry.example:5000/team/web": "a".repeat(129) };
  assertThrows(
    () => provider.writeManifest(path, { ...parsed, dependencies }),
    "Unsupported Compose image tag",
  );
  assert.strictEqual(readFileSync(path, "utf8"), content);
});

const otherManifests = [
  {
    file: ".github/workflows/compose.yml",
    source: "steps:\n  - uses: actions/checkout@v5\n",
    name: "actions/checkout",
    version: "a".repeat(40),
  },
  { file: "k8s/compose.yaml", source: "image: nginx:1\n", name: "nginx", version: "2" },
];
otherManifests.forEach(({ file, source, name, version }) => {
  test(`preserves existing provider inference for ${file}`, async () => {
    const filePath = join(root, file);
    mkdirSync(join(filePath, ".."), { recursive: true });
    writeFileSync(filePath, source);
    await checkFiles({
      rootDir: root,
      files: [file],
      mode: "verbose",
      codependencies: [{ [name]: version }],
      update: true,
      silent: true,
    });
    const expected = source.replace(
      /v5|nginx:1/,
      file.startsWith("k8s") ? `nginx:${version}` : version,
    );
    assert.strictEqual(readFileSync(filePath, "utf8"), expected);
  });
});
