import { readTomlAssignment, readTomlString, TOML_SECTION } from "../toml";
import { updateScalarRange } from "../infra";
import {
  CONDA_MANIFEST_FILES,
  MANIFEST_FILES,
  PYTHON_PATTERNS,
  PYTHON_RUNTIME_DEPENDENCY_NAME,
} from "./constants";
import type {
  DependencyManifest,
  ParsedCondaDependencyLine,
  PythonManifestType,
  PyprojectDependencySection,
} from "../types";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const detectManifestType = (path: string): PythonManifestType => {
  if (path.endsWith(MANIFEST_FILES.PYPROJECT)) return "pyproject";
  if (path.endsWith(MANIFEST_FILES.PIPFILE)) return "pipfile";
  if (CONDA_MANIFEST_FILES.some((file) => path.endsWith(file))) return "conda";
  return "requirements";
};

export const parseRequirementLine = (line: string): [string, string] | null => {
  const match = line.trim().match(PYTHON_PATTERNS.REQUIREMENT_LINE);
  if (!match) return null;

  return [match[1], `${match[2]}${match[3]}`];
};

const tomlDependency = (line: string, poetry = false) => {
  const field = readTomlString(readTomlAssignment(line));
  if (!field) return null;
  if (!PYTHON_PATTERNS.PACKAGE_NAME.test(field.key)) return null;
  const isRuntime = poetry && field.key === PYTHON_RUNTIME_DEPENDENCY_NAME;
  return isRuntime ? null : field;
};

export const parsePoetryLine = (line: string): [string, string] | null => {
  const field = tomlDependency(line, true);
  return field ? [field.key, field.value] : null;
};

const updatePoetryDependencies = (
  section: string,
  dependencies: Record<string, string>,
): string => {
  const lines = section.split("\n").map((line) => {
    const field = tomlDependency(line, true);
    if (!field) return line;
    const next = dependencies[field.key];
    return next ? updateScalarRange(line, field, next) : line;
  });
  return lines.join("\n");
};

const parseCondaDependencySpec = (spec: string): ParsedCondaDependencyLine | null => {
  const trimmed = spec.trim();
  const isSectionHeader = trimmed.endsWith(":");
  const isBlankOrSectionHeader = !trimmed || isSectionHeader;
  if (isBlankOrSectionHeader) return null;

  const match = trimmed.match(PYTHON_PATTERNS.CONDA_DEPENDENCY_LINE);
  if (!match) return null;
  const isRuntimeDependency = match[1] === PYTHON_RUNTIME_DEPENDENCY_NAME;
  if (isRuntimeDependency) return null;

  return {
    name: match[1],
    version: `${match[2]}${match[3]}`,
    suffix: match[4],
  };
};

export const parseCondaDependencyLine = (line: string): [string, string] | null => {
  const itemMatch = line.match(PYTHON_PATTERNS.CONDA_DEPENDENCY_ITEM);
  if (!itemMatch) return null;

  const parsed = parseCondaDependencySpec(itemMatch[2]);
  if (!parsed) return null;

  return [parsed.name, parsed.version];
};

const pyprojectTarget = (section: string, line: string): PyprojectDependencySection | null => {
  const key = PYTHON_PATTERNS.PYPROJECT_ARRAY_START.exec(line)?.[1];
  if (!key) return null;
  const projectDependencies = section === "project" && key === "dependencies";
  if (projectDependencies) return "dependencies";
  if (section === "project.optional-dependencies") return "optionalDependencies";
  if (section !== "dependency-groups") return null;
  if (key === "dev") return "devDependencies";
  return "optionalDependencies";
};

function* pyprojectDependencies(lines: string[]) {
  let section = "";
  let target: PyprojectDependencySection | null = null;
  for (const [index, line] of lines.entries()) {
    const header = TOML_SECTION.exec(line);
    if (header) {
      section = header[1];
      target = null;
      continue;
    }
    target = pyprojectTarget(section, line) ?? target;
    if (!target) continue;
    yield { index, line, target };
    const unquoted = line.replace(/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/g, "");
    if (/\]/.test(unquoted)) target = null;
  }
}

export const updatePyprojectDependencySpec = (
  spec: string,
  dependencies: Record<string, string>,
): string => {
  const parsed = parseRequirementLine(spec);
  if (!parsed) return spec;

  const [name, currentVersion] = parsed;
  const nextVersion = dependencies[name];
  if (!nextVersion) return spec;

  const versionIndex = spec.indexOf(currentVersion, name.length);
  if (versionIndex < 0) return spec;

  const prefix = spec.slice(0, versionIndex);
  const suffix = spec.slice(versionIndex + currentVersion.length);
  const updatedSpec = `${prefix}${nextVersion}${suffix}`;
  return updatedSpec;
};

