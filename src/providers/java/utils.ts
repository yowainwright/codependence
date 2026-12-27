import { basename } from "node:path";
import { readTomlAssignment } from "../toml";
import type {
  DependencyManifest,
  ResolvedDependencyVersions,
  JavaManifestEntry,
  JavaSource,
  JavaVersionOccurrence,
  JavaVersionSpan,
} from "../types";
import {
  JAVA_PATTERNS,
  GRADLE_QUALIFIER_RANKS,
  MAVEN_DEV_SCOPES,
  MAVEN_DEFAULT_PLUGIN_GROUP,
  MAVEN_XML_TOKEN,
  VERSION_QUALIFIER_RANKS,
} from "./constants";

type XmlElement = {
  name: string;
  start: number;
  end: number;
  value: string;
  children: XmlElement[];
};

type JavaManager = "gradle" | "maven";

type MavenProperties = Map<string, XmlElement | undefined>;

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "java",
} as const;

export const metadataUrl = (repositoryUrl: string, coordinate: string): string => {
  const [groupId, artifactId] = coordinate.split(":");
  const groupPath = groupId.replaceAll(".", "/");
  return `${repositoryUrl}/${groupPath}/${artifactId}/maven-metadata.xml`;
};

export const readMetadataVersions = (xml: string, coordinate: string): string[] => {
  const root = readXml(xml, "metadata");
  const group = xmlChild(root, "groupId")?.value;
  const artifact = xmlChild(root, "artifactId")?.value;
  const mismatch = group + ":" + artifact !== coordinate;
  const lists = xmlChildren(root, "versioning/versions");
  const versions = lists.length === 1 ? lists[0].children : [];
  const malformed = versions.some((item) => item.name !== "version" || !item.value);
  const invalid = mismatch || !versions.length || malformed;
  if (invalid) throw new Error("Invalid Maven metadata for " + coordinate);
  return versions.map(({ value }) => value);
};

export const latestJavaVersion = (
  versions: string[],
  current = "",
  manager: JavaManager = "maven",
): string => {
  const family = current ? versionFamily(current) : undefined;
  const allowsPrerelease = !isStableVersion(current);
  const candidates = versions.filter((version) => {
    const isAllowed = allowsPrerelease || isStableVersion(version);
    const isSameFamily = family === undefined || versionFamily(version) === family;
    const eligible = isLiteralVersion(version) && isAllowed && isSameFamily;
    return eligible;
  });
  return candidates.reduce((best, version) => {
    if (!best) return version;
    const newer = compareJavaVersions(version, best, manager) > 0;
    return newer ? version : best;
  }, current);
};

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  return manifestForOccurrences(filePath, javaSource(filePath, content).occurrences);
};

export const manifestForOccurrences = (
  filePath: string,
  occurrences: JavaVersionOccurrence[],
): DependencyManifest => {
  const runtimeNames = new Set(
    occurrences.filter(({ section }) => section === "dependencies").map(({ name }) => name),
  );
  const dependencies: Record<string, string> = {};
  const devDependencies: Record<string, string> = {};
  occurrences.forEach(({ name, value }) => {
    const section = runtimeNames.has(name) ? dependencies : devDependencies;
    section[name] ??= value;
  });
  const versions = Array.from(groupVersions(occurrences)).filter(([, values]) => values.size > 1);
  const manifest: DependencyManifest = { filePath, dependencies, devDependencies };
  if (versions.length === 0) return manifest;
  const dependencyVersions = versions.map(([name, values]) => [name, Array.from(values)]);
  return { ...manifest, dependencyVersions: Object.fromEntries(dependencyVersions) };
};

export const rewriteJavaManifest = (
  filePath: string,
  content: string,
  targets: Record<string, string>,
  resolved: ResolvedDependencyVersions = {},
): string => {
  return renderJavaSource(javaSource(filePath, content), targets, resolved);
};

