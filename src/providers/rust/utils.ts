import type { CargoSection, CargoSectionTarget, CargoTable, DependencyManifest } from "../types";
import { updateScalarRange } from "../infra";
import { appendDependencyVersion, type MutableManifest } from "../utils";
import {
  readTomlAssignment,
  readTomlString,
  tomlParts,
  unquoteTomlKey,
  type TomlAssignment,
  type TomlPart,
} from "../toml";
import { CARGO_PATTERNS, CARGO_SECTION_PREFIX_LENGTHS, CARGO_SECTION_TARGETS } from "./constants";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const dependencies: MutableManifest = { filePath, dependencies: {} };
  const devDependencies: MutableManifest = { filePath, dependencies: {} };
  const sections = { dependencies, devDependencies };
  const versions: MutableManifest = { filePath, dependencies: {} };
  const registries = new Map<string, Map<string, Set<string>>>();
  for (const { section, name, version, registry } of cargoDependencies(content)) {
    appendDependencyVersion(sections[section], name, version.value);
    appendDependencyVersion(versions, name, version.value);
    recordCargoRegistry(registries, name, version.value, registry);
  }
  const manifest = {
    filePath,
    dependencies: dependencies.dependencies,
    devDependencies: devDependencies.dependencies,
  };
  return withCargoVersions(manifest, sections, versions, registries);
};

const withCargoVersions = (
  manifest: DependencyManifest,
  sections: Record<CargoSectionTarget, MutableManifest>,
  versions: MutableManifest,
  registries: Map<string, Map<string, Set<string>>>,
): DependencyManifest => {
  const repeated = Object.entries(versions.dependencyVersions ?? {}).filter(
    ([, values]) => values.length > 1,
  );
  if (repeated.length) {
    manifest.dependencyVersions = Object.fromEntries(repeated);
    manifest.dependencyVersionsBySection = {
      dependencies: sections.dependencies.dependencyVersions,
      devDependencies: sections.devDependencies.dependencyVersions,
    };
  }
  const entries = Array.from(
    registries,
    ([name, versions]) => [name, cargoRegistryLists(versions)] as const,
  ).filter(([, versions]) => versions.length);
  if (entries.length) {
    manifest.cargoRegistries = Object.fromEntries(
      entries.map(([name, versions]) => [name, Object.fromEntries(versions)]),
    );
  }
  return manifest;
};

const cargoRegistryLists = (versions: Map<string, Set<string>>) => {
  const sources = new Map<string, string[]>();
  for (const [version, registries] of versions) {
    const implicit = registries.size === 1 && registries.has("");
    if (!implicit) sources.set(version, Array.from(registries));
  }
  return Array.from(sources);
};

const recordCargoRegistry = (
  refs: Map<string, Map<string, Set<string>>>,
  name: string,
  version: string,
  registry: string,
): void => {
  const sources = refs.get(name) ?? new Map<string, Set<string>>();
  const registries = sources.get(version) ?? new Set<string>();
  registries.add(registry);
  sources.set(version, registries);
  refs.set(name, sources);
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const parts: string[] = [];
  let end = 0;
  for (const declaration of cargoDependencies(content)) {
    const { version } = declaration;
    const next = cargoTargetVersion(manifest, declaration);
    const unchanged = !next || next === version.value;
    if (unchanged) continue;
    const segment = content.slice(end, version.end);
    const range = { ...version, start: version.start - end, end: segment.length };
    parts[parts.length] = updateScalarRange(segment, range, next);
    end = version.end;
  }
  parts[parts.length] = content.slice(end);
  return parts.join("");
};

type CargoDeclaration = NonNullable<ReturnType<typeof readCargoFields>> & {
  section: CargoSectionTarget;
};

const cargoTargetVersion = (manifest: DependencyManifest, declaration: CargoDeclaration) => {
  const { name, version } = declaration;
  const { resolvedDependencyVersions } = manifest;
  if (resolvedDependencyVersions) return resolvedDependencyVersions[name]?.[version.value];
  return cargoManifestTarget(manifest, declaration);
};

const cargoManifestTarget = (manifest: DependencyManifest, declaration: CargoDeclaration) => {
  const { section, name, alias, version } = declaration;
  const dependencies = manifest[section];
  if (!dependencies) return undefined;
  if (!Object.hasOwn(dependencies, name)) {
    return Object.hasOwn(dependencies, alias) ? dependencies[alias] : undefined;
  }
  const versions = manifest.dependencyVersionsBySection?.[section]?.[name];
  const target = dependencies[name];
  const unchanged = versions?.at(-1) === target;
  return unchanged ? version.value : target;
};

