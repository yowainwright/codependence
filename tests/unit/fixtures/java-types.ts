import codependence, { checkFiles, script } from "codependence";
import type {
  CheckFiles,
  CodependenceTarget,
  DependencyManager,
  SupportedLanguage,
} from "codependence";

declare const managers: Record<DependencyManager, string>;
declare const languages: Record<SupportedLanguage, string>;
declare const target: CodependenceTarget;
declare const options: CheckFiles;

export const manager = managers[target.manager];
export const language = options.language && languages[options.language];
export const packageManager = options.packageManager && managers[options.packageManager];

void checkFiles(options);
void checkFiles({ language: "java" });
void codependence({ language: "java", packageManager: "gradle" });
void script({ language: "java", packageManager: "maven" });
