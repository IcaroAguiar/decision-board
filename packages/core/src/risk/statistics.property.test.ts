import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	annualizeMonthlyVolatility,
	covariance,
	mean,
	pearson,
	sampleStdev,
	sampleVariance,
	tryPearson,
} from "../index.js";

test("R3 recovers the exact Pearson correlation of two orthogonal synthetic components", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: -100, max: 100 }),
			fc.integer({ min: 1, max: 40 }),
			fc.integer({ min: 1, max: 25 }),
			(rhoPercent, repeat, scale) => {
				const rho = rhoPercent / 100;
				// These two centered vectors have zero dot product and equal squared norm.
				const aligned = Array.from({ length: repeat }, () => [-3, -1, 1, 3])
					.flat()
					.concat(0, 0);
				const orthogonal = Array.from({ length: repeat }, () => [1, -3, 3, -1])
					.flat()
					.concat(0, 0);
				const xs = aligned.map((value) => 0.01 + (scale * value) / 1_000);
				const ys = aligned.map(
					(value, index) =>
						0.005 + 0.03 * (rho * value + Math.sqrt(1 - rho ** 2) * (orthogonal[index] ?? 0)),
				);
				assert.ok(Math.abs(pearson(xs, ys) - rho) < 1e-12);
				assert.ok(Math.abs((tryPearson(ys, xs) ?? NaN) - rho) < 1e-12);
			},
		),
		{
			examples: [
				[-65, 14, 20],
				[0, 14, 20],
				[42, 14, 20],
				[85, 14, 20],
				[100, 14, 20],
				[-100, 14, 20],
			],
		},
	);
});

test("sample moments and annualized volatility follow the known scaling of the same returns", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const xs = [0.05, 0.01, -0.03, 0.01, 0.01].map((value) => value * scale);
			const ys = [0.02, 0.06, -0.02, -0.02, 0.06].map((value) => value * scale);
			assert.ok(Math.abs(mean(xs) - 0.01 * scale) < 1e-12);
			assert.ok(Math.abs(sampleVariance(xs) - 0.0008 * scale ** 2) < 1e-12);
			assert.ok(Math.abs(sampleStdev(xs) - Math.sqrt(0.0008) * scale) < 1e-12);
			assert.ok(Math.abs(covariance(xs, ys) - 0.0004 * scale ** 2) < 1e-12);
			assert.ok(
				Math.abs(
					annualizeMonthlyVolatility(Math.sqrt(0.0002) * scale) - Math.sqrt(0.0024) * scale,
				) < 1e-12,
			);
		}),
	);
});

test("correlation distinguishes zero variance from malformed observations", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 10_000 }), (n) => {
			const varied = [n - 1, n, n + 1];
			const constant = [n, n, n];
			assert.equal(tryPearson(constant, varied), null);
			assert.equal(tryPearson(varied, constant), null);
			assert.throws(() => pearson(constant, varied), /Variância nula/);
			assert.throws(() => pearson(varied, constant), /Variância nula/);
			for (const compute of [pearson, tryPearson]) {
				assert.throws(() => compute(varied.slice(1), varied.slice(1)), /pelo menos 3/);
				assert.throws(() => compute(varied, varied.slice(1)), /mesmo tamanho/);
				assert.throws(() => compute(varied, [NaN, ...varied.slice(1)]), /finitos/);
			}
			assert.throws(() => mean([]), /vazia/);
			assert.throws(() => sampleVariance([n]), /pelo menos 2/);
			assert.throws(() => annualizeMonthlyVolatility(-n), /não negativo/);
		}),
	);
});
