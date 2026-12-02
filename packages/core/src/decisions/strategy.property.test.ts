import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { createStrategy, reviseStrategy } from "../index.js";
import { buildPreferences, buildStrategy } from "./fixtures.js";

test("R12 accepts only feasible goal fractions, receipt dates and strategy revisions", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100 }),
			fc.integer({ min: 1, max: 28 }),
			(increment, day) => {
				const signUp = buildPreferences();
				signUp.monthlyCash.receiptDay = day;
				assert.equal(
					createStrategy("s1", signUp, "2026-01-01").preferences.monthlyCash.receiptDay,
					day,
				);
				const badDay = buildPreferences();
				badDay.monthlyCash.receiptDay = 28 + increment;
				assert.throws(() => createStrategy("s1", badDay, "2026-01-01"), /1 e 28/);
				const badSum = buildPreferences();
				badSum.parts.reserve.target = 0.2 + increment / 10_000;
				assert.throws(() => createStrategy("s1", badSum, "2026-01-01"), /somar 1/);
				const badBand = buildPreferences();
				badBand.parts.goal.band = { min: 0.5 + increment / 10_000, max: 0.55 };
				assert.throws(() => createStrategy("s1", badBand, "2026-01-01"), /faixa/);
				const badShare = buildPreferences();
				badShare.monthlyCash.goalShare = 1 + increment / 100;
				assert.throws(() => createStrategy("s1", badShare, "2026-01-01"), /0 e 1/);
				const negative = buildPreferences();
				negative.monthlyCash.contribution = -increment;
				assert.throws(() => createStrategy("s1", negative, "2026-01-01"), /não negativo/);
				const current = buildStrategy("2026-02-01");
				const next = buildPreferences();
				next.monthlyCash.slack += increment;
				assert.throws(
					() => reviseStrategy(current, next, `2026-01-${String(day).padStart(2, "0")}`),
					/anterior/,
				);
			},
		),
	);
});
