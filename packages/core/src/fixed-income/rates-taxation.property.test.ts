import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { approxEqual } from "../units.js";
import { base, calendar, noCustody, scenario } from "./fixtures.js";
import {
	breakEvenCdi,
	createRatePath,
	defaultRegressiveIofTable,
	incomeTaxRate,
	iofRate,
	redemptionValue,
	turningPoint,
} from "./index.js";

import { grow, type RateScenario } from "./rates.js";

const dateAfter = (days: number) =>
	new Date(Date.parse(base.from) + days * 86_400_000).toISOString().slice(0, 10);

test("R1 counts tax thresholds in calendar days and computes tax only on positive gain", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 31, max: 730 }),
			fc.integer({ min: 2, max: 20 }),
			(days, scale) => {
				const principal = 100 * scale;
				const to = dateAfter(days);
				const expectedRate = days <= 180 ? 0.225 : days <= 360 ? 0.2 : days <= 720 ? 0.175 : 0.15;
				const workDates = Array.from({ length: days }, (_, index) => dateAfter(index)).filter(
					(date) => new Date(date).getUTCDay() % 6 !== 0 && date !== "2026-03-04",
				);
				const gross = principal * 1.1 ** (workDates.length / 252);
				const tax = (gross - principal) * expectedRate;
				const result = redemptionValue({ ...base, principal, to });
				assert.equal(result.calendarDays, days);
				assert.equal(result.businessDays, workDates.length);
				assert.deepEqual(
					result.evolution.map(({ businessDate }) => businessDate),
					workDates,
				);
				assert.equal(incomeTaxRate(base.taxTable, days, base.asOf), expectedRate);
				assert.ok(Math.abs(result.gross - gross) < 1e-8);
				assert.ok(Math.abs(result.incomeTax - tax) < 1e-8);
				assert.ok(Math.abs(result.net - (gross - tax)) < 1e-8);
				assert.equal(redemptionValue({ ...base, principal, to, taxExempt: true }).incomeTax, 0);
				assert.equal(
					redemptionValue({ ...base, principal, to, rate: { kind: "prefixed", annualRate: -0.1 } })
						.incomeTax,
					0,
				);
			},
		),
		{
			examples: [
				[180, 10],
				[181, 10],
				[360, 10],
				[361, 10],
				[720, 10],
				[721, 10],
			],
			numRuns: 35,
		},
	);
});

test("R1 applies IOF before IR, respecting the duration threshold and the exempt products", () => {
	fc.assert(
		fc.property(
			fc.constantFrom([1, 0.96], [29, 0.03], [30, 0]),
			fc.integer({ min: 1, max: 50 }),
			([days, iofFraction], scale) => {
				assert.ok(days !== undefined && iofFraction !== undefined);
				const principal = 100 * scale;
				const to = dateAfter(days);
				const taxed = redemptionValue({ ...base, principal, to });
				const gain = taxed.gross - principal;
				assert.ok(gain > 0);
				assert.equal(iofRate(defaultRegressiveIofTable, days, base.asOf), iofFraction);
				assert.ok(approxEqual(taxed.iof, gain * iofFraction));
				assert.ok(approxEqual(taxed.incomeTax, gain * (1 - iofFraction) * 0.225));
				assert.ok(approxEqual(taxed.net, principal + gain * (1 - iofFraction) * (1 - 0.225)));
				const lci = redemptionValue({ ...base, principal, to, taxExempt: true });
				assert.equal(lci.incomeTax, 0);
				assert.ok(approxEqual(lci.iof, gain * iofFraction));
				assert.ok(approxEqual(lci.net, principal + gain * (1 - iofFraction)));
				const lca = redemptionValue({ ...base, principal, to, taxExempt: true, iofExempt: true });
				assert.equal(lca.iof, 0);
				assert.equal(lca.incomeTax, 0);
				assert.ok(approxEqual(lca.net, principal + gain));
				assert.throws(
					() =>
						iofRate(
							{ validFrom: "2008-01-01", ratesByCalendarDay: [1 + scale / 100] },
							1,
							base.asOf,
						),
					/IOF inválida/,
				);
			},
		),
		{
			examples: [
				[[1, 0.96], 10],
				[[29, 0.03], 10],
				[[30, 0], 10],
			],
		},
	);
});

test("R1 accrues custody only on the daily opening excess over the exempt balance", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 50 }),
			fc.integer({ min: -200, max: 500 }),
			(scale, delta) => {
				const exemptBalance = 1_000 * scale;
				const principal = exemptBalance + delta;
				const custody = { ...noCustody, annualRate: 0.02, exemptBalance };
				const firstCharge = (Math.max(0, delta) * 0.02) / 252;
				const firstGross = principal * 1.1 ** (1 / 252);
				const secondCharge = (Math.max(0, firstGross - exemptBalance) * 0.02) / 252;
				const oneDay = redemptionValue({ ...base, principal, to: "2026-03-03", custody });
				assert.equal(oneDay.custody, firstCharge);
				const oneDayGain = firstGross - principal;
				assert.ok(
					approxEqual(oneDay.net, principal + oneDayGain * 0.04 * (1 - 0.225) - firstCharge),
				);
				const twoDays = redemptionValue({ ...base, principal, to: "2026-03-04", custody });
				assert.ok(Math.abs(twoDays.custody - (firstCharge + secondCharge)) < 1e-10);
			},
		),
		{
			examples: [
				[1, -100],
				[1, 0],
				[1, 200],
			],
		},
	);
});

