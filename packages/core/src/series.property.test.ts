import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	addMonths,
	alignSeries,
	createMonthlySeries,
	known,
	type MonthlyPoint,
	missing,
	monthsBetween,
	parseYearMonth,
	yearMonthOf,
} from "./index.js";

const source = { id: "synthetic", label: "Sintética", asOf: "2026-01-01", official: true };
function point(month: string, value: number): MonthlyPoint {
	return { month, value: known(value, "observed", source) };
}

test("only common known values contribute to the inclusive monthly window", () => {
	const datum = fc.oneof(
		fc.constant("missing" as const),
		fc.constant("omitted" as const),
		fc.integer({ min: -100, max: 100 }),
	);
	fc.assert(
		fc.property(
			fc.array(fc.tuple(datum, datum), { minLength: 1, maxLength: 30 }),
			fc.boolean(),
			(rows, explicitWindow) => {
				const months = rows.map((_, index) =>
					new Date(Date.UTC(2024, 6 + index, 1)).toISOString().slice(0, 7),
				);
				const inputs = ([0, 1] as const).map((seriesIndex) =>
					createMonthlySeries(
						rows.flatMap<MonthlyPoint>((values, index) => {
							const month = months[index];
							assert.ok(month);
							const value = values[seriesIndex];
							if (value === "omitted") return [];
							if (value === "missing") return [{ month, value: missing("Sem retorno") }];
							return [point(month, value)];
						}),
					),
				);
				const end = months.at(-1);
				assert.ok(end);
				const result = alignSeries(
					inputs,
					explicitWindow ? { end, months: rows.length } : undefined,
				);
				const recorded = rows.map(([left, right]) => left !== "omitted" || right !== "omitted");
				const firstNonempty = recorded.indexOf(true);
				const lastNonempty = recorded.lastIndexOf(true);
				const considered = explicitWindow
					? months
					: firstNonempty === -1
						? []
						: months.slice(firstNonempty, lastNonempty + 1);
				const leftValues: number[] = [];
				const rightValues: number[] = [];
				const overlap: string[] = [];
				for (const [index, [left, right]] of rows.entries()) {
					const month = months[index];
					assert.ok(month);
					if (typeof left === "number" && typeof right === "number") {
						overlap.push(month);
						leftValues.push(left);
						rightValues.push(right);
					}
				}
				const missingMonths = considered.filter((month) => !overlap.includes(month));
				assert.deepEqual(result, {
					months: overlap,
					values: [leftValues, rightValues],
					overlap: overlap.length,
					requested: explicitWindow ? rows.length : null,
					missingMonths,
					coverage:
						overlap.length === 0 ? "empty" : missingMonths.length === 0 ? "complete" : "partial",
				});
			},
		),
		{
			examples: [
				[
					[
						[1, 10],
						["missing", 20],
						[3, "omitted"],
						[0, 40],
					],
					false,
				],
			],
		},
	);
});

test("window coverage starts at the inclusive boundary across calendar years", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 29 }), (length) => {
			const points = createMonthlySeries(
				Array.from({ length }, (_, index) =>
					point(addMonths("2026-12", index + 1 - length), index),
				),
			);
			const result = alignSeries([points, points], { end: "2026-12", months: 30 });
			assert.equal(result.coverage, "partial");
			assert.equal(result.requested, 30);
			assert.equal(result.overlap, length);
			assert.equal(result.missingMonths.length, 30 - length);
			assert.equal(result.missingMonths[0], "2024-07");
			assert.equal(result.months.at(-1), "2026-12");
			assert.equal(alignSeries([points], { end: "2026-12", months: length }).coverage, "complete");
			assert.equal(alignSeries([[], points]).coverage, "empty");
			assert.throws(() => alignSeries([points], { end: "2026-12", months: 0 }), /janela/);
		}),
		{ examples: [[24]] },
	);
});

test("month offsets and increasing series follow the civil calendar and reject duplicates", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1999, max: 2035 }),
			fc.integer({ min: 1, max: 12 }),
			fc.integer({ min: 1, max: 50 }),
			(year, month, delta) => {
				const utc = (offset: number) =>
					new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7);
				const first = utc(0);
				const last = utc(delta);
				assert.equal(parseYearMonth(first), first);
				assert.equal(addMonths(first, delta), last);
				assert.equal(addMonths(last, -delta), first);
				assert.equal(monthsBetween(first, last), delta);
				assert.equal(yearMonthOf(`${first}-01`), first);
				assert.equal(addMonths("0099-12", 1), "0100-01");
				assert.throws(() => parseYearMonth(`${year}-00`), /Mês inválido/);
				assert.throws(() => parseYearMonth(`${year}-13`), /Mês inválido/);
				assert.throws(() => parseYearMonth(`${first}-01`), /Mês inválido/);
				assert.throws(() => addMonths(first, delta + 0.5), /inteiro/);
				assert.throws(() => addMonths("0000-01", -delta), /intervalo/);
				assert.throws(() => monthsBetween(last, first), /anterior/);
				const entries = [point(first, 0), point(last, delta)];
				assert.deepEqual(createMonthlySeries(entries), entries);
				assert.throws(
					() => createMonthlySeries([point(first, 0), point(first, delta)]),
					/crescente/,
				);
				assert.throws(() => createMonthlySeries([...entries].reverse()), /crescente/);
				assert.throws(() => createMonthlySeries([point(last, NaN)]), /finito/);
			},
		),
	);
});
