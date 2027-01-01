import type { CargoSectionTarget, DependencyManifest } from "../types";
import { updateScalarRange } from "../infra";
import { readTomlAssignment, readTomlString, TOML_SECTION, type TomlAssignment } from "../toml";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const isCargoPackageName = (name: string): boolean =>
  name.length > 0 && !/[^A-Za-z0-9_-]/.test(name);

const SECTION_TARGETS: Record<string, CargoSectionTarget> = {
  dependencies: "dependencies",
  "dev-dependencies": "devDependencies",
  "build-dependencies": "devDependencies",
};

interface CargoSection {
  section: CargoSectionTarget;
  alias?: string;
}

const splitTomlPath = (section: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  for (const char of section.trim()) {
    if (quote) {
      if (char === quote) quote = "";
      current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ".") {
      parts[parts.length] = current;
      current = "";
    } else {
      current += char;
    }
  }
  parts[parts.length] = current;
  return parts.map((part) => part.trim().replace(/^"([^"]+)"$/, "$1").replace(/^'([^']+)'$/, "$1"));
};

const parseCargoSection = (section: string): CargoSection | null => {
  const path = splitTomlPath(section);
  const dependencyIndex = path.findIndex((part) => Object.hasOwn(SECTION_TARGETS, part));
  if (dependencyIndex < 0) return null;
  const prefix = path.slice(0, dependencyIndex);
  const isValidPrefix =
    prefix.length === 0 ||
    (prefix.length === 1 && prefix[0] === "workspace") ||
    (prefix.length === 2 && prefix[0] === "target");
  if (!isValidPrefix) return null;
  const target = SECTION_TARGETS[path[dependencyIndex]];
  const rest = path.slice(dependencyIndex + 1);
  if (rest.length === 0) return { section: target };
  if (rest.length === 1 && isCargoPackageName(rest[0])) {
    return { section: target, alias: rest[0] };
  }
  return null;
};

const LOCAL_SOURCES = new Set(["path", "git"]);

const readInlineDependency = ({ value, valueOffset }: TomlAssignment, alias: string) => {
  const end = value.indexOf("}");
  if (end < 0) return null;
  let name = alias;
  let version;
  for (const part of value.slice(1, end).matchAll(/[^,]+/g)) {
    const field = readTomlString(readTomlAssignment(part[0], valueOffset + 1 + part.index));
    if (!field) continue;
    if (LOCAL_SOURCES.has(field.key)) return null;
    if (field.key === "package") name = field.value;
    if (field.key === "version") version = field;
  }
  return version ? { alias, name, version } : null;
};

const readCargoDependency = (line: string) => {
  const entry = readTomlAssignment(line);
  if (!entry) return null;
  const alias = entry.key.replace(/^"([^"]+)"$/, "$1");
  if (!isCargoPackageName(alias)) return null;
  if (entry.value.startsWith("{")) return readInlineDependency(entry, alias);
  const version = readTomlString(entry);
  return version ? { alias, name: alias, version } : null;
};

export const normalizeCargoPackageName = (packageName: string): string =>
  packageName.replaceAll("_", "-");

export const readLatestCargoVersion = (stdout: string, packageName: string): string => {
  const name = normalizeCargoPackageName(packageName);
  for (const line of stdout.split("\n")) {
    const dependency = readCargoDependency(line);
    if (!dependency) continue;
    if (normalizeCargoPackageName(dependency.alias) === name) return dependency.version.value;
  }
  return "";
};

interface DetailedDependency {
  section: CargoSectionTarget;
  alias: string;
  name: string;
  version: ReturnType<typeof readTomlString>;
  index: number;
  local: boolean;
}

function* cargoDependencies(lines: string[]) {
  let section: CargoSectionTarget | null = null;
  let detailed: DetailedDependency | null = null;
  const flushDetailed = () => {
    const version = detailed?.version;
    if (!detailed || !version || detailed.local) return null;
    const { section: target, alias, name, index } = detailed;
    return { alias, name, version, section: target, index };
  };
  for (const [index, line] of lines.entries()) {
    const header = TOML_SECTION.exec(line);
    if (header) {
      const completed = flushDetailed();
      if (completed) yield completed;
      const parsed = parseCargoSection(header[1]);
      section = parsed?.section ?? null;
      detailed =
        parsed?.alias && section
          ? { section, alias: parsed.alias, name: parsed.alias, version: null, index, local: false }
          : null;
      continue;
    }
    if (detailed) {
      const entry = readTomlAssignment(line);
      const field = readTomlString(entry);
      if (entry && LOCAL_SOURCES.has(entry.key)) detailed.local = true;
      if (field?.key === "package") detailed.name = field.value;
      if (field?.key === "version") {
        detailed.version = field;
        detailed.index = index;
      }
      continue;
    }
    if (!section) continue;
    const dependency = readCargoDependency(line);
    if (dependency) yield { ...dependency, section, index };
  }
  const completed = flushDetailed();
  if (completed) yield completed;
}

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const sections: Record<CargoSectionTarget, Record<string, string>> = {
    dependencies: {},
    devDependencies: {},
  };
  for (const { section, name, version } of cargoDependencies(content.split("\n"))) {
    sections[section][name] = version.value;
  }
  return { filePath, ...sections };
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  for (const { section, index, name, alias, version } of cargoDependencies(lines)) {
    const dependencies = manifest[section];
    const next = dependencies?.[name] || dependencies?.[alias];
    if (!next) continue;
    lines[index] = updateScalarRange(lines[index], version, next);
  }
  return lines.join("\n");
};
