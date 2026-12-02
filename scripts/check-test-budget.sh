#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
base="$(git rev-parse --verify "${1:-origin/main}^{commit}")"
archive="$(mktemp -d)"
counter="$(mktemp -d scripts/.contador-base.XXXXXX)"
trap 'rm -rf "$archive" "$counter"' EXIT

git archive "$base" | tar -x -C "$archive"

if [[ -f "$archive/scripts/test-budget.mjs" ]]; then
  cp "$archive/scripts/test-budget.mjs" "$archive/scripts/test-files.mjs" "$counter"
  node "$counter/test-budget.mjs" --against "$archive/quality/test-budget.json"
else
  cp scripts/test-budget.mjs scripts/test-files.mjs "$counter"
fi

node "$counter/test-budget.mjs" --json "$archive" --legacy > "$archive/antes.json"
node "$counter/test-budget.mjs" --json "$PWD" > "$archive/depois.json"
node --input-type=module - "$archive" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
const read = (filename) => JSON.parse(readFileSync(join(root, filename), "utf8"));
const antes = read("antes.json");
const depois = read("depois.json");
const soma = (groups, field) => Object.values(groups).reduce((sum, kind) => sum + kind[field], 0);
for (const field of ["files", "cases", "lines"]) {
  assert(soma(depois, field) <= soma(antes, field), "A suíte cresceu contra a base em " + field);
}
JS

node scripts/test-budget.mjs
