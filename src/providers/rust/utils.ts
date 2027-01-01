import type { CargoSection, CargoSectionTarget, CargoTable, DependencyManifest } from "../types";
import { updateScalarRange } from "../infra";
import {
  maskTomlMultilineStrings,
  readTomlAssignment,
  readTomlString,
  type TomlAssignment,
} from "../toml";
import {
  CARGO_LOCAL_SOURCES,
  CARGO_PATTERNS,
  CARGO_SECTION_PREFIX_LENGTHS,
  CARGO_SECTION_TARGETS,
} from "./constants";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const sections: Record<CargoSectionTarget, Record<string, string>> = {
    dependencies: {},
    devDependencies: {},
  };
  for (const { section, name, version } of cargoDependencies(content)) {
    sections[section][name] = version.value;
  }
  return { filePath, ...sections };
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  for (const { section, index, name, alias, version } of cargoDependencies(content)) {
    const dependencies = manifest[section];
    const next = dependencies?.[name] || dependencies?.[alias];
    if (!next) continue;
    lines[index] = updateScalarRange(lines[index], version, next);
  }
  return lines.join("\n");
};

export const readLatestCargoVersion = (stdout: string, packageName: string): string => {
  const name = normalizeCargoPackageName(packageName);
  for (const line of stdout.split("\n")) {
    const dependency = readCargoDependency(line);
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
  const masked = maskTomlMultilineStrings(content);
  const lines = masked.split("\n");
  for (const table of readCargoTables(lines)) {
    if (!table.alias) {
      yield* readCargoDependencyLines(lines, table);
      continue;
    }
    const dependency = readDetailedDependency(lines, table, table.alias);
    if (dependency) yield dependency;
  }
}

function* readCargoTables(lines: string[]): Iterable<CargoTable> {
  let table: CargoSection | null = null;
  let start = 0;
  for (const [index, line] of lines.entries()) {
    const header = CARGO_PATTERNS.HEADER.exec(line);
    if (!header) continue;
    if (table) yield { ...table, start, end: index };
    const singleTable = header[1] === "[" && header[3] === "]";
    table = singleTable ? parseCargoSection(header[2]) : null;
    start = index + 1;
  }
  if (table) yield { ...table, start, end: lines.length };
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

const readDetailedDependency = (lines: string[], table: CargoTable, alias: string) => {
  const fields = readDetailedFields(lines, table);
  const local = [...CARGO_LOCAL_SOURCES].some((source) => fields.has(source));
  if (local) return null;
  const versionField = fields.get("version");
  if (!versionField) return null;
  const version = readTomlString(versionField.assignment);
  if (!version) return null;
  const packageField = fields.get("package");
  const packageName = readTomlString(packageField?.assignment ?? null);
  const name = packageName?.value ?? alias;
  return { name, alias, version, index: versionField.index, section: table.section };
};

const readDetailedFields = (lines: string[], { start, end }: CargoTable) => {
  const body = lines.slice(start, end);
  const fields = body.flatMap((line, offset) => {
    const assignment = readTomlAssignment(line);
    if (!assignment) return [];
    const key = unquoteTomlKey(assignment.key);
    const index = start + offset;
    return [[key, { assignment, index }]] as const;
  });
  return new Map(fields);
};

function* readCargoDependencyLines(lines: string[], { section, start, end }: CargoTable) {
  for (let index = start; index < end; index += 1) {
    const dependency = readCargoDependency(lines[index]);
    if (dependency) yield { ...dependency, section, index };
  }
}

const readCargoDependency = (line: string) => {
  const entry = readTomlAssignment(line);
  if (!entry) return null;
  const alias = entry.key.replace(/^"([^"]+)"$/, "$1");
  if (!isCargoPackageName(alias)) return null;
  if (entry.value.startsWith("{")) return readInlineDependency(entry, alias);
  const version = readTomlString(entry);
  return version ? { alias, name: alias, version } : null;
};

const readInlineDependency = ({ value, valueOffset }: TomlAssignment, alias: string) => {
  const end = value.indexOf("}");
  if (end < 0) return null;
  let name = alias;
  let version;
  for (const part of value.slice(1, end).matchAll(/[^,]+/g)) {
    const entry = readTomlAssignment(part[0], valueOffset + 1 + part.index);
    const field = readTomlString(entry);
    if (!field) continue;
    const key = unquoteTomlKey(field.key);
    if (CARGO_LOCAL_SOURCES.has(key)) return null;
    if (key === "package") name = field.value;
    if (key === "version") version = field;
  }
  return version ? { alias, name, version } : null;
};

const unquoteTomlKey = (key: string): string => {
  const basic = key.startsWith('"') && key.endsWith('"');
  if (basic) return key.slice(1, -1).replace(/\\(.)/g, "$1");
  const literal = key.startsWith("'") && key.endsWith("'");
  return literal ? key.slice(1, -1) : key;
};
