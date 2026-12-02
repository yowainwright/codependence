import { createAnsiPattern } from "../constants";
import { LINE_BREAKS, SPINNER_FRAMES, SPINNER_INTERVAL_MS } from "./constants";
import type { SpinnerState, Spinner, SpinnerOptions } from "./types";

export {
  bold,
  createTable,
  cyan,
  error,
  formatVersionTable,
  formatVersionTableTitle,
  glimmer,
  gradient,
  gray,
  green,
  readableForeground,
  red,
  shortStatus,
  success,
  yellow,
} from "./utils";
export { formatCliLegend, formatCliLoader, formatCliStyleguide } from "./styleguide";
export type {
  CliLegendItem,
  DiffDistance,
  DiffMeasurement,
  DiffPalette,
  DiffSize,
  GlimmerOptions,
  Rgb,
  Spinner,
  SpinnerOptions,
  TableCellStyle,
  TableColumn,
  TableRow,
  TableRowStyle,
  TableVersionDiff,
  VersionTableMode,
} from "./types";

export const createSpinner = (text: string, options: SpinnerOptions = {}): Spinner => {
  const interactive = options.interactive ?? Boolean(process.stdout.isTTY);
  const state: SpinnerState = {
    text: singleLineText(text),
    interactive,
    isSpinning: false,
    frameIndex: 0,
    interval: null,
  };

  return createSpinnerMethods(state);
};

const start = (state: SpinnerState): Spinner => {
  if (!state.interactive) return createSpinnerMethods(state);

  if (state.isSpinning) {
    return createSpinnerMethods(state);
  }

  hideCursor();
  renderFrame(SPINNER_FRAMES, state.frameIndex, state.text);
  Object.assign(state, incrementFrame(state));
  const newState = startInterval(state);
  Object.assign(state, newState);
  return createSpinnerMethods(state);
};

const stop = (state: SpinnerState): Spinner => {
  if (!state.isSpinning) {
    return createSpinnerMethods(state);
  }

  stopInterval(state);
  clearInteractiveLine(state.interactive);
  restoreInteractiveCursor(state.interactive);
  return createSpinnerMethods(state);
};

const finish = (state: SpinnerState, symbol: string, text?: string): Spinner => {
  stopInterval(state);
  const displayText = text || state.text;
  writeSymbol(symbol, displayText, state.interactive);
  restoreInteractiveCursor(state.interactive);
  return createSpinnerMethods(state);
};

const createSpinnerMethods = (state: SpinnerState): Spinner => {
  return {
    get text() {
      return state.text;
    },
    set text(value: string) {
      state.text = singleLineText(value);
      const shouldRenderUpdatedText = state.isSpinning && state.interactive;
      if (shouldRenderUpdatedText) {
        renderFrame(SPINNER_FRAMES, state.frameIndex, state.text);
      }
    },
    start: () => start(state),
    stop: () => stop(state),
    succeed: (text?: string) => finish(state, "\u2714", text),
    fail: (text?: string) => finish(state, "\u2716", text),
    info: (text?: string) => finish(state, "\u2139", text),
    warn: (text?: string) => finish(state, "\u26A0", text),
  };
};

const hideCursor = (): void => {
  process.stdout.write("\x1B[?25l");
};

const restoreInteractiveCursor = (interactive: boolean): void => {
  if (interactive) showCursor();
};

const showCursor = (): void => {
  process.stdout.write("\x1B[?25h");
};

const stopInterval = (state: SpinnerState): void => {
  const interval = state.interval;
  const hasInterval = interval !== null;
  if (hasInterval) {
    clearInterval(interval);
  }
  state.interval = null;
  state.isSpinning = false;
};

const startInterval = (state: SpinnerState): SpinnerState => {
  const interval = setInterval(() => {
    renderFrame(SPINNER_FRAMES, state.frameIndex, state.text);
    Object.assign(state, incrementFrame(state));
  }, SPINNER_INTERVAL_MS);
  interval.unref();

  return Object.assign({}, state, { interval, isSpinning: true });
};

const renderFrame = (frames: string[], index: number, text: string): void => {
  const frame = frames[index];
  clearLine();
  process.stdout.write(`${frame} ${text}`);
};

const incrementFrame = (state: SpinnerState): SpinnerState => {
  const nextIndex = (state.frameIndex + 1) % SPINNER_FRAMES.length;
  return Object.assign({}, state, { frameIndex: nextIndex });
};

const writeSymbol = (symbol: string, text: string, interactive: boolean): void => {
  const displayText = outputText(text, interactive);
  clearInteractiveLine(interactive);
  process.stdout.write(`${symbol} ${displayText}\n`);
};

const outputText = (text: string, interactive: boolean): string => {
  const normalized = singleLineText(text);
  return interactive ? normalized : normalized.replace(createAnsiPattern(), "");
};

const singleLineText = (text: string): string => text.replace(LINE_BREAKS, " ").trimEnd();

const clearInteractiveLine = (interactive: boolean): void => {
  if (interactive) clearLine();
};

const clearLine = (): void => {
  process.stdout.write("\r\x1B[K");
};
