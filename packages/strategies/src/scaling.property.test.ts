import assert from "node:assert/strict";
import test from "node:test";
import { strategyAlertCodes } from "@decision-board/types";
import fc from "fast-check";
import { evaluateStrategy, getStrategyById, strategies } from "./index.js";

test("uses the same cadence and relative alerts when all synthetic amounts are scaled", () => {
	const portfolio = {
		positions: [
			{
				assetId: "asset-1",
				ticker: "HGLG11",
				quantity: 10,
				currentPrice: 100,
				riskCategory: "brick" as const,
				segment: "logistics",
			},
		],
		cashAccounts: [
			{
				id: "cash-1",
				name: "Reserva",
				balance: 250,
				type: "CDB",
				liquidity: "D+0",
			},
		],
	};
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100 }),
			fc.constantFrom(...strategies),
			(scale, strategy) => {
				const baseline = evaluateStrategy(portfolio, strategy);
				const calculated = evaluateStrategy(
					{
						positions: portfolio.positions.map((position) => ({
							...position,
							currentPrice: position.currentPrice * scale,
						})),
						cashAccounts: portfolio.cashAccounts.map((account) => ({
							...account,
							balance: account.balance * scale,
						})),
					},
					strategy,
				);
				assert.equal(calculated.strategyId, strategy.id);
				assert.equal(calculated.totalValue, 1250 * scale);
				assert.equal(calculated.alerts[0]?.code, strategyAlertCodes.reviewCadence);
				assert.deepEqual(
					calculated.alerts.map(({ code }) => code),
					baseline.alerts.map(({ code }) => code),
				);
			},
		),
	);
});

test("alerts low maintenance allocation mismatches across portfolio values", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const result = evaluateStrategy(
				{
					positions: [
						{
							assetId: "asset-1",
							ticker: "CYCR11",
							quantity: 50,
							currentPrice: 10 * scale,
							riskCategory: "paper",
							segment: "receivables",
						},
						{
							assetId: "asset-2",
							ticker: "HGLG11",
							quantity: 10,
							currentPrice: 20 * scale,
							riskCategory: "brick",
							segment: "logistics",
						},
					],
				},
				getStrategyById("low_maintenance"),
			);

			assert.deepEqual(
				result.alerts.map((alert) => alert.code),
				[
					strategyAlertCodes.reviewCadence,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxPaperHybridPercent,
					strategyAlertCodes.minBrickPercent,
					strategyAlertCodes.maxSectorPercent,
				],
			);
		}),
	);
});

test("alerts cash and checklist requirements for opportunistic strategy across portfolio values", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const result = evaluateStrategy(
				{
					positions: [
						{
							assetId: "asset-1",
							ticker: "OPP11",
							quantity: 10,
							currentPrice: 100 * scale,
							riskCategory: "hybrid",
						},
					],
				},
				getStrategyById("opportunistic"),
			);

			assert.deepEqual(
				result.alerts.map((alert) => alert.code),
				[
					strategyAlertCodes.reviewCadence,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.minCashPercent,
					strategyAlertCodes.manualReviewRequired,
					strategyAlertCodes.riskChecklistRequired,
				],
			);
		}),
	);
});

test("alerts high income and defensive risk exposure across portfolio values", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const highIncome = evaluateStrategy(
				{
					positions: [
						{
							assetId: "asset-1",
							ticker: "PAPER11",
							quantity: 70,
							currentPrice: 10 * scale,
							riskCategory: "paper",
						},
						{
							assetId: "asset-2",
							ticker: "BRICK11",
							quantity: 30,
							currentPrice: 10 * scale,
							riskCategory: "brick",
						},
					],
				},
				getStrategyById("high_income"),
			);
			assert.deepEqual(
				highIncome.alerts.map((alert) => alert.code),
				[
					strategyAlertCodes.reviewCadence,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxPaperHybridPercent,
					strategyAlertCodes.manualReviewRequired,
				],
			);

			const defensive = evaluateStrategy(
				{
					positions: [
						{
							assetId: "asset-1",
							ticker: "PAPER11",
							quantity: 30,
							currentPrice: 10 * scale,
							riskCategory: "paper",
						},
						{
							assetId: "asset-2",
							ticker: "BRICK11",
							quantity: 70,
							currentPrice: 10 * scale,
							riskCategory: "brick",
						},
					],
				},
				getStrategyById("defensive"),
			);
			assert.deepEqual(
				defensive.alerts.map((alert) => alert.code),
				[
					strategyAlertCodes.reviewCadence,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxSingleAssetPercent,
					strategyAlertCodes.maxPaperHybridPercent,
					strategyAlertCodes.minCashPercent,
				],
			);
		}),
	);
});
