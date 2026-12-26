import { readFileSync, realpathSync, writeFileSync } from "fs";
import { dirname, resolve, sep } from "node:path";
import type { DepToUpdateItem } from "../../types";
import { getPathInfo } from "../../utils/fs";
import { LANGUAGES } from "../constants";
import type {
  DependencyManifest,
  DependencyProvider,
  JavaFetch,
  JavaProviderOptions,
  JavaSource,
} from "../types";
import { JAVA_PATTERNS, MAVEN_CENTRAL_URL } from "./constants";
import {
  capabilities,
  latestJavaVersion,
  metadataUrl,
  javaSource,
  manifestForOccurrences,
  renderJavaSource,
  readMetadataVersions,
  rewriteJavaManifest,
} from "./utils";

export type { JavaProviderOptions } from "../types";

export class JavaProvider implements DependencyProvider {
  readonly language = LANGUAGES.JAVA;
  readonly capabilities = capabilities;
  private readonly manager: "gradle" | "maven";
  private readonly fetch: JavaFetch;
  private readonly repositoryUrl: string;

  constructor(options: JavaProviderOptions = {}) {
    this.manager = options.packageManager === "gradle" ? "gradle" : "maven";
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.repositoryUrl = (options.repositoryUrl || MAVEN_CENTRAL_URL).replace(/\/+$/, "");
  }

  async getLatestVersion(packageName: string, currentVersion?: string): Promise<string> {
    if (!this.validatePackageName(packageName)) {
      throw new Error(`Invalid Maven coordinate (expected groupId:artifactId): ${packageName}`);
    }
    const response = await this.fetch(metadataUrl(this.repositoryUrl, packageName));
    if (response.status === 404) return "";
    if (!response.ok) {
      throw new Error(`Maven repository request failed for ${packageName}: ${response.status}`);
    }
    const versions = readMetadataVersions(await response.text(), packageName);
    return latestJavaVersion(versions, currentVersion, this.manager);
  }

  readManifest(
    filePath: string,
    source = javaSource(filePath, readJavaFile(filePath)),
  ): DependencyManifest {
    return manifestForOccurrences(filePath, source.occurrences);
  }

  prepareUpdate(filePath: string, changes: DepToUpdateItem[], source: JavaSource): () => void {
    const resolved: Record<string, Record<string, string>> = {};
    changes.forEach(({ name, actual, expected }) => {
      const versions = resolved[name] ?? {};
      versions[actual] = expected;
      resolved[name] = versions;
    });
    const content = readJavaFile(filePath);
    if (source.content !== content)
      throw new Error("Manifest changed during Java check: " + filePath);
    const updated = renderJavaSource(source, {}, resolved);
    return () => {
      if (updated !== content) writeFileSync(filePath, updated);
    };
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readJavaFile(filePath);
    const entries = Object.entries({ ...manifest.devDependencies, ...manifest.dependencies });
    const changed = entries.filter(
      ([name, version]) => manifest.dependencyVersions?.[name]?.[0] !== version,
    );
    const targets = Object.fromEntries(changed);
    const updated = rewriteJavaManifest(
      filePath,
      content,
      targets,
      manifest.resolvedDependencyVersions,
    );
    if (updated === content) return;
    writeFileSync(filePath, updated);
  }

  validatePackageName(packageName: string): boolean {
    const isValid = JAVA_PATTERNS.COORDINATE.test(packageName);
    return isValid;
  }
}

export const readJavaTarget = (paths: string[], rootDir: string): Map<string, JavaSource> => {
  const files = new Map<string, JavaSource>();
  const projects = new Map<string, JavaSource>();
  for (const file of paths) {
    const path = resolve(rootDir, file);
    const source = javaSource(path, readJavaFile(path));
    files.set(path, source);
    if (source.projectId) projects.set(source.projectId, source);
  }
  for (const [path, source] of files) indexLocalParents(path, source, projects, rootDir);
  for (const [path, source] of files) {
    const incomplete = hasMissingModule(path, source, files);
    linkProject(source, projects, incomplete);
  }
  return files;
};

const indexLocalParents = (
  file: string,
  source: JavaSource,
  projects: Map<string, JavaSource>,
  rootDir: string,
): void => {
  while (source.parentId && source.parentPath && !projects.has(source.parentId)) {
    const candidate = localParentPath(file, source.parentPath);
    if (!candidate) return;
    file = candidate;
    if (!file.startsWith(realpathSync(rootDir) + sep)) return skipParentVersion(source);
    const parent = javaSource(file, readJavaFile(file));
    if (parent.projectId !== source.parentId) return;
    projects.set(source.parentId, parent);
    source = parent;
  }
};

const localParentPath = (file: string, parent: string) => {
  const path = resolve(dirname(file), parent);
  const candidate = getPathInfo(path)?.isDirectory ? resolve(path, "pom.xml") : path;
  if (!getPathInfo(candidate)?.isFile) return;
  return realpathSync(candidate);
};

const readJavaFile = (path: string): string => {
  const bytes = readFileSync(path);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Error("Unsupported Java manifest encoding in " + path);
  }
};

const hasMissingModule = (file: string, source: JavaSource, files: Map<string, JavaSource>) =>
  source.modules?.some((module) => {
    const path = resolve(dirname(file), module);
    const included = files.has(path) || files.has(resolve(path, "pom.xml"));
    return !included;
  }) ?? false;

const linkProject = (
  source: JavaSource,
  projects: Map<string, JavaSource>,
  incomplete: boolean,
): void => {
  if (incomplete) blockProperties(source);
  let parent = source.parentId && projects.get(source.parentId);
  if (!parent) return;
  skipParentVersion(source);
  const visited = new Set([source]);
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    if (incomplete) blockProperties(parent);
    blockReferences(parent, source);
    parent = parent.parentId && projects.get(parent.parentId);
  }
};

const skipParentVersion = (source: JavaSource): void => {
  source.occurrences = source.occurrences.filter((item) => !item.parent);
};

const blockReferences = (parent: JavaSource, child: JavaSource): void => {
  for (const name of child.inherited ?? []) parent.blocked.add(name);
  for (const name of parent.references ?? []) child.blocked.add(name);
};

const blockProperties = (source: JavaSource): void => {
  for (const { property } of source.occurrences) {
    if (property) source.blocked.add(property);
  }
};
