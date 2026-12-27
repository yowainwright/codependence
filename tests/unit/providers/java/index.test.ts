import { after, afterEach, before, test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertRejects, assertThrows } from "../../../helpers/assertions";
import { Prompt } from "../../../../src/dx";
import type { PromptChoice } from "../../../../src/dx/types";
import { JavaProvider } from "../../../../src/providers/java";
import {
  latestJavaVersion,
  readMetadataVersions,
  parseManifest,
  rewriteJavaManifest,
} from "../../../../src/providers/java/utils";
import { detectLanguage } from "../../../../src/providers";
import { checkFiles, requestDeduplicator, versionCache } from "../../../../src/manifest";

const root = join(import.meta.dirname, ".tmp-java");
const variants = [
  [false, "android"],
  [false, "jre"],
  [true, "android"],
  [true, "jre"],
] as const;

const dependency = (group: string, artifact: string, version: string, extra = ""): string =>
  `<dependency><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>${version}</version>${extra}</dependency>`;
const pom = (body: string, properties = ""): string =>
  `<project>\n  <properties>${properties}</properties>\n  <dependencies>\n    ${body}\n  </dependencies>\n</project>\n`;
const metadata = (versions: string[], coordinate = "g:a"): Response => {
  const [group, artifact] = coordinate.split(":");
  const entries = versions.map((version) => `<version>${version}</version>`).join("");
  return new Response(
    `<metadata><groupId>${group}</groupId><artifactId>${artifact}</artifactId><versioning><versions>${entries}</versions></versioning></metadata>`,
  );
};

before(() => mkdirSync(root, { recursive: true }));
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  mock.restoreAll();
  requestDeduplicator.clear();
  versionCache.clear();
});

test("Maven parser reads coordinates, properties and scopes and skips unresolved versions", () => {
  const body = [
    "<!-- " + dependency("commented", "out", "0.0.1") + " -->",
    dependency("com.google.guava", "guava", "${guava.version}"),
    dependency("org.junit.jupiter", "junit-jupiter", "5.10.0", "<scope>test</scope>"),
    "<dependency><groupId>managed</groupId><artifactId>noversion</artifactId></dependency>",
    dependency("ranged", "dep", "[1.0,2.0)"),
    dependency("self", "ref", "${project.version}"),
    dependency("missing", "property", "${undefined.version}"),
  ].join("\n    ");
  const content = pom(body, "<guava.version>32.1.3-jre</guava.version>");
  const manifest = parseManifest("pom.xml", content);
  assert.deepStrictEqual(manifest.dependencies, { "com.google.guava:guava": "32.1.3-jre" });
  assert.deepStrictEqual(manifest.devDependencies, { "org.junit.jupiter:junit-jupiter": "5.10.0" });
});

test("Maven parser reads parents, plugins and plugin dependencies but not exclusions", () => {
  const exclusion =
    "<exclusions><exclusion><groupId>x</groupId><artifactId>y</artifactId><version>1.0</version></exclusion></exclusions>";
  const content =
    "<project><parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.2.0</version></parent>" +
    `<dependencies>${dependency("a", "b", "1.0", exclusion)}</dependencies>` +
    "<build><plugins><plugin><artifactId>maven-compiler-plugin</artifactId><version>3.11.0</version>" +
    `<dependencies>${dependency("org.ow2.asm", "asm", "9.5")}</dependencies></plugin></plugins></build></project>`;
  const manifest = parseManifest("pom.xml", content);
  assert.deepStrictEqual(manifest.dependencies, {
    "a:b": "1.0",
    "org.springframework.boot:spring-boot-starter-parent": "3.2.0",
  });
  assert.deepStrictEqual(manifest.devDependencies, {
    "org.apache.maven.plugins:maven-compiler-plugin": "3.11.0",
    "org.ow2.asm:asm": "9.5",
  });
});

test("Gradle parsers read version catalogs and literal build script coordinates", () => {
  const catalog =
    '[versions]\nslf4j = "2.0.9"\n\n[libraries]\nslf4j-api = { module = "org.slf4j:slf4j-api", version.ref = "slf4j" }\n' +
    'lang = { group = "org.apache.commons", name = "commons-lang3", version = "3.13.0" }\nokhttp = "com.squareup.okhttp3:okhttp:4.11.0"\n';
  assert.deepStrictEqual(parseManifest("gradle/libs.versions.toml", catalog).dependencies, {
    "com.squareup.okhttp3:okhttp": "4.11.0",
    "org.apache.commons:commons-lang3": "3.13.0",
    "org.slf4j:slf4j-api": "2.0.9",
  });
  const script =
    'dependencies {\n  implementation("com.google.code.gson:gson:2.10")\n  // implementation("commented:out:1.0")\n' +
    '  testImplementation("org.junit.jupiter:junit-jupiter:5.10.0")\n  implementation("dynamic:dep:1.+")\n  implementation("x:y:$version")\n}\n';
  const manifest = parseManifest("build.gradle.kts", script);
  assert.deepStrictEqual(manifest.dependencies, { "com.google.code.gson:gson": "2.10" });
  assert.deepStrictEqual(manifest.devDependencies, { "org.junit.jupiter:junit-jupiter": "5.10.0" });
});

