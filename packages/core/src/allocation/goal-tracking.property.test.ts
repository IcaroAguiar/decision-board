import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { known, missing } from "../provenance.js";
import type { MonthlySeries } from "../series.js";
import { analyzeGoalTracking, type GoalTrackingInput } from "./goal-tracking.js";

const source = { id: "synthetic", label: "Cenário sintético", asOf: "2026-01-01", official: true };
const series = (values: number[]): MonthlySeries =>
	values.map((value, monthIndex) => ({
		month: `2026-0${monthIndex + 1}`,
		value: known(value, "informed", source),
	}));
function fixture(): GoalTrackingInput {
	return {
		targetValue: 3000,
		targetMonth: "2026-12",
		asOf: "2026-02",
		strategyVersion: "synthetic-v1",
		frozenProjection: {
			plannedContributions: series([0, 100]),
			projectedValues: series([1000, 1200]),
		},
		realizedContributions: series([0, 100]),
		realizedValues: series([1000, 1180]),
	};
}
test("R8 compares the same covered months and never bridges unavailable balances", () => {
	const month = (index: number) => `2026-0${index + 1}`;
	const entry = fc.constantFrom("known", "missing", "omitted");
	fc.assert(
		fc.property(
			fc.array(
				fc.record({ balance: entry, contribution: entry, gain: fc.integer({ min: 20, max: 90 }) }),
				{ minLength: 2, maxLength: 8 },
			),
			(rows) => {
				const input = fixture();
				input.asOf = month(rows.length - 1);
				input.frozenProjection = {
					plannedContributions: series(rows.map(() => 100)).slice(1),
					projectedValues: series(rows.map((_, index) => 1_000 + index * 200)),
				};
				let closing = 900;
				const values = rows.map(({ gain }) => {
					closing += 100 + gain;
					return closing;
				});
				const buildSeries = (field: "balance" | "contribution", amounts: number[]): MonthlySeries =>
					series(amounts).flatMap((point, index) => {
						const state = rows[index]?.[field];
						if (state === "omitted") return [];
						return [
							{
								...point,
								value: state === "missing" ? missing("Dado mensal indisponível") : point.value,
							},
						];
					});
				input.realizedValues = buildSeries("balance", values);
				input.realizedContributions = buildSeries(
					"contribution",
					rows.map(() => 100),
				).slice(rows[0]?.contribution === "omitted" ? 0 : 1);

				const comparable = rows.flatMap((row, index) =>
					index > 0 &&
					rows[index - 1]?.balance === "known" &&
					row.balance === "known" &&
					row.contribution === "known"
						? [index]
						: [],
				);
				const outcome = analyzeGoalTracking(input);
				assert.equal(
					outcome.status,
					comparable.length === 0
						? "inconclusive"
						: comparable.length === rows.length - 1
							? "complete"
							: "partial",
				);
				if (comparable.length === 0) {
					assert.equal(outcome.output, null);
					assert.deepEqual(outcome.findings, []);
					return;
				}
				assert.ok(outcome.output);
				assert.equal(outcome.output.comparableMonths, comparable.length);
				assert.equal(outcome.output.cumulativeProjectedGain, comparable.length * 100);
				assert.equal(
					outcome.output.cumulativeRealizedGain,
					comparable.reduce((sum, index) => sum + (rows[index]?.gain ?? 0), 0),
				);
				assert.deepEqual(
					outcome.output.months.map(({ realizedGain }) => realizedGain),
					rows.map(({ gain }, index) => (comparable.includes(index) ? gain : null)),
				);
				assert.ok(!outcome.findings.some(({ code }) => code === "contribution_shortfall"));
			},
		),
		{
			examples: [
				[
					[
						{ balance: "known", contribution: "known", gain: 80 },
						{ balance: "known", contribution: "known", gain: 80 },
					],
				],
				[
					[
						{ balance: "known", contribution: "known", gain: 80 },
						{ balance: "omitted", contribution: "known", gain: 25 },
						{ balance: "known", contribution: "known", gain: 80 },
					],
				],
				[
					[
						{ balance: "missing", contribution: "known", gain: 80 },
						{ balance: "known", contribution: "missing", gain: 25 },
						{ balance: "known", contribution: "known", gain: 80 },
					],
				],
			],
		},
	);
});

