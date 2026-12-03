#!/usr/bin/env bash
# Create and run the T&E Compute L1 on a local Avalanche network (requires avalanche-cli ≥ 1.8).
# Uses the public test genesis (l1/genesis.local.json). Prints the RPC URL to use as L1_RPC_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${L1_NAME:-tne}"
if ! command -v avalanche >/dev/null 2>&1; then
  echo "avalanche-cli not found. Install: curl -sSfL https://raw.githubusercontent.com/ava-labs/avalanche-cli/main/scripts/install.sh | sh -s" >&2
  exit 1
fi
if ! avalanche blockchain describe "$NAME" >/dev/null 2>&1; then
  avalanche blockchain create "$NAME" --evm --genesis genesis.local.json --proof-of-authority --force
fi
avalanche blockchain deploy "$NAME" --local
avalanche blockchain describe "$NAME"
echo
echo "Next: DEPLOY_MODE=l1 L1_RPC_URL=<RPC URL above> pnpm --filter @tne/contracts run deploy"
