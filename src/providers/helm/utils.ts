import {
  appendDependencyVersion,
  emptyInfraManifest,
  isSafeImageName,
  isSafeImageVersion,
  readYamlFieldLine,
  readYamlImageLine,
  readYamlScalar,
  updateScalarLine,
  updateYamlImageLine,
  type YamlFieldLine as HelmFieldLine,
} from "../infra/utils";

import type { DependencyManifest } from "../types";
import { HELM_PATTERNS, HELM_TEMPLATE_PATTERN } from "./constants";

interface HelmDependencyDraft {
  readonly name?: string;
  readonly repository?: string;
  readonly version?: string;
  readonly versionLine?: number;
}

interface HelmChartState {
  readonly current: HelmDependencyDraft | null;
  readonly dependencyIndent: number;
  readonly inDependencies: boolean;
  readonly chartVersion?: string;
  readonly dependencies: Record<string, string>;
  readonly updates: HelmDependencyUpdate[];
}

interface HelmImageDraft {
  readonly registry?: string;
  readonly repository?: string;
  readonly tag?: string;
  readonly tagLine?: number;
}

interface HelmImageState {
  readonly current: HelmImageDraft | null;
  readonly fieldIndent: number | null;
  readonly imageIndent: number;
  readonly updates: HelmImageUpdate[];
}

interface HelmImageUpdate {
  readonly line: number;
  readonly name: string;
}

interface HelmDependencyUpdate {
  readonly line: number;
  readonly name: string;
}

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "semver",
} as const;

export const updateHelmManifest = (
  content: string,
  dependencies: Record<string, string>,
): string => {
  const lines = content.split("\n");
  const { updates } = collectHelmChart(content);
  updates.forEach(({ line, name }) => {
    const version = dependencies[name];
    if (version) lines[line] = updateVersionLine(lines[line] || "", version);
  });

  return lines.join("\n");
};

export const updateHelmValuesManifest = (
  filePath: string,
  content: string,
  manifest: DependencyManifest,
): string => {
  const { updates } = collectHelmValuesImages(filePath, content);
  const lines = content
    .split("\n")
    .map((line) =>
      updateYamlImageLine(line, manifest.dependencies, manifest.resolvedDependencyVersions),
    );
  updates.forEach(({ line, name }) => {
    const version = manifest.dependencies[name];
    if (version) lines[line] = updateScalarLine(lines[line] || "", version);
  });
  return lines.join("\n");
};

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  if (!isChartManifest(filePath)) return collectHelmValuesImages(filePath, content).manifest;

  const { dependencies, version } = collectHelmChart(content);
  const versioned = version ? { version } : {};
  const manifest = emptyInfraManifest(filePath);
  return Object.assign(manifest, { dependencies }, versioned);
};

export const isChartManifest = (filePath: string): boolean =>
  filePath.replaceAll("\\", "/").split("/").at(-1) === "Chart.yaml";

const readHelmLine = (state: HelmChartState, line: string, lineIndex: number): HelmChartState => {
  const base = leaveDependencySection(state, line);
  const field = readYamlFieldLine(line);
  if (isDependenciesField(field)) {
    return enterDependencySection(base, field);
  }
  if (base.inDependencies) return assignDependency(base, field, lineIndex);

  return assignChartField(base, field);
};

const leaveDependencySection = (state: HelmChartState, line: string): HelmChartState => {
  if (!exitsDependencies(state, line)) return state;

  const finalized = finalizeDependency(state);
  return Object.assign({}, finalized, { inDependencies: false });
};

const exitsDependencies = (
  state: { readonly dependencyIndent: number; readonly inDependencies: boolean },
  line: string,
): boolean => {
  if (!state.inDependencies) return false;
  if (isIgnoredLine(line)) return false;

  const indent = line.search(/\S/);
  const startsListItem = line.trimStart().startsWith("-");
  if (indent > state.dependencyIndent) return false;

  return !startsListItem;
};

const isIgnoredLine = (line: string): boolean => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  return trimmed.startsWith("#");
};

const enterDependencySection = (state: HelmChartState, field: HelmFieldLine): HelmChartState => {
  const finalized = finalizeDependency(state);
  return Object.assign({}, finalized, {
    current: null,
    dependencyIndent: field.indent,
    inDependencies: true,
  });
};