test("R1 solves taxable and exempt CDI break-even rates against closed forms", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 500, max: 2_000 }),
			fc.integer({ min: 3, max: 16 }),
			fc.integer({ min: 6, max: 24 }),
			(principal, fixedPercent, cdiPercent) => {
				const fixedRate = fixedPercent / 100;
				const cdi = cdiPercent / 100;
				const investment = {
					...base,
					principal,
					scenario: { ...scenario, steps: [{ effectiveFrom: "2026-01-01", annualRate: cdi }] },
				};
				const gross = principal * (1 + fixedRate) ** (260 / 252);
				const targetNet = principal + (gross - principal) * 0.825;
				const dailyCdi = (1 + cdi) ** (1 / 252) - 1;
				const expectedCdb = ((1 + fixedRate) ** (1 / 252) - 1) / dailyCdi;
				const expectedLci = ((targetNet / principal) ** (1 / 260) - 1) / dailyCdi;
				assert.equal(calendar.businessDaysBetween(base.from, base.to), 260);
				const cdb = breakEvenCdi({ targetNet, product: "cdb", investment });
				const lci = breakEvenCdi({ targetNet, product: "lci", investment });
				assert.ok(Math.abs(cdb - expectedCdb) < 1e-9);
				assert.ok(Math.abs(lci - expectedLci) < 1e-9);
				const cdbNet = redemptionValue({
					...investment,
					rate: { kind: "cdi-percentage", multiplier: cdb },
				}).net;
				const lciNet = redemptionValue({
					...investment,
					taxExempt: true,
					rate: { kind: "cdi-percentage", multiplier: lci },
				}).net;
				assert.ok(Math.abs(cdbNet - targetNet) < 1e-6);
				assert.ok(Math.abs(lciNet - targetNet) < 1e-6);
			},
		),
		{ examples: [[1_000, 10, 12]], numRuns: 25 },
	);
});

test("R1 turning point balances net redemption across distinct income tax and custody", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 600, max: 2_000 }),
			fc.integer({ min: 5, max: 20 }),
			(principal, feeBasisPoints) => {
				const prefixed = { ...base, principal };
				const postfixed = {
					...prefixed,
					taxExempt: true,
					custody: { ...noCustody, annualRate: feeBasisPoints / 10_000, exemptBalance: 500 },
				};
				const point = turningPoint({ prefixed, postfixed });
				const redeemAt = (annualRate: number) =>
					redemptionValue({
						...postfixed,
						rate: { kind: "selic-like" },
						scenario: { ...scenario, steps: [{ effectiveFrom: prefixed.from, annualRate }] },
					}).net;
				const fixedNet = principal + (principal * 1.1 ** (260 / 252) - principal) * 0.825;
				assert.ok(Math.abs(redeemAt(point) - fixedNet) < 1e-6);
				assert.ok(redeemAt(point + 0.01) > fixedNet);
				assert.ok(redeemAt(point - 0.01) < fixedNet);
			},
		),
		{ examples: [[1_000, 20]], numRuns: 25 },
	);
});

test("R1 applies each indexer's rate at the effective business day", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 500, max: 2_000 }),
			fc.integer({ min: 6, max: 10 }),
			fc.integer({ min: 11, max: 20 }),
			(principal, before, after) => {
				const path: RateScenario = {
					id: "meeting",
					kind: "alternative",
					steps: [
						{ effectiveFrom: "2026-03-02", annualRate: before / 100 },
						{ effectiveFrom: "2026-03-05", annualRate: after / 100 },
					],
				};
				const input = { ...base, principal, to: "2026-03-06", scenario: path };
				const dailyBefore = (1 + before / 100) ** (1 / 252);
				const dailyAfter = (1 + after / 100) ** (1 / 252);
				const cdi = principal * dailyBefore ** 2 * dailyAfter;
				assert.ok(approxEqual(createRatePath(path.steps).dailyFactor("2026-03-05"), dailyAfter));
				assert.ok(approxEqual(grow({ ...input, rate: { kind: "selic-like" } }), cdi));
				assert.ok(
					approxEqual(
						grow({ ...input, rate: { kind: "prefixed", annualRate: 0.1 } }),
						principal * 1.1 ** (3 / 252),
					),
				);
				assert.ok(
					approxEqual(
						grow({ ...input, rate: { kind: "cdi-spread", annualSpread: 0.02 } }),
						cdi * 1.02 ** (3 / 252),
					),
				);
				assert.ok(
					approxEqual(
						grow({ ...input, rate: { kind: "cdi-percentage", multiplier: 1.05 } }),
						principal * (1 + 1.05 * (dailyBefore - 1)) ** 2 * (1 + 1.05 * (dailyAfter - 1)),
					),
				);
				const independentSelic = {
					...input,
					scenario: { ...path, selicSteps: [{ effectiveFrom: base.from, annualRate: 0.101 }] },
				};
				assert.ok(
					approxEqual(
						redemptionValue({ ...independentSelic, rate: { kind: "selic-like" } }).gross,
						principal * 1.101 ** (3 / 252),
					),
				);
				assert.ok(
					approxEqual(
						grow({ ...independentSelic, rate: { kind: "cdi-percentage", multiplier: 1 } }),
						cdi,
					),
				);
			},
		),
		{ examples: [[1_000, 8, 16]] },
	);
});
