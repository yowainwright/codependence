import { isAbsolute, win32 } from "node:path";
import { error } from "../../dx/output";
import { isRecord } from "../utils";
import {
  BOOLEAN_OPTION_FIELDS,
  EXPLICIT_PIN_MANAGERS,
  VALID_FORMATS,
  VALID_LANGUAGES,
  VALID_LEVELS,
  VALID_MANAGERS,
  VALID_MODES,
  KNOWN_FIELDS,
  TARGET_FIELDS,
  TARGET_POLICY_FIELDS,
} from "../constants";
import type { ValidationError, ValidationOptions, ValidationResult } from "../types";

type Fields = Record<string, unknown>;

const invalid = (field: string, message: string, suggestion: string): ValidationError[] => [
  { field, message, suggestion },
];

const isString = (value: unknown): value is string => typeof value === "string";

export const createEnumValidator =
  (field: string, validValues: readonly string[]) =>
  (config: Fields): ValidationError[] => {
    if (!(field in config)) return [];
    const value = config[field];
    if (!isString(value)) {
      const message = `"${field}" must be a string, got ${typeof value}`;
      return invalid(field, message, `Use one of: ${validValues.join(", ")}`);
    }
    if (validValues.includes(value)) return [];
    return invalid(
      field,
      `Invalid ${field} "${value}"`,
      `Must be one of: ${validValues.join(", ")}`,
    );
  };

export const createArrayValidator =
  (field: string, itemLabel: string, arraySuggestion: string) =>
  (config: Fields): ValidationError[] => {
    if (!(field in config)) return [];
    const value = config[field];
    if (!Array.isArray(value)) {
      const message = `"${field}" must be an array, got ${typeof value}`;
      return invalid(field, message, `Use array format: ${arraySuggestion}`);
    }
    if (value.every(isString)) return [];
    const message = `All ${itemLabel} patterns must be strings`;
    return invalid(field, message, `Remove non-string values from ${field} array`);
  };

const validateLanguage = createEnumValidator("language", VALID_LANGUAGES);
const validateManager = createEnumValidator("manager", VALID_MANAGERS);
const validateLevel = createEnumValidator("level", VALID_LEVELS);
const validateMode = createEnumValidator("mode", VALID_MODES);
const validateFiles = createArrayValidator("files", "file", '{"files": ["**/package.json"]}');

const validateIgnore = createArrayValidator(
  "ignore",
  "ignore",
  '{"ignore": ["**/node_modules/**"]}',
);

const validateFormat = createEnumValidator("format", VALID_FORMATS);

export const validateConfig = (
  config: unknown,
  options: ValidationOptions = {},
): ValidationResult => {
  const errors = configurationErrors(config, options.requirePolicy ?? true);
  return { valid: errors.length === 0, errors };
};

const configurationErrors = (config: unknown, requirePolicy: boolean): ValidationError[] => {
  if (!isRecord(config)) {
    return invalid(
      "root",
      "Configuration must be a JSON object",
      'Wrap your config in {}: {"codependencies": [...]}',
    );
  }
  if ("config" in config) {
    if ("targets" in config) return conflictingShapeErrors();
    return validateConfigRoot(config);
  }
  if ("targets" in config) return validateTargetRoot(config);
  return validateFlatConfig(config, requirePolicy);
};

export const formatValidationErrors = (errors: ValidationError[]): string => {
  const errorLines = errors.flatMap((validationError, index) => {
    const mainLine = `${index + 1}. ${validationError.field}: ${validationError.message}`;
    const suggestionLines = validationError.suggestion
      ? [`   > ${validationError.suggestion}`]
      : [];
    return [mainLine].concat(suggestionLines, "");
  });

  return [`${error("x")} Invalid configuration:\n`].concat(errorLines).join("\n");
};

const validateStringField = (config: Fields, field: string): ValidationError[] => {
  if (!(field in config)) return [];
  if (isString(config[field])) return [];
  const message = `"${field}" must be a string, got ${typeof config[field]}`;
  return invalid(field, message, `Use a string value for "${field}"`);
};

const validateBooleanField = (config: Fields, field: string): ValidationError[] => {
  if (!(field in config)) return [];
  if (typeof config[field] === "boolean") return [];
  const message = `"${field}" must be a boolean, got ${typeof config[field]}`;
  const suggestion =
    field === "permissive"
      ? 'Change to: {"permissive": true} or {"permissive": false}'
      : `Use true or false for "${field}"`;
  return invalid(field, message, suggestion);
};

