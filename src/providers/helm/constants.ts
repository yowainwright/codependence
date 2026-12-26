export const HELM_TEMPLATE_PATTERN = /{{|}}/;

export const HELM_PATTERNS = {
  PACKAGE_NAME: /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/,
} as const;