test("Maven writer updates properties in place and preserves comments and CRLF", () => {
  const content = pom(
    `<!-- keep -->\r\n    ${dependency("com.google.guava", "guava", "${guava.version}")}`,
    "<guava.version>32.1.3-jre</guava.version>",
  ).replace(/\n/g, "\r\n");
  const updated = rewriteJavaManifest("pom.xml", content, {
    "com.google.guava:guava": "33.4.0-jre",
  });
  assert.strictEqual(updated, content.replace("32.1.3-jre", "33.4.0-jre"));
});

test("shared properties move together and conflicting targets fail before writing", () => {
  const body = [
    dependency("com.fasterxml.jackson.core", "jackson-core", "${jackson.version}"),
    dependency("com.fasterxml.jackson.core", "jackson-databind", "${jackson.version}"),
  ].join("\n    ");
  const content = pom(body, "<jackson.version>2.15.0</jackson.version>");
  const together = rewriteJavaManifest("pom.xml", content, {
    "com.fasterxml.jackson.core:jackson-core": "2.18.2",
    "com.fasterxml.jackson.core:jackson-databind": "2.18.2",
  });
  assert.strictEqual(together, content.replace("2.15.0", "2.18.2"));
  const conflicting = {
    "com.fasterxml.jackson.core:jackson-core": "2.18.2",
    "com.fasterxml.jackson.core:jackson-databind": "2.17.0",
  };
  assertThrows(() => rewriteJavaManifest("pom.xml", content, conflicting), "jackson.version");
});

test("Gradle writers update catalog refs and build scripts without touching other text", () => {
  const catalog =
    '[versions]\nslf4j = "2.0.9"\n\n[libraries]\nslf4j-api = { module = "org.slf4j:slf4j-api", version.ref = "slf4j" }\n';
  const updatedCatalog = rewriteJavaManifest("gradle/libs.versions.toml", catalog, {
    "org.slf4j:slf4j-api": "2.0.16",
  });
  assert.strictEqual(updatedCatalog, catalog.replace("2.0.9", "2.0.16"));
  const script =
    "dependencies {\r\n  implementation('com.google.code.gson:gson:2.10') // pinned\r\n}\r\n";
  const updatedScript = rewriteJavaManifest("build.gradle", script, {
    "com.google.code.gson:gson": "2.11.0",
  });
  assert.strictEqual(updatedScript, script.replace("2.10'", "2.11.0'"));
});

test("latest version selection keeps the qualifier family and skips pre-releases", () => {
  const cases: Array<[string[], string, string]> = [
    [["32.1.3-jre", "33.4.0-android", "33.4.0-jre", "33.5.0-rc1-jre"], "32.1.3-jre", "33.4.0-jre"],
    [["5.10.0", "5.11.0-M1", "5.11.0-RC1", "5.11.4", "6.0.0-M1"], "5.10.0", "5.11.4"],
    [["6.0.0-M1", "6.0.0-M2", "6.0.0", "6.0.1"], "6.0.0-M1", "6.0.1"],
    [["6.4.0.Final", "6.6.4.Final", "7.0.0.Beta1"], "6.4.0.Final", "6.6.4.Final"],
    [["1.9", "1.10", "1.2"], "1.2", "1.10"],
    [["1.0", "1.4"], "1.5.0", "1.5.0"],
  ];
  cases.forEach(([versions, current, expected]) => {
    assert.strictEqual(latestJavaVersion(versions, current), expected, current);
  });
});

test("provider reads Maven metadata, skips missing artifacts and rejects other failures", async () => {
  const failures: Record<string, number> = { internal: 404, broken: 503 };
  const fetch = mock.fn((url: string) => {
    const group = new URL(url).pathname.split("/")[2];
    const status = failures[group];
    if (status) return Promise.resolve(new Response("", { status }));
    return Promise.resolve(
      metadata(["32.1.3-jre", "33.4.0-jre", "33.4.0-android"], "com.google.guava:guava"),
    );
  });
  const provider = new JavaProvider({ fetch, repositoryUrl: "https://repo.example/maven2/" });
  assert.strictEqual(
    await provider.getLatestVersion("com.google.guava:guava", "32.1.3-jre"),
    "33.4.0-jre",
  );
  assert.strictEqual(
    fetch.mock.calls[0].arguments[0],
    "https://repo.example/maven2/com/google/guava/guava/maven-metadata.xml",
  );
  assert.strictEqual(await provider.getLatestVersion("internal:lib", "1.0"), "");
  await assertRejects(provider.getLatestVersion("broken:lib", "1.0"), "503");
  await assertRejects(provider.getLatestVersion("not-a-coordinate"), "groupId:artifactId");
  assert.strictEqual(provider.validatePackageName("com.google.guava:guava"), true);
  assert.strictEqual(provider.validatePackageName("guava"), false);
});

