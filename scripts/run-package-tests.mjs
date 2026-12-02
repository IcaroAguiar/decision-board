import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { compiledTestFile, nodeTestGlob } from "./test-files.mjs";

const compiled = globSync(nodeTestGlob).sort().map(compiledTestFile);

assert.ok(compiled.length > 0, "O pacote não encontrou testes.");
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...compiled], {
	stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
