import { createAnsiPattern, DEFAULT_WIDTH } from "./constants";

export const getTerminalWidth = (): number => process.stdout.columns || DEFAULT_WIDTH;

export const visibleLength = (value: string): number =>
  value.replace(createAnsiPattern(), "").length;

export const truncate = (value: string, maxLength: number): string => {
  if (visibleLength(value) <= maxLength) return value;
  if (maxLength <= 3) return ".".repeat(maxLength);
  const plainValue = value.replace(createAnsiPattern(), "");
  return `${plainValue.slice(0, maxLength - 3)}...`;
};
