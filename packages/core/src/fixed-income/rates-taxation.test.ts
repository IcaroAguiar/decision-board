import assert from "node:assert/strict";
import test from "node:test";
import { createBusinessCalendar } from "../calendar.js";
import { base, datum, noCustody, scenario, simulationInput } from "./fixtures.js";
import {
	analyzeRateRisk,
	breakEvenCdi,
	createRatePath,
	redemptionValue,
	simulateFixedIncome,
} from "./index.js";
import { zeroCouponPrice } from "./rate-risk.js";
import { grow } from "./rates.js";

test("coverage errors are explicit, including a nonbusiness redemption endpoint", () => {
	const bounded = createBusinessCalendar({
		holidays: [],
		coveredFrom: base.from,
		coveredUntil: "2026-03-06",
	});
	assert.throws(
		() => grow({ ...base, calendar: bounded, to: "2026-03-07" }),
		/calendário de feriados não cobre/,
	);
	assert.throws(
		() => simulateFixedIncome({ ...simulationInput(), redemptionDate: "2026-03-07" }, bounded),
		/calendário de feriados não cobre/,
	);
	assert.throws(
		() =>
			analyzeRateRisk(
				{
					asOf: base.asOf,
					strategyVersion: null,
					bond: datum({ id: "zero", face: 1000, annualYield: 0.1, maturity: base.to }),
					goalDate: datum(base.to),
				},
				bounded,
			),
		/calendário de feriados não cobre/,
	);
	assert.ok(redemptionValue({ ...base, calendar: bounded, to: "2026-03-06" }).net > 1000);
});
test("reject invalid paths, expired assumptions, impossible rates and unbracketed roots", () => {
	assert.throws(() => createRatePath([]), /Informe o caminho/);
	assert.throws(
		() => createRatePath([{ effectiveFrom: base.from, annualRate: -1 }]),
		/maior que -1/,
	);
	assert.throws(
		() =>
			createRatePath([
				scenario.steps[0] ?? { effectiveFrom: base.from, annualRate: 0 },
				{ effectiveFrom: "2025-01-01", annualRate: 0.1 },
			]),
		/ordem/,
	);
	assert.throws(() => createRatePath(scenario.steps).dailyFactor("2025-12-01"), /não cobre/);
	assert.throws(
		() => redemptionValue({ ...base, custody: { ...noCustody, validUntil: "2026-02-01" } }),
		/vigência/,
	);
	assert.throws(
		() =>
			redemptionValue({
				...base,
				taxTable: { validFrom: base.from, brackets: [{ throughCalendarDays: 180, rate: 0.2 }] },
			}),
		/todos os prazos/,
	);
	assert.throws(() => grow({ ...base, principal: Number.NaN }), /finito/);
	assert.throws(
		() => breakEvenCdi({ targetNet: 1e9, product: "cdb", investment: base }),
		/não está contido/,
	);
	assert.throws(
		() =>
			breakEvenCdi({
				targetNet: 1100,
				product: "lci",
				investment: {
					...base,
					scenario: { ...scenario, steps: [{ effectiveFrom: base.from, annualRate: 0 }] },
				},
			}),
		/único/,
	);
	assert.throws(() => zeroCouponPrice(1000, -1, 252), /maior que -1/);
});