export const renderJavaSource = (
  source: JavaSource,
  targets: Record<string, string>,
  resolved: ResolvedDependencyVersions,
): string => {
  const { occurrences, content, blocked } = source;
  const edits = javaEdits(occurrences, targets, resolved);
  for (const edit of edits) {
    const conflict = edit.property && blocked.has(edit.property);
    if (conflict) throw new Error("Cannot safely update shared property " + edit.property);
  }
  const ordered = edits.toSorted((left, right) => right.start - left.start);
  return ordered.reduce(
    (updated, { start, end, value }) => `${updated.slice(0, start)}${value}${updated.slice(end)}`,
    content,
  );
};

export const javaSource = (filePath: string, content: string): JavaSource => {
  const filename = basename(filePath);
  const blocked = new Set<string>();
  if (filename.endsWith(".toml")) {
    const occurrences = collectCatalogOccurrences(content, blocked);
    return { content, occurrences, blocked };
  }
  if (isGradleScript(filename)) {
    const occurrences = collectGradleOccurrences(content, filename.endsWith(".kts"));
    return { content, occurrences, blocked };
  }
  return mavenSource(content);
};

const compareJavaVersions = (left: string, right: string, manager: JavaManager): number => {
  const a = versionTokens(left, manager);
  const b = versionTokens(right, manager);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] === undefined) return -extraPart(b[index], manager);
    if (b[index] === undefined) return extraPart(a[index], manager);
    const difference = compareParts(a[index], b[index], manager);
    if (difference !== 0) return difference;
  }
  return 0;
};

const isStableVersion = (version: string): boolean => !JAVA_PATTERNS.PRERELEASE.test(version);

const versionFamily = (version: string): string => {
  const release = JAVA_PATTERNS.RELEASE_PREFIX.exec(version)?.[0] ?? "";
  const suffix = version.slice(release.length);
  const qualifiers = suffix.replace(JAVA_PATTERNS.PRERELEASE_QUALIFIER, "");
  return qualifiers.toLowerCase();
};

const extraPart = (part: string, manager: JavaManager): number => {
  if (JAVA_PATTERNS.NUMERIC_TOKEN.test(part)) return 1;
  if (manager === "gradle") return -1;
  return compareParts(part, "", manager);
};

const compareParts = (left: string, right: string, manager: JavaManager): number => {
  const a = JAVA_PATTERNS.NUMERIC_TOKEN.test(left);
  const b = JAVA_PATTERNS.NUMERIC_TOKEN.test(right);
  const numeric = a && b;
  if (numeric) return Number(BigInt(left) - BigInt(right));
  if (a) return 1;
  if (b) return -1;
  if (manager === "gradle") return compareQualifiers(left, right, GRADLE_QUALIFIER_RANKS, 0);
  return compareQualifiers(left, right, VERSION_QUALIFIER_RANKS, 8);
};

const compareQualifiers = (
  left: string,
  right: string,
  ranks: Record<string, number>,
  fallback: number,
) => {
  const rankA = ranks[left.toLowerCase()] ?? fallback;
  const rankB = ranks[right.toLowerCase()] ?? fallback;
  if (rankA !== rankB) return rankA - rankB;
  if (rankA !== fallback) return 0;
  if (left === right) return 0;
  if (left > right) return 1;
  return -1;
};

