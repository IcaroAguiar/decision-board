import assert from "node:assert/strict";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { browserTestGlob, workspaceNodeTestGlobs } from "./test-files.mjs";

const kinds = ["unit", "property", "database", "http", "structure", "browser"];
const fields = ["files", "cases", "lines"];
const disabled = new Set(["only", "skip", "fixme", "todo", "skipIf", "runIf"]);
const exclusions = ["**/node_modules/**", "**/dist/**", "**/coverage/**"];

function kindOf(file, legacy, runnable) {
	if (file.startsWith("qa/flows/") && runnable.has(file)) return "browser";
	if (!runnable.has(file)) return legacy && file.endsWith(".test.tsx") ? "unit" : null;
	if (file.endsWith(".property.test.ts")) return "property";
	if (file.endsWith(".structure.test.ts")) return "structure";
	if (file.endsWith("-http.test.ts") || file.endsWith(".http.test.ts")) return "http";
	if (file.endsWith(".repository.test.ts") || file.endsWith("/jobs/jobs.test.ts"))
		return "database";
	return "unit";
}

function unwrap(node) {
	while (
		node &&
		(ts.isParenthesizedExpression(node) ||
			ts.isAsExpression(node) ||
			ts.isSatisfiesExpression(node))
	) {
		node = node.expression;
	}
	return node;
}

function countSource(filename, source, legacy) {
	const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
	assert.ok(!tree.parseDiagnostics.length, `${filename}: o AST não pôde ser lido`);

	const registrations = new Map();
	const constants = new Map();
	const contexts = new Set();
	const suites = new Set(["describe", "suite"]);

	function scan(node) {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			const moduleName = node.moduleSpecifier.text;
			const clause = node.importClause;
			if (moduleName === "node:test" && clause?.name) registrations.set(clause.name.text, "test");
			if (moduleName === "node:test" || moduleName === "@playwright/test") {
				const bindings = clause?.namedBindings;
				if (bindings && ts.isNamedImports(bindings)) {
					for (const { name, propertyName } of bindings.elements) {
						const original = propertyName?.text ?? name.text;
						assert.ok(legacy || !disabled.has(original), `${filename}: marcador ${original}`);
						if (["test", "it"].includes(original) || suites.has(original))
							registrations.set(name.text, original);
					}
				}
			}
		}
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.parent.flags & ts.NodeFlags.Const
		) {
			const name = node.name.text;
			constants.set(name, constants.has(name) ? undefined : node.initializer);
		}
		ts.forEachChild(node, scan);
	}
	scan(tree);

	function resolve(node) {
		const seen = new Set();
		node = unwrap(node);
		while (node && ts.isIdentifier(node) && !seen.has(node.text) && constants.get(node.text)) {
			seen.add(node.text);
			node = unwrap(constants.get(node.text));
		}
		return node;
	}

	function access(node) {
		node = unwrap(node);
		if (ts.isIdentifier(node)) return [node.text];
		if (ts.isPropertyAccessExpression(node)) return [...access(node.expression), node.name.text];
		if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression))
			return [...access(node.expression), node.argumentExpression.text];
		return [];
	}

	function checkOptions(node) {
		const callback = node.arguments
			.map(resolve)
			.find((arg) => arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)));
		for (const arg of node.arguments.slice(1)) {
			const value = resolve(arg);
			if (value === callback || (value && ts.isNumericLiteral(value))) continue;
			assert.ok(
				value && ts.isObjectLiteralExpression(value),
				`${filename}: opções não mensuráveis`,
			);
			for (const property of value.properties) {
				const key = property.name;
				assert.ok(
					key && (ts.isIdentifier(key) || ts.isStringLiteral(key)),
					`${filename}: opções não mensuráveis`,
				);
				assert.ok(!disabled.has(key.text), `${filename}: opção ${key.text}`);
			}
		}
		return callback;
	}

	function loopRows(node) {
		if (ts.isForOfStatement(node)) {
			const table = resolve(node.expression);
			if (table && ts.isArrayLiteralExpression(table))
				return table.elements.length * Math.max(1, loopRows(node.statement));
		}
		let rows = 0;
		ts.forEachChild(node, (child) => {
			rows += loopRows(child);
		});
		return rows;
	}

	let cases = 0;
	function visit(node, multiplier = 1) {
		if (ts.isForOfStatement(node)) {
			const table = resolve(node.expression);
			if (table && ts.isArrayLiteralExpression(table)) {
				visit(node.statement, multiplier * table.elements.length);
				return;
			}
		}
		if (!legacy && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
			const [receiver, ...methods] = access(node);
			const marker = methods.find((method) => disabled.has(method));
			const testOwner = registrations.has(receiver) || contexts.has(receiver);
			assert.ok(!marker || !testOwner, `${filename}: marcador ${marker}`);
		}
		if (ts.isCallExpression(node)) {
			const [receiver, ...methods] = access(node.expression);
			const register = registrations.get(receiver);
			const usedModifier = methods.find((method) => disabled.has(method));
			const isContext = contexts.has(receiver) || receiver === "t" || receiver === "context";
			assert.ok(
				legacy || !(usedModifier && (register || isContext)),
				`${filename}: marcador ${usedModifier}`,
			);

			if (register && (methods.length === 0 || (legacy && usedModifier))) {
				const callback = legacy ? node.arguments.find(ts.isArrowFunction) : checkOptions(node);
				if (callback && !filename.startsWith("qa/")) {
					const context = callback.parameters[0]?.name;
					if (context && ts.isIdentifier(context)) contexts.add(context.text);
					if (!legacy && context && ts.isObjectBindingPattern(context)) {
						for (const binding of context.elements) {
							const key = binding.propertyName ?? binding.name;
							if (ts.isIdentifier(key) || ts.isStringLiteral(key))
								assert.ok(!disabled.has(key.text), `${filename}: marcador ${key.text}`);
						}
					}
				}
				if (!suites.has(register))
					cases += multiplier * Math.max(1, callback ? loopRows(callback) : 0);
			}
		}
		ts.forEachChild(node, (child) => visit(child, multiplier));
	}
	visit(tree);
	return {
		cases,
		lines: source.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith("//"))
			.length,
	};
}

