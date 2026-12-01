import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { addMonths, createMonthlySeries, known, missing, runCorrelationTest } from "../index.js";
import {
	assertNoPrescriptiveWording,
	createLcg,
	makeExactCorrelatedReturns,
	officialSource,
	toSeries,
} from "./fixtures.js";

test("is inconclusive when a contribution amount is unavailable", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 1_000_000 }), (seed) => {
			const endMonth = "2026-10";
			const rand = createLcg(seed);
			const rShort = Array.from({ length: 12 }, () => 0.003 + (rand() - 0.5) * 0.05);
			const missingContributionResult = runCorrelationTest({
				asOf: "2026-10-31",
				endMonth,
				strategyVersion: null,
				holdings: [
					{
						key: "A1",
						value: known(10_000, "observed", officialSource),
						returns: toSeries(endMonth, rShort),
					},
				],
				candidates: [{ key: "C1", returns: toSeries(endMonth, rShort) }],
				contribution: missing("Caixa mensal não declarado"),
				assumptions: { windows: [12] },
			});
			assert.equal(missingContributionResult.status, "inconclusive");
			assert.equal(missingContributionResult.output, null);
			assertNoPrescriptiveWording(
				missingContributionResult.notVerified,
				missingContributionResult.findings,
			);
		}),
		{ examples: [[55]], numRuns: 12 },
	);
});

test("returns inconclusive when 58-month portfolio is tested against empty or non-overlapping candidate histories, and partial in mixed batch preserving valid candidate numbers", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 1_000_000 }), (seed) => {
			const endMonth = "2026-10";
			const rand = createLcg(seed);
			const rPortfolio = Array.from({ length: 58 }, () => 0.004 + (rand() - 0.5) * 0.08);
			const validReturns = makeExactCorrelatedReturns(rPortfolio, -0.55, 0.025, 9292);
			const oldNonOverlappingEnd = addMonths(endMonth, -58);
			const oldCandidateReturns = Array.from({ length: 58 }, () => 0.005 + (rand() - 0.5) * 0.07);

			const portfolioHoldings = [
				{
					key: "PORT11",
					value: known(100_000, "observed", officialSource),
					returns: toSeries(endMonth, rPortfolio),
				},
			];
			const contribution = known(25_000, "informed", officialSource);

			// 1. Candidato vazio com carteira de 58 meses -> inconclusivo (nenhuma métrica computável)
			const emptyCandidateResult = runCorrelationTest({
				asOf: "2026-10-31",
				endMonth,
				strategyVersion: "v1",
				holdings: portfolioHoldings,
				candidates: [{ key: "VAZIO11", returns: createMonthlySeries([]) }],
				contribution,
			});
			assert.equal(emptyCandidateResult.status, "inconclusive");
			assert.equal(emptyCandidateResult.output, null);
			assert.ok(
				emptyCandidateResult.findings.some(
					(finding) => finding.code === "NO_COMPUTABLE_METRICS" && finding.severity === "blocked",
				),
			);
			assertNoPrescriptiveWording(emptyCandidateResult.notVerified, emptyCandidateResult.findings);

			// 2. Históricos sem sobreposição com a carteira de 58 meses -> inconclusivo
			const nonOverlappingResult = runCorrelationTest({
				asOf: "2026-10-31",
				endMonth,
				strategyVersion: "v1",
				holdings: portfolioHoldings,
				candidates: [
					{ key: "ANTIGO11", returns: toSeries(oldNonOverlappingEnd, oldCandidateReturns) },
				],
				contribution,
			});
			assert.equal(nonOverlappingResult.status, "inconclusive");
			assert.equal(nonOverlappingResult.output, null);
			assert.ok(
				nonOverlappingResult.findings.some(
					(finding) => finding.code === "NO_COMPUTABLE_METRICS" && finding.severity === "blocked",
				),
			);
			assertNoPrescriptiveWording(nonOverlappingResult.notVerified, nonOverlappingResult.findings);

			// 3. Lote misto (um válido + um vazio) -> parcial, e o candidato válido preserva todos os números
			const soloValidResult = runCorrelationTest({
				asOf: "2026-10-31",
				endMonth,
				strategyVersion: "v1",
				holdings: portfolioHoldings,
				candidates: [{ key: "HEDGE11", returns: toSeries(endMonth, validReturns) }],
				contribution,
			});
			if (soloValidResult.status === "inconclusive") assert.fail("Esperado resultado completo.");
			const soloValidCandidate = soloValidResult.output.candidates[0];
			assert.ok(soloValidCandidate);

			const mixedResult = runCorrelationTest({
				asOf: "2026-10-31",
				endMonth,
				strategyVersion: "v1",
				holdings: portfolioHoldings,
				candidates: [
					{ key: "HEDGE11", returns: toSeries(endMonth, validReturns) },
					{ key: "VAZIO11", returns: createMonthlySeries([]) },
				],
				contribution,
			});
			assert.equal(mixedResult.status, "partial");
			const mixedValidCandidate = mixedResult.output.candidates[0];
			const mixedEmptyCandidate = mixedResult.output.candidates[1];
			assert.ok(mixedValidCandidate && mixedEmptyCandidate);

			assert.deepEqual(mixedValidCandidate, soloValidCandidate);
			assert.equal(mixedValidCandidate.classification, "reduz risco");
			assert.equal(mixedValidCandidate.longestCompleteWindow, 58);
			assert.ok(mixedValidCandidate.rollingCorrelation !== null);
			assert.equal(mixedValidCandidate.rollingCorrelation.observations, 35);

			assert.equal(mixedEmptyCandidate.classification, "inconclusivo");
			assert.equal(mixedEmptyCandidate.longestCompleteWindow, null);
			assert.equal(mixedEmptyCandidate.rollingCorrelation, null);
			assert.ok(
				mixedEmptyCandidate.windows.every((windowResult) => windowResult.correlation === null),
			);
			assert.ok(mixedEmptyCandidate.worstMonths.every((entry) => entry.candidateReturn === null));
			assertNoPrescriptiveWording(mixedResult.notVerified, mixedResult.findings);
		}),
		{ examples: [[9191]], numRuns: 12 },
	);
});

