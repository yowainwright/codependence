import { readFileSync, writeFileSync } from "fs";
import { LANGUAGES } from "../constants";
import type {
  DependencyManifest,
  DependencyProvider,
  JavaFetch,
  JavaProviderOptions,
} from "../types";
import { JAVA_PATTERNS, MAVEN_CENTRAL_URL } from "./constants";
import {
  capabilities,
  defaultFetch,
  latestJavaVersion,
  metadataUrl,
  parseManifest,
  readMetadataVersions,
  rewriteJavaManifest,
} from "./utils";

export type { JavaProviderOptions } from "../types";

export class JavaProvider implements DependencyProvider {
  readonly language = LANGUAGES.JAVA;
  readonly capabilities = capabilities;
  private readonly fetch: JavaFetch;
  private readonly repositoryUrl: string;

  constructor(options: JavaProviderOptions = {}) {
    this.fetch = options.fetch || defaultFetch;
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
    const versions = readMetadataVersions(await response.text());
    return latestJavaVersion(versions, currentVersion);
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const targets = { ...manifest.devDependencies, ...manifest.dependencies };
    const updated = rewriteJavaManifest(filePath, content, targets);
    if (updated === content) return;
    writeFileSync(filePath, updated);
  }

  validatePackageName(packageName: string): boolean {
    const isValid = JAVA_PATTERNS.COORDINATE.test(packageName);
    return isValid;
  }
}
