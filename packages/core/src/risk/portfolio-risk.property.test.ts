import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	covarianceMatrix,
	portfolioVolatility,
	riskContributions,
	tryRiskContributions,
} from "../index.js";

test("R3 independently computed covariance and volatility hold over return scales", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 20 }), (scale) => {
			const returns = [
				[0.05, 0.01, -0.03, 0.01, 0.01],
				[0.02, 0.06, -0.02, -0.02, 0.06],
				[-0.02, 0.02, 0.06, 0.02, 0.02],
			].map((asset) => asset.map((value) => value * scale));
			const matrix = covarianceMatrix(returns);
			const expectedMatrix = [
				[0.0008, 0.0004, -0.0008],
				[0.0004, 0.0016, -0.0004],
				[-0.0008, -0.0004, 0.0008],
			];
			for (const [row, expectedRow] of expectedMatrix.entries()) {
				for (const [col, expectedCovariance] of expectedRow.entries()) {
					assert.ok(
						Math.abs((matrix[row]?.[col] ?? NaN) - expectedCovariance * scale ** 2) < 1e-12,
					);
				}
			}
			const weights = [0.5, 0.25, 0.25];
			assert.ok(Math.abs(portfolioVolatility(weights, matrix) - Math.sqrt(0.0002) * scale) < 1e-12);
			const actual = riskContributions(weights, matrix);
			for (const [index, expected] of [0.75, 0.625, -0.375].entries())
				assert.ok(Math.abs((actual[index] ?? NaN) - expected) < 1e-12);
			assert.ok(Math.abs(actual.reduce((sum, value) => sum + value, 0) - 1) < 1e-12);
			const pair = riskContributions([0.5, 0.5], covarianceMatrix(returns.slice(0, 2)));
			assert.ok(Math.abs((pair[0] ?? NaN) - 0.375) < 1e-12);
			assert.ok(Math.abs((pair[1] ?? NaN) - 0.625) < 1e-12);
		}),
		{ examples: [[1]] },
	);
});

test("opposite return series cancel equal-weight risk", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 200 }), (scale) => {
			const values = [0.05, -0.03, 0.02, 0.01, -0.05].map((value) => value * scale);
			const matrix = covarianceMatrix([values, values.map((value) => -value)]);
			assert.equal(portfolioVolatility([0.5, 0.5], matrix), 0);
			assert.equal(tryRiskContributions([0.5, 0.5], matrix), null);
			assert.equal(tryRiskContributions([1], [[0]]), null);
		}),
	);
});

test("covariance and volatility reject incompatible observations and invalid matrices", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 3, max: 20 }),
			fc.integer({ min: 1, max: 50 }),
			(length, scale) => {
				const returns = Array.from({ length }, (_, index) => (index - scale) / 100);
				assert.deepEqual(covarianceMatrix([]), []);
				assert.throws(() => covarianceMatrix([returns, returns.slice(1)]), /mesmo tamanho/);
				assert.throws(() => portfolioVolatility([], []), /ao menos um ativo/);
				const matrix = covarianceMatrix([returns, returns]);
				assert.throws(() => portfolioVolatility([1], matrix), /mesma dimensão/);
				assert.throws(() => portfolioVolatility([0.5, 0.5], [[scale], [scale]]), /quadrada/);
				assert.throws(() => portfolioVolatility([1], [[-scale]]), /negativa/);
				assert.throws(() => riskContributions([1], [[0]]), /Variância nula/);
			},
		),
	);
});
