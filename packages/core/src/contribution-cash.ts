/** Tracks whole-lot costs in decimal units derived from the input numbers' decimal spelling. */
export function createContributionBudget(
	contributionAmount: number,
	minOperationValue: number,
	candidatePrices: number[],
) {
	const exponent = [contributionAmount, minOperationValue, ...candidatePrices].reduce(
		(lowest, amount) => Math.min(lowest, decimalParts(amount).exponent),
		0,
	);
	function toUnits(amount: number): bigint {
		const parts = decimalParts(amount);
		return parts.coefficient * 10n ** BigInt(parts.exponent - exponent);
	}
	function toAmount(units: bigint): number {
		return Number(`${units}e${exponent}`);
	}
	const contribution = toUnits(contributionAmount);
	const minimum = toUnits(minOperationValue);
	let remainingUnits = contribution;
	let remainingCash = contributionAmount;

	return {
		hasCash: () => remainingUnits > 0n,
		lot(unitPrice: number, lotSize: number) {
			const price = toUnits(unitPrice);
			const lot = BigInt(lotSize);
			const lotCost = lot * price;
			// The first purchase must reach the minimum using whole lots.
			const minimumLots = (minimum + lotCost - 1n) / lotCost;
			return {
				quote(previousQuantity: number) {
					const lots = previousQuantity === 0 && minimumLots > 1n ? minimumLots : 1n;
					const cost = lotCost * lots;
					const quantity = Number(lot * lots);
					if (cost > remainingUnits || !Number.isSafeInteger(previousQuantity + quantity))
						return null;
					return { quantity, cost, value: toAmount(cost) };
				},
				totalValue: (quantity: number) => toAmount(price * BigInt(quantity)),
			};
		},
		spend(cost: bigint): void {
			const unitsAfterPurchase = remainingUnits - cost;
			const cashAfterPurchase = toAmount(unitsAfterPurchase);
			if (cashAfterPurchase === remainingCash)
				throw new Error("Lote abaixo da precisão numérica do orçamento.");
			remainingUnits = unitsAfterPurchase;
			remainingCash = cashAfterPurchase;
		},
		summary: () => ({
			investedAmount: toAmount(contribution - remainingUnits),
			remainingCash,
		}),
	};
}

function decimalParts(amount: number): { coefficient: bigint; exponent: number } {
	const [decimal = "", scientificExponent = "0"] = amount.toString().split("e");
	const [whole = "", fraction = ""] = decimal.split(".");
	return {
		coefficient: BigInt(whole + fraction),
		exponent: Number(scientificExponent) - fraction.length,
	};
}
