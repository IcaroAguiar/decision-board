import assert from "node:assert/strict";
import test from "node:test";
import type { PortfolioPositionInput } from "@decision-board/types";
import fc from "fast-check";
import {
	calculateEstimatedDividends,
	calculatePortfolioSummary,
	calculatePositionValue,
} from "./index.js";

const paper = {
	assetId: "paper",
	ticker: "PAPER11",
	quantity: 1,
	currentPrice: 10,
	riskCategory: "paper",
	segment: "receivables",
} satisfies PortfolioPositionInput;

function percentOf(cents: number, totalCents: number): number {
	if (totalCents === 0) return 0;
	const total = BigInt(totalCents);
	const hundredths = (2n * BigInt(cents) * 10_000n + total) / (2n * total);
	return Number(hundredths) / 100;
}

test("portfolio value, cash, allocation and dividends agree with integer cents", () => {
	const cents = fc.integer({ min: 0, max: 30_000 });
	fc.assert(
		fc.property(
			fc.tuple(cents, cents, cents, cents, cents, cents),
			([first, second, brick, cash, firstDividend, secondDividend]) => {
				const totalCents = first + second + brick + cash;
				const monthly = firstDividend + secondDividend;
				const summary = calculatePortfolioSummary(
					[
						{ ...paper, currentPrice: first / 100, estimatedMonthlyDividend: firstDividend / 100 },
						{
							...paper,
							currentPrice: second / 100,
							estimatedMonthlyDividend: secondDividend / 100,
						},
						{
							...paper,
							assetId: "brick",
							ticker: "BRICK11",
							riskCategory: "brick",
							segment: undefined,
							currentPrice: brick / 100,
						},
					],
					[{ id: "reserve", name: "Reserva", balance: cash / 100, type: "CDB" }],
				);
				assert.equal(summary.totalValue, totalCents / 100);
				assert.equal(summary.positionsValue, (first + second + brick) / 100);
				assert.equal(summary.cashValue, cash / 100);
				assert.equal(summary.assetCount, 3);
				assert.equal(summary.cashAccountCount, 1);

				const paperBucket = {
					value: (first + second) / 100,
					percent: percentOf(first + second, totalCents),
				};
				const brickBucket = { value: brick / 100, percent: percentOf(brick, totalCents) };
				assert.deepEqual(summary.allocation.byRiskCategory.paper, paperBucket);
				assert.deepEqual(summary.allocation.byRiskCategory.brick, brickBucket);
				assert.deepEqual(summary.allocation.byRiskCategory.cash, {
					value: cash / 100,
					percent: percentOf(cash, totalCents),
				});
				assert.deepEqual(summary.allocation.bySegment.receivables, paperBucket);
				assert.deepEqual(summary.allocation.bySegment.unclassified, brickBucket);
				assert.equal(summary.allocation.bySegment.cash?.value, cash > 0 ? cash / 100 : undefined);
				assert.equal(summary.allocationByRiskCategory.paper, paperBucket.value);
				assert.deepEqual(
					summary.allocation.byAsset,
					paperBucket.percent > brickBucket.percent
						? [
								{ assetId: "paper", ticker: "PAPER11", ...paperBucket },
								{ assetId: "brick", ticker: "BRICK11", ...brickBucket },
							]
						: [
								{ assetId: "brick", ticker: "BRICK11", ...brickBucket },
								{ assetId: "paper", ticker: "PAPER11", ...paperBucket },
							],
				);
				assert.deepEqual(summary.estimatedDividends, {
					monthly: monthly / 100,
					annual: (monthly * 12) / 100,
					monthlyYieldPercent: percentOf(monthly, totalCents),
					annualYieldPercent: percentOf(monthly * 12, totalCents),
				});
			},
		),
		{ examples: [[[100, 100, 100, 0, 123, 234]], [[0, 0, 0, 0, 0, 0]]] },
	);
});

test("rounds a fractional position and its informed monthly dividend to cents", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 7 }),
			fc.integer({ min: 0, max: 99 }),
			fc.integer({ min: 0, max: 999 }),
			(quantity, priceMills, dividendMills) => {
				const productMills = quantity * priceMills;
				const positionCents = Math.floor((productMills + 5) / 10);
				const dividendCents = Math.floor((dividendMills + 5) / 10);
				const summary = calculatePortfolioSummary([
					{
						...paper,
						quantity,
						currentPrice: priceMills / 1_000,
						estimatedMonthlyDividend: dividendMills / 1_000,
					},
				]);
				assert.equal(summary.totalValue, positionCents / 100);
				assert.equal(summary.positionsValue, positionCents / 100);
				assert.equal(summary.estimatedDividends.monthly, dividendCents / 100);
				assert.equal(summary.estimatedDividends.annual, (dividendCents * 12) / 100);
			},
		),
		{ examples: [[3, 100, 105]] },
	);
});

test("rejects invalid amounts and cannot merge inconsistent tickers", () => {
	fc.assert(
		fc.property(
			fc.oneof(fc.integer({ min: -20_000, max: -1 }), fc.constantFrom(NaN, Infinity, -Infinity)),
			fc.integer({ min: 0, max: 10_000 }),
			(invalid, suffix) => {
				assert.throws(
					() => calculatePositionValue({ ...paper, quantity: invalid }),
					/position\.quantity/,
				);
				assert.throws(
					() => calculatePositionValue({ ...paper, currentPrice: invalid }),
					/position\.currentPrice/,
				);
				assert.throws(
					() =>
						calculatePortfolioSummary(
							[],
							[{ id: "reserve", name: "Reserva", balance: invalid, type: "CDB" }],
						),
					/cashAccount\.balance/,
				);
				assert.throws(() => calculateEstimatedDividends([paper], invalid), /totalValue/);
				assert.throws(
					() => calculateEstimatedDividends([{ ...paper, estimatedMonthlyDividend: invalid }]),
					/estimatedMonthlyDividend/,
				);
				assert.throws(
					() => calculatePortfolioSummary([paper, { ...paper, ticker: `OTHER${suffix}` }]),
					/position\.ticker/,
				);
			},
		),
	);
});
