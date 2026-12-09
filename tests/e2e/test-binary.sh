#!/bin/sh
set -e

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH='' cd -- "$SCRIPT_DIR/../.." && pwd)"
BIN="$ROOT_DIR/artifacts/codependence"

fail() {
  printf '[FAIL] %s\n' "$1"
  exit 1
}

test_standalone_binary() {
  expected_version=$(node -p "require('./package.json').version")
  actual_version=$(env -i PATH=/nonexistent "$BIN" --version)
  [ "$actual_version" = "$expected_version" ] || fail "standalone binary version"
  printf '[PASS] standalone binary version\n'

  help_output=$(env -i PATH=/nonexistent "$BIN" --help)
  printf '%s\n' "$help_output" | grep -Fq "Codependence" || fail "binary help"
  printf '[PASS] binary help\n'
}

main() {
  nub run build:bin
  test_standalone_binary
  CODEPENDENCE_E2E_BINARY="$BIN" nub "$ROOT_DIR/scripts/run/index.ts" \
    "$ROOT_DIR/tests/integration/config-discovery.test.ts" \
    "$ROOT_DIR/tests/integration/compose-discovery.test.ts" \
    "$ROOT_DIR/tests/integration/github-actions-discovery.test.ts" \
    "$ROOT_DIR/tests/integration/ruby-discovery.test.ts" \
    "$ROOT_DIR/tests/integration/yaml-line-endings.test.ts"

  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-binary-runtime.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-docker.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-circleci.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-github-actions.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-helm.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-kubernetes.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-kustomize.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-rust.sh"
  CODEPENDENCE_E2E_BINARY="$BIN" "$SCRIPT_DIR/test-provider-terraform.sh"
}

main "$@"