const validateBooleanOptions = (config: Fields) =>
  BOOLEAN_OPTION_FIELDS.flatMap((field) => validateBooleanField(config, field));

const validateTargetEntry = (target: unknown, index: number): ValidationError[] => {
  const prefix = `targets[${index}]`;
  if (!isRecord(target)) {
    return invalid(
      prefix,
      "Target must be a configuration object",
      'Use {"manager": "bun", "mode": "precise"}',
    );
  }
  const managerErrors =
    "manager" in target
      ? validateManager(target)
      : invalid(
          "manager",
          'Target must have a "manager" field',
          `Use one of: ${VALID_MANAGERS.join(", ")}`,
        );
  const errors = [
    ...managerErrors,
    ...validatePolicy(target, false),
    ...validateUnknownFields(target, TARGET_FIELDS),
  ];
  return errors.map((issue) => {
    const field = issue.field === "root" ? prefix : `${prefix}.${issue.field}`;
    return { ...issue, field };
  });
};

const validatePolicy = (config: Fields, allowLanguage: boolean): ValidationError[] => [
  ...validateCodependencies(config),
  ...validateBooleanField(config, "permissive"),
  ...(allowLanguage ? validateLanguage(config) : []),
  ...validateLevel(config),
  ...validateMode(config),
  ...validateExplicitPinManager(config),
  ...validateFiles(config),
  ...validateIgnore(config),
  ...validateLockfile(config),
  ...validateStringField(config, "rootDir"),
];

const configTarget = (entry: unknown): unknown => {
  if (!isRecord(entry)) return entry;

  const { name, path, ...policy } = entry;
  const safePath = isString(path) && isSafeLockfilePath(path) ? path : undefined;
  const validName = name === undefined || (isString(name) && name.length > 0);
  const invalidName = validName ? {} : { name };
  return Object.assign({}, policy, invalidName, { files: [safePath] });
};

const isSafeLockfilePath = (path: string): boolean => {
  if (!path) return false;
  if (isAbsolute(path)) return false;
  if (win32.isAbsolute(path)) return false;
  return !path.split(/[\\/]/).includes("..");
};

const validateConfigRoot = (config: Fields): ValidationError[] => {
  const { config: entries, ...root } = config;
  if (!isRecord(entries)) return invalidTargetsError(entries).map((item) => configError(item, []));

  const ids = Object.keys(entries);
  const targets = Object.values(entries).map(configTarget);
  const targetConfig = Object.assign({}, root, { targets });
  return validateTargetRoot(targetConfig).map((item) => configError(item, ids));
};

const validateTargetRoot = (config: Fields): ValidationError[] => [
  ...validateStringField(config, "$schema"),
  ...mixedTargetFieldErrors(config),
  ...validateTargets(config.targets),
  ...validateFormat(config),
  ...validateStringField(config, "outputFile"),
  ...validateBooleanOptions(config),
  ...validateUnknownFields(config),
];

const validateTargets = (targets: unknown): ValidationError[] => {
  if (!Array.isArray(targets)) return invalidTargetsError(targets);
  if (targets.length) return targets.flatMap(validateTargetEntry);
  return invalid(
    "targets",
    '"targets" must contain at least one target',
    'Add a target such as {"manager": "bun", "mode": "precise"}',
  );
};

const invalidTargetsError = (targets: unknown): ValidationError[] =>
  invalid(
    "targets",
    `"targets" must be an array, got ${typeof targets}`,
    'Use array format: {"targets": [{"manager": "bun"}]}',
  );

const mixedTargetFieldErrors = (config: Fields): ValidationError[] => {
  const scopedFields = [...TARGET_POLICY_FIELDS, "language", "yarnConfig"];
  const mixedFields = scopedFields.filter((field) => field in config);
  if (!mixedFields.length) return [];
  return invalid(
    "root",
    `Target-scoped field(s) cannot be used beside "targets": ${mixedFields.join(", ")}`,
    "Move these fields into the appropriate target object",
  );
};

const configError = (validationError: ValidationError, ids: string[]): ValidationError => {
  if (validationError.field === "targets") {
    return Object.assign({}, validationError, { field: "config" });
  }

  const match = /^targets\[(\d+)](.*)$/.exec(validationError.field);
  if (!match) return validationError;
  const suffix = match[2].replace(".files", ".path");
  const field = `config.${ids[Number(match[1])]}${suffix}`;
  return Object.assign({}, validationError, { field });
};

const conflictingShapeErrors = (): ValidationError[] =>
  invalid(
    "root",
    'Configuration cannot define both "config" and "targets"',
    'Keep "config" and remove "targets"',
  );

