import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { calendarDaysBetween, createBusinessCalendar, parseIsoDate } from "./index.js";

test("business-day queries agree with a weekday and injected-holiday reference", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 3, max: 19 }),
			fc.integer({ min: 0, max: 8 }),
			fc.uniqueArray(fc.integer({ min: 3, max: 27 }), { maxLength: 5 }),
			(startDay, duration, holidays) => {
				const dates = Array.from(
					{ length: 31 },
					(_, index) => new Date(Date.UTC(2026, 2, index + 1)),
				);
				const iso = (date: Date) => date.toISOString().slice(0, 10);
				const at = (day: number) =>
					dates.find((date) => date.getUTCDate() === day) ??
					assert.fail("Data sintética inválida.");
				const calendar = createBusinessCalendar({
					holidays: holidays.map((day) => iso(at(day))),
					coveredFrom: "2026-03-01",
					coveredUntil: "2026-03-31",
				});
				const start = at(startDay);
				const end = at(startDay + duration);
				const business = dates.filter(
					(date) => date.getUTCDay() % 6 !== 0 && !holidays.includes(date.getUTCDate()),
				);
				const expectedBetween = business.filter((date) => date >= start && date < end).length;
				assert.equal(calendarDaysBetween(iso(start), iso(end)), duration);
				assert.equal(calendar.businessDaysBetween(iso(start), iso(end)), expectedBetween);
				assert.equal(calendar.isBusinessDay(iso(start)), business.includes(start));
				const following = business.find((date) => date >= start);
				const preceding = business.filter((date) => date <= start).at(-1);
				if (following)
					assert.equal(calendar.adjustToBusinessDay(iso(start), "following"), iso(following));
				if (preceding)
					assert.equal(calendar.adjustToBusinessDay(iso(start), "preceding"), iso(preceding));
				const next = business.find((date) => date > start);
				if (next) assert.equal(calendar.addBusinessDays(iso(start), 1), iso(next));
				if (business.includes(start))
					assert.equal(calendar.addBusinessDays(iso(start), 0), iso(start));
				else assert.throws(() => calendar.addBusinessDays(iso(start), 0), /inicial deve ser útil/);
			},
		),
		{
			examples: [
				[4, 7, [4]],
				[7, 0, [6, 9]],
				[8, 2, [6, 9]],
				[5, 3, []],
			],
		},
	);
});

test("calendar snapshots keep unique sorted covered holidays and reject invalid inputs", () => {
	fc.assert(
		fc.property(
			fc.array(fc.integer({ min: 1, max: 31 }), { maxLength: 20 }),
			fc.constantFrom(-1, 1.5, NaN, Infinity),
			(days, invalidDays) => {
				const iso = (day: number) => new Date(Date.UTC(2026, 2, day)).toISOString().slice(0, 10);
				const holidays = days.map(iso);
				const calendar = createBusinessCalendar({
					holidays,
					coveredFrom: "2026-03-02",
					coveredUntil: "2026-03-30",
				});
				holidays.push("2026-03-04");
				const expected = [...new Set(days)]
					.filter((day) => day >= 2 && day <= 30)
					.sort((a, b) => a - b)
					.map(iso);
				assert.deepEqual(calendar.holidays, expected);
				assert.deepEqual(calendar.coverage, { from: "2026-03-02", until: "2026-03-30" });
				assert.ok(Object.isFrozen(calendar.holidays));
				assert.ok(Object.isFrozen(calendar.coverage));
				assert.throws(() => calendar.addBusinessDays("2026-03-02", invalidDays), /inteiro/);
				assert.throws(() => calendar.isBusinessDay("2026-02-30"), /Data inválida/);
				assert.throws(
					() =>
						createBusinessCalendar({
							holidays: ["2026-02-30"],
							coveredFrom: "2026-03-02",
							coveredUntil: "2026-03-30",
						}),
					/Data inválida/,
				);
			},
		),
	);
});

test("calendar dates validate leap years and respect inclusive source coverage", () => {
	fc.assert(
		fc.property(
			fc.constantFrom(1900, 1996, 2000, 2026, 2028, 2100, 2400),
			fc.integer({ min: 3, max: 20 }),
			(year, day) => {
				const iso = (month: number, day: number) =>
					new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
				const leapDay = `${year}-02-29`;
				const expectedDays = iso(2, 29) === leapDay ? 2 : 1;
				assert.equal(calendarDaysBetween(iso(2, 28), iso(3, 1)), expectedDays);
				assert.equal(parseIsoDate("0099-01-01"), "0099-01-01");
				if (expectedDays === 2) assert.equal(parseIsoDate(leapDay), leapDay);
				else assert.throws(() => parseIsoDate(leapDay), /Data inválida/);
				assert.throws(() => parseIsoDate(`${year}-02-30`), /Data inválida/);
				assert.throws(() => parseIsoDate(`${year}-13-01`), /Data inválida/);
				assert.throws(() => parseIsoDate(` ${year}-03-01`), /Data inválida/);

				const from = iso(3, day);
				const until = iso(3, day + 5);
				const before = iso(3, day - 1);
				const after = iso(3, day + 6);
				const bounds = { holidays: [], coveredFrom: from, coveredUntil: until };
				const bounded = createBusinessCalendar(bounds);
				assert.equal(bounded.businessDaysBetween(from, from), 0);
				assert.equal(typeof bounded.isBusinessDay(until), "boolean");
				assert.throws(() => bounded.isBusinessDay(before), /não cobre/);
				assert.throws(() => bounded.addBusinessDays(until, 1), /não cobre/);
				assert.throws(() => bounded.businessDaysBetween(from, after), /não cobre/);
				assert.throws(() => bounded.businessDaysBetween(until, from), /anterior/);
				assert.throws(() => bounded.adjustToBusinessDay(after, "preceding"), /não cobre/);
				assert.throws(
					() => createBusinessCalendar({ ...bounds, coveredFrom: until, coveredUntil: from }),
					/anterior/,
				);
			},
		),
	);
});
