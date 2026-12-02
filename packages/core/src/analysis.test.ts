import assert from "node:assert/strict";
import test from "node:test";
import { type AnalysisResult, createAnalysisResult, methodIds, type SourceRef } from "./index.js";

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

test("rejects empty method identity, invalid analysis dates and invalid source dates", () => {
	assert.throws(
		() =>
			createAnalysisResult({
				...complete,
				method: {
					// @ts-expect-error Method ids belong to the shared catalog.
					id: " ",
					version: "1",
				},
			}),
		/método/,
	);
	assert.throws(
		() =>
			createAnalysisResult({
				...complete,
				method: {
					// @ts-expect-error Method ids belong to the shared catalog.
					id: "r99.unknown",
					version: "1",
				},
			}),
		/catálogo/,
	);
	assert.throws(
		() => createAnalysisResult({ ...complete, method: { id: methodIds.rateRisk, version: "" } }),
		/método/,
	);
	assert.throws(() => createAnalysisResult({ ...complete, asOf: "2026-02-30" }), /Data inválida/);
	assert.throws(
		() => createAnalysisResult({ ...complete, sources: [{ ...source, asOf: "2026-02-30" }] }),
		/Data inválida/,
	);
});