const validateFlatConfig = (config: Fields, requirePolicy: boolean): ValidationError[] => [
  ...(requirePolicy ? validateRequiredFields(config) : []),
  ...validateStringField(config, "$schema"),
  ...validatePolicy(config, true),
  ...validateStringField(config, "outputFile"),
  ...validateFormat(config),
  ...validateBooleanOptions(config),
  ...validateUnknownFields(config),
];

const validateRequiredFields = (config: Fields): ValidationError[] => {
  const hasPolicy = ["codependencies", "permissive", "mode"].some((field) => field in config);
  if (hasPolicy) return [];
  return invalid(
    "root",
    'Configuration must have either "codependencies", "permissive", or "mode" field',
    'Add {"codependencies": ["package-name"]}, {"permissive": true}, or {"mode": "precise"}',
  );
};

const validateCodependencies = (config: Fields): ValidationError[] => {
  if (!("codependencies" in config)) return [];
  const { codependencies } = config;
  if (Array.isArray(codependencies)) return codependencies.flatMap(validateItem);
  return invalid(
    "codependencies",
    `"codependencies" must be an array, got ${typeof codependencies}`,
    'Change to array format: {"codependencies": ["package1", "package2"]}',
  );
};

const validateItem = (item: unknown, index: number): ValidationError[] => {
  const field = `codependencies[${index}]`;
  if (isRecord(item)) return validateObjectItem(field, item);
  if (isString(item)) {
    if (item.length) return [];
    return invalid(
      field,
      "Package name cannot be empty string",
      "Remove empty strings from the codependencies array",
    );
  }
  return invalid(
    field,
    `Invalid item type: ${typeof item}`,
    'Each item must be either a string (package name) or an object ({"package": "version"})',
  );
};

const validateObjectItem = (field: string, item: Fields): ValidationError[] => {
  const keys = Object.keys(item);
  if (keys.length !== 1) {
    const message = `Object in codependencies must have exactly one key, found ${keys.length}`;
    if (!keys.length)
      return invalid(field, message, "Remove empty objects from codependencies array");
    const entries = keys.map((key) => `{"${key}": "${item[key]}"}`);
    return invalid(field, message, `Split into multiple objects: ${entries.join(", ")}`);
  }

  const [key] = keys;
  const value = item[key];
  if (isString(value)) return [];
  const suggestion = `Change {"${key}": ${JSON.stringify(value)}} to {"${key}": "${value}"}`;
  return invalid(field, "Version value must be a string", suggestion);
};

const validateExplicitPinManager = (config: Fields): ValidationError[] => {
  const manager = isString(config.manager) ? config.manager : config.language;
  if (!isString(manager)) return [];
  if (!EXPLICIT_PIN_MANAGERS.has(manager)) return [];

  const suggestion = `Use {"manager":"${manager}","mode":"verbose","codependencies":[{"name":"version"}]}`;
  const permissive = typeof config.permissive === "boolean" && config.permissive;
  const precise = config.mode === "precise" || permissive;
  const errors = precise
    ? invalid("mode", `${manager} does not support precise mode`, suggestion)
    : [];

  if (!needsExplicitPins(config)) return errors;
  const message = `${manager} requires explicit object codependencies`;
  return errors.concat(invalid("codependencies", message, suggestion));
};

const needsExplicitPins = (config: Fields): boolean => {
  if (!("codependencies" in config)) return true;
  const pins = config.codependencies;
  if (!Array.isArray(pins)) return false;
  if (!pins.length) return true;
  return !pins.every(isRecord);
};

const validateLockfile = (config: Fields): ValidationError[] => {
  if (!("lockfile" in config)) return [];
  const { lockfile } = config;
  if (typeof lockfile === "boolean") return [];
  const paths = isString(lockfile) ? [lockfile] : lockfile;
  const valid =
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.every((path) => isString(path) && isSafeLockfilePath(path));
  if (valid) return [];
  return invalid(
    "lockfile",
    '"lockfile" must be a boolean or non-empty repository-relative path list',
    'Use true, false, "path/to/lockfile", or ["path/to/lockfile"]',
  );
};

const validateUnknownFields = (
  config: Fields,
  knownFields: readonly string[] = KNOWN_FIELDS,
): ValidationError[] => {
  const unknown = Object.keys(config).filter((key) => !knownFields.includes(key));
  if (!unknown.length) return [];
  return invalid(
    "root",
    `Unknown field(s): ${unknown.join(", ")}`,
    `Remove unknown fields. Valid fields are: ${knownFields.join(", ")}`,
  );
};