const isDependenciesField = (field: HelmFieldLine | null): field is HelmFieldLine => {
  if (!field) return false;

  const hasDependenciesKey = field.key === "dependencies";
  const isRootField = field.indent === 0;
  if (!hasDependenciesKey) return false;
  if (!isRootField) return false;

  return !field.listItem;
};

const assignChartField = (state: HelmChartState, field: HelmFieldLine | null): HelmChartState => {
  if (!field) return state;
  const isRootField = field.indent === 0;
  if (!isRootField) return state;
  if (field.listItem) return state;

  const value = readYamlScalar(field.raw);
  if (!value) return state;
  const hasSafeValue = !hasTemplate(value);
  if (!hasSafeValue) return state;
  if (field.key === "version") return Object.assign({}, state, { chartVersion: value });
  return state;
};

const assignDependency = (
  state: HelmChartState,
  field: HelmFieldLine | null,
  lineIndex: number,
): HelmChartState => {
  if (!field) return state;

  const base = field.listItem ? finalizeDependency(state) : state;
  const current = field.listItem ? {} : base.current;
  if (!current) return base;

  const nextCurrent = assignDependencyField(current, field, lineIndex);
  return Object.assign({}, base, { current: nextCurrent });
};

const assignDependencyField = (
  draft: HelmDependencyDraft,
  field: HelmFieldLine,
  lineIndex: number,
): HelmDependencyDraft => {
  const value = readYamlScalar(field.raw);
  if (!value) return draft;
  if (field.key === "name") return Object.assign({}, draft, { name: value });
  if (field.key === "version") {
    return Object.assign({}, draft, { version: value, versionLine: lineIndex });
  }
  if (field.key === "repository") return Object.assign({}, draft, { repository: value });
  return draft;
};

const collectHelmChart = (
  content: string,
): { dependencies: Record<string, string>; version?: string; updates: HelmDependencyUpdate[] } => {
  const initialState: HelmChartState = {
    current: null,
    dependencies: {},
    dependencyIndent: -1,
    inDependencies: false,
    updates: [],
  };
  const state = finalizeDependency(content.split("\n").reduce(readHelmLine, initialState));
  const { chartVersion: version, dependencies, updates } = state;
  const versioned = version ? { version } : {};

  return Object.assign({ dependencies, updates }, versioned);
};

const finalizeDependency = (state: HelmChartState): HelmChartState => {
  if (!state.current) return state;

  recordDependency(state, state.current);
  return Object.assign({}, state, { current: null });
};

const recordDependency = (state: HelmChartState, draft: HelmDependencyDraft): void => {
  const entry = dependencyEntry(draft);
  if (!entry) return;

  const [name, version] = entry;
  state.dependencies[name] = version;
  if (draft.versionLine === undefined) return;

  const update = { line: draft.versionLine, name };
  state.updates[state.updates.length] = update;
};

const dependencyEntry = (draft: HelmDependencyDraft): readonly [string, string] | null => {
  if (!isSafeDependency(draft)) return null;

  return [draft.name as string, draft.version as string];
};

const isSafeDependency = ({ name, repository, version }: HelmDependencyDraft): boolean => {
  const missingRequiredFields = !name || !version;
  if (missingRequiredFields) return false;

  const hasTemplatedValue = hasTemplate(name) || hasTemplate(version);
  if (hasTemplatedValue) return false;

  const hasDigestPin = version.includes("@sha256:") || version.startsWith("sha256:");
  if (hasDigestPin) return false;
  if (isLocalRepository(repository)) return false;

  return HELM_PATTERNS.PACKAGE_NAME.test(name);
};

const isLocalRepository = (repository: string | undefined): boolean => {
  if (!repository) return true;

  const value = repository.trim();
  if (value.startsWith("file://")) return true;
  if (value.startsWith("./")) return true;
  return value.startsWith("../");
};

const collectHelmValuesImages = (
  filePath: string,
  content: string,
): { manifest: DependencyManifest; updates: HelmImageUpdate[] } => {
  const manifest = emptyInfraManifest(filePath);
  const initial = emptyImageState();
  const state = content
    .split("\n")
    .reduce((acc, line, index) => readHelmImageLine(acc, manifest, line, index), initial);
  const finalState = finalizeImageState(manifest, state);
  return { manifest, updates: finalState.updates };
};