test("Java manifests require explicit selection", () => {
  const maven = join(root, "detect-maven");
  const gradle = join(root, "detect-gradle");
  mkdirSync(maven, { recursive: true });
  mkdirSync(gradle, { recursive: true });
  writeFileSync(join(maven, "pom.xml"), pom(dependency("a", "b", "1.0")));
  writeFileSync(join(gradle, "build.gradle.kts"), 'dependencies { implementation("a:b:1.0") }\n');
  assert.deepEqual(detectLanguage(maven), []);
  assert.deepEqual(detectLanguage(gradle), []);
  writeFileSync(join(maven, "requirements.txt"), "requests==2.31.0");
  assert.equal(detectLanguage(maven)[0].language, "python");
});

test("check, dry run and update rewrite only the version text of a Maven project", async () => {
  const project = join(root, "update");
  mkdirSync(join(project, "target"), { recursive: true });
  const path = join(project, "pom.xml");
  const content = pom(dependency("com.google.guava", "guava", "32.1.3-jre"));
  writeFileSync(path, content);
  writeFileSync(join(project, "target", "pom.xml"), content);
  mock.method(JavaProvider.prototype, "getLatestVersion", () => Promise.resolve("33.4.0-jre"));
  const options = {
    rootDir: project,
    language: "java",
    mode: "precise",
    silent: true,
    format: "json",
  } as const;
  const preview = await checkFiles({ ...options, update: true, dryRun: true });
  assert.strictEqual(preview[0].latest, "33.4.0-jre");
  assert.strictEqual(readFileSync(path, "utf8"), content);
  await checkFiles({ ...options, update: true });
  assert.strictEqual(readFileSync(path, "utf8"), content.replace("32.1.3-jre", "33.4.0-jre"));
  assert.strictEqual(readFileSync(join(project, "target", "pom.xml"), "utf8"), content);
});

