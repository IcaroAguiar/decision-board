import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { missing } from "../provenance.js";
import { approxEqual } from "../units.js";
import { datum, fixture } from "./allocation-vs-target.fixtures.js";
import { analyzeAllocationVsTarget } from "./allocation-vs-target.js";

test("R7 fixes a class overweight only with whole-lot contributions and respects the minimum", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), fc.boolean(), (scale, allowSales) => {
			const input = fixture();
			input.allowSales = allowSales;
			input.contributionAmount = 600 * scale;
			input.minOperationValue = 250 * scale;
			input.positions = input.positions.map((position) => ({
				...position,
				value:
					position.value.status === "known" ? datum(position.value.value * scale) : position.value,
			}));
			input.candidates = input.candidates.map((candidate) => ({
				...candidate,
				currentPrice: 100 * scale,
			}));
			const result = analyzeAllocationVsTarget(input);
			assert.ok(result.output?.proposal);
			assert.equal(result.status, "complete");
			assert.ok(
				result.findings.some(
					({ code, subject }) => code === "allocation_out_of_band" && subject === "shares",
				),
			);
			assert.deepEqual(
				result.output.proposal.planItems.map(({ assetId, quantity, referencePrice }) => [
					assetId,
					quantity,
					referencePrice,
				]),
				[["b", 6, 100 * scale]],
			);
			assert.equal(result.output.proposal.investedAmount, 600 * scale);
			assert.ok(approxEqual(result.output.maxDeviationBefore ?? NaN, 0.375));
			assert.equal(result.output.maxDeviationAfter, 0);
			assert.equal(result.notVerified.includes("Venda não simulada nesta versão"), allowSales);
			if (!allowSales)
				assert.ok(result.findings.every(({ message }) => !/compr|vend|recomend/i.test(message)));
			input.minOperationValue = 700 * scale;
			assert.deepEqual(analyzeAllocationVsTarget(input).output?.proposal?.planItems, []);
		}),
		{
			examples: [
				[1, false],
				[1, true],
			],
		},
	);
});

test("R7 qualifies partial totals, discloses absent assets, and never allocates on incomplete coverage", () => {
	fc.assert(
		fc.property(
			fc.constantFrom("a", "b", "both", "empty"),
			fc.integer({ min: 1, max: 99 }),
			(unavailable, limit) => {
				const input = fixture();
				input.concentrationLimits = { perAsset: limit / 100 };
				input.positions =
					unavailable === "empty"
						? []
						: input.positions.map((position) => ({
								...position,
								value:
									unavailable === "both" || unavailable === position.assetId
										? missing(`Valor de ${position.assetId} ausente`)
										: position.value,
							}));
				const result = analyzeAllocationVsTarget(input);
				if (unavailable === "both" || unavailable === "empty") {
					assert.equal(result.status, "inconclusive");
					assert.equal(result.output, null);
				} else {
					assert.ok(result.output);
					assert.equal(result.status, "partial");
					assert.deepEqual(result.output.missingPositions, [unavailable]);
					assert.equal(result.output.proposal, null);
					assert.ok(result.notVerified.includes(`Valor de ${unavailable} ausente`));
					const alerts = result.findings.filter(
						({ code }) => code === "allocation_out_of_band" || code === "concentration_asset",
					);
					assert.ok(alerts.length >= 2);
					assert.ok(
						alerts.every(({ message }) => message.includes("sobre o patrimônio conhecido")),
					);
				}
				input.partTargets.goal.target = 0.45;
				assert.throws(() => analyzeAllocationVsTarget(input), /somar 1/);
				input.partTargets.goal.band.min = 0.6;
				assert.throws(() => analyzeAllocationVsTarget(input), /faixa/);
			},
		),
	);
});

