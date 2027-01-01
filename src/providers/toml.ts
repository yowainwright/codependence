export interface TomlAssignment {
  key: string;
  value: string;
  valueOffset: number;
}

const MULTILINE_STRING = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*(?:"{3,5}|$)|'''[\s\S]*?(?:'{3,5}|$)/;

export const TOML_SECTION = /^\s*\[(.+)\]\s*$/;
export const TOML_QUOTED_STRING = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'/;
export const TOML_KEY = `(?:${TOML_QUOTED_STRING.source}|[A-Za-z0-9_-]+)`;
export const TOML_KEY_PATH = `${TOML_KEY}(?:\\s*\\.\\s*${TOML_KEY})*`;

const ASSIGNMENT = new RegExp(`^\\s*(${TOML_KEY_PATH})\\s*=\\s*([\\s\\S]*)$`);
const TOML_TEXT = new RegExp(
  `${MULTILINE_STRING.source}|${TOML_QUOTED_STRING.source}|#[^\\r\\n]*`,
  "g",
);
const TOML_TOKEN = new RegExp(`${TOML_TEXT.source}|[\\[\\]{},\\n]`, "g");
const TOML_STRING = new RegExp(`^(?:${MULTILINE_STRING.source}|${TOML_QUOTED_STRING.source})`);
const TOML_STRING_TAIL = /^[\t \r]*(?:#[^\r\n]*)?[\t \r\n]*$/;
const TOML_ESCAPES = /\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}|[btnfr"\\]|[ \t]*\r?\n\s*)/g;
const COLLECTION_END = new Map([
  ["[", "]"],
  ["{", "}"],
]);
const ESCAPED_CHARACTERS = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);

export interface TomlPart {
  readonly text: string;
  readonly offset: number;
}

export const maskTomlMultilineStrings = (content: string): string =>
  content.replace(TOML_TEXT, (token) => {
    const multiline = token.startsWith('"""') || token.startsWith("'''");
    return multiline ? token.replace(/[^\r\n]/g, " ") : token;
  });

export function* tomlParts(
  content: string,
  delimiter: string,
  offset = 0,
): Generator<TomlPart, void> {
  const closers: string[] = [];
  let start = 0;
  for (const match of content.matchAll(TOML_TOKEN)) {
    const [token] = match;
    const split = token === delimiter && closers.length === 0;
    if (split) {
      yield { text: content.slice(start, match.index), offset: offset + start };
      start = match.index + token.length;
    }
    const closer = COLLECTION_END.get(token);
    if (closer) closers[closers.length] = closer;
    if (token === closers.at(-1)) closers.length--;
  }
  yield { text: content.slice(start), offset: offset + start };
}

export const readTomlAssignment = (line: string, offset = 0): TomlAssignment | null => {
  const match = ASSIGNMENT.exec(line);
  if (!match) return null;
  const [, key, value] = match;
  const valueOffset = offset + line.length - value.length;
  return { key, value, valueOffset };
};

export const readTomlString = (entry: TomlAssignment | null | undefined) => {
  if (!entry) return null;
  const token = TOML_STRING.exec(entry.value)?.[0];
  const complete = token && TOML_STRING_TAIL.test(entry.value.slice(token.length));
  if (!complete) return null;
  const scalar = tomlStringRange(token, entry.valueOffset);
  return scalar ? { key: entry.key, ...scalar } : null;
};

const tomlStringRange = (token: string, offset: number) => {
  const quote = token[0];
  const multiline = token.startsWith(quote.repeat(3));
  const quoteLength = multiline ? 3 : 1;
  const closed = token.length >= 2 * quoteLength && token.endsWith(quote.repeat(quoteLength));
  if (!closed) return null;
  const body = token.slice(quoteLength, -quoteLength);
  const trimmed = multiline ? body.replace(/^\r?\n/, "") : body;
  const value = decodeTomlString(trimmed, quote);
  if (!value) return null;
  const start = offset + quoteLength + body.length - trimmed.length;
  const end = offset + token.length - quoteLength;
  return { value, start, end };
};

export const unquoteTomlKey = (key: string): string => {
  const quote = key[0];
  const quoted = quote === '"' || quote === "'";
  return quoted ? decodeTomlString(key.slice(1, -1), quote) : key;
};

const decodeTomlString = (body: string, quote: string): string => {
  if (quote === "'") return body;
  return body.replace(TOML_ESCAPES, (escape) => {
    const code = escape[1];
    const unicode = code === "u" || code === "U";
    if (!unicode) return ESCAPED_CHARACTERS.get(code) ?? "";
    const point = Number.parseInt(escape.slice(2), 16);
    const surrogate = point >= 0xd800 && point <= 0xdfff;
    const valid = point <= 0x10ffff && !surrogate;
    return valid ? String.fromCodePoint(point) : escape;
  });
};