const projectFiles = (directory: string, files: Record<string, string>) => {
  const rootDir = join(root, directory);
  Object.entries(files).forEach(([file, content]) => {
    const path = join(rootDir, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  });
  return { rootDir, language: "java", update: true, format: "json", silent: true } as const;
};

test("nested Java manifests respect target ignores and explicit empty ignores", async () => {
  const content = pom(dependency("g", "a", "1"));
  const options = projectFiles("nested", {
    "service/pom.xml": content,
    "service/target/pom.xml": content,
  });
  const settings = { ...options, codependencies: [{ "g:a": "2" }] };
  const generated = join(options.rootDir, "service/target/pom.xml");
  const expected = content.replace(">1<", ">2<");
  await checkFiles(settings);
  assert.equal(readFileSync(join(options.rootDir, "service/pom.xml"), "utf8"), expected);
  assert.equal(readFileSync(generated, "utf8"), content);
  await checkFiles({ ...settings, ignore: [] });
  assert.equal(readFileSync(generated, "utf8"), expected);
});

test("Java rejects mixed and mismatched files before lookup or writes", async () => {
  const files = {
    "pom.xml": pom(dependency("g", "a", "1.1")),
    "app/build.gradle.kts": 'implementation("g:a:1.1")',
  };
  const options = projectFiles("mixed", files);
  const lookup = mock.method(JavaProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("1.1.0"),
  );
  const paths = Object.keys(files);
  for (const order of [paths, paths.toReversed()]) {
    await assert.rejects(checkFiles({ ...options, files: order }), /separate.*maven.*gradle/i);
  }
  for (const [packageManager, file] of [
    ["gradle", "pom.xml"],
    ["maven", "app/build.gradle.kts"],
  ] as const) {
    const error = new RegExp(`${packageManager}.*${file}`);
    await assert.rejects(checkFiles({ ...options, packageManager, files: [file] }), error);
    assert.equal(readFileSync(join(options.rootDir, file), "utf8"), files[file]);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

const mockCentral = (versions: string[], name = "g:a") =>
  mock.method(globalThis, "fetch", () => Promise.resolve(metadata(versions, name)));

variants.forEach(([partial, first]) => {
  test(`Guava variants resolve independently, ${first} first, partial=${partial}`, async () => {
    const available = partial ? ["33.4.0-jre"] : ["33.4.0-android", "33.4.0-jre"];
    const lookup = mockCentral(available, "com.google.guava:guava");
    const second = first === "jre" ? "android" : "jre";
    const modulePom = (variant: string) =>
      pom(dependency("com.google.guava", "guava", "32.1.3-" + variant));
    const files = { "a/pom.xml": modulePom(first), "b/pom.xml": modulePom(second) };
    const options = projectFiles("variants", files);
    const preview = await checkFiles({ ...options, dryRun: true });
    const changes = preview.filter((diff) => diff.willUpdate);
    assert.deepEqual(changes.map(({ latest }) => latest).sort(), available);
    const calls = lookup.mock.callCount();
    await checkFiles(options);
    assert.equal(lookup.mock.callCount(), calls);
    const expected = (variant: string) => {
      const missing = partial && variant === "android";
      if (missing) return modulePom(variant);
      return modulePom(variant).replace("32.1.3", "33.4.0");
    };
    assert.equal(readFileSync(join(options.rootDir, "a/pom.xml"), "utf8"), expected(first));
    assert.equal(readFileSync(join(options.rootDir, "b/pom.xml"), "utf8"), expected(second));
  });
});

test("interactive updates keep the unselected Guava variant and its cached resolution", async () => {
  const name = "com.google.guava:guava";
  const jre = pom(dependency("com.google.guava", "guava", "32.1.3-jre"));
  const android = jre.replace("-jre", "-android");
  const files = { "a/pom.xml": android, "b/pom.xml": jre };
  const options = projectFiles("interactive", files);
  const lookup = mockCentral(["33.4.0-android", "33.4.0-jre"], name);
  mock.method(Prompt.prototype, "select", (_: string, choices: PromptChoice[]) => {
    const selected = choices.filter((item) => item.name.includes("-jre"));
    return Promise.resolve(selected.map((item) => item.value));
  });
  await checkFiles({ ...options, interactive: true });
  assert.equal(readFileSync(join(options.rootDir, "a/pom.xml"), "utf8"), android);
  assert.equal(
    readFileSync(join(options.rootDir, "b/pom.xml"), "utf8"),
    jre.replace("32.1.3", "33.4.0"),
  );
  const calls = lookup.mock.callCount();
  projectFiles("interactive", files);
  await checkFiles(options);
  assert.equal(lookup.mock.callCount(), calls);
  assert.equal(
    readFileSync(join(options.rootDir, "a/pom.xml"), "utf8"),
    android.replace("32.1.3", "33.4.0"),
  );
});

[false, true].forEach((pinned) => {
  test(`duplicate Gradle test declarations respect patch level, pinned=${pinned}`, async () => {
    const lookup = mockCentral(["1.3.1"]);
    const script = 'testImplementation("g:a:1.2.0")\ntestImplementation("g:a:1.3.0")\n';
    const options = projectFiles("duplicates", { "build.gradle.kts": script });
    const codependencies = pinned ? [{ "g:a": "1.3.1" }] : ["g:a"];
    const policy = { ...options, codependencies, mode: "verbose", level: "patch" } as const;
    const preview = await checkFiles({ ...policy, dryRun: true });
    assert.deepEqual(
      preview.filter((d) => d.willUpdate).map((d) => d.current),
      ["1.3.0"],
    );
    const path = join(options.rootDir, "build.gradle.kts");
    assert.equal(readFileSync(path, "utf8"), script);
    await checkFiles(policy);
    assert.equal(readFileSync(path, "utf8"), script.replace("1.3.0", "1.3.1"));
    const repeat = await checkFiles(policy);
    assert.equal(
      repeat.some((d) => d.willUpdate),
      false,
    );
    if (pinned) assert.equal(lookup.mock.callCount(), 0);
  });
});

test("editing another coordinate preserves both excluded versions", async () => {
  const script = 'implementation("g:a:1")\nimplementation("g:a:2")\nimplementation("g:b:1")';
  const options = projectFiles("excluded", { "build.gradle": script });
  await checkFiles({ ...options, codependencies: [{ "g:b": "2" }] });
  assert.equal(
    readFileSync(join(options.rootDir, "build.gradle"), "utf8"),
    script.replace("g:b:1", "g:b:2"),
  );
});

test("each target validates every edit before any write", async () => {
  const shared = dependency("g", "a", "${lib.version}") + dependency("g", "b", "${lib.version}");
  const files = {
    "a/pom.xml": pom(dependency("g", "a", "1")),
    "z/pom.xml": pom(shared, "<lib.version>1</lib.version>"),
  };
  const options = projectFiles("conflict", files);
  const selected = { "g:a": "2" };
  const conflict = async (codependencies: Record<string, string>[], dryRun: boolean) => {
    await assert.rejects(checkFiles({ ...options, dryRun, codependencies }), /lib\.version/);
    for (const [file, content] of Object.entries(files)) {
      assert.equal(readFileSync(join(options.rootDir, file), "utf8"), content);
    }
  };
  await conflict([selected], true);
  await conflict([selected], false);
  await conflict([selected, { "g:b": "3" }], true);
  await conflict([selected, { "g:b": "3" }], false);
  await checkFiles({ ...options, codependencies: [selected, { "g:b": "2" }] });
  const output = readFileSync(join(options.rootDir, "z/pom.xml"), "utf8");
  assert.equal(output, files["z/pom.xml"].replace(">1<", ">2<"));
});

test("an edit cannot change the project version or a catalog plugin", () => {
  const body = dependency("g", "a", "${revision}");
  const project = pom(body, "<revision>1</revision>").replace(
    "<project>",
    "<project><version>${revision}</version>",
  );
  const targets = { "g:a": "2" };
  assertThrows(() => rewriteJavaManifest("pom.xml", project, targets), "revision");
  const catalog = '[versions]\nv="1"\n[libraries]\na={ module="g:a", version.ref="v" }\n';
  const pluginRefs = [
    'version.ref="v"',
    'version . ref="v"',
    'version = { ref = "v" }',
    '"version"."ref"="v"',
  ];
  for (const ref of pluginRefs) {
    const variant = catalog + '[ plugins ]\nx={ id="x", ' + ref + " }";
    assertThrows(
      () => rewriteJavaManifest("gradle/libs.versions.toml", variant, targets),
      "shared property v",
    );
  }
});

test("catalog shared keys protect nested tables and dotted references", async () => {
  const file = "gradle/libs.versions.toml";
  const library =
    '[versions]\nkotlin = "2.0.0"\nother = "1.0"\n' +
    '[libraries]\nstdlib = { module="g:lib", version.ref="kotlin" }\n';
  const plugin = '{ id="org.jetbrains.kotlin.jvm", version.ref="kotlin" }';
  const consumers = [
    `[plugins]\nversion = ${plugin}`,
    `[plugins]\n"kotlin.version.ref" = ${plugin}`,
    '[plugins.kotlin-jvm]\nid="org.jetbrains.kotlin.jvm"\nversion.ref="kotlin"',
    '[plugins]\nkotlin-jvm.id="org.jetbrains.kotlin.jvm"\nkotlin-jvm.version.ref="kotlin"',
    '[plugins."kotlin-jvm"]\nid="org.jetbrains.kotlin.jvm"\nversion . ref="kotlin"',
    '[libraries.other]\nmodule="g:other"\n[libraries.other.version]\nref="kotlin"',
  ];
  const codependencies = [{ "g:lib": "2.1.0" }];
  const checkCatalog = async (original: string) => {
    const options = projectFiles("nested-catalog", { [file]: original });
    for (const dryRun of [true, false]) {
      await assert.rejects(
        checkFiles({ ...options, codependencies, dryRun }),
        /shared property kotlin/,
      );
      assert.equal(readFileSync(join(options.rootDir, file), "utf8"), original);
    }
  };
  const other = '{ id="org.example.other", version.ref="other" }';
  await checkCatalog(`plugins.kotlin-jvm = ${plugin}\n${library}`);
  await checkCatalog(`plugins = { jvm = ${plugin}, other = ${other} }\n${library}`);
  for (const consumer of consumers) await checkCatalog(library + consumer);
  const aliased = library.replaceAll("kotlin", "kotlin-jvm");
  await checkCatalog(
    aliased + '[plugins]\njvm = { id="org.jetbrains.kotlin.jvm", version.ref="kotlin_jvm" }',
  );
  await checkCatalog(
    aliased + '[plugins.jvm]\nid="org.jetbrains.kotlin.jvm"\nversion.ref="kotlin.jvm"',
  );
});

test("Gradle matches version aliases without rewriting their spelling", () => {
  const file = "gradle/libs.versions.toml";
  const catalog =
    '[versions]\nkotlin-jvm = "2.0.0"\n' +
    '[libraries]\nstdlib = { module="g:lib", version.ref="kotlin_jvm" }\n';
  const targets = { "g:lib": "2.1.0" };
  const updated = rewriteJavaManifest(file, catalog, targets);
  assert.equal(updated, catalog.replace("2.0.0", "2.1.0"));
});

test("Maven and Gradle use the owning manager's ordering independent of metadata order", async () => {
  const cases = [
    ["maven", "1.0", "1.0.0", "1.0"],
    ["maven", "1.0-rc1", "1-rc2", "1-rc2"],
    ["gradle", "1.1", "1.1.0", "1.1.0"],
    ["maven", "1.0-jdk8", "2.0-jdk17", "1.0-jdk8"],
  ];
  for (const [packageManager, current, other, expected] of cases) {
    let releases = [current, other];
    const fetch = () => Promise.resolve(metadata(releases));
    const provider = new JavaProvider({ fetch, packageManager });
    assert.equal(await provider.getLatestVersion("g:a", current), expected);
    releases = releases.toReversed();
    assert.equal(await provider.getLatestVersion("g:a", current), expected);
  }
});

test("separate targets use distinct caches and discover nested Gradle builds", async () => {
  const files = {
    "pom.xml": pom(dependency("g", "a", "1.1")),
    "app/build.gradle.kts": 'implementation("g:a:1.1")',
  };
  const options = projectFiles("managers", files);
  mockCentral(["1.1.0"]);
  await checkFiles({ ...options, packageManager: "maven", files: ["pom.xml"] });
  await checkFiles({ ...options, packageManager: "gradle", files: ["**/build.gradle.kts"] });
  assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), files["pom.xml"]);
  assert.equal(
    readFileSync(join(options.rootDir, "app/build.gradle.kts"), "utf8"),
    'implementation("g:a:1.1.0")',
  );
});

test("Java levels compare numeric release components", async () => {
  const original = pom(dependency("g", "a", "1.2-jre"));
  const options = projectFiles("levels", { "pom.xml": original });
  const path = join(options.rootDir, "pom.xml");
  mockCentral(["1.3-jre"]);
  await checkFiles({ ...options, level: "patch" });
  assert.equal(readFileSync(path, "utf8"), original);
  await checkFiles({ ...options, level: "minor" });
  assert.equal(readFileSync(path, "utf8"), original.replace("1.2-jre", "1.3-jre"));
});

test("metadata versions must belong to the requested artifact", () => {
  const xml =
    "<metadata><groupId>g</groupId><artifactId>a</artifactId><version>9</version>" +
    "<versioning><versions><version>2</version></versions></versioning></metadata>";
  assert.deepEqual(readMetadataVersions(xml, "g:a"), ["2"]);
  assertThrows(() => readMetadataVersions(xml, "g:b"), "g:b");
  assertThrows(() => readMetadataVersions(xml.slice(0, -2), "g:a"), "metadata");
  assertThrows(
    () => readMetadataVersions(xml.replace("</versions>", "</version>"), "g:a"),
    "Malformed XML",
  );
  assertThrows(() => readMetadataVersions("<metadata/>", "g:a"), "Invalid Maven metadata");
  assertThrows(() => readMetadataVersions("<html>ok</html>", "g:a"), "metadata");
});

test("Maven scopes isolate profiles and plugin configuration", () => {
  const dep = dependency("g", "a", "${v}");
  const profile =
    "<profiles><profile><properties><v>2</v></properties><dependencies>" +
    dep +
    "</dependencies></profile></profiles>";
  const plugin =
    "<build><plugins><plugin><dependencies>" +
    dependency("g", "tool", "1.2+3") +
    "</dependencies><configuration><dependencies>" +
    dependency("g", "ignore", "4") +
    "</dependencies></configuration></plugin></plugins></build>";
  const project = pom(dependency("g", "outside", "${v}")).replace(
    "</project>",
    profile + plugin + "</project>",
  );
  const manifest = parseManifest("pom.xml", project);
  assert.deepEqual(manifest.dependencies, { "g:a": "2" });
  assert.deepEqual(manifest.devDependencies, { "g:tool": "1.2+3" });
});

test("a profile override blocks a root dependency edit before any file changes", async () => {
  const activation = "<activation><activeByDefault>true</activeByDefault></activation>";
  const profile =
    "<profile><id>default</id>" + activation + "<properties><v>2</v></properties></profile>";
  const project = pom(dependency("g", "a", "${v}"), "<v>1</v>");
  const original = project.replace("</project>", "<profiles>" + profile + "</profiles></project>");
  const options = projectFiles("profile-override", { "pom.xml": original });
  const codependencies = [{ "g:a": "3" }];
  for (const dryRun of [true, false]) {
    await assert.rejects(checkFiles({ ...options, codependencies, dryRun }), /shared property v/);
    assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), original);
  }
});

