import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import type { ContributionCandidateMetric } from "./index.js";
import {
	type PartContributionCandidate,
	type PartContributionInput,
	type SimulationAuditFinding,
	simulateContributionAllocation,
} from "./index.js";

const metrics: ContributionCandidateMetric[] = [
	"price",
	"part",
	"lotSize",
	"dailyLiquidity",
	"concentration",
];
function candidate(overrides: Partial<PartContributionCandidate> = {}): PartContributionCandidate {
	return {
		assetId: "synthetic-goal",
		ticker: "SYN1",
		currentPrice: 100,
		part: "goal",
		assetClass: "synthetic",
		institution: "synthetic",
		metricSourceRefs: metrics.map(
			(metric) =>
				({
					metric,
					label: "Fonte sintética",
				}) satisfies PartContributionCandidate["metricSourceRefs"][number],
		),
		...overrides,
	};
}
function fixture(overrides: Partial<PartContributionInput> = {}): PartContributionInput {
	return {
		positions: [],
		contributionAmount: 1000,
		allowedAssetIds: ["synthetic-goal", "synthetic-equities"],
		candidates: [candidate()],
		minOperationValue: 0,
		partTargets: {
			reserve: { target: 0, band: { min: 0, max: 0 } },
			goal: { target: 1, band: { min: 0, max: 1 } },
			variableIncome: { target: 0, band: { min: 0, max: 1 } },
		},
		...overrides,
	};
}
const codes = (result: ReturnType<typeof simulateContributionAllocation>) =>
	result.auditFindings.map((finding) => finding.code);

test("affordable lots conserve the budget at mill precision, including exact exhaustion", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 5 }),
			fc.integer({ min: 1, max: 200_000 }),
			fc.integer({ min: 0, max: 20 }),
			fc.integer({ min: 0, max: 1_000_000 }),
			(lotSize, priceMills, lots, extraMills) => {
				const lotCost = lotSize * priceMills;
				const remainder = extraMills % lotCost;
				const budgetMills = lots * lotCost + remainder;
				const result = simulateContributionAllocation(
					fixture({
						contributionAmount: budgetMills / 1_000,
						candidates: [candidate({ currentPrice: priceMills / 1_000, lotSize })],
					}),
				);
				assert.equal(result.planItems.length, lots > 0 ? 1 : 0);
				assert.equal(result.planItems[0]?.quantity ?? 0, lots * lotSize);
				assert.ok(
					Math.abs((result.planItems[0]?.estimatedValue ?? 0) - (lots * lotCost) / 1_000) < 1e-8,
				);
				assert.ok(Math.abs(result.investedAmount - (lots * lotCost) / 1_000) < 1e-8);
				assert.ok(Math.abs(result.remainingCash - remainder / 1_000) < 1e-8);
				assert.equal(codes(result).includes("cash_unallocated"), remainder > 0);
				if (remainder === 0) assert.equal(result.remainingCash, 0);
				const reserves = {
					assetId: "buffer",
					part: "reserve",
					value: lotCost,
					assetClass: "cash",
					institution: "synthetic",
				} satisfies PartContributionInput["positions"][number];
				const unaffordable = simulateContributionAllocation(
					fixture({
						contributionAmount: (lotCost - 1) / 1_000,
						positions: [reserves],
						candidates: [candidate({ currentPrice: priceMills / 1_000, lotSize })],
					}),
				);
				assert.deepEqual(unaffordable.planItems, []);
				assert.equal(unaffordable.investedAmount, 0);
			},
		),
		{
			examples: [
				[3, 140_000, 2, 160_000],
				[1, 333, 3, 1],
				[1, 100, 3, 0],
				[2, 195, 0, 0],
			],
		},
	);

	const exact = simulateContributionAllocation(
		fixture({ contributionAmount: 0.3, candidates: [candidate({ currentPrice: 0.1 })] }),
	);
	assert.equal(exact.planItems[0]?.estimatedValue, 0.3);
	assert.equal(exact.postAllocation.byPart.goal, 1);

	const unaffordable = simulateContributionAllocation(
		fixture({
			contributionAmount: 1,
			candidates: [candidate({ currentPrice: 1.0000000000000002 })],
		}),
	);
	assert.deepEqual(unaffordable.planItems, []);
	assert.equal(unaffordable.remainingCash, 1);

	const tinyRemainder = simulateContributionAllocation(
		fixture({ contributionAmount: 1, candidates: [candidate({ currentPrice: 0.9999999999995 })] }),
	);
	assert.equal(tinyRemainder.investedAmount, 0.9999999999995);
	assert.equal(tinyRemainder.remainingCash, 0.0000000000005);
	assert.equal(tinyRemainder.postAllocation.cash, 0.0000000000005);
	assert.ok(codes(tinyRemainder).includes("cash_unallocated"));

	for (const [minimum, price] of [
		[0.9, 0.3],
		[9e-16, 3e-16],
	] as const) {
		const result = simulateContributionAllocation(
			fixture({
				contributionAmount: minimum,
				minOperationValue: minimum,
				candidates: [candidate({ currentPrice: price, lotSize: 3 })],
			}),
		);
		assert.equal(result.planItems[0]?.quantity, 3);
		assert.equal(result.planItems[0]?.estimatedValue, minimum);
		assert.equal(result.remainingCash, 0);
	}
});

