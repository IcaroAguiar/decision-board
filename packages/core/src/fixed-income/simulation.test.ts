import assert from "node:assert/strict";
import test from "node:test";
import { calendar, candidate, datum, noCustody, simulationInput } from "./fixtures.js";
import { type FixedIncomeInput, simulateFixedIncome } from "./index.js";

test("solver failures never swallow invalid dates, tables or calendar contracts", () => {
	const input = {
		...simulationInput(),
		comparisons: [
			{
				candidateId: candidate.id,
				product: "cdb",
				custody: datum({ ...noCustody, validUntil: "2026-02-01" }),
			},
		],
	} satisfies FixedIncomeInput;
	assert.throws(() => simulateFixedIncome(input, calendar), /vigência/);
	assert.throws(
		() =>
			simulateFixedIncome(
				{
					...simulationInput(),
					candidates: [datum({ ...candidate, maturity: "invalid" })],
				},
				calendar,
			),
		/Data inválida/,
	);
	const result = simulateFixedIncome(
		{
			...simulationInput(),
			comparisons: [{ candidateId: candidate.id, product: "cdb", custody: datum(noCustody) }],
			solver: { tolerance: 1e-30 },
		},
		calendar,
	);
	assert.equal(result.status, "partial");
	assert.ok(result.findings.some((f) => f.code === "SOLVER_UNAVAILABLE"));
});