test("profile dependencies can still use local and inherited versions", () => {
  const local = dependency("g", "local", "${v}");
  const inherited = dependency("g", "inherited", "${common}");
  const profile =
    "<profile><properties><v>2</v></properties><dependencies>" +
    local +
    inherited +
    "</dependencies></profile>";
  const project = pom("", "<v>1</v><common>3</common>");
  const content = project.replace("</project>", "<profiles>" + profile + "</profiles></project>");
  const updated = rewriteJavaManifest("pom.xml", content, { "g:local": "4", "g:inherited": "5" });
  assert.equal(updated, content.replace(">2<", ">4<").replace(">3<", ">5<"));
});

test("a manifest edited during lookup keeps the user's changes", async () => {
  const original = pom(dependency("g", "a", "1"));
  const options = projectFiles("concurrent", { "pom.xml": original });
  const path = join(options.rootDir, "pom.xml");
  const edited = original + "<!-- added during lookup -->";
  mock.method(globalThis, "fetch", () => {
    writeFileSync(path, edited);
    return Promise.resolve(metadata(["2"]));
  });
  await assert.rejects(checkFiles(options), /Manifest changed during Java check/);
  assert.equal(readFileSync(path, "utf8"), edited);
});

test("POM edits preserve UTF-8 BOM, non-ASCII comments and CRLF and reject other encodings", async () => {
  const original =
    "\ufeff<!-- café 🐙 -->\r\n" + pom(dependency("g", "a", "1")).replaceAll("\n", "\r\n");
  const options = projectFiles("encoding", { "pom.xml": original });
  const policy = { ...options, codependencies: [{ "g:a": "2" }] };
  const path = join(options.rootDir, "pom.xml");
  await checkFiles(policy);
  assert.deepEqual(readFileSync(path), Buffer.from(original.replace(">1<", ">2<")));
  const unsupported =
    '<?xml version="1.0" encoding="ISO-8859-1"?>' + pom(dependency("g", "a", "1"));
  writeFileSync(path, unsupported);
  await assert.rejects(checkFiles(policy), /encoding/i);
  assert.equal(readFileSync(path, "utf8"), unsupported);
  const invalid = Buffer.concat([Buffer.from(original), Buffer.from([0xff])]);
  writeFileSync(path, invalid);
  await assert.rejects(checkFiles(policy), /Unsupported Java manifest encoding/);
  assert.deepEqual(readFileSync(path), invalid);
});

