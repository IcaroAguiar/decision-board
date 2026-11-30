import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { approxEqual } from "./index.js";

test("numeric comparison includes the greater of relative and absolute tolerance", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 100 }),
			fc.constantFrom(NaN, Infinity, -Infinity),
			(scale, invalid) => {
				assert.equal(approxEqual(scale, scale * (1 + 0.5e-12)), true);
				assert.equal(approxEqual(scale, scale * (1 + 2e-12)), false);
				assert.equal(approxEqual(0, scale / 8, { absolute: scale / 8, relative: 0 }), true);
				assert.equal(approxEqual(0, scale / 8, { absolute: scale / 9, relative: 0 }), false);
				assert.equal(approxEqual(scale, 2 * scale, { relative: 0.5 }), true);
				assert.equal(approxEqual(scale, 2 * scale, { relative: 0.499 }), false);
				assert.equal(approxEqual(0, scale / 1e15), false);
				assert.equal(approxEqual(invalid, invalid), false);
				assert.throws(() => approxEqual(scale, scale, { relative: -scale }), /tolerâncias/);
			},
		),
	);
});