test("concentration limits cap lots by asset, class, custodian and issuer", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 20 }),
			fc.integer({ min: 1, max: 9 }),
			fc.constantFrom("perAsset", "perClass", "perInstitution", "perIssuer"),
			(scale, allowedLots, dimension) => {
				const price = scale / 10;
				const result = simulateContributionAllocation(
					fixture({
						contributionAmount: scale,
						candidates: [candidate({ currentPrice: price, issuer: "issuer" })],
						concentrationLimits: { [dimension]: allowedLots / 10 - 1e-14 },
					}),
				);
				assert.equal(result.planItems[0]?.quantity, allowedLots);
				assert.ok(Math.abs(result.remainingCash - (scale * (10 - allowedLots)) / 10) < 1e-12);
				assert.ok(
					result.auditFindings.some(
						(finding) => finding.code === "allocation_limit_reached" && finding.severity === "info",
					),
				);
				assert.ok(
					Math.abs((result.postAllocation.byIssuer.issuer ?? 0) - allowedLots / 10) < 1e-12,
				);
			},
		),
		{
			examples: [
				[1, 3, "perIssuer"],
				[10, 2, "perAsset"],
				[10, 2, "perClass"],
				[10, 2, "perInstitution"],
			],
		},
	);
});

test("a candidate needs eligibility, both constrained metrics, and every metric source", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 20 }),
			fc.constantFrom(...metrics),
			(scale, missingSource) => {
				const allowed = candidate({
					currentPrice: 2 * scale,
					lotSize: 1,
					dailyLiquidity: 5 * scale,
					concentration: 0.25,
				});
				const input = fixture({
					contributionAmount: 20 * scale,
					minDailyLiquidity: 3 * scale,
					maxConcentration: 0.5,
					candidates: [allowed],
				});
				const withoutSource = allowed.metricSourceRefs.filter(
					({ metric }) => metric !== missingSource,
				);
				const invalid = simulateContributionAllocation({
					...input,
					candidates: [{ ...allowed, metricSourceRefs: withoutSource }],
				});
				assert.deepEqual(invalid.planItems, []);
				assert.ok(
					invalid.auditFindings.some(
						(finding) =>
							finding.code === "missing_metric_source" && finding.metric === missingSource,
					),
				);
				assert.equal(simulateContributionAllocation(input).planItems[0]?.quantity, 10);

				const outside = simulateContributionAllocation({ ...input, allowedAssetIds: [] });
				assert.deepEqual(outside.planItems, []);
				assert.ok(codes(outside).includes("candidate_outside_universe"));

				for (const [overrides, code] of [
					[{ maxPrice: scale }, "price_above_limit"],
					[{ dailyLiquidity: 2 * scale }, "liquidity_below_minimum"],
					[{ concentration: 0.75 }, "concentration_above_limit"],
				] satisfies [Partial<PartContributionCandidate>, SimulationAuditFinding["code"]][]) {
					const blocked = simulateContributionAllocation({
						...input,
						candidates: [{ ...allowed, ...overrides }],
					});
					assert.deepEqual(blocked.planItems, []);
					assert.ok(codes(blocked).includes(code));
				}

				const missingMetrics = simulateContributionAllocation({
					...input,
					candidates: [{ ...allowed, dailyLiquidity: undefined, concentration: undefined }],
				});
				assert.deepEqual(missingMetrics.planItems, []);
				assert.deepEqual(
					missingMetrics.auditFindings
						.filter(({ code }) => code === "missing_metric")
						.map(({ metric }) => metric),
					["dailyLiquidity", "concentration"],
				);
			},
		),
		{ examples: metrics.map((metric) => [1, metric]) },
	);
});

