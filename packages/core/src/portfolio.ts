import type {
	PortfolioCashAccountInput,
	PortfolioPositionInput,
	RiskCategory,
} from "@decision-board/types";
import {
	addMoney,
	type DecimalMoney,
	decimalParts,
	multiplyMoney,
	percentOfMoney,
	roundMoney,
	zeroMoney,
} from "./decimal-money.js";

export interface AllocationBucket {
	value: number;
	percent: number;
}

export interface AssetAllocation extends AllocationBucket {
	assetId: string;
	ticker: string;
}

export interface PortfolioAllocation {
	byAsset: AssetAllocation[];
	byRiskCategory: Record<RiskCategory, AllocationBucket>;
	bySegment: Record<string, AllocationBucket>;
}

export interface EstimatedDividends {
	monthly: number;
	annual: number;
	monthlyYieldPercent: number;
	annualYieldPercent: number;
}

export interface PortfolioSummary {
	totalValue: number;
	positionsValue: number;
	cashValue: number;
	assetCount: number;
	cashAccountCount: number;
	allocationByRiskCategory: Record<RiskCategory, number>;
	allocation: PortfolioAllocation;
	estimatedDividends: EstimatedDividends;
}

const riskCategories: RiskCategory[] = ["brick", "paper", "hybrid", "cash", "other"];
const cashSegment = "cash";
const unclassifiedSegment = "unclassified";

export function calculatePositionValue(position: PortfolioPositionInput): number {
	return roundMoney(positionValue(position));
}

function positionValue(position: PortfolioPositionInput): DecimalMoney {
	assertFiniteNonNegative(position.quantity, "position.quantity");
	assertFiniteNonNegative(position.currentPrice, "position.currentPrice");

	return multiplyMoney(decimalParts(position.quantity), decimalParts(position.currentPrice));
}

/** Computes weights from unrounded values and returns each monetary bucket in cents. */
export function calculateAllocation(
	positions: PortfolioPositionInput[],
	cashAccounts: PortfolioCashAccountInput[] = [],
): PortfolioAllocation {
	return aggregatePortfolio(positions, cashAccounts).allocation;
}

function aggregatePortfolio(
	positions: PortfolioPositionInput[],
	cashAccounts: PortfolioCashAccountInput[],
) {
	let positionsValue = zeroMoney;
	const riskValues = new Map<RiskCategory, DecimalMoney>();
	const segmentValues = new Map<string, DecimalMoney>();
	const assetValues = new Map<string, { assetId: string; ticker: string; value: DecimalMoney }>();

	for (const position of positions) {
		const value = positionValue(position);
		positionsValue = addMoney(positionsValue, value);
		addToBucket(riskValues, position.riskCategory, value);
		const segment = normalizedSegment(position.segment);
		addToBucket(segmentValues, segment, value);

		const existingAsset = assetValues.get(position.assetId);
		if (existingAsset) {
			if (existingAsset.ticker !== position.ticker) {
				throw new Error("position.ticker must be stable for the same assetId");
			}

			existingAsset.value = addMoney(existingAsset.value, value);
		} else {
			assetValues.set(position.assetId, {
				assetId: position.assetId,
				ticker: position.ticker,
				value,
			});
		}
	}

	const cashValue = calculateCashValue(cashAccounts);
	const totalValue = addMoney(positionsValue, cashValue);
	const byAsset = [...assetValues.values()]
		.map((asset) => ({
			...asset,
			...allocationBucket(asset.value, totalValue),
		}))
		.sort(compareAssetAllocation);

	if (cashValue.coefficient > 0n) {
		addToBucket(riskValues, "cash", cashValue);
		addToBucket(segmentValues, cashSegment, cashValue);
	}

	const byRiskCategory = Object.fromEntries(
		riskCategories.map((category) => [
			category,
			allocationBucket(riskValues.get(category) ?? zeroMoney, totalValue),
		]),
	) as Record<RiskCategory, AllocationBucket>;

	const bySegment = Object.fromEntries(
		[...segmentValues.entries()]
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([segment, value]) => [segment, allocationBucket(value, totalValue)]),
	);

	return {
		positionsValue,
		cashValue,
		totalValue,
		allocation: { byAsset, byRiskCategory, bySegment },
	};
}

export function calculateEstimatedDividends(
	positions: PortfolioPositionInput[],
	totalValue = roundMoney(
		positions.reduce((total, position) => addMoney(total, positionValue(position)), zeroMoney),
	),
): EstimatedDividends {
	assertFiniteNonNegative(totalValue, "totalValue");

	const monthly = roundMoney(
		positions.reduce((total, position) => {
			const estimatedMonthlyDividend = position.estimatedMonthlyDividend ?? 0;
			assertFiniteNonNegative(estimatedMonthlyDividend, "position.estimatedMonthlyDividend");

			return addMoney(total, decimalParts(estimatedMonthlyDividend));
		}, zeroMoney),
	);
	const annual = roundMoney(multiplyMoney(decimalParts(monthly), decimalParts(12)));
	const roundedTotal = decimalParts(roundMoney(decimalParts(totalValue)));

	return {
		monthly,
		annual,
		monthlyYieldPercent: percentOfMoney(decimalParts(monthly), roundedTotal),
		annualYieldPercent: percentOfMoney(decimalParts(annual), roundedTotal),
	};
}

/** Combines full-precision positions and cash before rounding the returned totals. */
export function calculatePortfolioSummary(
	positions: PortfolioPositionInput[],
	cashAccounts: PortfolioCashAccountInput[] = [],
): PortfolioSummary {
	const { positionsValue, cashValue, totalValue, allocation } = aggregatePortfolio(
		positions,
		cashAccounts,
	);
	const allocationByRiskCategory = Object.fromEntries(
		riskCategories.map((category) => [category, allocation.byRiskCategory[category].value]),
	) as Record<RiskCategory, number>;
	const estimatedDividends = calculateEstimatedDividends(positions, roundMoney(totalValue));

	return {
		totalValue: roundMoney(totalValue),
		positionsValue: roundMoney(positionsValue),
		cashValue: roundMoney(cashValue),
		assetCount: positions.length,
		cashAccountCount: cashAccounts.length,
		allocationByRiskCategory,
		allocation,
		estimatedDividends,
	};
}

function addToBucket<Key>(buckets: Map<Key, DecimalMoney>, key: Key, amount: DecimalMoney): void {
	buckets.set(key, addMoney(buckets.get(key) ?? zeroMoney, amount));
}

function allocationBucket(value: DecimalMoney, total: DecimalMoney): AllocationBucket {
	return {
		value: roundMoney(value),
		percent: percentOfMoney(value, total),
	};
}

function calculateCashValue(cashAccounts: PortfolioCashAccountInput[]): DecimalMoney {
	return cashAccounts.reduce((total, account) => {
		assertFiniteNonNegative(account.balance, "cashAccount.balance");

		return addMoney(total, decimalParts(account.balance));
	}, zeroMoney);
}

function normalizedSegment(segment: string | undefined): string {
	const normalized = segment?.trim();
	return normalized ? normalized : unclassifiedSegment;
}

function assertFiniteNonNegative(value: number, field: string): void {
	if (!Number.isFinite(value) || value < 0) {
		throw new Error(`${field} must be a finite non-negative number`);
	}
}

function compareAssetAllocation(left: AssetAllocation, right: AssetAllocation): number {
	const percentDifference = right.percent - left.percent;
	if (percentDifference !== 0) {
		return percentDifference;
	}

	return left.ticker.localeCompare(right.ticker);
}