const versionTokens = (version: string, manager: JavaManager): string[] => {
  if (manager === "gradle") return version.split(/[.\-_+]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/i);
  const normalized = version.toLowerCase().replace(/(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/g, "-");
  return normalized.split(/[-_]/).flatMap((group) => {
    const tokens = group.split(".");
    const end = tokens.findLastIndex((part) => !/^(?:0+|final|ga|release|)$/.test(part));
    return tokens.slice(0, end + 1);
  });
};

const mavenSource = (content: string): JavaSource => {
  const project = readXml(content, "project");
  const properties = mavenProperties(project);
  const profiles = xmlChildren(project, "profiles/profile");
  const root = scopeOccurrences(project, properties);
  const referenced = new Set(root.map(({ property }) => property));
  const scopes = profiles.map((profile) => {
    const local = mavenProperties(profile);
    const names = Array.from(local.keys());
    const scoped = new Map([...properties, ...local]);
    const dependencies = scopeOccurrences(profile, scoped);
    return { names, dependencies };
  });
  const profileNames = scopes.flatMap(({ names }) => names);
  const blocked = new Set(profileNames.filter((name) => referenced.has(name)));
  const occurrences = root.concat(scopes.flatMap(({ dependencies }) => dependencies));
  const links = mavenLinks(project, profiles);
  const refs = mavenReferences(content, occurrences, properties, blocked);
  return { content, occurrences, blocked, ...refs, ...links };
};

const mavenReferences = (
  content: string,
  occurrences: JavaVersionOccurrence[],
  properties: MavenProperties,
  blocked: Set<string>,
) => {
  const consumed = new Set(occurrences.map(({ reference }) => reference));
  const source = content.replace(JAVA_PATTERNS.XML_COMMENT, blank);
  const references = new Set<string>();
  const inherited = new Set<string>();
  for (const ref of source.matchAll(/\$\{([\w.-]+)\}/g)) {
    references.add(ref[1]);
    if (consumed.has(ref.index)) continue;
    blocked.add(ref[1]);
    if (!properties.has(ref[1])) inherited.add(ref[1]);
  }
  return { references, inherited };
};

const mavenLinks = (project: XmlElement, profiles: XmlElement[]) => {
  const parent = xmlChild(project, "parent");
  const projectId = identity(project, parent);
  const parentPath = parent && (xmlChild(parent, "relativePath")?.value ?? "../pom.xml");
  const parentId = parentPath ? identity(parent) : undefined;
  const modules = [project, ...profiles]
    .flatMap((scope) => xmlChildren(scope, "modules/module"))
    .map(({ value }) => value);
  return { parentId, parentPath, projectId, modules };
};

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

const mavenProperties = (scope: XmlElement): MavenProperties => {
  const properties: MavenProperties = new Map();
  for (const block of xmlChildren(scope, "properties")) {
    block.children.forEach((item) => {
      const duplicate = properties.has(item.name);
      properties.set(item.name, duplicate ? undefined : item);
    });
  }
  return properties;
};

const scopeOccurrences = (scope: XmlElement, properties: MavenProperties) => {
  const parents = scope.name === "project" ? xmlChildren(scope, "parent") : [];
  const runtime = parents.concat(
    xmlChildren(scope, "dependencies/dependency"),
    xmlChildren(scope, "dependencyManagement/dependencies/dependency"),
  );
  const plugins = xmlChildren(scope, "build/plugins/plugin").concat(
    xmlChildren(scope, "build/pluginManagement/plugins/plugin"),
  );
  const tools = plugins.concat(
    plugins.flatMap((plugin) => xmlChildren(plugin, "dependencies/dependency")),
    xmlChildren(scope, "build/extensions/extension"),
  );
  const dependencies = runtime.flatMap((item) => mavenOccurrence(item, properties, false));
  return dependencies.concat(tools.flatMap((item) => mavenOccurrence(item, properties, true)));
};

const mavenOccurrence = (
  element: XmlElement,
  properties: MavenProperties,
  dev: boolean,
): JavaVersionOccurrence[] => {
  const name = mavenCoordinate(element);
  if (!name) return [];
  const declared = xmlChild(element, "version");
  if (!declared) return [];
  const property = JAVA_PATTERNS.PROPERTY_REFERENCE.exec(declared.value)?.[1];
  const version = property ? properties.get(property) : declared;
  if (!version) return [];
  if (!isLiteralVersion(version.value)) return [];
  const { value, start, end } = version;
  const section = mavenSection(element, dev);
  const parent = element.name === "parent";
  return [{ name, section, value, start, end, property, parent, reference: declared.start }];
};

const mavenCoordinate = (element: XmlElement) => {
  const fallback = element.name === "plugin" ? MAVEN_DEFAULT_PLUGIN_GROUP : "";
  const group = xmlChild(element, "groupId")?.value ?? fallback;
  const artifact = xmlChild(element, "artifactId")?.value;
  return coordinate(group, artifact);
};

const mavenSection = (element: XmlElement, dev: boolean) => {
  if (dev) return "devDependencies";
  const scope = xmlChild(element, "scope")?.value ?? "";
  return MAVEN_DEV_SCOPES.has(scope) ? "devDependencies" : "dependencies";
};

const identity = (element?: XmlElement, parent?: XmlElement) => {
  if (!element) return undefined;
  const group = xmlChild(element, "groupId") ?? xmlChild(parent, "groupId");
  const version = xmlChild(element, "version") ?? xmlChild(parent, "version");
  const artifact = xmlChild(element, "artifactId");
  const known = group && version && artifact;
  if (!known) return undefined;
  return [group.value, artifact.value, version.value].join(":");
};

const assertXmlEncoding = (text: string) => {
  const encoding = /^\s*<\?xml\s+[^?]*encoding\s*=\s*["']([^"']+)/i.exec(text)?.[1];
  const unsupported = encoding && !/^utf-?8$/i.test(encoding);
  if (unsupported) throw new Error("Unsupported XML encoding " + encoding);
};

const readXml = (text: string, root: string): XmlElement => {
  assertXmlEncoding(text);
  const invalid = new Error("Malformed XML " + root);
  const document: XmlElement = { name: "", start: 0, end: 0, value: "", children: [] };
  const stack = [document];
  let offset = 0;
  for (const token of text.matchAll(MAVEN_XML_TOKEN)) {
    const raw = text.slice(offset, token.index);
    const malformed = stack.length === 1 ? /\S/.test(raw) : /</.test(raw);
    if (malformed) throw invalid;
    offset = readXmlTag(text, token, stack, invalid);
  }
  const complete = stack.length === 1 && document.children.length === 1;
  const element = xmlChild(document, root);
  const valid = complete && element && !text.slice(offset).trim();
  if (!valid) throw invalid;
  return element;
};

const readXmlTag = (text: string, token: RegExpExecArray, stack: XmlElement[], invalid: Error) => {
  const [tag, closing, name, empty] = token;
  const offset = token.index + tag.length;
  if (!name) return offset;
  const parent = stack.at(-1)!;
  if (closing) {
    if (parent.name !== name) throw invalid;
    const body = text.slice(parent.start, token.index);
    parent.value = parent.children.length ? "" : body.trim();
    parent.start += body.length - body.trimStart().length;
    parent.end = parent.start + parent.value.length;
    stack.length--;
    return offset;
  }
  const child: XmlElement = { name, start: offset, end: offset, value: "", children: [] };
  parent.children[parent.children.length] = child;
  if (!empty) stack[stack.length] = child;
  return offset;
};

const xmlChildren = (element: XmlElement, path: string): XmlElement[] =>
  path.split("/").reduce(descend, [element]);

const xmlChild = (element: XmlElement | undefined, name: string): XmlElement | undefined =>
  element?.children.find((item) => item.name === name);

const descend = (nodes: XmlElement[], tag: string): XmlElement[] =>
  nodes.flatMap((node) => matchingChildren(node, tag));

const matchingChildren = (element: XmlElement, tag: string) =>
  element.children.filter(({ name }) => name === tag);

const catalogAlias = (alias: string): string =>
  alias.replace(JAVA_PATTERNS.TOML_ALIAS_SEPARATOR, ".");

const collectCatalogOccurrences = (
  content: string,
  blocked: Set<string>,
): JavaVersionOccurrence[] => {
  const entries = tomlEntries(content);
  const versionSpans = sectionEntries(entries, "versions").flatMap((entry) => {
    const span = tomlString(entry);
    return span ? [[catalogAlias(entry.key), span] as const] : [];
  });
  const versions = new Map(versionSpans);
  for (const entry of entries) protectCatalogRefs(entry, blocked);
  const libraries = sectionEntries(entries, "libraries");
  return libraries.flatMap((entry) => catalogLibrary(entry, versions) ?? []);
};

const protectCatalogRefs = (entry: JavaManifestEntry, blocked: Set<string>): void => {
  const path = entry.section ? entry.section + "." + entry.key : entry.key;
  const plugin = JAVA_PATTERNS.TOML_PLUGIN_PATH.test(path);
  const libraryVersion = JAVA_PATTERNS.TOML_LIBRARY_VERSION_PATH.test(path);
  const protectedPath = plugin || libraryVersion;
  if (!protectedPath) return;
  const direct = path.endsWith(".version.ref") ? tomlString(entry) : undefined;
  if (direct) {
    blocked.add(catalogAlias(direct.value));
    return;
  }
  for (const ref of entry.value.matchAll(JAVA_PATTERNS.TOML_REF)) blocked.add(catalogAlias(ref[2]));
};

const catalogLibrary = (
  entry: JavaManifestEntry,
  versions: Map<string, JavaVersionSpan>,
): JavaVersionOccurrence | undefined => {
  const notation = tomlString(entry);
  if (notation) return catalogNotation(notation);
  const fields = tomlFields(entry);
  const name = catalogCoordinate(fields);
  if (!name) return;
  const ref = fields.get("version.ref");
  const property = ref && catalogAlias(ref.value);
  const version = property ? versions.get(property) : fields.get("version");
  if (!version) return;
  if (!isLiteralVersion(version.value)) return;
  return { ...version, name, section: "dependencies", property };
};

const catalogCoordinate = (fields: Map<string, JavaVersionSpan>) => {
  const module = fields.get("module")?.value;
  if (module === undefined)
    return coordinate(fields.get("group")?.value, fields.get("name")?.value);
  return JAVA_PATTERNS.COORDINATE.test(module) ? module : undefined;
};

const tomlEntries = (content: string): JavaManifestEntry[] => {
  let section = "";
  const entries: JavaManifestEntry[] = [];
  for (const match of content.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    const header = JAVA_PATTERNS.TOML_SECTION.exec(line);
    if (header) section = header[1].replace(JAVA_PATTERNS.TOML_KEY_QUOTES_AND_WHITESPACE, "");
    const entry = readTomlAssignment(line, match.index);
    if (!entry) continue;
    const { valueOffset } = entry;
    const key = entry.key.replace(JAVA_PATTERNS.TOML_KEY_QUOTES_AND_WHITESPACE, "");
    const value = entry.value.replace(JAVA_PATTERNS.TOML_COMMENT, (text, comment) =>
      comment ? "" : text,
    );
    entries[entries.length] = { section, key, value, valueOffset };
  }
  return entries;
};

const tomlString = (entry: JavaManifestEntry): JavaVersionSpan | undefined => {
  const match = JAVA_PATTERNS.TOML_STRING.exec(entry.value);
  if (!match) return undefined;
  const start = entry.valueOffset + 1;
  return { value: match[2], start, end: start + match[2].length };
};

const tomlFields = (entry: JavaManifestEntry): Map<string, JavaVersionSpan> => {
  const fields = Array.from(entry.value.matchAll(JAVA_PATTERNS.TOML_FIELD), (field) => {
    const [text, key, ref, , value] = field;
    const name = ref ? key + ".ref" : key;
    const valueOffset = field.index + text.length - value.length - 1;
    const start = entry.valueOffset + valueOffset;
    return [name, { value, start, end: start + value.length }] as const;
  });
  return new Map(fields);
};

const catalogNotation = (notation: JavaVersionSpan): JavaVersionOccurrence | undefined => {
  const [groupId, artifactId, version, ...rest] = notation.value.split(":");
  const name = coordinate(groupId, artifactId);
  if (!name) return;
  if (rest.length) return;
  if (!isLiteralVersion(version ?? "")) return;
  const start = notation.start + name.length + 1;
  return { value: version, start, end: notation.end, name, section: "dependencies" };
};

const coordinate = (group?: string, artifact?: string): string | undefined => {
  if (!group) return;
  if (!artifact) return;
  const name = `${group}:${artifact}`;
  return JAVA_PATTERNS.COORDINATE.test(name) ? name : undefined;
};

const sectionEntries = (entries: JavaManifestEntry[], name: string): JavaManifestEntry[] =>
  entries.filter(({ section }) => section === name);

const collectGradleOccurrences = (content: string, kotlin: boolean): JavaVersionOccurrence[] => {
  const occurrences: JavaVersionOccurrence[] = [];
  const tokens = new RegExp(JAVA_PATTERNS.GRADLE_TOKEN);
  for (let match = tokens.exec(content); match; match = tokens.exec(content)) {
    const [text, configuration, opening, , name, value, suffix] = match;
    if (text === "/*") tokens.lastIndex = commentEnd(content, tokens.lastIndex, kotlin);
    if (!configuration) continue;
    if (!JAVA_PATTERNS.GRADLE_CONFIGURATION.test(configuration)) continue;
    if (!isLiteralVersion(value)) continue;
    const end = match.index + text.length - 1 - suffix.length;
    const rest = content.slice(tokens.lastIndex);
    if (!isGradleCallEnd(rest, opening)) continue;
    const start = end - value.length;
    const development = /^(?:android)?test/i.test(configuration);
    const section = development ? "devDependencies" : "dependencies";
    occurrences[occurrences.length] = { name, value, section, start, end };
  }
  return occurrences;
};

const isGradleCallEnd = (rest: string, opening: string): boolean => {
  const closing = opening ? JAVA_PATTERNS.GRADLE_END : JAVA_PATTERNS.GROOVY_END;
  return closing.test(rest);
};

const commentEnd = (content: string, start: number, kotlin: boolean): number => {
  const markers = kotlin ? /\/\*|\*\//g : /\*\//g;
  markers.lastIndex = start;
  let depth = 1;
  for (const match of content.matchAll(markers)) {
    depth += match[0] === "/*" ? 1 : -1;
    if (depth === 0) return match.index + 2;
  }
  return content.length;
};

const isGradleScript = (filename: string): boolean =>
  filename.endsWith(".gradle") || filename.endsWith(".gradle.kts");

const groupVersions = (occurrences: JavaVersionOccurrence[]): Map<string, Set<string>> => {
  const groups = new Map<string, Set<string>>();
  occurrences.forEach(({ name, value }) => {
    const versions = groups.get(name) ?? new Set<string>();
    versions.add(value);
    groups.set(name, versions);
  });
  return groups;
};

const javaEdits = (
  occurrences: JavaVersionOccurrence[],
  targets: Record<string, string>,
  resolved: ResolvedDependencyVersions,
): JavaVersionOccurrence[] => {
  const changes = new Map<number, { occurrence: JavaVersionOccurrence; values: Set<string> }>();
  occurrences.forEach((occurrence) => {
    const versions = resolved[occurrence.name];
    const selected = versions ? versions[occurrence.value] : targets[occurrence.name];
    const target = selected ?? occurrence.value;
    if (!isLiteralVersion(target)) {
      throw new Error(`Unsupported Java version "${target}" for ${occurrence.name}`);
    }
    const change = changes.get(occurrence.start) ?? { occurrence, values: new Set<string>() };
    change.values.add(target);
    changes.set(occurrence.start, change);
  });
  const grouped = Array.from(changes.values());
  const conflict = grouped.find(({ values }) => values.size > 1);
  if (conflict) throw conflictError(conflict.occurrence, conflict.values);
  return grouped.flatMap(({ occurrence, values }) => {
    const [value] = values;
    if (value === occurrence.value) return [];
    return [{ ...occurrence, value }];
  });
};

const isLiteralVersion = (value: string): boolean => {
  const isLiteral = JAVA_PATTERNS.LITERAL_VERSION.test(value);
  const hasNumber = JAVA_PATTERNS.HAS_NUMBER.test(value);
  const isStatic = hasNumber && !JAVA_PATTERNS.DYNAMIC_VERSION.test(value);
  return isLiteral && isStatic;
};

const conflictError = (occurrence: JavaVersionOccurrence, values: Set<string>): Error => {
  const label = occurrence.property ? `"${occurrence.property}"` : occurrence.name;
  const targets = Array.from(values).join(", ");
  return new Error(
    `Conflicting Java versions for shared version ${label}: ${targets}. Pin the dependencies that share it to one version.`,
  );
};
