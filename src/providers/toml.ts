export interface TomlAssignment {
  key: string;
  value: string;
  valueOffset: number;
}

const ASSIGNMENT = /^\s*([\w"'-]+(?:\s*\.\s*[\w"'-]+)*)\s*=\s*([^\n]*)$/;

export const TOML_SECTION = /^\s*\[(.+)\]\s*$/;

export const readTomlAssignment = (line: string, offset = 0): TomlAssignment | null => {
  const match = ASSIGNMENT.exec(line);
  if (!match) return null;
  const [, key, value] = match;
  const valueOffset = offset + line.length - value.length;
  return { key, value, valueOffset };
};

export const readTomlString = (entry: TomlAssignment | null) => {
  if (!entry) return null;
  const match = /^"([^"]+)"/.exec(entry.value);
  if (!match) return null;
  const start = entry.valueOffset + 1;
  const end = start + match[1].length;
  return { key: entry.key, value: match[1], start, end };
};
