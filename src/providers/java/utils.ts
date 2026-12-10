import { basename } from "node:path";
import type {
  DependencyManifest,
  JavaFetch,
  JavaManifestEntry,
  JavaSectionTarget,
  JavaVersionOccurrence,
  JavaVersionSpan,
} from "../types";
import {
  JAVA_PATTERNS,
  MAVEN_DEV_SCOPES,
  MAVEN_ELEMENTS,
  MAVEN_PLUGIN_DEPENDENCY,
  VERSION_QUALIFIER_RANKS,
} from "./constants";

type MavenElement = {
  readonly name: string;
  readonly group: string;
  readonly masked: readonly string[];
  readonly section: JavaSectionTarget;
};
type MavenProperties = Map<string, JavaVersionSpan | null>;
type MavenVersion = JavaVersionSpan & { readonly property?: string };

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const defaultFetch: JavaFetch = globalThis.fetch.bind(globalThis);

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

const isCoordinatePart = (value: string | undefined): value is string =>
  JAVA_PATTERNS.COORDINATE_PART.test(value ?? "");

export const isLiteralVersion = (value: string): boolean => {
  const isLiteral = JAVA_PATTERNS.LITERAL_VERSION.test(value);
  const hasNumber = JAVA_PATTERNS.HAS_NUMBER.test(value);
  const isStatic = hasNumber && !JAVA_PATTERNS.DYNAMIC_VERSION.test(value);
  return isLiteral && isStatic;
};

export const isStableVersion = (version: string): boolean =>
  !JAVA_PATTERNS.PRERELEASE.test(version);

const versionFamily = (version: string): string => {
  const release = JAVA_PATTERNS.RELEASE_PREFIX.exec(version)?.[0] ?? "";
  const suffix = version.slice(release.length);
  const qualifiers = suffix.replace(JAVA_PATTERNS.PRERELEASE_QUALIFIER, "");
  return qualifiers.replace(/\d+/g, "#").toLowerCase();
};

const paddingToken = (other: string): string => {
  const isNumeric = JAVA_PATTERNS.NUMERIC_TOKEN.test(other);
  return isNumeric ? "0" : "";
};

const tokenRank = (token: string): number =>
  VERSION_QUALIFIER_RANKS[token] ?? VERSION_QUALIFIER_RANKS[""];

const compareTokens = (left: string | undefined, right: string | undefined): number => {
  const leftToken = left ?? paddingToken(right ?? "");
  const rightToken = right ?? paddingToken(left ?? "");
  const leftNumeric = JAVA_PATTERNS.NUMERIC_TOKEN.test(leftToken);
  const rightNumeric = JAVA_PATTERNS.NUMERIC_TOKEN.test(rightToken);
  const isNumericPair = leftNumeric && rightNumeric;
  if (isNumericPair) return Number(leftToken) - Number(rightToken);
  if (leftNumeric) return 1;
  if (rightNumeric) return -1;
  const rankDifference = tokenRank(leftToken) - tokenRank(rightToken);
  if (rankDifference !== 0) return rankDifference;
  return leftToken.localeCompare(rightToken);
};

const versionTokens = (version: string): string[] =>
  version
    .toLowerCase()
    .split(JAVA_PATTERNS.VERSION_TOKEN_SEPARATOR)
    .filter((token) => token.length > 0);

export const compareJavaVersions = (left: string, right: string): number => {
  const leftTokens = versionTokens(left);
  const rightTokens = versionTokens(right);
  const length = Math.max(leftTokens.length, rightTokens.length);
  for (let index = 0; index < length; index++) {
    const difference = compareTokens(leftTokens[index], rightTokens[index]);
    if (difference !== 0) return difference;
  }
  return 0;
};