test("R8 checks accumulated returns against the strict relative threshold for positive and negative projections", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 30 }),
			fc.constantFrom(5, 10, 15, 20),
			fc.constantFrom(-1, 0, 1e-7, 1, 5),
			fc.boolean(),
			(scale, thresholdPercent, offset, negative) => {
				const projected = (negative ? -100 : 100) * scale;
				const threshold = thresholdPercent * scale;
				const expectedShortfall = threshold + offset * scale;
				const realized = projected - expectedShortfall;
				const input = fixture();
				input.asOf = "2026-03";
				input.alertThreshold = thresholdPercent / 100;
				const baseline = scale * 1_000;
				const contribution = scale * 200;
				// The same first-month shortfall is followed by a full recovery of one projection-month baseline.
				input.frozenProjection = {
					plannedContributions: series([0, contribution, contribution]),
					projectedValues: series([
						baseline,
						baseline + contribution + projected,
						baseline + 2 * contribution + projected,
					]),
				};
				input.realizedContributions = series([0, contribution, contribution]);
				input.realizedValues = series([
					baseline,
					baseline + contribution + realized,
					baseline + 2 * contribution + realized,
				]);
				const snapshot = structuredClone(input.frozenProjection);
				const outcome = analyzeGoalTracking(input);
				assert.deepEqual(input.frozenProjection, snapshot);
				assert.ok(outcome.output);
				assert.ok(Math.abs((outcome.output.returnShortfall ?? NaN) - expectedShortfall) < 1e-9);
				assert.equal(outcome.output.contributionShortfall, 0);
				assert.deepEqual(
					outcome.findings.map(({ code }) => code),
					offset > 0 ? ["cumulative_gain_shortfall"] : [],
				);
				assert.deepEqual(
					outcome.output.months[1]?.causes,
					expectedShortfall > 0 ? ["rendimento"] : [],
				);
			},
		),
		{
			examples: [
				[1, 15, 5, false],
				[1, 15, 0, false],
				[1, 15, 1e-7, false],
				[1, 10, 1, true],
			],
		},
	);
});

test("R8 separates contribution from return, preserving known zero, unknown and presentation scale", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100 }),
			fc.constantFrom(0, 50, 99.7, 100 - 1e-11),
			fc.constantFrom(-20, 0, 20, 40),
			(scale, declared, gainDeviation) => {
				const input = fixture();
				const planned = 100 * scale;
				const provided = declared * scale;
				const targetGain = 100 * scale;
				const netGain = targetGain - gainDeviation * scale;
				const base = 1_000 * scale;
				input.frozenProjection = {
					plannedContributions: series([0, planned]),
					projectedValues: series([base, base + planned + targetGain]),
				};
				input.realizedContributions = series([0, provided]);
				input.realizedValues = series([base, base + provided + netGain]);
				const result = analyzeGoalTracking(input);
				assert.ok(result.output);
				const expectedContribution = declared < 99.9 ? planned - provided : 0;
				assert.equal(result.output.contributionShortfall, expectedContribution);
				assert.ok(Math.abs((result.output.returnShortfall ?? NaN) - gainDeviation * scale) < 1e-9);
				assert.deepEqual(result.output.months[1]?.causes, [
					...(expectedContribution > 0 ? ["aporte"] : []),
					...(gainDeviation > 0 ? ["rendimento"] : []),
				]);
				assert.deepEqual(
					result.findings.map(({ code }) => code),
					[
						...(gainDeviation > 15 ? ["cumulative_gain_shortfall"] : []),
						...(expectedContribution > 0 ? ["contribution_shortfall"] : []),
					],
				);
				if (expectedContribution > 0) {
					const centAmount = Math.round((100 - declared) * 100) * scale;
					assert.equal(
						result.findings.at(-1)?.message,
						`Alerta: aporte abaixo do planejado; déficit conhecido de ${centAmount / 100}.`,
					);
				}
				if (gainDeviation > 15)
					assert.match(result.findings[0]?.message ?? "", /causas prováveis: rendimento\./);
				input.realizedContributions = [
					{ month: "2026-01", value: known(0, "informed", source) },
					{ month: "2026-02", value: missing("Caixa não declarado") },
				];
				const partial = analyzeGoalTracking(input);
				assert.equal(partial.status, "inconclusive");
				assert.equal(partial.output, null);
				assert.ok(partial.notVerified.includes("Caixa não declarado"));
				assert.ok(partial.notVerified.includes("Aporte do mês 2026-02 não informado."));
				assert.deepEqual(partial.findings, []);
			},
		),
		{
			examples: [
				[1, 0, 0],
				[1, 50, 20],
				[1, 99.7, -20],
				[1, 100 - 1e-11, 0],
			],
		},
	);
});

