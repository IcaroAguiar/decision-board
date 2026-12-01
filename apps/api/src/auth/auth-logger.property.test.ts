import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { authLogger } from "./auth.logger.js";

test("emits only warnings and errors with the safe context of generated auth messages", (t) => {
	const warned: unknown[] = [];
	const errors: unknown[] = [];
	t.mock.method(console, "warn", (message: unknown) => warned.push(message));
	t.mock.method(console, "error", (message: unknown) => errors.push(message));

	fc.assert(
		fc.property(fc.hexaString({ minLength: 8, maxLength: 32 }), fc.integer(), (value, number) => {
			warned.length = 0;
			errors.length = 0;
			const hidden = `synthetic-${value}`;

			authLogger.log?.("info", `token=${hidden}`);
			authLogger.log?.(
				"warn",
				`Open https://app.example.test/reset?token=${hidden}&email=person@example.test).`,
			);
			authLogger.log?.(
				"warn",
				`Callbacks: /auth/callback?code=${hidden} and ../reset#token=${hidden}`,
			);
			authLogger.log?.("warn", "Visit https://app.example.test/login.");
			authLogger.log?.(
				"error",
				`token=${hidden} email=person@example.test callbackURL=https://app.example.test/auth`,
			);
			authLogger.log?.("error", new Error(`password=${hidden}`) as unknown as string);
			authLogger.log?.("error", { token: hidden } as unknown as string);
			authLogger.log?.("error", new Error("") as unknown as string);
			authLogger.log?.("error", null as unknown as string);
			authLogger.log?.("error", number as unknown as string);

			assert.deepEqual(warned, [
				"[better-auth] Open https://app.example.test/reset?[redacted-url-payload]).",
				"[better-auth] Callbacks: /auth/callback?[redacted-url-payload] and ../reset?[redacted-url-payload]",
				"[better-auth] Visit https://app.example.test/login.",
			]);
			assert.deepEqual(errors, [
				"[better-auth] token=[redacted] email=[redacted] callbackURL=[redacted]",
				"[better-auth] password=[redacted]",
				"[better-auth] [non-string auth log message]",
				"[better-auth] Error",
				"[better-auth] ",
				`[better-auth] ${number}`,
			]);
		}),
		{ seed: 261130 },
	);
});
