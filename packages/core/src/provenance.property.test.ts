import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	assessFreshness,
	collectEvidence,
	known,
	missing,
	type SourceRef,
	sumWithCoverage,
	weightsWithCoverage,
} from "./index.js";

const source: SourceRef = {
	id: "synthetic-source",
	label: "Fonte sintética",
	asOf: "2026-03-02",
	official: false,
};

test("sums exact binary fractions while disclosing missing data independently of value", () => {
	fc.assert(
		fc.property(
			fc.array(fc.option(fc.integer({ min: -10_000, max: 10_000 }), { nil: null }), {
				maxLength: 30,
			}),
			(amounts) => {
				const present = amounts.filter((value) => value !== null);
				const missingReasons = amounts.flatMap((value, index) =>
					value === null ? [`Sem dado ${index}`] : [],
				);
				const inputs = amounts.map((units, index) =>
					units === null ? missing(`Sem dado ${index}`) : known(units / 128, "observed", source),
				);
				assert.deepEqual(sumWithCoverage(inputs), {
					total: present.length === 0 ? null : present.reduce((sum, units) => sum + units, 0) / 128,
					coverage:
						present.length === 0 ? "empty" : missingReasons.length === 0 ? "complete" : "partial",
					knownCount: present.length,
					missingCount: missingReasons.length,
					missingReasons,
				});
			},
		),
		{ examples: [[[]], [[null, null]], [[0]], [[-20, 30, null]], [[1, 2]]] },
	);
});

test("computes weights only for known balances with a nonzero denominator", () => {
	fc.assert(
		fc.property(
			fc.array(fc.option(fc.integer({ min: 0, max: 10_000 }), { nil: null }), { maxLength: 20 }),
			(balances) => {
				const keys = balances.map((_, index) => (index === 0 ? "__proto__" : `asset-${index}`));
				const entries = balances.map((amount, index) => ({
					key: keys[index] ?? "",
					value: amount === null ? missing("Sem saldo") : known(amount, "informed", source),
				}));
				const total = balances.reduce<number>((sum, value) => sum + (value ?? 0), 0);
				const missingKeys = keys.filter((_, index) => balances[index] === null);
				const knownEntries = entries.filter(({ value }) => value.status === "known");
				const expectedWeights =
					total === 0
						? {}
						: Object.fromEntries(
								knownEntries.map(({ key, value }) => [
									key,
									(value.status === "known" ? value.value : NaN) / total,
								]),
							);
				assert.deepEqual(weightsWithCoverage(entries), {
					weights: expectedWeights,
					knownTotal: total === 0 ? null : total,
					coverage: total === 0 ? "empty" : missingKeys.length === 0 ? "complete" : "partial",
					missingKeys,
				});
				if (total > 0)
					assert.ok(
						Math.abs(
							Object.values(weightsWithCoverage(entries).weights).reduce(
								(sum, value) => sum + value,
								0,
							) - 1,
						) < 1e-12,
					);
				assert.throws(
					() =>
						weightsWithCoverage([{ key: "invalid", value: known(-1 - total, "informed", source) }]),
					/negativos/,
				);
				assert.throws(
					() => weightsWithCoverage([{ key: "invalid", value: known(NaN, "informed", source) }]),
					/finito/,
				);
				if (entries.length > 0)
					assert.throws(() => weightsWithCoverage([...entries, ...entries]), /únicas/);
			},
		),
		{ examples: [[[]], [[null]], [[0]], [[1]], [[2, 6, null]]] },
	);
});

test("the maximum age is inclusive and absence has no age", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 300 }),
			fc.integer({ min: 0, max: 300 }),
			(age, limit) => {
				const asOf = new Date(Date.UTC(2026, 2, 2 + age)).toISOString().slice(0, 10);
				assert.deepEqual(assessFreshness(known(0, "observed", source), asOf, limit), {
					state: age > limit ? "stale" : "fresh",
					ageDays: age,
				});
				assert.deepEqual(assessFreshness(missing("Sem fonte"), asOf, limit), {
					state: "missing",
					ageDays: null,
				});
			},
		),
		{
			examples: [
				[0, 0],
				[3, 3],
				[4, 3],
				[300, 300],
			],
		},
	);
});

test("evidence keeps distinct dates and reports all natures without duplicating a source", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 25 }), fc.boolean(), (day, informedFirst) => {
			const here = { ...source, asOf: "2026-03-01" };
			const later = {
				...here,
				asOf: new Date(Date.UTC(2026, 2, day + 1)).toISOString().slice(0, 10),
			};
			const official = { ...here, id: "official", official: true };
			const data = [
				known(0, informedFirst ? "informed" : "estimated", here),
				known(1, "estimated", { ...here }),
				known(2, "observed", here),
				known(3, "observed", later),
				known(4, "observed", official),
				missing("Sem A"),
				missing("Sem A"),
				missing("Sem B"),
			];
			assert.deepEqual(collectEvidence(data), {
				sources: [here, later, official],
				notVerified: [
					"Valor estimado: Fonte sintética",
					"Fonte não oficial: Fonte sintética",
					"Sem A",
					"Sem B",
				],
				hasMissing: true,
				natures: informedFirst ? ["informed", "observed", "estimated"] : ["observed", "estimated"],
			});
			for (const conflicting of [
				{ ...here, label: "Outro" },
				{ ...here, official: true },
				{ ...here, url: "https://example.test/source" },
			]) {
				assert.throws(
					() => collectEvidence([...data, known(5, "observed", conflicting)]),
					/Fonte duplicada com dados divergentes/,
				);
			}
		}),
	);
});

test("provenance refuses invalid dates, nonfinite totals and unspecified absence", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 31 }),
			fc.constantFrom(NaN, Infinity, -Infinity),
			(day, invalid) => {
				const future = new Date(Date.UTC(2026, 2, day + 2)).toISOString().slice(0, 10);
				const snapshot = known(0, "observed", { ...source, asOf: future });
				assert.throws(() => assessFreshness(snapshot, source.asOf, day), /anterior/);
				assert.throws(() => assessFreshness(snapshot, future, -day), /idade máxima/);
				assert.throws(() => assessFreshness(snapshot, future, invalid), /idade máxima/);
				assert.throws(() => assessFreshness(snapshot, "2026-02-30", 0), /Data inválida/);
				assert.throws(
					() => known(day, "observed", { ...source, asOf: "2026-02-30" }),
					/Data inválida/,
				);
				assert.throws(() => missing(" ".repeat(day)), /motivo/);
				assert.throws(() => sumWithCoverage([known(invalid, "observed", source)]), /finito/);
				assert.throws(
					() =>
						sumWithCoverage([
							known(Number.MAX_VALUE / day, "observed", source),
							known(Number.MAX_VALUE, "observed", source),
						]),
					/finito/,
				);
			},
		),
	);
});
