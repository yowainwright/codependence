import {
  assertUnambiguousPins,
  imageDependency,
  isSafeImageName,
  isSafeImageVersion,
  packageFileContent,
  readYamlFieldLine,
  readYamlList,
  type YamlListItem,
  parseTaggedImage,
  readYamlScalar,
  targetVersionFor,
  updateScalarLine,
  type YamlFieldLine,
} from "../infra/utils";

import type {
  DependencyManifest,
  PackageDependency,
  PackageFileContent,
  ResolvedDependencyVersions,
} from "../types";
import { HELM_PATTERNS, HELM_TEMPLATE_PATTERN } from "./constants";

interface HelmImageDraft {
  indent: number;
  fieldIndent?: number;
  registry?: string;
  repository?: string;
  tag?: string;
  tagLine?: number;
}

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "semver",
} as const;

export const updateHelmManifest = (
  content: string,
  dependencies: Record<string, string>,
  resolved?: ResolvedDependencyVersions,
  filePath = "Chart.yaml",
): string => {
  const lines = content.split("\n");
  const chart = isChartManifest(filePath);
  const deps = chart ? collectHelmChart(lines).deps : collectHelmValuesImages(lines);
  if (chart) assertUnambiguousPins([{ file: filePath, deps }], Object.keys(dependencies));
  for (const dep of deps) {
    const unselected = chart && !Object.hasOwn(dependencies, dep.depName);
    if (unselected) continue;
    const value = replacementValue(dep, dependencies, resolved);
    if (!value) continue;
    const index = dep.lineNumber - 1;
    lines[index] = updateScalarLine(lines[index], value);
  }
  return lines.join("\n");
};

const replacementValue = (
  dep: PackageDependency,
  dependencies: Record<string, string>,
  resolved?: ResolvedDependencyVersions,
) => {
  const { depName, depType, currentValue, skipReason } = dep;
  if (skipReason) return;
  if (!currentValue) return;
  const version = targetVersionFor(depName, currentValue, dependencies, resolved);
  if (!version) return;
  const image = depType === "image";
  return image ? `${depName}:${version}` : version;
};

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const { manifest } = extractPackageFile(content, filePath);
  if (!isChartManifest(filePath)) return manifest;
  const { dependencyVersions: _versions, ...chart } = manifest;
  return chart;
};

export const extractPackageFile = (content: string, filePath: string): PackageFileContent => {
  const lines = content.split("\n");
  if (!isChartManifest(filePath))
    return packageFileContent(filePath, collectHelmValuesImages(lines));
  const { deps, chartVersion } = collectHelmChart(lines);
  return packageFileContent(filePath, deps, chartVersion);
};

export const isChartManifest = (filePath: string): boolean =>
  filePath.replaceAll("\\", "/").split("/").at(-1) === "Chart.yaml";

const collectHelmChart = (lines: string[]) => {
  let chartVersion: string | undefined;
  const onRoot = (field: YamlFieldLine | null) => {
    if (field?.key !== "version") return;
    const value = readYamlScalar(field.raw);
    if (!value) return;
    if (!hasTemplate(value)) chartVersion = value;
  };
  const deps: PackageDependency[] = [];
  for (const fields of readYamlList(lines, "dependencies", { onRoot })) {
    const dep = chartDependency(fields);
    if (dep) deps[deps.length] = dep;
  }
  return { deps, chartVersion };
};

const chartDependency = (fields: YamlListItem): PackageDependency | undefined => {
  const name = fields.get("name");
  if (!name) return;
  const depName = name.value;
  const pin = fields.get("version") ?? { line: name.line, value: undefined };
  const version = pin.value;
  const repository = fields.get("repository")?.value;
  const lineNumber = pin.line + 1;
  const registryUrls = repository ? Object.freeze([repository]) : undefined;
  const currentValue = version ?? null;
  const currentDigest = version?.match(/(?:^|@)(sha256:.*)$/)?.[1];
  const skipReason = chartSkipReason(depName, version, repository, currentDigest);
  const source = { depName, packageName: depName, registryUrls, currentValue, lineNumber };
  return Object.freeze({ ...source, datasource: "helm", currentDigest, skipReason });
};

const chartSkipReason = (
  name: string,
  version?: string,
  repository?: string,
  digest?: string,
): string | undefined => {
  if (!version) return "unspecified-version";
  if (!repository) return "no-repository";
  if (isLocalRepository(repository)) return "local-dependency";
  if (digest) return "unsupported-version";
  const templated = [name, version, repository].some(hasTemplate);
  if (templated) return "contains-variable";
  if (!HELM_PATTERNS.PACKAGE_NAME.test(name)) return "invalid-name";
  return undefined;
};

const isLocalRepository = (repository: string): boolean => {
  const value = repository.trim();
  if (value.startsWith("file://")) return true;
  if (value.startsWith("./")) return true;
  return value.startsWith("../");
};

const collectHelmValuesImages = (lines: string[]): PackageDependency[] => {
  const deps: PackageDependency[] = [];
  let current: HelmImageDraft | undefined;
  lines.forEach((line, index) => {
    const field = readYamlFieldLine(line);
    if (!field) return;
    const { key, indent, raw } = field;
    const closesBlock = current && indent <= current.indent;
    if (closesBlock) {
      recordImage(deps, current);
      current = undefined;
    }
    if (key === "image") current = readImage(deps, current, field, index);
    if (!current) return;
    if (indent > current.indent) assignImageField(current, field, raw, index);
  });
  recordImage(deps, current);
  return deps;
};

const readImage = (
  deps: PackageDependency[],
  current: HelmImageDraft | undefined,
  { raw, indent }: YamlFieldLine,
  index: number,
) => {
  const value = readYamlScalar(raw);
  const image = parseTaggedImage(value);
  if (image) deps[deps.length] = imageDependency(image, index, "image");
  if (value) return current;
  return current ?? { indent };
};

const assignImageField = (
  draft: HelmImageDraft,
  { key, indent }: YamlFieldLine,
  raw: string,
  index: number,
): void => {
  draft.fieldIndent ??= indent;
  if (draft.fieldIndent !== indent) return;
  const value = readYamlScalar(raw);
  if (!value) return;
  if (hasTemplate(value)) return;
  if (key === "registry") draft.registry = value;
  if (key === "repository") draft.repository = value;
  if (key === "tag") {
    draft.tag = value;
    draft.tagLine = index;
  }
};

const recordImage = (deps: PackageDependency[], draft?: HelmImageDraft): void => {
  if (!draft) return;
  const { registry, repository, tag, tagLine } = draft;
  if (!repository) return;
  if (tagLine === undefined) return;
  if (!isSafeImageVersion(tag)) return;
  const name = registry ? `${registry}/${repository}` : repository;
  if (!isSafeImageName(name)) return;
  deps[deps.length] = imageDependency({ name, version: tag }, tagLine, "tag");
};

const hasTemplate = (value: string): boolean => HELM_TEMPLATE_PATTERN.exec(value) !== null;
