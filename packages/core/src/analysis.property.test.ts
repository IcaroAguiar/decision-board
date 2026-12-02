import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	type AnalysisResult,
	createAnalysisResult,
	methodIds,
	type SourceRef,
	statusFromCoverage,
	toAnalysisRef,
} from "./index.js";

const source: SourceRef = {
	id: "synthetic-source",
	label: "Fonte sintética",
	asOf: "2026-03-02",
	official: false,
};
const complete: AnalysisResult<{ value: number }, { total: number }> = {
	method: { id: methodIds.fixedIncomeSimulation, version: "1.0.0" },
	status: "complete",
	strategyVersion: null,
	asOf: "2026-03-03",
	inputs: { value: 2 },
	assumptions: { scenario: "sintético", factor: 2, simulated: true },
	sources: [source],
	natures: ["observed"],
	notVerified: [],
	findings: [],
	output: { total: 4 },
};

test("analysis envelopes retain reproducibility metadata and reference distinct sources and subjects", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: -1_000, max: 1_000 }),
			fc.array(fc.constantFrom("SYN1", "SYN2", "SYN3"), { maxLength: 20 }),
			fc.option(fc.integer({ min: 1, max: 10 }), { nil: null }),
			(value, subjects, version) => {
				const later = { ...source, asOf: "2026-03-03" };
				const other = { ...source, id: "synthetic-other" };
				const strategyVersion = version === null ? null : `strategy-${version}`;
				const result = createAnalysisResult({
					...complete,
					inputs: { value },
					output: value,
					strategyVersion,
					assumptions: { path: [0.1, 0.2] },
					sources: [source, { ...source }, other, later],
					natures: ["estimated", "informed", "estimated"],
				});
				assert.deepEqual(result.sources, [source, other, later]);
				assert.deepEqual(result.natures, ["informed", "estimated"]);
				assert.deepEqual(result.assumptions.path, [0.1, 0.2]);
				assert.equal(result.output, value);
				assert.deepEqual(toAnalysisRef("synthetic-analysis", result, subjects), {
					id: "synthetic-analysis",
					method: { id: "r1.fixed-income-simulation", version: "1.0.0" },
					asOf: "2026-03-03",
					status: "complete",
					strategyVersion,
					subjects: [...new Set(subjects)].sort(),
				});
				assert.throws(() => toAnalysisRef(" ", result), /identificador/);
				for (const conflicting of [
					{ ...source, label: "Outro" },
					{ ...source, official: true },
					{ ...source, url: "https://example.test/source" },
				])
					assert.throws(
						() => createAnalysisResult({ ...result, sources: [source, conflicting] }),
						/Fonte duplicada com dados divergentes/,
					);
			},
		),
		{ examples: [[0, ["SYN2", "SYN1", "SYN2"], null]] },
	);
});

test("partial and inconclusive analyses require concrete limitations, and blocked findings forbid completion", () => {
	fc.assert(
		fc.property(
			fc.constantFrom<"partial" | "empty">("partial", "empty"),
			fc.constantFrom<"warning" | "blocked">("warning", "blocked"),
			fc.integer({ min: 1, max: 10_000 }),
			(coverage, severity, n) => {
				const status = statusFromCoverage(coverage);
				assert.equal(status, coverage === "partial" ? "partial" : "inconclusive");
				assert.equal(statusFromCoverage("complete"), "complete");
				const entry: AnalysisResult<{ value: number }, { total: number }> =
					coverage === "partial"
						? { ...complete, status: "partial" }
						: { ...complete, status: "inconclusive", output: null };
				assert.throws(() => createAnalysisResult(entry), /explique/);
				assert.throws(() => {
					// @ts-expect-error The runtime boundary rejects non-null output on inconclusive input.
					createAnalysisResult({
						...complete,
						status: "inconclusive",
						output: n,
						notVerified: ["Sem fonte"],
					});
				}, /saída nula/);
				assert.throws(() => createAnalysisResult({ ...complete, output: null }), /saída nula/);
				assert.throws(() => {
					// @ts-expect-error The runtime boundary rejects null output on partial input.
					createAnalysisResult<{ value: number }, { total: number }>({
						...complete,
						status: "partial",
						notVerified: ["Sem fonte"],
						output: null,
					});
				}, /saída nula/);
				assert.throws(() => createAnalysisResult({ ...entry, notVerified: [" "] }), /explique/);
				assert.throws(
					() =>
						createAnalysisResult({
							...entry,
							findings: [{ code: "NOTE", severity: "info", message: "Nota sintética" }],
						}),
					/explique/,
				);
				assert.throws(
					() =>
						createAnalysisResult({
							...entry,
							findings: [{ code: "LIMITATION", severity, message: " " }],
						}),
					/explique/,
				);
				const limitation = `Fonte ${n} ausente`;
				assert.equal(createAnalysisResult({ ...entry, notVerified: [limitation] }).status, status);
				assert.equal(
					createAnalysisResult({
						...entry,
						findings: [{ code: "LIMITATION", severity, message: limitation }],
					}).status,
					status,
				);
				assert.throws(
					() =>
						createAnalysisResult({
							...complete,
							findings: [{ code: "LIMITATION", severity: "blocked", message: limitation }],
						}),
					/bloqueio/,
				);
				if (entry.status === "inconclusive") {
					assert.throws(
						() =>
							toAnalysisRef("synthetic-analysis", { ...entry, notVerified: [limitation] }, [
								"SYN1",
							]),
						/inconclusiva/,
					);
				}
			},
		),
	);
});
