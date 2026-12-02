import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	authorizeMovementRecording,
	evaluateProposal,
	methodIds,
	recordDecision,
} from "../index.js";
import { buildStrategy, makeItem, makeProposal, makeRef } from "./fixtures.js";

type Actor = Parameters<typeof authorizeMovementRecording>[0];
type Outcome = Parameters<typeof recordDecision>[0]["outcome"];

test("R11 allows only a confirmed person to record a justified decision with analyses", () => {
	const person: Actor = { kind: "person", confirmedInSession: true };
	fc.assert(
		fc.property(
			fc.constantFrom<Actor>(
				person,
				{ kind: "ai-assistant" },
				{ kind: "scheduled-routine" },
				{ kind: "person", confirmedInSession: false },
			),
			fc.constantFrom<Outcome>("approved", "adjusted", "rejected", "postponed"),
			fc.integer({ min: 1, max: 10_000 }),
			(actor, outcome, quantity) => {
				const strategy = buildStrategy();
				const item = makeItem({ quantity, referencePrice: quantity / 100 });
				const analyses = [
					makeRef({ id: "ana-r7" }),
					makeRef({
						id: "ana-r3",
						method: { id: methodIds.correlationTest, version: "2.1.0" },
						subjects: [item.assetId],
					}),
				];
				const proposal = makeProposal({ items: [item], analyses });
				const reason = `Revisão de ${quantity} cotas com fontes sintéticas`;
				const input = {
					proposal,
					outcome,
					actor: person,
					reason,
					decidedAt: "2026-02-10",
					strategy,
				};
				const confirms = actor.kind === "person" && actor.confirmedInSession;
				assert.equal(authorizeMovementRecording(actor).allowed, confirms);
				if (confirms) {
					const result = recordDecision({ ...input, actor });
					assert.equal(result.reason, reason);
					assert.equal(result.outcome, outcome);
					assert.equal(result.strategyVersion, "estrategia-principal@1");
					assert.deepEqual(result.analyses, [
						{
							id: "ana-r7",
							methodId: methodIds.allocationVsTarget,
							methodVersion: "1.0.0",
							status: "complete",
						},
						{
							id: "ana-r3",
							methodId: methodIds.correlationTest,
							methodVersion: "2.1.0",
							status: "complete",
						},
					]);
					if (outcome === "approved" || outcome === "adjusted") {
						assert.deepEqual(result.operationPlan, {
							proposalId: "prop-2026-02",
							items: [item],
							status: "awaiting-execution",
							note: "Executado pela pessoa fora do Decision Board; conferido na próxima importação da B3.",
						});
					} else assert.equal(result.operationPlan, null);
				} else assert.throws(() => recordDecision({ ...input, actor }), /confirmação explícita/);

				assert.throws(() => recordDecision({ ...input, reason: " " }), /motivo/);
				assert.throws(
					() => recordDecision({ ...input, proposal: { ...proposal, analyses: [] } }),
					/ao menos uma análise/,
				);
				const blocked = { ...proposal, analyses: analyses.slice(0, 1) };
				if (outcome === "approved" || outcome === "adjusted") {
					assert.throws(() => recordDecision({ ...input, proposal: blocked }), /bloqueada/);
				} else {
					const denied = recordDecision({ ...input, proposal: blocked });
					assert.equal(denied.operationPlan, null);
					assert.equal(denied.analyses.length, 1);
				}

				const validate = (items: typeof proposal.items) =>
					evaluateProposal({ ...proposal, items }, strategy);
				assert.throws(() => validate([{ ...item, quantity: quantity + 0.5 }]), /inteiro positivo/);
				assert.throws(() => validate([{ ...item, referencePrice: 0 }]), /positivo/);
				assert.throws(() => validate([item, { ...item }]), /duplicado/);
			},
		),
		{
			examples: [
				[person, "approved", 1],
				[person, "adjusted", 10],
				[person, "rejected", 10],
				[person, "postponed", 10],
				[{ kind: "scheduled-routine" }, "approved", 10],
				[{ kind: "ai-assistant" }, "approved", 10],
				[{ kind: "person", confirmedInSession: false }, "approved", 10],
			],
		},
	);
});