export const readLatestCargoVersion = (stdout: string, packageName: string): string => {
  const name = normalizeCargoPackageName(packageName);
  for (const line of stdout.split("\n")) {
    const dependency = readCargoDependency(readTomlAssignment(line));
    if (!dependency) continue;
    if (normalizeCargoPackageName(dependency.alias) === name) return dependency.version.value;
  }
  return "";
};

export const normalizeCargoPackageName = (packageName: string): string =>
  packageName.replaceAll("_", "-");

export const isCargoPackageName = (name: string): boolean =>
  name.length > 0 && !/[^A-Za-z0-9_-]/.test(name);

function* cargoDependencies(content: string) {
  const statements = Array.from(tomlParts(content, "\n"));
  for (const table of readCargoTables(statements)) {
    const body = statements.slice(table.start, table.end);
    if (!table.alias) {
      yield* readCargoDependencyLines(body, table.section);
      continue;
    }
    const dependency = readCargoFields(body, table.alias);
    if (dependency) yield { ...dependency, section: table.section };
  }
}

function* readCargoTables(statements: TomlPart[]): Iterable<CargoTable> {
  let table: CargoSection | null = null;
  let start = 0;
  for (const [index, { text }] of statements.entries()) {
    const header = CARGO_PATTERNS.HEADER.exec(text);
    if (!header) continue;
    if (table) yield { ...table, start, end: index };
    const singleTable = header[1] === "[" && header[3] === "]";
    table = singleTable ? parseCargoSection(header[2]) : null;
    start = index + 1;
  }
  if (table) yield { ...table, start, end: statements.length };
}

const parseCargoSection = (section: string): CargoSection | null => {
  const keys = section.match(CARGO_PATTERNS.KEYS) ?? [];
  const path = keys.map(unquoteTomlKey);
  const prefixLength = CARGO_SECTION_PREFIX_LENGTHS.get(path[0]) ?? 0;
  const [table, alias] = path.slice(prefixLength);
  if (!Object.hasOwn(CARGO_SECTION_TARGETS, table)) return null;
  if (path.length - prefixLength > 2) return null;
  const invalidAlias = alias !== undefined && !isCargoPackageName(alias);
  if (invalidAlias) return null;
  const target = CARGO_SECTION_TARGETS[table];
  return { section: target, alias };
};

function* readCargoDependencyLines(parts: TomlPart[], section: CargoSectionTarget) {
  for (const { text, offset } of parts) {
    const dependency = readCargoDependency(readTomlAssignment(text, offset));
    if (dependency) yield { ...dependency, section };
  }
}

const readCargoDependency = (entry: TomlAssignment | null) => {
  if (!entry) return null;
  const alias = unquoteTomlKey(entry.key);
  if (!isCargoPackageName(alias)) return null;
  if (entry.value.startsWith("{")) return readInlineDependency(entry, alias);
  const version = readCargoVersion(entry);
  return version ? { alias, name: alias, version, registry: "" } : null;
};

const readCargoVersion = (entry: TomlAssignment | null | undefined) => {
  const version = readTomlString(entry);
  const compound = version?.value.includes(",");
  return compound ? null : version;
};

const readInlineDependency = ({ value, valueOffset }: TomlAssignment, alias: string) => {
  const body = tomlParts(value.slice(1), "}", valueOffset + 1).next().value;
  const closed = body && value[body.text.length + 1] === "}";
  if (!closed) return null;
  const fields = tomlParts(body.text, ",", body.offset);
  return readCargoFields(fields, alias);
};

const readCargoFields = (parts: Iterable<TomlPart>, alias: string) => {
  const fields = new Map<string, TomlAssignment>();
  for (const { text, offset } of parts) {
    const field = readTomlAssignment(text, offset);
    if (field) fields.set(unquoteTomlKey(field.key), field);
  }
  const local = fields.has("path") || fields.has("git");
  if (local) return null;
  const version = readCargoVersion(fields.get("version"));
  if (!version) return null;
  const fieldValue = (key: string) => readTomlString(fields.get(key))?.value ?? "";
  const name = fieldValue("package") || alias;
  const registry = fieldValue("registry");
  return { alias, name, version, registry };
};