test("Gradle only updates literal calls at their original offsets", () => {
  const script = [
    'println("g:a:1") // implementation("g:a:1")',
    '/*\nimplementation("g:a:1")\n*/',
    '/* disabled /* reason */\nimplementation("g:a:1")\n*/',
    'val example = """\ntestImplementation("g:a:1")\n"""',
    'implementation("g:a:1" + extra)',
    'implementation("g:a:$version")',
    'implementation("g:a:1.+")',
    'dependencies { testImplementation("g:a:1:tests@jar") }',
    'testImplementation(\n  "g:b:2"\n)',
  ].join("\r\n");
  const manifest = parseManifest("build.gradle.kts", script);
  assert.deepEqual(manifest.dependencies, {});
  assert.deepEqual(manifest.devDependencies, { "g:a": "1", "g:b": "2" });
  const expected = script.replace("1:tests", "3:tests").replace("g:b:2", "g:b:4");
  assert.equal(
    rewriteJavaManifest("build.gradle.kts", script, { "g:a": "3", "g:b": "4" }),
    expected,
  );
});

test("the Gradle provider writes literal versions and refuses dynamic replacements", () => {
  const original = 'implementation "g:a:1"\n/* implementation "g:a:2" */\n';
  const options = projectFiles("groovy", { "build.gradle": original });
  const path = join(options.rootDir, "build.gradle");
  const provider = new JavaProvider({ packageManager: "gradle" });
  const manifest = provider.readManifest(path);
  manifest.dependencies["g:a"] = "1.+";
  assertThrows(() => provider.writeManifest(path, manifest), "Unsupported Java version");
  assert.equal(readFileSync(path, "utf8"), original);
  manifest.dependencies["g:a"] = "3";
  provider.writeManifest(path, manifest);
  assert.equal(readFileSync(path, "utf8"), original.replace("g:a:1", "g:a:3"));
});