export const latestJavaVersion = (versions: string[], current = ""): string => {
  const family = current ? versionFamily(current) : undefined;
  const allowsPrerelease = !isStableVersion(current);
  const candidates = versions.filter((version) => {
    const isAllowed = allowsPrerelease || isStableVersion(version);
    const isSameFamily = family === undefined || versionFamily(version) === family;
    return isAllowed && isSameFamily;
  });
  const latest = candidates.toSorted(compareJavaVersions).at(-1) ?? "";
  const isDowngrade = Boolean(latest) && compareJavaVersions(latest, current) < 0;
  return isDowngrade ? current : latest;
};

export const metadataUrl = (repositoryUrl: string, coordinate: string): string => {
  const [groupId, artifactId] = coordinate.split(":");
  const groupPath = groupId.replaceAll(".", "/");
  return `${repositoryUrl}/${groupPath}/${artifactId}/maven-metadata.xml`;
};

export const readMetadataVersions = (xml: string): string[] =>
  Array.from(xml.matchAll(JAVA_PATTERNS.METADATA_VERSION), (match) => match[1]);

const xmlChild = (body: string, offset: number, name: string): JavaVersionSpan | undefined => {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(body);
  if (!match) return undefined;
  const raw = match[1];
  const value = raw.trim();
  const valueOffset = match.index + name.length + 2 + raw.indexOf(value);
  const start = offset + valueOffset;
  return { value, start, end: start + value.length };
};

