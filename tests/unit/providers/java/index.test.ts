import { after, afterEach, before, test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertRejects, assertThrows } from "../../../helpers/assertions";
import { JavaProvider } from "../../../../src/providers/java";
import {
  latestJavaVersion,
  parseManifest,
  rewriteJavaManifest,
} from "../../../../src/providers/java/utils";
import { detectLanguage } from "../../../../src/providers";
import { checkFiles, requestDeduplicator, versionCache } from "../../../../src/manifest";

const root = join(import.meta.dirname, ".tmp-java");
const dependency = (group: string, artifact: string, version: string, extra = ""): string =>
  `<dependency><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>${version}</version>${extra}</dependency>`;
const pom = (body: string, properties = ""): string =>
  `<project>\n  <properties>${properties}</properties>\n  <dependencies>\n    ${body}\n  </dependencies>\n</project>\n`;
const metadata = (versions: string[]): Response => {
  const entries = versions.map((version) => `<version>${version}</version>`).join("");
  return new Response(
    `<metadata><versioning><versions>${entries}</versions></versioning></metadata>`,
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
    "com.fasterxml.jackson.core:jackson-databind": "2.15.0",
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
    return Promise.resolve(metadata(["32.1.3-jre", "33.4.0-jre", "33.4.0-android"]));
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

test("Java projects are detected by build file", () => {
  const maven = join(root, "detect-maven");
  const gradle = join(root, "detect-gradle");
  mkdirSync(maven, { recursive: true });
  mkdirSync(gradle, { recursive: true });
  writeFileSync(join(maven, "pom.xml"), pom(dependency("a", "b", "1.0")));
  writeFileSync(join(gradle, "build.gradle.kts"), 'dependencies { implementation("a:b:1.0") }\n');
  assert.strictEqual(detectLanguage(maven)[0].packageManager, "maven");
  assert.strictEqual(detectLanguage(gradle)[0].packageManager, "gradle");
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
