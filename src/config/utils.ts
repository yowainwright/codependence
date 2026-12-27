import { readFileSync } from "fs";
import { YAML_WHITESPACE } from "./constants";
import type { ParsedBlock, ParsedField, ParsedLine } from "./types";

export const isRecord = (value: unknown): value is Record<string, unknown> => {
  const object = typeof value === "object" && value !== null;
  if (!object) return false;
  return !Array.isArray(value);
};

const isQuoteCharacter = (value: string): boolean => value === '"' || value === "'";

function* unquotedIndices(text: string) {
  let quote = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const isQuote = isQuoteCharacter(char) && text[index - 1] !== "\\";
    if (isQuote) {
      const opening = quote || char;
      quote = quote === char ? "" : opening;
      continue;
    }
    if (!quote) yield index;
  }
}

export class ConfigLoadError extends Error {
  constructor(filepath: string, message: string) {
    super(`Failed to load config ${filepath}: ${message}`);
    this.name = "ConfigLoadError";
  }
}

export const parseJSON = (content: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(content);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const stripComment = (line: string): string => {
  for (const index of unquotedIndices(line)) {
    if (line[index] !== "#") continue;
    const separated = index === 0 || YAML_WHITESPACE.test(line[index - 1]);
    if (separated) return line.slice(0, index).trimEnd();
  }
  return line;
};

const parseLines = (content: string): ParsedLine[] =>
  content
    .split(/\r?\n/)
    .map((line) => {
      const text = stripComment(line);
      return {
        indent: text.match(/^\s*/)?.[0].length || 0,
        text: text.trim(),
      };
    })
    .filter((line) => line.text.length > 0);

const unquote = (value: string): string => {
  const trimmed = value.trim();
  const quote = trimmed[0];
  const isQuoted = isQuoteCharacter(quote) && trimmed.endsWith(quote);

  if (!isQuoted) return trimmed;

  if (quote === '"') {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }

  return trimmed.slice(1, -1);
};

const findSeparator = (value: string): number => {
  for (const index of unquotedIndices(value)) {
    if (value[index] !== ":") continue;
    const separated = index + 1 === value.length || YAML_WHITESPACE.test(value[index + 1]);
    const separator = separated || isQuoteCharacter(value[0]);
    if (separator) return index;
  }
  return -1;
};

const nestingDepth = (depth: number, char: string, pair: string): number => {
  if (char === pair[0]) return depth + 1;
  if (char === pair[1]) return depth - 1;
  return depth;
};

const splitInlineArray = (value: string): string[] => {
  const items: string[] = [];
  let start = 0;
  let braces = 0;
  let brackets = 0;
  for (const index of unquotedIndices(value)) {
    const char = value[index];
    braces = nestingDepth(braces, char, "{}");
    brackets = nestingDepth(brackets, char, "[]");
    if (char !== ",") continue;
    const nested = braces !== 0 || brackets !== 0;
    if (nested) continue;
    items[items.length] = value.slice(start, index).trim();
    start = index + 1;
  }
  const trailing = value.slice(start).trim();
  if (trailing) items[items.length] = trailing;
  return items;
};

const parseScalar = (value: string): unknown => {
  const trimmed = value.trim();

  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;

  return unquote(trimmed);
};

const parseInlineObject = (value: string): Record<string, unknown> | null => {
  const trimmed = value.trim();
  const isObject = trimmed.startsWith("{") && trimmed.endsWith("}");
  if (!isObject) return null;

  const body = trimmed.slice(1, -1).trim();
  if (!body) return {};

  const object: Record<string, unknown> = {};
  for (const item of splitInlineArray(body)) {
    const separator = findSeparator(item);
    if (separator < 0) return null;

    const key = unquote(item.slice(0, separator));
    const objectValue = item.slice(separator + 1);
    object[key] = parseValue(objectValue);
  }

  return object;
};

const parseValue = (value: string): unknown => {
  const trimmed = value.trim();

  const isArrayValue = trimmed.startsWith("[") && trimmed.endsWith("]");
  if (isArrayValue) {
    const body = trimmed.slice(1, -1).trim();
    return body ? splitInlineArray(body).map(parseArrayItem) : [];
  }

  return parseInlineObject(trimmed) ?? parseScalar(trimmed);
};

const parseArrayItem = (value: string): unknown => {
  const inlineObject = parseInlineObject(value);
  if (inlineObject) return inlineObject;

  const separator = findSeparator(value);
  if (separator > -1) {
    const key = unquote(value.slice(0, separator));
    return { [key]: parseValue(value.slice(separator + 1)) };
  }

  return parseValue(value);
};

const isArrayLine = (line: ParsedLine): boolean => line.text === "-" || line.text.startsWith("- ");

const parseNestedBlock = (
  lines: ParsedLine[],
  startIndex: number,
  parentIndent: number,
): ParsedBlock | null => {
  const line = lines[startIndex];
  if (!line) return null;

  if (line.indent < parentIndent) return null;
  if (isArrayLine(line)) return parseBlockArray(lines, startIndex);
  if (line.indent === parentIndent) return null;
  return parseBlockObject(lines, startIndex);
};

const parseObjectField = (
  lines: ParsedLine[],
  index: number,
  text = lines[index].text,
): ParsedField | null => {
  const separator = findSeparator(text);
  if (separator < 0) return null;
  const key = unquote(text.slice(0, separator));
  const raw = text.slice(separator + 1).trim();
  const nextIndex = index + 1;
  if (raw) return { key, value: parseValue(raw), nextIndex };
  const nested = parseNestedBlock(lines, nextIndex, lines[index].indent);
  return nested ? { key, ...nested } : { key, value: null, nextIndex };
};

const parseBlockObject = (lines: ParsedLine[], startIndex: number) => {
  const indent = lines[startIndex].indent;
  const value: Record<string, unknown> = {};
  let index = startIndex;
  while (lines[index]?.indent === indent) {
    const nextItem = startIndex > 0 && isArrayLine(lines[index]);
    if (nextItem) break;
    const field = parseObjectField(lines, index);
    if (!field) return null;
    value[field.key] = field.value;
    index = field.nextIndex;
  }
  return { value, nextIndex: index };
};

const parseBlockItem = (lines: ParsedLine[], index: number): ParsedBlock | null => {
  const { indent, text } = lines[index];
  const item = text.slice(1).trimStart();
  if (!item) return parseNestedBlock(lines, index + 1, indent);
  const field = item.startsWith("{") ? null : parseObjectField(lines, index, item);
  if (!field) return { value: parseArrayItem(item), nextIndex: index + 1 };

  const { key, nextIndex } = field;
  const value = { [key]: field.value };
  const next = lines[nextIndex];
  const more = next && next.indent > indent && !isArrayLine(next);
  if (!more) return { value, nextIndex };
  const rest = parseBlockObject(lines, nextIndex);
  if (!rest) return { value, nextIndex };
  return { value: Object.assign(value, rest.value), nextIndex: rest.nextIndex };
};

const parseBlockArray = (lines: ParsedLine[], startIndex: number): ParsedBlock | null => {
  const indent = lines[startIndex].indent;
  const items: unknown[] = [];
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent < indent) break;
    if (line.indent > indent) return null;
    if (!isArrayLine(line)) break;
    const item = parseBlockItem(lines, index);
    if (!item) return null;
    items[items.length] = item.value;
    index = item.nextIndex;
  }
  const value = items.flat();
  return { value, nextIndex: index };
};

// This is intentionally a small config parser, not a full YAML implementation.
export const parseYAML = (content: string): Record<string, unknown> | null => {
  const lines = parseLines(content);
  if (lines[0]?.indent !== 0) return null;
  const block = parseBlockObject(lines, 0);
  if (block?.nextIndex !== lines.length) return null;
  const hasConfig = Object.keys(block.value).length > 0;
  return hasConfig ? block.value : null;
};

export const loadPackageJson = (filepath: string): Record<string, unknown> | string | null => {
  const json = parseJSON(readFileSync(filepath, "utf8"));
  if (!json) {
    throw new ConfigLoadError(filepath, "package.json is not valid JSON");
  }

  const codependenceConfig = json.codependence;
  const hasConfigPath = typeof codependenceConfig === "string" && codependenceConfig.length > 0;
  if (hasConfigPath) {
    return codependenceConfig;
  }
  return isRecord(codependenceConfig) ? codependenceConfig : null;
};

export const loadRcFile = (filepath: string): Record<string, unknown> => {
  const content = readFileSync(filepath, "utf8");
  const config = parseJSON(content) ?? parseYAML(content);

  if (!config) {
    throw new ConfigLoadError(filepath, "file is empty, invalid, or did not export an object");
  }

  return config;
};