const maskElements = (body: string, names: readonly string[]): string =>
  names.reduce((masked, name) => {
    const element = new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?</${name}>`, "g");
    return masked.replace(element, blank);
  }, body);

const propertyDeclarations = (block: RegExpExecArray) => {
  const blockOffset = block.index + "<properties>".length;
  const declarations = Array.from(block[1].matchAll(JAVA_PATTERNS.XML_PROPERTY));
  return declarations.map((property) => {
    const name = property[1];
    const span = xmlChild(property[0], blockOffset + property.index, name);
    return { name, span };
  });
};

const mavenProperties = (content: string): MavenProperties => {
  const blocks = Array.from(content.matchAll(JAVA_PATTERNS.XML_PROPERTIES));
  const declarations = blocks.flatMap(propertyDeclarations);
  const properties: MavenProperties = new Map();
  declarations.forEach(({ name, span }) => {
    const isDuplicate = properties.has(name);
    properties.set(name, isDuplicate ? null : (span ?? null));
  });
  return properties;
};

const mavenVersion = (declared: JavaVersionSpan, properties: MavenProperties) => {
  const reference = JAVA_PATTERNS.PROPERTY_REFERENCE.exec(declared.value);
  if (!reference) return isLiteralVersion(declared.value) ? declared : undefined;
  const property = properties.get(reference[1]);
  if (!property) return undefined;
  if (!isLiteralVersion(property.value)) return undefined;
  const version: MavenVersion = { ...property, property: reference[1] };
  return version;
};

const mavenOccurrence = (
  match: RegExpExecArray,
  context: { element: MavenElement; properties: MavenProperties },
): JavaVersionOccurrence | undefined => {
  const { element, properties } = context;
  const offset = match.index + element.name.length + 2;
  const body = maskElements(match[1], element.masked);
  const groupId = xmlChild(body, offset, "groupId")?.value ?? element.group;
  const artifactId = xmlChild(body, offset, "artifactId")?.value;
  const declared = xmlChild(body, offset, "version");
  const hasCoordinate = isCoordinatePart(groupId) && isCoordinatePart(artifactId);
  const isDeclared = hasCoordinate && declared !== undefined;
  if (!isDeclared) return undefined;
  const version = mavenVersion(declared, properties);
  if (!version) return undefined;
  const scope = xmlChild(body, offset, "scope")?.value ?? "";
  const section = MAVEN_DEV_SCOPES.has(scope) ? "devDependencies" : element.section;
  return { ...version, name: `${groupId}:${artifactId}`, section };
};

const elementOccurrences = (
  content: string,
  context: { element: MavenElement; properties: MavenProperties },
): JavaVersionOccurrence[] => {
  const { name } = context.element;
  const pattern = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g");
  const matches = Array.from(content.matchAll(pattern));
  return matches.flatMap((match) => mavenOccurrence(match, context) ?? []);
};

const maskedText = (content: string, masked: string): string =>
  content.replace(/[^\n]/g, (char, index: number) => (char === masked[index] ? " " : char));

const collectMavenOccurrences = (content: string): JavaVersionOccurrence[] => {
  const masked = content.replace(JAVA_PATTERNS.XML_COMMENT, blank);
  const properties = mavenProperties(masked);
  const withoutPlugins = maskElements(masked, ["plugin"]);
  const plugins = maskedText(masked, withoutPlugins);
  const declared = MAVEN_ELEMENTS.flatMap((element) => {
    const source = element.name === "dependency" ? withoutPlugins : masked;
    return elementOccurrences(source, { element, properties });
  });
  const pluginContext = { element: MAVEN_PLUGIN_DEPENDENCY, properties };
  return declared.concat(elementOccurrences(plugins, pluginContext));
};

const linesWithOffsets = (content: string): Array<{ line: string; offset: number }> =>
  content.split("\n").reduce<Array<{ line: string; offset: number }>>((lines, line) => {
    const previous = lines.at(-1);
    const offset = previous ? previous.offset + previous.line.length + 1 : 0;
    return lines.concat({ line, offset });
  }, []);

const tomlEntries = (content: string): JavaManifestEntry[] => {
  const initial = { section: "", entries: [] as JavaManifestEntry[] };
  const parsed = linesWithOffsets(content).reduce((state, { line, offset }) => {
    const header = JAVA_PATTERNS.TOML_SECTION.exec(line);
    if (header) return { section: header[1], entries: state.entries };
    const entry = JAVA_PATTERNS.TOML_ENTRY.exec(line);
    if (!entry) return state;
    const valueOffset = offset + line.length - entry[2].length;
    const parsedEntry = { section: state.section, key: entry[1], value: entry[2], valueOffset };
    return { section: state.section, entries: state.entries.concat(parsedEntry) };
  }, initial);
  return parsed.entries;
};

const tomlString = (entry: JavaManifestEntry): JavaVersionSpan | undefined => {
  const match = JAVA_PATTERNS.TOML_STRING.exec(entry.value);
  if (!match) return undefined;
  const start = entry.valueOffset + 1;
  return { value: match[2], start, end: start + match[2].length };
};

const tomlFields = (entry: JavaManifestEntry): Map<string, JavaVersionSpan> => {
  const fields = Array.from(entry.value.matchAll(JAVA_PATTERNS.TOML_FIELD), (field) => {
    const [text, name, , value] = field;
    const valueOffset = field.index + text.length - value.length - 1;
    const start = entry.valueOffset + valueOffset;
    return [name, { value, start, end: start + value.length }] as const;
  });
  return new Map(fields);
};

const catalogNotation = (notation: JavaVersionSpan): JavaVersionOccurrence | undefined => {
  const [groupId, artifactId, version, ...rest] = notation.value.split(":");
  const hasCoordinate = isCoordinatePart(groupId) && isCoordinatePart(artifactId);
  const isPlainNotation = hasCoordinate && rest.length === 0;
  const isPinned = isPlainNotation && isLiteralVersion(version ?? "");
  if (!isPinned) return undefined;
  const start = notation.start + groupId.length + artifactId.length + 2;
  const name = `${groupId}:${artifactId}`;
  return { value: version, start, end: notation.end, name, section: "dependencies" };
};

const catalogLibrary = (
  entry: JavaManifestEntry,
  versions: Map<string, JavaVersionSpan>,
): JavaVersionOccurrence | undefined => {
  const notation = tomlString(entry);
  if (notation) return catalogNotation(notation);
  const fields = tomlFields(entry);
  const group = fields.get("group")?.value;
  const artifact = fields.get("name")?.value;
  const name = fields.get("module")?.value ?? `${group}:${artifact}`;
  const property = fields.get("version.ref")?.value;
  const version = property ? versions.get(property) : fields.get("version");
  const isVersioned = Boolean(version) && isLiteralVersion(version?.value ?? "");
  const isPinned = isVersioned && JAVA_PATTERNS.COORDINATE.test(name);
  if (!isPinned) return undefined;
  return { ...(version as JavaVersionSpan), name, section: "dependencies", property };
};

const sectionEntries = (entries: JavaManifestEntry[], name: string): JavaManifestEntry[] =>
  entries.filter(({ section }) => section === name);

const collectCatalogOccurrences = (content: string): JavaVersionOccurrence[] => {
  const entries = tomlEntries(content);
  const versionSpans = sectionEntries(entries, "versions").flatMap((entry) => {
    const span = tomlString(entry);
    return span ? [[entry.key, span] as const] : [];
  });
  const versions = new Map(versionSpans);
  const libraries = sectionEntries(entries, "libraries");
  return libraries.flatMap((entry) => catalogLibrary(entry, versions) ?? []);
};

const gradleLineOccurrences = (line: string, offset: number): JavaVersionOccurrence[] => {
  if (JAVA_PATTERNS.GRADLE_COMMENT.test(line)) return [];
  const configuration = JAVA_PATTERNS.GRADLE_CONFIGURATION.exec(line)?.[1] ?? "";
  const section = configuration.startsWith("test") ? "devDependencies" : "dependencies";
  const matches = Array.from(line.matchAll(JAVA_PATTERNS.GRADLE_COORDINATE));
  return matches.flatMap((match) => {
    const [, , groupId, artifactId, version] = match;
    if (!isLiteralVersion(version)) return [];
    const start = offset + match.index + groupId.length + artifactId.length + 3;
    const name = `${groupId}:${artifactId}`;
    return [{ value: version, start, end: start + version.length, name, section }];
  });
};

const collectGradleOccurrences = (content: string): JavaVersionOccurrence[] =>
  linesWithOffsets(content).flatMap(({ line, offset }) => gradleLineOccurrences(line, offset));

const isGradleScript = (filename: string): boolean =>
  filename.endsWith(".gradle") || filename.endsWith(".gradle.kts");

export const javaOccurrences = (filePath: string, content: string): JavaVersionOccurrence[] => {
  const filename = basename(filePath);
  if (filename.endsWith(".toml")) return collectCatalogOccurrences(content);
  if (isGradleScript(filename)) return collectGradleOccurrences(content);
  return collectMavenOccurrences(content);
};

const groupVersions = (occurrences: JavaVersionOccurrence[]): Map<string, Set<string>> => {
  const groups = new Map<string, Set<string>>();
  occurrences.forEach(({ name, value }) => {
    const versions = groups.get(name) ?? new Set<string>();
    versions.add(value);
    groups.set(name, versions);
  });
  return groups;
};

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const occurrences = javaOccurrences(filePath, content);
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

const conflictError = (occurrence: JavaVersionOccurrence, values: Set<string>): Error => {
  const label = occurrence.property ? `"${occurrence.property}"` : occurrence.name;
  const targets = Array.from(values).join(", ");
  return new Error(
    `Conflicting Java versions for shared version ${label}: ${targets}. Pin the dependencies that share it to one version.`,
  );
};

const javaEdits = (
  occurrences: JavaVersionOccurrence[],
  targets: Record<string, string>,
): JavaVersionSpan[] => {
  const changes = new Map<number, { occurrence: JavaVersionOccurrence; values: Set<string> }>();
  occurrences.forEach((occurrence) => {
    const target = targets[occurrence.name];
    const isChange = Boolean(target) && target !== occurrence.value;
    if (!isChange) return;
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
  return grouped.map(({ occurrence, values }) => ({ ...occurrence, value: [...values][0] }));
};

export const rewriteJavaManifest = (
  filePath: string,
  content: string,
  targets: Record<string, string>,
): string => {
  const edits = javaEdits(javaOccurrences(filePath, content), targets);
  const ordered = edits.toSorted((left, right) => right.start - left.start);
  return ordered.reduce(
    (updated, { start, end, value }) => `${updated.slice(0, start)}${value}${updated.slice(end)}`,
    content,
  );
};
