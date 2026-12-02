import { known } from "../provenance.js";
import type { AllocationVsTargetInput } from "./allocation-vs-target.js";

const source = { id: "synthetic", label: "Dados sintéticos", asOf: "2026-01-01", official: true };
export const datum = (n: number) => known(n, "informed", source);
export function fixture(): AllocationVsTargetInput {
	return {
		positions: [
			{
				assetId: "a",
				part: "variableIncome",
				assetClass: "shares",
				institution: "i",
				segment: "s",
				custody: "b3",
				value: datum(800),
			},
			{
				assetId: "b",
				part: "goal",
				assetClass: "bonds",
				institution: "j",
				segment: "t",
				custody: "b3",
				value: datum(200),
			},
		],
		contributionAmount: 600,
		allowedAssetIds: ["b"],
		candidates: [
			{
				assetId: "b",
				ticker: "SYNB",
				part: "goal",
				assetClass: "bonds",
				institution: "j",
				segment: "t",
				currentPrice: 100,
				lotSize: 1,
				metricSourceRefs: [
					{ metric: "price", label: "Preço sintético" },
					{ metric: "part", label: "Estratégia sintética" },
					{ metric: "lotSize", label: "Lote sintético" },
				],
			},
		],
		partTargets: {
			reserve: { target: 0, band: { min: 0, max: 0 } },
			goal: { target: 0.5, band: { min: 0.45, max: 0.55 } },
			variableIncome: { target: 0.5, band: { min: 0.45, max: 0.55 } },
		},
		classTargets: { shares: { target: 0.5, band: { min: 0.45, max: 0.55 } } },
		allowSales: false,
		minOperationValue: 100,
		strategyVersion: "synthetic-v1",
		asOf: "2026-02-15",
	};
}