test("catalog offsets ignore comments and rich constraints", () => {
  const content = [
    "[versions]",
    '"lib.v" = "1"',
    'rich = { strictly="[1,2[", prefer="1.5" }',
    "[libraries]",
    '"a.a" = { module="g:a", version.ref="lib.v" }',
    'b = { module="g:b", version="1" } # old version="0"',
    'c = { module="g:c", version={ strictly="1", prefer="2" } }',
    'd = { module="g:d", version.ref="rich" }',
  ].join("\r\n");
  const path = "gradle/libs.versions.toml";
  assert.deepEqual(parseManifest(path, content).dependencies, { "g:a": "1", "g:b": "1" });
  const expected = content.replace('= "1"', '= "3"').replace('version="1"', 'version="4"');
  const targets = { "g:a": "3", "g:b": "4", "g:d": "5" };
  assert.equal(rewriteJavaManifest(path, content, targets), expected);
});

test("reactor parents are local and inherited references block a parent edit", async () => {
  const coordinates = "<groupId>g</groupId><artifactId>parent</artifactId><version>1</version>";
  const project = pom(dependency("g", "a", "${v}"), "<v>1</v>").replace(
    "<project>",
    "<project>" + coordinates,
  );
  const child = pom(dependency("g", "other", "${v}")).replace(
    "<project>",
    "<project><parent>" + coordinates + "</parent>",
  );
  const files = { "pom.xml": project, "child/pom.xml": child };
  const options = projectFiles("reactor", files);
  const lookup = mockCentral(["2"]);
  await assert.rejects(checkFiles(options), /shared property v/);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), project);
  assert.equal(readFileSync(join(options.rootDir, "child/pom.xml"), "utf8"), child);
});

