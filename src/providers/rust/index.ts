import { readFileSync, writeFileSync } from "fs";
import { exec } from "../../utils/process";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider, ProviderOptions } from "../types";
import { CARGO_PACKAGE_MANAGER } from "./constants";

import {
  isCargoPackageName,
  normalizeCargoPackageName,
  readLatestCargoVersion,
  updateManifest,
  parseManifest,
  capabilities,
} from "./utils";
export { normalizeCargoPackageName } from "./utils";

export class RustProvider implements DependencyProvider {
  readonly language = LANGUAGES.RUST;
  readonly capabilities = capabilities;

  constructor(_options: ProviderOptions = {}) {}

  normalizePackageName = normalizeCargoPackageName;

  async getLatestVersion(packageName: string, registry = "", cwd?: string): Promise<string> {
    const source = registry ? [`--registry=${registry}`] : [];
    const args = ["search", packageName, "--limit", "1", ...source];
    const result = await exec(CARGO_PACKAGE_MANAGER, args, { cwd });
    return readLatestCargoVersion(result.stdout, packageName);
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const updated = updateManifest(content, manifest);
    writeFileSync(filePath, updated);
  }

  validatePackageName = isCargoPackageName;
}