function measure(root, legacy) {
	const totals = Object.fromEntries(kinds.map((kind) => [kind, { files: 0, cases: 0, lines: 0 }]));
	const options = { cwd: root, exclude: exclusions };
	const runnable = new Set(
		globSync([...workspaceNodeTestGlobs, `qa/flows/${browserTestGlob}`], options),
	);
	const candidates = globSync(
		"{apps,packages,qa,scripts}/**/*.{test,spec}.{ts,tsx,js,mjs,cjs,jsx,mts,cts}",
		options,
	);

	for (const file of candidates.sort()) {
		const kind = kindOf(file, legacy, runnable);
		assert.ok(kind || legacy, `${file}: arquivo fora dos globs dos runners`);
		if (!kind) continue;
		if (!legacy && kind !== "browser") {
			const packageRoot = file.split("/").slice(0, 2).join("/");
			const manifest = JSON.parse(readFileSync(join(root, packageRoot, "package.json"), "utf8"));
			assert.ok(
				manifest.scripts?.test?.includes("run-package-tests.mjs"),
				`${file}: pacote fora do runner da suíte`,
			);
		}
		const source = readFileSync(join(root, file), "utf8");
		const result = countSource(file, source, legacy);
		assert.ok(legacy || result.cases > 0, `${file}: nenhum caso coletado`);
		assert.ok(
			kind !== "property" || /from ["']fast-check["']/.test(source),
			`${file}: propriedade sem fast-check`,
		);
		totals[kind].files += 1;
		totals[kind].cases += result.cases;
		totals[kind].lines += result.lines;
	}

	const cases = Object.values(totals).reduce((sum, item) => sum + item.cases, 0);
	assert.ok(cases > 0, "A suíte está vazia.");
	assert.ok(
		legacy || (totals.unit.cases <= 60 && totals.unit.cases * 10 <= cases),
		"Unitários acima do teto.",
	);
	return totals;
}

function compare(actual, limit, exact) {
	for (const kind of kinds) {
		for (const field of fields) {
			const ceiling = limit[kind]?.[field];
			assert.ok(
				Number.isInteger(ceiling) && ceiling >= 0,
				`Orçamento inválido em ${kind}.${field}`,
			);
			assert.ok(actual[kind][field] <= ceiling, `Orçamento cresceu em ${kind}.${field}`);
			assert.ok(!exact || actual[kind][field] === ceiling, `Baixe o orçamento em ${kind}.${field}`);
		}
	}
}

const [command, ref, flag] = process.argv.slice(2);
const readJson = (filename) => JSON.parse(readFileSync(filename, "utf8"));
const budgetFile = "quality/test-budget.json";
const pretty = (value) => `${JSON.stringify(value, null, "\t")}\n`;

if (command === "--json") {
	process.stdout.write(pretty(measure(ref ?? ".", flag === "--legacy")));
} else {
	const measured = measure(".", false);
	const budget = readJson(budgetFile);
	compare(measured, budget, command !== "--update");
	if (command === "--update") writeFileSync(budgetFile, pretty(measured));
	if (command === "--against") compare(budget, readJson(ref), false);
	console.log("Orçamento de testes conferido.");
}
