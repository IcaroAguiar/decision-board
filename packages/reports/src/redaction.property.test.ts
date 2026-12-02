import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
	createEmptyReportEnvelope,
	generateJsonReport,
	generateMarkdownReport,
	validateJsonReport,
} from "./index.js";

const time = "2026-05-17T12:00:00.000Z";
const privateKeys = [
	["access", "token"],
	["raw", "auth", "payload"],
	["cookie", "header"],
	["cpf", "number"],
	["e", "mail", "address"],
	["password"],
	["refresh", "token"],
	["reset", "token"],
	["secret"],
	["session", "id"],
	["user", "id"],
] as const;

test("redacts nested private fields from both report formats and preserves known scalar values", () => {
	fc.assert(
		fc.property(
			fc.constantFrom(...privateKeys),
			fc.constantFrom("", "_", "-", "."),
			fc.boolean(),
			fc.integer({ min: 0, max: 1_000_000 }),
			(parts, separator, flag, cents) => {
				const sensitiveKey = parts.join(separator).toUpperCase();
				const marker = `SENTINELA_PRIVADA_${cents}`;
				const position = {
					ticker: "SINT11",
					quantity: cents / 100,
					observedAt: new Date(time),
					settledAt: new Date(Number.NaN),
					score: Number.NaN,
					evidence: [{ checked: flag, balance: 0, value: null, [sensitiveKey]: marker }],
				};
				const input = {
					...createEmptyReportEnvelope(time),
					positions: [position],
					portfolio: { name: " Carteira sintética ", [sensitiveKey]: marker },
				};
				const json = generateJsonReport(input);
				const markdown = generateMarkdownReport(input);

				assert.equal(json.schemaVersion, "1.0");
				assert.equal(json.generatedAt, time);
				assert.deepEqual(json.portfolio, { name: "Carteira sintética" });
				assert.deepEqual(json.positions, [
					{
						ticker: "SINT11",
						quantity: cents / 100,
						observedAt: time,
						settledAt: null,
						score: null,
						evidence: [{ checked: flag, balance: 0, value: null }],
					},
				]);
				assert.ok(validateJsonReport(json));
				assert.ok(!JSON.stringify(json).includes(marker));
				assert.ok(!markdown.includes(marker));
				assert.match(markdown, /Schema version: 1\.0[\s\S]*Carteira sintética[\s\S]*SINT11/);
			},
		),
		{ seed: 261130 },
	);
});

test("rejects report envelopes with the wrong version or invalid notes", () => {
	const valid = createEmptyReportEnvelope(time);
	assert.equal(validateJsonReport(null), false);
	fc.assert(
		fc.property(fc.nat(), fc.integer(), fc.string(), (version, invalidNote, note) => {
			assert.ok(validateJsonReport({ ...valid, userNotes: [note] }));
			assert.equal(validateJsonReport({ ...valid, schemaVersion: `0.${version}` }), false);
			assert.equal(validateJsonReport({ ...valid, userNotes: [note, invalidNote] }), false);
		}),
	);
});