test("child-only targets respect Maven relativePath and the parent coordinates", async () => {
  const id = "<groupId>g</groupId><artifactId>parent</artifactId><version>1</version>";
  const parent = "<project>" + id + "<packaging>pom</packaging></project>";
  const files = ["app/pom.xml"];
  const codependencies = [{ "g:parent": "2" }];
  const cases = [
    ["", true],
    ["<relativePath>../base/pom.xml</relativePath>", true],
    ["<relativePath>../base</relativePath>", true],
    ["<relativePath/>", false],
    ["<relativePath>../other/pom.xml</relativePath>", false],
  ] as const;
  for (const [path, local] of cases) {
    const child = `<project><parent>${id}${path}</parent><artifactId>app</artifactId></project>`;
    const other = parent.replace(">parent<", ">unrelated<");
    const options = projectFiles("local-parent", {
      "pom.xml": parent,
      "base/pom.xml": parent,
      "other/pom.xml": other,
      "app/pom.xml": child,
    });
    const policy = { ...options, files, codependencies };
    const preview = await checkFiles({ ...policy, dryRun: true });
    assert.equal(preview[0]?.willUpdate ?? false, !local, path);
    await checkFiles(policy);
    const expected = local ? child : child.replace(">1<", ">2<");
    assert.equal(readFileSync(join(options.rootDir, files[0]), "utf8"), expected);
  }
});

test("a target rooted at the child leaves a parent above the root alone", async () => {
  const id = "<groupId>g</groupId><artifactId>parent</artifactId><version>1</version>";
  const child = `<project><parent>${id}</parent><artifactId>app</artifactId></project>`;
  const project = projectFiles("child-root", {
    "pom.xml": `<project>${id}</project>`,
    "app/pom.xml": child,
  });
  const rootDir = join(project.rootDir, "app");
  await checkFiles({ ...project, rootDir, codependencies: [{ "g:parent": "2" }] });
  assert.equal(readFileSync(join(rootDir, "pom.xml"), "utf8"), child);
});

test("a child override cannot move an inherited dependency", async () => {
  const id = "<groupId>g</groupId><artifactId>parent</artifactId><version>1</version>";
  const parent = pom(dependency("g", "excluded", "${v}"), "<v>1</v>").replace(
    "<project>",
    "<project>" + id,
  );
  const child = pom(dependency("g", "selected", "${v}"), "<v>2</v>").replace(
    "<project>",
    "<project><parent>" + id + "</parent><artifactId>app</artifactId>",
  );
  const options = projectFiles("child-override", { "pom.xml": parent, "app/pom.xml": child });
  const codependencies = [{ "g:selected": "3" }];
  for (const dryRun of [true, false]) {
    await assert.rejects(checkFiles({ ...options, codependencies, dryRun }), /shared property v/);
    assert.equal(readFileSync(join(options.rootDir, "app/pom.xml"), "utf8"), child);
    assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), parent);
  }
});

test("a child sees grandparent references even when it sorts before its parent", async () => {
  const id = "<groupId>g</groupId><artifactId>root</artifactId><version>1</version>";
  const root = pom(dependency("g", "excluded", "${v}"), "<v>1</v>").replace(
    "<project>",
    "<project>" + id,
  );
  const middle = `<project><parent>${id}</parent><artifactId>base</artifactId></project>`;
  const parent = id.replace(">root<", ">base<");
  const child = pom(dependency("g", "selected", "${v}"), "<v>2</v>").replace(
    "<project>",
    `<project><parent>${parent}</parent><artifactId>app</artifactId>`,
  );
  const files = ["base/app/pom.xml", "base/pom.xml"];
  const options = projectFiles("grandparent", {
    "pom.xml": root,
    "base/pom.xml": middle,
    "base/app/pom.xml": child,
  });
  const codependencies = [{ "g:selected": "3" }];
  await assert.rejects(checkFiles({ ...options, files, codependencies }), /shared property v/);
});

test("a module outside the selected file set makes a shared property ambiguous", async () => {
  const modules = "<modules><module>app</module></modules>";
  const profile = "<profiles><profile><id>extra</id>" + modules + "</profile></profiles>";
  const project = pom(dependency("g", "a", "${v}"), "<v>1</v>");
  for (const declaration of [modules, profile]) {
    const body = project.replace("</project>", declaration + "</project>");
    const options = projectFiles("incomplete", { "pom.xml": body });
    await assert.rejects(
      checkFiles({ ...options, codependencies: [{ "g:a": "2" }] }),
      /shared property v/,
    );
    assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), body);
  }
});

test("missing nested modules protect inherited versions in the root POM", async () => {
  const id = "<groupId>g</groupId><artifactId>root</artifactId><version>1</version>";
  const parent = pom(dependency("g", "a", "${v}"), "<v>1</v>").replace(
    "<project>",
    "<project>" + id,
  );
  const child =
    "<project><parent>" +
    id +
    "</parent><artifactId>child</artifactId>" +
    "<modules><module>missing</module></modules></project>";
  const options = projectFiles("missing-nested", { "pom.xml": parent, "child/pom.xml": child });
  await assert.rejects(
    checkFiles({ ...options, codependencies: [{ "g:a": "2" }] }),
    /shared property v/,
  );
  assert.equal(readFileSync(join(options.rootDir, "pom.xml"), "utf8"), parent);
});