test("R7 distinguishes an asset and its issuer from each institution holding the asset", () => {
	fc.assert(
		fc.property(fc.integer({ min: 310, max: 490 }), (firstCustody) => {
			const input = fixture();
			const [first, second] = input.positions;
			assert.ok(first && second);
			input.positions = [
				{ ...first, value: datum(firstCustody), segment: undefined, issuer: "issuer" },
				{ ...first, value: datum(800 - firstCustody), institution: "k", issuer: "issuer" },
				{ ...second, issuer: "bond-issuer" },
			];
			input.candidates = input.candidates.map((candidate) => ({
				...candidate,
				issuer: "bond-issuer",
			}));
			input.concentrationLimits = { perAsset: 0.7, perInstitution: 0.5, perIssuer: 0.7 };
			const result = analyzeAllocationVsTarget(input);
			assert.ok(result.output?.proposal);
			const allocation = result.output.proposal.postAllocation;
			assert.equal(allocation.byAsset.a, 0.5);
			assert.equal(allocation.byIssuer.issuer, 0.5);
			assert.equal(allocation.byInstitution.i, firstCustody / 1_600);
			assert.equal(allocation.byInstitution.k, (800 - firstCustody) / 1_600);
			assert.equal(allocation.bySegment.s, 0.5);
			assert.ok(
				result.findings.some(
					({ code, subject }) => code === "concentration_asset" && subject === "a",
				),
			);
			assert.ok(
				result.findings.some(
					({ code, subject }) => code === "concentration_issuer" && subject === "issuer",
				),
			);
			assert.ok(!result.findings.some(({ code }) => code === "concentration_institution"));
			assert.ok(!result.notVerified.includes("Ativo sem classificação de setor: a"));

			input.candidates = input.candidates.map((candidate) => ({ ...candidate, issuer: undefined }));
			const incomplete = analyzeAllocationVsTarget(input);
			assert.equal(incomplete.status, "partial");
			assert.equal(incomplete.output?.proposal, null);
			assert.ok(incomplete.notVerified.includes("Emissor não informado: b"));
		}),
		{ examples: [[400]] },
	);
});

test("R7 qualifies stale positions and deduplicates missing or conflicting sectors by asset", () => {
	fc.assert(
		fc.property(
			fc.constantFrom("other", "new-sector", "another"),
			fc.boolean(),
			(sector, absent) => {
				const input = fixture();
				const [first, second] = input.positions;
				assert.ok(first && second);
				input.positions = [
					{ ...first, custody: "outside-b3", segment: absent ? undefined : first.segment },
					{ ...first, segment: absent ? undefined : sector, value: datum(0) },
					{ ...second, segment: absent ? undefined : second.segment },
				];
				input.candidates = input.candidates.map((candidate) => ({
					...candidate,
					institution: "new-custody",
					segment: " ",
				}));
				input.concentrationLimits = { perInstitution: 0.7 };
				const result = analyzeAllocationVsTarget(input);
				assert.ok(result.notVerified.includes("Posição fora da B3 desatualizada: a"));
				assert.ok(
					result.findings.some(
						({ code, subject }) => code === "concentration_institution" && subject === "i",
					),
				);
				assert.deepEqual(
					result.notVerified.filter((message) =>
						message.startsWith("Ativo sem classificação de setor:"),
					),
					absent
						? ["Ativo sem classificação de setor: a", "Ativo sem classificação de setor: b"]
						: [],
				);
				assert.equal(
					result.notVerified.filter((message) => message === "Setores conflitantes para o ativo: a")
						.length,
					absent ? 0 : 1,
				);
				if (!absent) assert.equal(result.output?.proposal?.postAllocation.bySegment.t, 0.5);
				assert.equal(result.output?.proposal?.postAllocation.byInstitution["new-custody"], 0.375);
			},
		),
	);
});

test("R7 uses the final denominator even when a concentration limit stops allocation", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (scale) => {
			const input = fixture();
			input.contributionAmount = 600 * scale;
			input.minOperationValue = 100 * scale;
			input.concentrationLimits = { perAsset: 0.25 };
			input.positions = input.positions.map((position) => ({
				...position,
				value:
					position.value.status === "known" ? datum(position.value.value * scale) : position.value,
			}));
			input.candidates = input.candidates.map((candidate) => ({
				...candidate,
				currentPrice: 100 * scale,
			}));
			const result = analyzeAllocationVsTarget(input);
			assert.ok(result.output);
			assert.equal(result.status, "complete");
			assert.equal(
				result.findings.find(({ code }) => code === "allocation_limit_reached")?.severity,
				"info",
			);
			assert.equal(result.output.maxDeviationBefore, 0.375);
			assert.equal(result.output.byPart.find(({ key }) => key === "goal")?.deviationAfter, -0.25);
			assert.equal(result.output.byClass[0]?.deviationAfter, 0);
		}),
	);
});

test("R7 rejects out-of-range target fractions and contradictory asset metadata", () => {
	fc.assert(
		fc.property(fc.integer({ min: 1, max: 100 }), (value) => {
			const input = fixture();
			input.partTargets.goal.target = 1 + value / 100;
			assert.throws(() => analyzeAllocationVsTarget(input), /fração|faixa/);
			const other = fixture();
			other.candidates = other.candidates.map((candidate) => ({
				...candidate,
				assetClass: `conflict-${value}`,
			}));
			assert.throws(() => analyzeAllocationVsTarget(other), /inconsistentes/);
		}),
	);
});
