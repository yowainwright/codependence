import type {
  DependencyManifest,
  PackageDependency,
  PackageFileContent,
  ResolvedDependencyVersions,
} from "../types";
import { dockerImageSource } from "../docker/utils";
import { KUBERNETES_DIRECTORIES } from "../constants";
import { DEP_SECTIONS } from "../../manifest/constants";

export interface YamlFieldLine {
  readonly indent: number;
  readonly key: string;
  readonly listItem: boolean;
  readonly raw: string;
}

export interface ScalarRange {
  readonly end: number;
  readonly start: number;
  readonly value: string;
}

export interface ImageReference {
  readonly name: string;
  readonly version: string;
}

interface PackageFile {
  readonly file: string;
  readonly deps?: readonly PackageDependency[];
  readonly manifest?: DependencyManifest;
}

export const INFRA_TEMPLATE_PATTERN = /{{|}}|\$\{|<<|>>/;
export const DIGEST_PATTERN = /^sha256:[a-fA-F0-9]{64}$/;

const IMAGE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const IMAGE_TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const GENERIC_INFRA_DIRECTORIES = new Set([".circleci", ...KUBERNETES_DIRECTORIES]);

export const emptyInfraManifest = (filePath: string): DependencyManifest => ({
  dependencies: {},
  filePath,
  name: infraManifestName(filePath),
});

export const infraManifestName = (filePath: string): string => {
  const segments = filePath.replaceAll("\\", "/").split("/").filter(Boolean);
  const file = segments.at(-1);
  const directory = segments.at(-2) ?? "";
  const parent = segments.at(-3);
  const useParent = GENERIC_INFRA_DIRECTORIES.has(directory) && parent && parent !== ".";
  if (useParent) return parent;
  const useDirectory = directory && directory !== ".";
  if (useDirectory) return directory;
  return file || filePath;
};

export const manifestOnlyResolution = (provider: string): Promise<never> => {
  const error = new Error(
    `${provider} provider requires explicit version pins and does not support latest resolution yet`,
  );
  return Promise.reject(error);
};

export const isSafeDigest = (value: string | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return DIGEST_PATTERN.test(value);
};

export const readYamlFieldLine = (line: string): YamlFieldLine | null => {
  const match = line.match(/^(\s*)(-\s+)?([A-Za-z0-9_.-]+)\s*:\s*(.*\r?)$/);
  if (!match) return null;

  return {
    indent: match[1].length,
    key: match[3],
    listItem: Boolean(match[2]),
    raw: match[4],
  };
};

export const assertUnambiguousPins = (files: PackageFile[], names: string[]): void => {
  const selected = new Set(names);
  const candidates = new Map<string, Map<string, string>>();
  const charts = new Map<string, Map<string, string>>();
  const collect = ({ file, deps }: PackageFile): void => {
    deps?.forEach(({ depName, datasource, packageName, registryUrls, lineNumber, skipReason }) => {
      if (skipReason) return;
      if (!selected.has(depName)) return;
      const sources = candidates.get(depName) ?? new Map<string, string>();
      const source = JSON.stringify([datasource, packageName, registryUrls]);
      sources.set(source, `${file}:${lineNumber} (${datasource})`);
      candidates.set(depName, sources);
      if (datasource === "helm") charts.set(depName, sources);
    });
  };
  const collectManifest = ({ file, deps, manifest }: PackageFile): void => {
    if (deps) return;
    if (!manifest) return;
    const addConflict = (name: string) => charts.get(name)?.set(file, file);
    for (const section of DEP_SECTIONS) {
      Object.keys(manifest[section] ?? {}).forEach(addConflict);
    }
  };
  files.forEach(collect);
  if (charts.size) files.forEach(collectManifest);
  candidates.forEach(assertSingleSource);
};

const assertSingleSource = (sources: Map<string, string>, name: string) => {
  if (sources.size < 2) return;
  const locations = Array.from(sources.values()).sort().join(", ");
  throw new Error(`Ambiguous dependency "${name}" in ${locations}. Scope the pin to one source.`);
};

export const imageDependency = (
  { name: depName, version: currentValue }: ImageReference,
  index: number,
  depType?: PackageDependency["depType"],
): PackageDependency => {
  const { host, name: packageName } = dockerImageSource(depName);
  const registryUrls = Object.freeze([`https://${host}`]);
  const lineNumber = index + 1;
  const source = { depName, packageName, registryUrls, currentValue, lineNumber };
  const kind = depType ? { depType } : {};
  return Object.freeze({ ...source, ...kind, datasource: "docker" });
};

export const packageFileContent = (
  filePath: string,
  records: PackageDependency[],
  version?: string,
): PackageFileContent => {
  const deps = Object.freeze(records);
  const manifest = emptyInfraManifest(filePath);
  if (version) manifest.version = version;
  deps.forEach(({ depName, currentValue, skipReason }) => {
    if (skipReason) return;
    if (!currentValue) return;
    appendDependencyVersion(manifest, depName, currentValue);
  });
  return { manifest, deps };
};

export const appendDependencyVersion = (
  manifest: DependencyManifest,
  name: string,
  version: string,
): void => {
  const dependencyVersions = manifest.dependencyVersions || {};
  const hasVersions = Object.hasOwn(dependencyVersions, name);
  const versions = hasVersions ? dependencyVersions[name] : [];
  dependencyVersions[name] = versions.concat(version);
  manifest.dependencyVersions = dependencyVersions;
  manifest.dependencies[name] = version;
};

export const readYamlScalarLine = (line: string, field = readYamlFieldLine(line)) => {
  if (!field) return null;
  const range = readScalarRange(field.raw);
  if (!range) return null;
  const offset = line.length - field.raw.length;
  const start = offset + range.start;
  const end = offset + range.end;
  return { ...field, start, end, value: range.value };
};

export type YamlListItem = Map<string, ScalarRange & { line: number }>;

interface ListOptions {
  onRoot?: (field: YamlFieldLine | null) => void;
  skip?: (value: string) => boolean;
}

export const readYamlList = (lines: string[], section: string, options: ListOptions = {}) => {
  const items: YamlListItem[] = [];
  let active = false;
  let item: YamlListItem | undefined;

  const addField = (field: YamlFieldLine, index: number) => {
    if (field.listItem) {
      item = new Map();
      items[items.length] = item;
    }
    if (!item) return;
    const scalar = readYamlScalarLine(lines[index], field);
    if (!scalar?.value) return;
    if (options.skip?.(scalar.value)) return;
    item.set(field.key, { ...scalar, line: index });
  };

  lines.forEach((line, index) => {
    const field = readYamlFieldLine(line);
    if (/^[^\s#-]/.test(line)) {
      active = field?.key === section;
      item = undefined;
      options.onRoot?.(field);
      return;
    }
    if (!active) return;
    if (field) addField(field, index);
  });
  return items;
};

export const updateScalarLine = (line: string, value: string): string => {
  const field = readYamlScalarLine(line);
  return field ? updateScalarRange(line, field, value) : line;
};

export const updateYamlImageLine = (
  line: string,
  dependencies: Record<string, string>,
  resolvedDependencyVersions?: ResolvedDependencyVersions,
): string => {
  const field = readYamlScalarLine(line);
  if (field?.key !== "image") return line;
  const image = parseTaggedImage(field.value);
  if (!image) return line;
  const version = targetVersionFor(
    image.name,
    image.version,
    dependencies,
    resolvedDependencyVersions,
  );
  if (!version) return line;
  return updateScalarRange(line, field, `${image.name}:${version}`);
};

export const targetVersionFor = (
  name: string,
  currentVersion: string,
  dependencies: Record<string, string>,
  resolvedDependencyVersions?: ResolvedDependencyVersions,
): string | undefined => {
  const resolvedVersions = resolvedDependencyVersions?.[name];
  const resolvedVersion = resolvedVersions?.[currentVersion];
  return resolvedVersion || dependencies[name];
};

export const updateScalarRange = (raw: string, range: ScalarRange, value: string): string => {
  const prefix = raw.slice(0, range.start);
  const suffix = raw.slice(range.end);
  return `${prefix}${value}${suffix}`;
};

export const readYamlImageLine = (line: string): ImageReference | null => {
  const field = readYamlScalarLine(line);
  if (field?.key !== "image") return null;
  return parseTaggedImage(field.value);
};

export const readYamlScalar = (raw: string): string | null => {
  const range = readScalarRange(raw);
  if (!range) return null;
  return range.value;
};

export const readScalarRange = (raw: string): ScalarRange | null => {
  const start = raw.search(/\S/);
  if (start < 0) return null;

  const first = raw[start];
  const isQuoted = first === '"' || first === "'";
  if (isQuoted) return readQuotedScalarRange(raw, start);

  const end = plainScalarEnd(raw, start);
  const value = raw.slice(start, end);
  if (!value) return null;
  return { end, start, value };
};

export const parseTaggedImage = (value: string | null): ImageReference | null => {
  if (!value) return null;
  if (hasTemplate(value)) return null;
  if (value.includes("@sha256:")) return null;

  const lastSlash = value.lastIndexOf("/");
  const lastColon = value.lastIndexOf(":");
  if (lastColon <= lastSlash) return null;

  const name = value.slice(0, lastColon);
  const version = value.slice(lastColon + 1);
  const isSafe = isSafeImageName(name) && isSafeImageVersion(version);
  if (!isSafe) return null;

  return { name, version };
};

export const isSafeImageName = (value: string | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return IMAGE_NAME_PATTERN.test(value);
};

export const isSafeImageVersion = (value: string | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  const isSafe = value.length <= 128 && IMAGE_TAG_PATTERN.test(value);
  return isSafe;
};

export const hasTemplate = (value: string | undefined): boolean => {
  if (!value) return false;
  return INFRA_TEMPLATE_PATTERN.test(value);
};

const readQuotedScalarRange = (raw: string, start: number): ScalarRange | null => {
  const quote = raw[start];
  const valueStart = start + 1;
  const end = quotedScalarEnd(raw, valueStart, quote);
  if (end < 0) return null;

  return { end, start: valueStart, value: raw.slice(valueStart, end) };
};

const quotedScalarEnd = (raw: string, start: number, quote: string): number => {
  let index = start;
  while (index < raw.length) {
    const character = raw[index];
    const isEscape = quote === '"' && character === "\\";
    const isDoubledQuote = quote === "'" && raw.startsWith("''", index);
    const skipsPair = isEscape || isDoubledQuote;
    if (skipsPair) {
      index += 2;
      continue;
    }
    if (character === quote) return index;
    index += 1;
  }
  return -1;
};

const plainScalarEnd = (raw: string, start: number): number => {
  const commentStart = raw.indexOf("#", start);
  let endLimit = commentStart;
  if (commentStart < 0) endLimit = raw.length;
  let end = endLimit;
  while (end > start && /\s/.test(raw[end - 1] ?? "")) end--;
  return end;
};
