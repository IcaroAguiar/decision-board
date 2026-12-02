export const nodeTestGlob = "src/**/*.test.ts";
export const browserTestGlob = "**/*.spec.ts";

export const workspaceNodeTestGlobs = ["apps/api", "packages/*"].map(
	(directory) => `${directory}/${nodeTestGlob}`,
);
export function compiledTestFile(source) {
	return source.replace(/(^|\/)src\//, "$1dist/").replace(/\.ts$/, ".js");
}