const updatePyproject = (content: string, manifest: DependencyManifest): string => {
  if (PYTHON_PATTERNS.POETRY_DEPS.test(content)) {
    return content.replace(PYTHON_PATTERNS.POETRY_DEPS, (section) =>
      updatePoetryDependencies(section, manifest.dependencies),
    );
  }
  const lines = content.split("\n");
  for (const { index, line, target } of pyprojectDependencies(lines)) {
    const dependencies = manifest[target] ?? {};
    lines[index] = line.replace(PYTHON_PATTERNS.PYPROJECT_QUOTED_DEPENDENCY, (_, spec) => {
      const updated = updatePyprojectDependencySpec(spec, dependencies);
      return `"${updated}"`;
    });
  }
  return lines.join("\n");
};

const readDependencies = (
  content: string,
  parse: (line: string) => [string, string] | null,
): Record<string, string> => {
  const dependencies: Record<string, string> = {};
  for (const line of content.split("\n")) {
    const entry = parse(line);
    if (entry) dependencies[entry[0]] = entry[1];
  }
  return dependencies;
};

const readArrayDependencies = (line: string, dependencies: Record<string, string>): void => {
  for (const [, spec] of line.matchAll(PYTHON_PATTERNS.PYPROJECT_QUOTED_DEPENDENCY)) {
    const entry = parseRequirementLine(spec);
    if (entry) dependencies[entry[0]] = entry[1];
  }
};

const readPyproject = (filePath: string, content: string): DependencyManifest => {
  const poetry = content.match(PYTHON_PATTERNS.POETRY_DEPS);
  if (poetry) {
    const dependencies = readDependencies(poetry[1], parsePoetryLine);
    return { filePath, dependencies };
  }
  const sections: Record<PyprojectDependencySection, Record<string, string>> = {
    dependencies: {},
    devDependencies: {},
    optionalDependencies: {},
  };
  for (const { line, target } of pyprojectDependencies(content.split("\n"))) {
    readArrayDependencies(line, sections[target]);
  }
  return { filePath, ...sections };
};

function* condaDependencies(lines: string[]) {
  let inDependencies = false;
  let indent: number | undefined;
  for (const [index, line] of lines.entries()) {
    if (!inDependencies) {
      inDependencies = PYTHON_PATTERNS.CONDA_DEPENDENCIES_SECTION.test(line);
      continue;
    }
    if (PYTHON_PATTERNS.CONDA_TOP_LEVEL_SECTION.test(line)) break;
    const item = PYTHON_PATTERNS.CONDA_DEPENDENCY_ITEM.exec(line);
    if (!item) continue;
    indent ??= item[1].length;
    if (item[1].length !== indent) continue;
    const parsed = parseCondaDependencySpec(item[2]);
    if (parsed) yield { ...parsed, index, indent: item[1] };
  }
}

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const type = detectManifestType(filePath);
  if (type === "pyproject") return readPyproject(filePath, content);
  if (type === "pipfile") {
    const packages = content.match(PYTHON_PATTERNS.PIPFILE_PACKAGES)?.[1] ?? "";
    const dependencies = readDependencies(packages, (line) => {
      const field = tomlDependency(line);
      return field ? [field.key, field.value] : null;
    });
    return { filePath, dependencies };
  }
  if (type === "conda") {
    const dependencies: Record<string, string> = {};
    for (const { name, version } of condaDependencies(content.split("\n"))) {
      dependencies[name] = version;
    }
    return { filePath, dependencies };
  }
  const dependencies = readDependencies(content, parseRequirementLine);
  return { filePath, dependencies };
};

export const updateManifest = (
  type: PythonManifestType,
  content: string,
  manifest: DependencyManifest,
): string => {
  const { dependencies } = manifest;
  if (type === "pyproject") return updatePyproject(content, manifest);
  if (type === "pipfile") {
    const entries = Object.entries(dependencies).map(([name, version]) => `${name} = "${version}"`);
    const packages = `[packages]\n${entries.join("\n")}\n\n`;
    return content.replace(PYTHON_PATTERNS.PIPFILE_PACKAGES, packages);
  }
  const lines = content.split("\n");
  if (type === "requirements") {
    return lines.map((line) => updatePyprojectDependencySpec(line, dependencies)).join("\n");
  }
  for (const { index, name, indent, suffix } of condaDependencies(lines)) {
    const next = dependencies[name];
    if (next) lines[index] = `${indent}- ${name}${next}${suffix}`;
  }
  return lines.join("\n");
};
