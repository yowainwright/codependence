import { createAnsiPattern, DEFAULT_WIDTH } from "./constants";

export const isCiOutput = (): boolean => Boolean(process.env.CI || process.env.GITHUB_ACTIONS);

export const hasInteractiveTerminal = (): boolean =>
  Boolean(process.stdin.isTTY && process.stdout.isTTY);

export const canPrompt = (): boolean => !isCiOutput() && hasInteractiveTerminal();

export const getTerminalWidth = (): number => process.stdout.columns || DEFAULT_WIDTH;

export const truncate = (value: string, maxLength: number): string => {
  if (visibleLength(value) <= maxLength) return value;
  if (maxLength <= 3) return ".".repeat(maxLength);
  const plainValue = value.replace(createAnsiPattern(), "");
  return `${plainValue.slice(0, maxLength - 3)}...`;
};

export const visibleLength = (value: string): number =>
  value.replace(createAnsiPattern(), "").length;
