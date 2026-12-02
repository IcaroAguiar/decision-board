import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { evaluateProposal, methodIds, recordDecision } from "../index.js";
import { buildStrategy, makeItem, makeProposal, makeRef } from "./fixtures.js";

test("R11 requires verified R3 evidence or an explicit waiver for every allocated asset", () => {
	const covered = ["complete", "partial", "waived"] as const;
	const blocked = [
		"none",
		"inconclusive",
		"other-asset",
		"blank-waiver",
		"null-waiver",
		"other-waiver",
	] as const;
	fc.assert(
		fc.property(
			fc.array(fc.constantFrom(...covered, ...blocked), { minLength: 1, maxLength: 8 }),
			fc.integer({ min: 1, max: 50 }),
			(evidence, quantity) => {
				const assetId = (index: number) => `asset-${index + 1}`;
				const items = evidence.map((_, index) => makeItem({ assetId: assetId(index), quantity }));
				const analyses = [makeRef()];
				const justifications: { code: string; reason: string; subject: string | null }[] = [];
				for (const [index, kind] of evidence.entries()) {
					if (
						kind === "complete" ||
						kind === "partial" ||
						kind === "inconclusive" ||
						kind === "other-asset"
					) {
						analyses.push(
							makeRef({
								id: `r3-${index + 1}`,
								method: { id: methodIds.correlationTest, version: "1.0.0" },
								status: kind === "other-asset" ? "complete" : kind,
								subjects:
									kind === "other-asset"
										? ["unrelated-asset"]
										: kind === "inconclusive"
											? []
											: [assetId(index)],
							}),
						);
					}
					if (
						kind === "waived" ||
						kind === "blank-waiver" ||
						kind === "null-waiver" ||
						kind === "other-waiver"
					) {
						justifications.push({
							code: "r3-waived",
							reason: kind === "blank-waiver" ? " " : "Série sintética indisponível",
							subject:
								kind === "null-waiver"
									? null
									: kind === "other-waiver"
										? "unrelated-asset"
										: assetId(index),
						});
					}
				}
				const denied = evidence.flatMap((kind, index) =>
					kind === "complete" || kind === "partial" || kind === "waived" ? [] : [assetId(index)],
				);
				const proposal = makeProposal({ items, analyses, justifications });
				const strategy = buildStrategy();
				const result = evaluateProposal(proposal, strategy);
				assert.deepEqual(
					result.findings
						.filter(({ code }) => code === "missing_r3_correlation_test")
						.map(({ severity, subject }) => [severity, subject]),
					denied.map((id) => ["blocked", id]),
				);
				assert.equal(result.approvable, denied.length === 0);
				if (evidence.includes("inconclusive"))
					assert.ok(
						result.findings.some(
							({ code, severity }) => code === "inconclusive_analysis" && severity === "warning",
						),
					);
				const decide = () =>
					recordDecision({
						proposal,
						strategy,
						outcome: "approved",
						actor: { kind: "person", confirmedInSession: true },
						reason: "Revisão com dados sintéticos",
						decidedAt: "2026-02-05",
					});
				if (denied.length > 0) assert.throws(decide, /bloqueada/);
				else {
					const decision = decide();
					assert.deepEqual(decision.operationPlan?.items, items);
					assert.equal(decision.operationPlan?.status, "awaiting-execution");
				}
			},
		),
		{
			examples: [
				[["complete", "partial", "waived"], 1],
				[[...blocked], 1],
				[["none", "complete"], 1],
			],
		},
	);
});