test("a missing holding return outside every window still makes R3 partial and is disclosed", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 1_000_000 }), (seed) => {
			const endMonth = "2026-10";
			const rand = createLcg(seed);
			const holding = Array.from({ length: 70 }, () => 0.004 + (rand() - 0.5) * 0.07);
			const candidate = Array.from({ length: 70 }, () => 0.003 + (rand() - 0.5) * 0.06);
			const gapMonth = addMonths(endMonth, -66);
			const withGap = createMonthlySeries(
				toSeries(endMonth, holding).map((point) =>
					point.month === gapMonth
						? { month: point.month, value: missing("retorno não publicado") }
						: point,
				),
			);
			const run = (returns: typeof withGap) =>
				runCorrelationTest({
					asOf: "2026-10-31",
					endMonth,
					strategyVersion: null,
					holdings: [{ key: "CART11", value: known(100_000, "observed", officialSource), returns }],
					candidates: [{ key: "NOVO11", returns: toSeries(endMonth, candidate) }],
					contribution: known(10_000, "informed", officialSource),
					assumptions: { windows: [30, 58], rollingWindow: 24, worstMonths: 5 },
				});

			const control = run(toSeries(endMonth, holding));
			assert.equal(control.status, "complete");
			const gapped = run(withGap);
			assert.equal(gapped.status, "partial");
			const finding = gapped.findings.find((f) => f.code === "MISSING_PORTFOLIO_RETURNS");
			assert.ok(finding?.message.includes(gapMonth));
			assert.ok(gapped.notVerified.some((note) => note.includes(gapMonth)));
			assertNoPrescriptiveWording(gapped.notVerified, gapped.findings);
		}),
		{ examples: [[4242]], numRuns: 12 },
	);
});
