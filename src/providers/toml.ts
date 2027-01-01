export interface TomlAssignment {
  key: string;
  value: string;
  valueOffset: number;
}

const ASSIGNMENT = /^\s*([\w"'-]+(?:\s*\.\s*[\w"'-]+)*)\s*=\s*([^\n]*)$/;
const MULTILINE_STRING = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*(?:"{3,5}|$)|'''[\s\S]*?(?:'{3,5}|$)/;

export const TOML_SECTION = /^\s*\[(.+)\]\s*$/;
export const TOML_QUOTED_STRING = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'/;

const TOML_TEXT = new RegExp(
  `${MULTILINE_STRING.source}|${TOML_QUOTED_STRING.source}|#[^\\r\\n]*`,
  "g",
);

export const maskTomlMultilineStrings = (content: string): string =>
  content.replace(TOML_TEXT, (token) => {
    const multiline = token.startsWith('"""') || token.startsWith("'''");
    return multiline ? token.replace(/[^\r\n]/g, " ") : token;
  });

export const readTomlAssignment = (line: string, offset = 0): TomlAssignment | null => {
  const match = ASSIGNMENT.exec(line);
  if (!match) return null;
  const [, key, value] = match;
  const valueOffset = offset + line.length - value.length;
  return { key, value, valueOffset };
};

export const readTomlString = (entry: TomlAssignment | null) => {
  if (!entry) return null;
  const match = /^(?:"([^"]+)"|'([^']+)')/.exec(entry.value);
  if (!match) return null;
  const value = match[1] ?? match[2];
  const start = entry.valueOffset + 1;
  const end = start + value.length;
  return { key: entry.key, value, start, end };
};
