import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { approxEqual } from "../units.js";
import { base, calendar, datum } from "./fixtures.js";
import { analyzeRateRisk } from "./index.js";
import { zeroCouponPrice } from "./rate-risk.js";

test("R2 prices a one-year zero-coupon bond against the closed form and bounds the +1pp duration error", () => {
	const maturity = calendar.addBusinessDays(base.from, 252);
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100_000 }),
			fc.integer({ min: 1, max: 25 }),
			(face, yieldPercent) => {
				const annualYield = yieldPercent / 100;
				const analysis = analyzeRateRisk(
					{
						asOf: base.asOf,
						strategyVersion: "v1",
						bond: datum({ id: "zero", face, annualYield, maturity }),
						goalDate: datum(maturity),
					},
					calendar,
				);
				assert.equal(analysis.status, "complete");
				assert.ok(analysis.output);
				const result = analysis.output;
				const original = face / (1 + annualYield);
				const shocked = face / (1.01 + annualYield);
				const exactChange = shocked / original - 1;
				const linearChange = -0.01 / (1 + annualYield);
				assert.ok(approxEqual(result.price, original));
				assert.ok(approxEqual(result.repricedPrice, shocked));
				assert.ok(approxEqual(result.repricingRelativeChange, exactChange));
				assert.ok(approxEqual(result.repricingPriceChange, shocked - original));
				assert.ok(approxEqual(result.modifiedDuration, 1 / (1 + annualYield)));
				assert.ok(approxEqual(result.durationRelativeChange, linearChange));
				assert.ok(
					approxEqual(result.approximationError, linearChange - exactChange, { absolute: 1e-12 }),
				);
				assert.ok(Math.abs(result.durationRelativeChange - exactChange) < 0.0001);
				assert.ok(
					analysis.notVerified.includes("Duração calculada apenas para títulos sem cupom."),
				);
				assert.equal(zeroCouponPrice(face, annualYield, 0), face);
			},
		),
		{ examples: [[1_000, 10]] },
	);
});
