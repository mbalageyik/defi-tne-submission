#!/usr/bin/env bash
# Deploy Exchange of AI in l1 mode: core contracts on the T&E L1, settlement-token home + index mirror on C-Chain.
# Required env: L1_RPC_URL, CCHAIN_RPC_URL, DEPLOYER_KEY, CCHAIN_BLOCKCHAIN_ID, L1_BLOCKCHAIN_ID.
# Optional: TELEPORTER_MESSENGER (same address on both chains when deployed with the standard method), SEED=true.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${L1_RPC_URL:?set L1_RPC_URL}"
: "${CCHAIN_RPC_URL:?set CCHAIN_RPC_URL}"
: "${DEPLOYER_KEY:?set DEPLOYER_KEY}"
: "${CCHAIN_BLOCKCHAIN_ID:?set CCHAIN_BLOCKCHAIN_ID (hex, 0x…)}"
: "${L1_BLOCKCHAIN_ID:?set L1_BLOCKCHAIN_ID (hex, 0x…)}"
pnpm --filter @tne/contracts build
DEPLOY_MODE=l1 pnpm --filter @tne/contracts run deploy
