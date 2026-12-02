export interface DecimalMoney {
	readonly coefficient: bigint;
	readonly exponent: number;
}

export const zeroMoney: DecimalMoney = { coefficient: 0n, exponent: 0 };

export function decimalParts(amount: number): DecimalMoney {
	const [decimal = "", scientificExponent = "0"] = amount.toString().split("e");
	const [whole = "", fraction = ""] = decimal.split(".");
	return {
		coefficient: BigInt(whole + fraction),
		exponent: Number(scientificExponent) - fraction.length,
	};
}

export function addMoney(left: DecimalMoney, right: DecimalMoney): DecimalMoney {
	const exponent = Math.min(left.exponent, right.exponent);
	return {
		coefficient: atExponent(left, exponent) + atExponent(right, exponent),
		exponent,
	};
}

export function multiplyMoney(left: DecimalMoney, right: DecimalMoney): DecimalMoney {
	return {
		coefficient: left.coefficient * right.coefficient,
		exponent: left.exponent + right.exponent,
	};
}

function moneyAsNumber(amount: DecimalMoney): number {
	return Number(`${amount.coefficient}e${amount.exponent}`);
}

export function roundMoney(amount: DecimalMoney): number {
	if (amount.exponent >= -2) return moneyAsNumber(amount);
	const divisor = 10n ** BigInt(-2 - amount.exponent);
	const cents = (amount.coefficient + divisor / 2n) / divisor;
	return moneyAsNumber({ coefficient: cents, exponent: -2 });
}

export function percentOfMoney(amount: DecimalMoney, total: DecimalMoney): number {
	if (total.coefficient === 0n) return 0;
	const exponent = Math.min(amount.exponent, total.exponent);
	const numerator = atExponent(amount, exponent);
	const denominator = atExponent(total, exponent);
	return Number((20_000n * numerator + denominator) / (2n * denominator)) / 100;
}

function atExponent(amount: DecimalMoney, exponent: number): bigint {
	return amount.coefficient * 10n ** BigInt(amount.exponent - exponent);
}
