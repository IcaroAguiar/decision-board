import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { known, runCorrelationTest } from "../index.js";
import {
	assertNoPrescriptiveWording,
	createLcg,
	makeExactCorrelatedReturns,
	officialSource,
	toSeries,
} from "./fixtures.js";

test("R3 reports incomplete windows without inventing correlation and counts available rolling periods", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 58 }),
			fc.integer({ min: 1, max: 10_000 }),
			(length, seed) => {
				const endMonth = "2026-10";
				const rand = createLcg(seed);
				const holdings = Array.from({ length: 58 }, () => 0.004 + (rand() - 0.5) * 0.07);
				const candidateBasis = holdings.slice(58 - length);
				const candidateReturns =
					length < 3
						? candidateBasis
						: makeExactCorrelatedReturns(candidateBasis, -0.5, 0.03, seed + 1);
				const result = runCorrelationTest({
					asOf: "2026-10-31",
					endMonth,
					strategyVersion: null,
					holdings: [
						{
							key: "CART11",
							value: known(100_000, "observed", officialSource),
							returns: toSeries(endMonth, holdings),
						},
					],
					candidates: [{ key: "NOVO11", returns: toSeries(endMonth, candidateReturns) }],
					contribution: known(10_000, "informed", officialSource),
				});
				const hasWorstMonth = holdings
					.map((value, index) => ({ value, index }))
					.sort((left, right) => left.value - right.value)
					.slice(0, 5)
					.some(({ index }) => index >= 58 - length);
				const computable = length >= 24 || hasWorstMonth;
				assert.equal(
					result.status,
					length === 58 ? "complete" : computable ? "partial" : "inconclusive",
				);
				assertNoPrescriptiveWording(result.notVerified, result.findings);
				if (!computable) {
					assert.equal(result.output, null);
					return;
				}
				const candidate = result.output?.candidates[0];
				assert.ok(candidate);
				assert.equal(candidate.longestCompleteWindow, length >= 58 ? 58 : length >= 30 ? 30 : null);
				if (length < 30) assert.equal(candidate.classification, "inconclusivo");
				for (const window of candidate.windows) {
					assert.equal(window.status, length >= window.window ? "complete" : "partial");
					assert.equal(window.overlap, Math.min(length, window.window));
					if (length < window.window) {
						assert.equal(window.status, "partial");
						assert.equal(window.correlation, null);
						assert.equal(
							window.reason,
							`Histórico menor que a janela de ${window.window} meses para NOVO11`,
						);
					} else {
						assert.equal(typeof window.correlation, "number");
					}
				}
				if (length < 24) assert.equal(candidate.rollingCorrelation, null);
				else {
					assert.equal(candidate.rollingCorrelation?.windowMonths, 24);
					assert.equal(candidate.rollingCorrelation?.observations, length - 23);
					if (length === 24) {
						assert.ok(Math.abs((candidate.rollingCorrelation?.min ?? NaN) + 0.5) < 1e-12);
						assert.ok(Math.abs((candidate.rollingCorrelation?.max ?? NaN) + 0.5) < 1e-12);
					}
				}
				assert.equal(candidate.worstMonths.length, 5);
			},
		),
		{
			examples: [
				[0, 55],
				[12, 55],
				[23, 612],
				[24, 612],
				[29, 777],
				[30, 777],
				[36, 777],
				[57, 777],
				[58, 777],
			],
		},
	);
});
