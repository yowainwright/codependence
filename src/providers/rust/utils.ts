import type { CargoSectionTarget, DependencyManifest } from "../types";
import { updateScalarRange } from "../infra";
import { readTomlAssignment, readTomlString, TOML_SECTION, type TomlAssignment } from "../toml";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

const parseCargoSection = (section: string): CargoSectionTarget | null => {
  const path = section.trim();
  const name = path.slice(path.lastIndexOf(".") + 1);
  if (name === "dependencies") return "dependencies";
  if (name === "dev-dependencies") return "devDependencies";
  if (name === "build-dependencies") return "devDependencies";
  return null;
};

export const isCargoPackageName = (name: string): boolean =>
  name.length > 0 && !/[^A-Za-z0-9_-]/.test(name);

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

function* cargoDependencies(lines: string[]) {
  let section: CargoSectionTarget | null = null;
  for (const [index, line] of lines.entries()) {
    const header = TOML_SECTION.exec(line);
    if (header) {
      section = parseCargoSection(header[1]);
      continue;
    }
    if (!section) continue;
    const dependency = readCargoDependency(line);
    if (dependency) yield { ...dependency, section, index };
  }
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
