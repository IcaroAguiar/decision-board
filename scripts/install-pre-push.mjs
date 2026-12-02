import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const hook = `#!/usr/bin/env sh
set -eu
root="$(git rev-parse --show-toplevel)"
if [ -f "$root/.githooks/pre-push" ]; then
  exec sh "$root/.githooks/pre-push" "$@"
fi
`;

function git(...args) {
	const result = spawnSync("git", args, { encoding: "utf8" });

	return result.status === 0 ? result.stdout.trim() : null;
}

function install() {
	const root = git("rev-parse", "--show-toplevel");

	if (!root || realpathSync(root) !== realpathSync(process.cwd())) return;
	const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");

	const active = git("rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-push");

	if (!common || !active) throw new Error("Não foi possível localizar os hooks do Git.");
	const target = join(common, "hooks", "pre-push");

	if (resolve(active) !== target) {
		console.warn(
			"O checkout já usa outro diretório de hooks. Confira a skill de verificação para acionar a suíte.",
		);

		return;
	}

	mkdirSync(dirname(target), { recursive: true });

	try {
		writeFileSync(target, hook, { flag: "wx", mode: 0o755 });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;

		if (
			!existsSync(target) ||
			!lstatSync(target).isFile() ||
			readFileSync(target, "utf8") !== hook
		) {
			console.warn(
				"O checkout já tem um pre-push. Confira a skill de verificação para acionar a suíte.",
			);
		}
	}
}

install();