const readHelmImageLine = (
  state: HelmImageState,
  manifest: DependencyManifest,
  line: string,
  lineIndex: number,
): HelmImageState => {
  const directImage = readYamlImageLine(line);
  if (directImage) appendDependencyVersion(manifest, directImage.name, directImage.version);

  const field = readYamlFieldLine(line);
  if (!field) return state;

  const rawValue = readYamlScalar(field.raw);
  const exitsBlock = exitsImageBlock(state, field);
  const base = exitsBlock ? finalizeImageState(manifest, state) : state;
  const startsNewImageBlock = startsImageBlock(field, rawValue) && !base.current;
  if (startsNewImageBlock) return startImageState(field, base.updates);

  const childIndent = directImageFieldIndent(base, field);
  if (childIndent === null) return base;

  const scoped =
    base.fieldIndent === null ? Object.assign({}, base, { fieldIndent: childIndent }) : base;
  if (field.indent !== childIndent) return scoped;
  if (!scoped.current) return scoped;

  const current = assignImageField(scoped.current, field, lineIndex);
  return Object.assign({}, scoped, { current });
};

const finalizeImageState = (
  manifest: DependencyManifest,
  state: HelmImageState,
): HelmImageState => {
  const draft = state.current;
  if (draft) {
    const isSafeDraft = isSafeImageDraft(draft);
    if (isSafeDraft) {
      const name = imageName(draft) as string;
      const tag = draft.tag as string;
      appendDependencyVersion(manifest, name, tag);
      return updatedImageState(state, draft.tagLine, name);
    }
  }

  return emptyImageState(state.updates);
};

const isSafeImageDraft = (draft: HelmImageDraft): boolean => {
  const name = imageName(draft);
  const hasSafeTag = isSafeImageVersion(draft.tag);
  return Boolean(name && hasSafeTag);
};

const imageName = ({ registry, repository }: HelmImageDraft): string | null => {
  if (!repository) return null;
  const name = registry ? `${registry}/${repository}` : repository;
  if (!isSafeImageName(name)) return null;
  return name;
};

const updatedImageState = (
  state: HelmImageState,
  line: number | undefined,
  name: string,
): HelmImageState => {
  if (line === undefined) return emptyImageState(state.updates);

  const updates = state.updates.concat({ line, name });
  return emptyImageState(updates);
};

const emptyImageState = (updates: HelmImageUpdate[] = []): HelmImageState => ({
  current: null,
  fieldIndent: null,
  imageIndent: -1,
  updates,
});

const assignImageField = (
  draft: HelmImageDraft,
  field: HelmFieldLine,
  lineIndex: number,
): HelmImageDraft => {
  const value = readYamlScalar(field.raw);
  if (value) {
    const hasTemplatedValue = hasTemplate(value);
    if (hasTemplatedValue) return draft;
    if (field.key === "registry") return Object.assign({}, draft, { registry: value });
    if (field.key === "repository") return Object.assign({}, draft, { repository: value });
    if (field.key === "tag") return Object.assign({}, draft, { tag: value, tagLine: lineIndex });
  }

  return draft;
};

const hasTemplate = (value: string): boolean => {
  if (value.length === 0) return false;
  return HELM_TEMPLATE_PATTERN.test(value);
};

const startImageState = (field: HelmFieldLine, updates: HelmImageUpdate[]): HelmImageState => ({
  current: {},
  fieldIndent: null,
  imageIndent: field.indent,
  updates,
});

const startsImageBlock = (field: HelmFieldLine, rawValue: string | null): boolean =>
  field.key === "image" && !rawValue;

const exitsImageBlock = (state: HelmImageState, field: HelmFieldLine): boolean =>
  Boolean(state.current && field.indent <= state.imageIndent);

const directImageFieldIndent = (state: HelmImageState, field: HelmFieldLine): number | null => {
  if (!state.current) return null;
  if (field.indent <= state.imageIndent) return null;
  return state.fieldIndent ?? field.indent;
};

const updateVersionLine = (line: string, version: string): string => {
  const quoted = line.match(HELM_PATTERNS.QUOTED_VERSION_LINE);
  if (quoted) return `${quoted[1]}${quoted[2]}${version}${quoted[2]}${quoted[4]}`;

  const plain = line.match(HELM_PATTERNS.PLAIN_VERSION_LINE);
  if (plain) return `${plain[1]}${version}${plain[3]}`;
  return line;
};
