import assert from "node:assert/strict";
import test from "node:test";
import { strategyAlertCodes } from "@decision-board/types";
import { evaluateStrategy, getStrategyById } from "./index.js";

test("returns only cadence for an empty balanced growth portfolio", () => {
	const result = evaluateStrategy(
		{
			positions: [],
			cashAccounts: [],
		},
		getStrategyById("balanced_growth"),
	);

	assert.equal(result.totalValue, 0);
	assert.deepEqual(
		result.alerts.map((alert) => alert.code),
		[strategyAlertCodes.reviewCadence],
	);
});

test("keeps global review alerts for an empty opportunistic portfolio", () => {
	const result = evaluateStrategy(
		{
			positions: [],
			cashAccounts: [],
		},
		getStrategyById("opportunistic"),
	);

	assert.equal(result.totalValue, 0);
	assert.deepEqual(
		result.alerts.map((alert) => alert.code),
		[
			strategyAlertCodes.reviewCadence,
			strategyAlertCodes.manualReviewRequired,
			strategyAlertCodes.riskChecklistRequired,
		],
	);
});
