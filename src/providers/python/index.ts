import { readFileSync, writeFileSync } from "fs";
import { exec } from "../../utils/process";
import { logger } from "../../observability";
import { LANGUAGES } from "../constants";
import { PYTHON_PATTERNS, PYTHON_PACKAGE_MANAGERS } from "./constants";
import type {
  DependencyProvider,
  DependencyManifest,
  ProviderOptions,
  PythonManifestType,
  PythonPackageManager,
} from "../types";
import { capabilities, detectManifestType, parseManifest, updateManifest } from "./utils";
export { parseRequirementLine, parsePoetryLine, parseCondaDependencyLine } from "./utils";

export class PythonProvider implements DependencyProvider {
  readonly language = LANGUAGES.PYTHON;
  readonly capabilities = capabilities;
  private options: ProviderOptions;
  private manifestType: PythonManifestType;
  private packageManager: PythonPackageManager;

  constructor(
    manifestPath: string,
    packageManager: PythonPackageManager = PYTHON_PACKAGE_MANAGERS.PIP,
    providerOptions: ProviderOptions = {},
  ) {
    this.options = providerOptions;
    this.manifestType = detectManifestType(manifestPath);
    this.packageManager = packageManager;
  }

  getLatestVersion(packageName: string): Promise<string> {
    if (this.packageManager === PYTHON_PACKAGE_MANAGERS.CONDA) {
      return this.getCondaVersion(packageName);
    }

    return this.getPipIndexVersion(packageName);
  }

  private async getPipIndexVersion(packageName: string): Promise<string> {
    const isUv = this.packageManager === PYTHON_PACKAGE_MANAGERS.UV;
    const command = isUv ? PYTHON_PACKAGE_MANAGERS.UV : PYTHON_PACKAGE_MANAGERS.PIP;
    try {
      const indexArgs = ["index", "versions", packageName];
      const args = isUv ? [PYTHON_PACKAGE_MANAGERS.PIP, ...indexArgs] : indexArgs;
      const { stdout } = await exec(command, args);
      const match = stdout.match(PYTHON_PATTERNS.PIP_VERSIONS);
      if (!match) return "";

      const firstVersion = match[1].split(",")[0];
      return firstVersion ? firstVersion.trim() : "";
    } catch (error) {
      if (this.options.debug) {
        logger.error(`Failed to get ${command} version for ${packageName}`, error as Error);
      }
      return "";
    }
  }

  private async getCondaVersion(packageName: string): Promise<string> {
    try {
      const { stdout } = await exec(PYTHON_PACKAGE_MANAGERS.CONDA, [
        "search",
        packageName,
        "--json",
      ]);
      const results = JSON.parse(stdout);
      const packages = results[packageName];
      const hasPackages = Boolean(packages?.length);
      if (!hasPackages) return "";

      const latestPackage = packages[packages.length - 1];
      return latestPackage?.version || "";
    } catch (error) {
      if (this.options.debug) {
        logger.error(`Failed to get conda version for ${packageName}`, error as Error);
      }
      return "";
    }
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const updated = updateManifest(this.manifestType, content, manifest);
    writeFileSync(filePath, updated);
  }

  validatePackageName(packageName: string): boolean {
    return PYTHON_PATTERNS.PACKAGE_NAME.exec(packageName) !== null;
  }
}