test("allocation weights and selection respect targets as monetary values change scale", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const equity = candidate({
				assetId: "synthetic-equities",
				ticker: "SYN2",
				part: "variableIncome",
				currentPrice: scale,
			});
			const goal = candidate({ currentPrice: scale });
			const reserve = {
				assetId: "synthetic-reserve",
				part: "reserve",
				value: 2 * scale,
				assetClass: "cash",
				institution: "synthetic",
			} satisfies PartContributionInput["positions"][number];
			const cashOutcome = simulateContributionAllocation(
				fixture({
					contributionAmount: scale,
					positions: [reserve],
					candidates: [{ ...goal, currentPrice: 0.8 * scale }],
				}),
			);
			assert.ok(Math.abs(cashOutcome.remainingCash - 0.2 * scale) < 1e-12);
			assert.equal(cashOutcome.postAllocation.totalValue, 3 * scale);
			assert.equal(cashOutcome.postAllocation.byPart.reserve, 2 / 3);
			assert.ok(Math.abs((cashOutcome.postAllocation.byPart.goal ?? NaN) - 4 / 15) < 1e-12);
			assert.ok(Math.abs(cashOutcome.postAllocation.cash - 1 / 15) < 1e-12);
			assert.equal(cashOutcome.postAllocation.bySegment.cash, cashOutcome.postAllocation.cash);

			const holdings = [
				{
					assetId: "held",
					part: "goal",
					value: 9 * scale,
					assetClass: "full",
					institution: "synthetic",
				},
				{
					assetId: "other",
					part: "variableIncome",
					value: scale,
					assetClass: "other",
					institution: "synthetic",
				},
			] satisfies [
				PartContributionInput["positions"][number],
				PartContributionInput["positions"][number],
			];
			const input = fixture({
				contributionAmount: scale,
				positions: holdings,
				candidates: [goal, equity],
			});
			input.partTargets.goal.target = 0.5;
			input.partTargets.variableIncome.target = 0.5;
			assert.deepEqual(
				simulateContributionAllocation(input).planItems.map(({ ticker, quantity }) => [
					ticker,
					quantity,
				]),
				[["SYN2", 1]],
			);

			const withinPart = simulateContributionAllocation(
				fixture({
					contributionAmount: scale,
					positions: [{ ...holdings[0], value: scale }],
					candidates: [
						{ ...goal, assetClass: "full", priority: 0 },
						{ ...equity, part: "goal", assetClass: "empty" },
					],
					classTargets: {
						full: { target: 0.5, band: { min: 0, max: 1 } },
						empty: { target: 0.5, band: { min: 0, max: 1 } },
					},
				}),
			);
			assert.equal(withinPart.planItems[0]?.ticker, "SYN2");

			const crossesBand = fixture({
				contributionAmount: 10 * scale,
				candidates: [{ ...goal, currentPrice: 6 * scale }],
			});
			crossesBand.partTargets.goal = { target: 0.5, band: { min: 0.45, max: 0.55 } };
			crossesBand.partTargets.variableIncome.target = 0.5;
			assert.deepEqual(simulateContributionAllocation(crossesBand).planItems, []);

			const worsensClass = fixture({
				contributionAmount: scale,
				positions: [{ ...holdings[0], value: scale }, holdings[1]],
				candidates: [{ ...goal, assetClass: "full" }],
				classTargets: { full: { target: 0.45, band: { min: 0, max: 1 } } },
			});
			worsensClass.partTargets.goal.target = 0.8;
			worsensClass.partTargets.variableIncome.target = 0.2;
			assert.deepEqual(simulateContributionAllocation(worsensClass).planItems, []);
		}),
	);
});

test("invalid monetary, lot and fraction values cannot enter the simulation", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 1_000 }),
			fc.constantFrom(NaN, Infinity, -Infinity),
			(amount, nonFinite) => {
				assert.throws(
					() => simulateContributionAllocation(fixture({ contributionAmount: -amount })),
					/contributionAmount/,
				);
				assert.throws(
					() => simulateContributionAllocation(fixture({ contributionAmount: nonFinite })),
					/contributionAmount/,
				);
				assert.throws(
					() => simulateContributionAllocation(fixture({ minOperationValue: -amount })),
					/minOperationValue/,
				);
				for (const overrides of [
					{ currentPrice: 0 },
					{ currentPrice: nonFinite },
					{ lotSize: amount + 0.5 },
					{ lotSize: 0 },
					{ priority: -amount },
					{ maxPrice: nonFinite },
					{ dailyLiquidity: -amount },
					{ concentration: 1 + amount },
					{ estimatedMonthlyDividendPerUnit: -amount },
				]) {
					assert.throws(() =>
						simulateContributionAllocation(fixture({ candidates: [candidate(overrides)] })),
					);
				}
				const input = fixture();
				input.partTargets.goal.target = 1 + amount;
				assert.throws(() => simulateContributionAllocation(input), /fração/);
			},
		),
	);
});
