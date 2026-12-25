import { LANGUAGES } from "../../providers/constants";
import { COMMON_PACKAGES } from "./constants";
import type { ErrorContext } from "./types";

const levenshteinDistance = (a: string, b: string): number => {
  const columnCount = a.length + 1;
  const rowCount = b.length + 1;
  const matrix = Array<number>(columnCount * rowCount).fill(0);

  for (let index = 0; index < matrix.length; index++) {
    const row = Math.floor(index / columnCount);
    const column = index % columnCount;

    if (row === 0) {
      matrix[index] = column;
      continue;
    }

    if (column === 0) {
      matrix[index] = row;
      continue;
    }

    const diagonal = index - columnCount - 1;
    const replacementCost = b.charAt(row - 1) === a.charAt(column - 1) ? 0 : 1;
    matrix[index] = Math.min(
      matrix[diagonal] + replacementCost,
      matrix[index - 1] + 1,
      matrix[index - columnCount] + 1,
    );
  }

  return matrix[matrix.length - 1];
};

export const findSimilarPackages = (
  target: string,
  candidates: string[],
  maxDistance = 3,
): string[] => {
  const similarities = candidates
    .map((candidate) => ({
      name: candidate,
      distance: levenshteinDistance(target.toLowerCase(), candidate.toLowerCase()),
    }))
    .filter((item) => item.distance <= maxDistance)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3);

  return similarities.map((item) => item.name);
};

export const getSuggestionForPackage = (packageName: string): string | null => {
  const suggestions = findSimilarPackages(packageName, COMMON_PACKAGES, 2);
  return suggestions[0] ?? null;
};

export const isPrivatePackage = (err: Error | string): boolean => {
  const errorStr = typeof err === "string" ? err : err.message;
  const lower = errorStr.toLowerCase();
  const privatePackagePattern = /e401|unauthorized|private package/;
  return privatePackagePattern.test(lower);
};

export const hasRegistryInError = (err: Error | string): boolean => {
  const errorStr = typeof err === "string" ? err : err.message;
  return errorStr.toLowerCase().includes("registry");
};

export const isTimeout = (err: Error | string): boolean => {
  const errorStr = typeof err === "string" ? err : err.message;
  const lowerError = errorStr.toLowerCase();
  const timeoutPattern = /timeout|timed out|etimedout/;
  return timeoutPattern.test(lowerError);
};

export const formatValidationError = (packageName: string): string => {
  const lines = [
    `[x] Failed to fetch version for "${packageName}"`,
    "",
    "Possible issues:",
    "  - Invalid package name format",
    "  - Package name contains invalid characters",
    "",
    "> Suggestion: Check the package name spelling",
  ];
  return lines.join("\n");
};

export const formatPrivatePackageError = (packageName: string): string => {
  const lines = [
    `[x] Failed to fetch version for "${packageName}"`,
    "",
    "This looks like a PRIVATE PACKAGE.",
    "",
    "To fix:",
    "  Option 1: Add .npmrc with auth token",
    "    echo '//registry.npmjs.org/:_authToken=${NPM_TOKEN}' > .npmrc",
    "",
    "  Option 2: Configure custom registry",
    "    npm config set registry https://your-registry.com",
    "",
    "  Option 3: Exclude from codependencies",
    `    Remove "${packageName}" from your config`,
  ];
  return lines.join("\n");
};

export const formatRegistryError = (packageName: string): string => {
  const lines = [
    `[x] Failed to fetch version for "${packageName}"`,
    "",
    "Package found in npm but not your registry.",
    "",
    "Your npm config may be set to a custom registry.",
    "",
    "To fix:",
    "  - Add package to your internal registry, OR",
    "  - Use public npm: npm config set registry https://registry.npmjs.org",
    "  - Use flag: codependence --registry https://registry.npmjs.org",
  ];
  return lines.join("\n");
};

export const formatTimeoutError = (packageName: string, retryCount = 0): string => {
  const retryMsg = retryCount > 0 ? ` (Attempt ${retryCount}/3)` : "";
  const lines = [
    `[x] Failed to fetch version for "${packageName}"`,
    "",
    `[!] Network timeout${retryMsg}`,
    "",
    "Suggestions:",
    "  - Check internet connection",
    "  - If behind proxy, configure npm config",
    "  - Increase timeout: --timeout 30000",
    "  - Retry with: npm cache clean && codependence",
  ];

  const retryLines = retryCount === 0 ? ["", "Retrying automatically..."] : [];
  return lines.concat(retryLines).join("\n");
};

export const formatNetworkError = (packageName: string): string => {
  const lines = [
    `[x] Failed to fetch version for "${packageName}"`,
    "",
    "Possible issues:",
    "  - Network connection issue",
    "  - npm registry is unreachable",
    "  - Firewall or proxy blocking request",
    "",
    "> Suggestion: Check your internet connection and try again",
  ];
  return lines.join("\n");
};

export const formatGenericError = (packageName: string, errorStr: string): string => {
  const suggestion = getSuggestionForPackage(packageName);
  const issueLines = suggestion
    ? [
        "Possible issues:",
        `  - Package name typo? Did you mean "${suggestion}"?`,
        "  - Private package? (see suggestions above)",
        "  - Package doesn't exist on npm registry",
      ]
    : [
        "Possible issues:",
        "  - Private package? (configure .npmrc)",
        "  - Package doesn't exist on npm registry",
        "  - Network issue? Check your connection",
      ];

  const hasNonRegistryError = !hasRegistryInError(errorStr);
  const errorLines = hasNonRegistryError ? ["", `Error: ${errorStr}`] : [];
  const lines = [`[x] Failed to fetch version for "${packageName}"`, ""]
    .concat(issueLines)
    .concat("", `> Suggestion: Run \`npm view ${packageName}\` to verify package exists`)
    .concat(errorLines);

  return lines.join("\n");
};

export const formatEnhancedError = (context: ErrorContext): string => {
  const { packageName, error, language, retryCount } = context;
  const message = typeof error === "string" ? error : error.message;
  const nonNode = language && language !== LANGUAGES.NODEJS;
  if (nonNode) return formatProviderError(packageName, message);

  const issue = formatPackageIssue(context);
  if (issue) return issue;
  if (context.isNetworkError) return formatNetworkError(packageName);
  const timeout = context.isTimeout ?? isTimeout(error);
  if (timeout) return formatTimeoutError(packageName, retryCount);
  return formatGenericError(packageName, message);
};

const formatPackageIssue = (context: ErrorContext): string | undefined => {
  const { packageName, error } = context;
  if (context.isValidationError) return formatValidationError(packageName);
  const isPrivate = context.isPrivatePackage ?? isPrivatePackage(error);
  if (isPrivate) return formatPrivatePackageError(packageName);
  const mismatch = context.isRegistryMismatch ?? hasRegistryInError(error);
  if (mismatch) return formatRegistryError(packageName);
  return undefined;
};

const formatProviderError = (packageName: string, errorStr: string): string => {
  const lines = [`[x] Failed to fetch version for "${packageName}"`, "", `Error: ${errorStr}`];
  return lines.join("\n");
};