test("R8 reports idle cash only after a known positive contribution without portfolio growth", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100 }),
			fc.constantFrom(0, 20, 200),
			(scale, increase) => {
				const input = fixture();
				input.asOf = "2026-04";
				input.frozenProjection = {
					plannedContributions: series([0, 100 * scale, 100 * scale, 100 * scale]),
					projectedValues: series([1_000, 1_200, 1_400, 1_600].map((value) => value * scale)),
				};
				input.realizedContributions = series([0, 0, 100 * scale, 100 * scale]);
				input.realizedValues = series(
					[1_000, 1_100, 1_280, 1_280 + increase].map((value) => value * scale),
				);
				const outcome = analyzeGoalTracking(input);
				assert.ok(outcome.output);
				assert.equal(outcome.output.cumulativeRealizedGain, (80 + increase) * scale);
				assert.deepEqual(outcome.output.months[1]?.causes, ["aporte"]);
				assert.deepEqual(outcome.output.months[2]?.causes, ["rendimento"]);
				assert.deepEqual(
					outcome.output.months[3]?.causes,
					increase === 0 ? ["dinheiro parado"] : increase === 20 ? ["rendimento"] : [],
				);
				assert.equal(
					outcome.findings.filter(({ code }) => code === "cumulative_gain_shortfall").length,
					increase === 200 ? 0 : 1,
				);
				if (increase === 0)
					assert.match(
						outcome.findings[0]?.message ?? "",
						/causas prováveis: rendimento, dinheiro parado\./,
					);
			},
		),
	);
});

test("R8 rejects negative entries and invalid limits in projections and actuals", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (amount) => {
			const input = fixture();
			const negative = series([1000, -amount]);
			const invalidInputs = [
				{
					...input,
					frozenProjection: { ...input.frozenProjection, plannedContributions: negative },
				},
				{ ...input, frozenProjection: { ...input.frozenProjection, projectedValues: negative } },
				{ ...input, realizedContributions: negative },
				{ ...input, realizedValues: negative },
			];
			for (const invalid of invalidInputs)
				assert.throws(() => analyzeGoalTracking(invalid), /negativos/);
			assert.throws(() => analyzeGoalTracking({ ...input, alertThreshold: NaN }), /Limite/);
			assert.throws(() => analyzeGoalTracking({ ...input, alertThreshold: 1 + amount }), /Limite/);
			assert.throws(() => analyzeGoalTracking({ ...input, targetValue: -amount }), /alvo/);
			assert.throws(
				() => analyzeGoalTracking({ ...input, targetMonth: "2025-12" }),
				/antes do início/,
			);
			assert.throws(() => analyzeGoalTracking({ ...input, asOf: "2025-12" }), /fechamento inicial/);
			assert.throws(
				() =>
					analyzeGoalTracking({
						...input,
						frozenProjection: { ...input.frozenProjection, projectedValues: [] },
					}),
				/fechamento inicial/,
			);
		}),
	);
});
