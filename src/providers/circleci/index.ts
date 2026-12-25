import { readFileSync, writeFileSync } from "fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider } from "../types";
import { manifestOnlyResolution } from "../infra";
import { CIRCLECI_PATTERNS } from "./constants";

import { updateManifest, parseManifest, capabilities } from "./utils";

export class CircleCIProvider implements DependencyProvider {
  readonly language = LANGUAGES.CIRCLECI;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("CircleCI");
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const output = updateManifest(content, manifest);
    writeFileSync(filePath, output);
  }

  validatePackageName(packageName: string): boolean {
    const isValid = CIRCLECI_PATTERNS.PACKAGE_NAME.test(packageName);
    return isValid;
  }
}
