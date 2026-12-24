#!/usr/bin/env bash
# check-shards.sh — developer aid that prints the vitest shard commands for a
# given total count. Does not run any tests; use it to verify arguments and copy
# the commands into a terminal or CI step.
#
# Usage: bash scripts/check-shards.sh [TOTAL_SHARDS]
#   TOTAL_SHARDS  Integer ≥ 1 (default: 4)

set -euo pipefail

TOTAL="${1:-4}"

# Validate that TOTAL is a positive integer
if ! [[ "$TOTAL" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: TOTAL_SHARDS must be a positive integer, got: '$TOTAL'" >&2
  exit 1
fi

echo "Shard commands for TOTAL=$TOTAL:"
echo ""
for (( i=1; i<=TOTAL; i++ )); do
  echo "  Shard $i/$TOTAL:"
  echo "    npx vitest --run --reporter=verbose --shard=$i/$TOTAL"
  echo ""
done

echo "To run a specific shard locally, copy the command above."
echo "To match CI output exactly, add: --reporter=junit --outputFile=test-results/results.xml"
