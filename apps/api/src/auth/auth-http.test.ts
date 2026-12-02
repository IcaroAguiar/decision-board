import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { clearAuthRateLimits } from "../test/auth-test-user.js";
import {
	createTestApp,
	getSetCookieHeaders,
	readJson,
	toCookieHeader,
} from "../test/http-test-app.js";
import { SESSION_TOKEN_COOKIE_NAME_FRAGMENT } from "./auth.constants.js";

test("supports Better Auth sign-up, session, API identity, and sign-out", async (context) => {
	const webOrigin = "https://app.example.test";
	process.env.BETTER_AUTH_URL = "https://auth.example.test";
	process.env.WEB_ORIGIN = webOrigin;
	process.env.NODE_ENV = "production";
	const errorLogs: string[] = [];
	context.mock.method(console, "error", (message: unknown) => errorLogs.push(String(message)));
	const { app, baseUrl } = await createTestApp();
	const email = `auth-${randomUUID()}@example.test`;
	const password = "correct horse battery staple";

	const { prisma } = await import("./prisma.client.js");

	try {
		await prisma.user.deleteMany({ where: { email } });
		await clearAuthRateLimits(prisma);

		const ok = await fetch(`${baseUrl}/auth/ok`);
		assert.equal(ok.status, 200);
		assert.deepEqual(await readJson(ok), { ok: true });

		const health = await fetch(`${baseUrl}/health`, { headers: { origin: webOrigin } });
		assert.equal(health.status, 200);
		assert.deepEqual(await readJson(health), { service: "decision-board-api", status: "ok" });
		assert.equal(health.headers.get("access-control-allow-origin"), webOrigin);
		assert.equal(health.headers.get("access-control-allow-credentials"), "true");

		const untrustedOrigin = "https://untrusted.example.test";
		const untrustedHealth = await fetch(`${baseUrl}/health`, {
			headers: { origin: untrustedOrigin },
		});
		assert.equal(untrustedHealth.status, 200);
		assert.equal(untrustedHealth.headers.has("access-control-allow-origin"), false);
		await untrustedHealth.arrayBuffer();

		const callbackMarker = "synthetic-callback-marker";
		const untrustedCallback = await fetch(`${baseUrl}/auth/sign-up/email`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: webOrigin },
			body: JSON.stringify({
				name: "Decision Board User",
				email,
				password,
				callbackURL: `${untrustedOrigin}/signup?reference=${callbackMarker}`,
			}),
		});
		assert.equal(untrustedCallback.status, 403);
		assert.equal((await untrustedCallback.text()).includes(callbackMarker), false);
		assert.ok(errorLogs.some((line) => line.includes("/signup?[redacted-url-payload]")));
		assert.ok(errorLogs.every((line) => !line.includes(callbackMarker)));
		assert.equal(await prisma.user.count({ where: { email } }), 0);
		await clearAuthRateLimits(prisma);

		const signUp = await fetch(`${baseUrl}/auth/sign-up/email`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: webOrigin,
				"x-forwarded-for": "203.0.113.10",
			},
			body: JSON.stringify({
				name: "Decision Board User",
				email,
				password,
			}),
		});
		assert.equal(signUp.status, 200);
		const signUpBody = await signUp.text();
		assert.equal(Number(signUp.headers.get("content-length")), Buffer.byteLength(signUpBody));
		const signUpPayload: unknown = JSON.parse(signUpBody);
		assertNoAuthTokenPayload(signUpPayload);

		const signUpCookies = getSetCookieHeaders(signUp);
		assert.ok(signUpCookies.length > 0);
		const sessionTokenCookie = signUpCookies.find((cookie) =>
			cookie.includes(`${SESSION_TOKEN_COOKIE_NAME_FRAGMENT}=`),
		);
		assert.ok(sessionTokenCookie);
		assert.match(sessionTokenCookie, /;\s*HttpOnly(?:;|$)/i);
		assert.match(sessionTokenCookie, /;\s*Secure(?:;|$)/i);
		assert.match(sessionTokenCookie, /;\s*SameSite=Lax(?:;|$)/i);
		assert.match(sessionTokenCookie, /;\s*Path=\/(?:;|$)/i);
		const signUpRateLimits = await prisma.rateLimit.findMany({
			where: {
				key: {
					contains: "/sign-up/email",
				},
			},
			select: {
				key: true,
			},
		});
		assert.ok(signUpRateLimits.length > 0);
		assert.ok(signUpRateLimits.every((entry) => entry.key.startsWith("127.0.0.1|")));

		const cookieHeader = toCookieHeader(signUpCookies);
		const session = await fetch(`${baseUrl}/auth/get-session`, {
			headers: {
				cookie: cookieHeader,
			},
		});
		assert.equal(session.status, 200);

		const sessionPayload = await readJson(session);
		assert.equal(typeof sessionPayload, "object");
		assert.notEqual(sessionPayload, null);
		assertNoAuthTokenPayload(sessionPayload);
		assert.equal((sessionPayload as { user?: { email?: string } }).user?.email, email);

		const me = await fetch(`${baseUrl}/me`, {
			headers: {
				cookie: cookieHeader,
			},
		});
		assert.equal(me.status, 200);
		assert.deepEqual(await readJson(me), {
			userId: (sessionPayload as { user: { id: string } }).user.id,
			email,
		});

		const dbSession = await prisma.session.findFirstOrThrow({
			where: {
				user: {
					email,
				},
			},
			select: {
				id: true,
			},
		});
		await prisma.session.update({
			where: {
				id: dbSession.id,
			},
			data: {
				expiresAt: new Date(Date.now() + 300_000),
			},
		});
		const refreshedMe = await fetch(`${baseUrl}/me`, {
			headers: {
				cookie: toCookieHeader([sessionTokenCookie]),
			},
		});
		assert.equal(refreshedMe.status, 200);
		assert.deepEqual(await readJson(refreshedMe), {
			userId: (sessionPayload as { user: { id: string } }).user.id,
			email,
		});
		const refreshedCookies = getSetCookieHeaders(refreshedMe);
		assert.ok(
			refreshedCookies.some((cookie) => cookie.includes(SESSION_TOKEN_COOKIE_NAME_FRAGMENT)),
		);

		const deniedSignOut = await fetch(`${baseUrl}/auth/sign-out`, {
			method: "POST",
			headers: { cookie: cookieHeader, origin: untrustedOrigin },
		});
		assert.equal(deniedSignOut.status, 403);
		assert.equal(deniedSignOut.headers.has("access-control-allow-origin"), false);
		await deniedSignOut.arrayBuffer();
		assert.equal(await prisma.session.count({ where: { user: { email } } }), 1);

		const signOut = await fetch(`${baseUrl}/auth/sign-out`, {
			method: "POST",
			headers: {
				cookie: cookieHeader,
				origin: webOrigin,
			},
		});
		assert.equal(signOut.status, 200);
		assert.deepEqual(await readJson(signOut), { success: true });

		const meAfterSignOut = await fetch(`${baseUrl}/me`, {
			headers: {
				cookie: cookieHeader,
			},
		});
		assert.equal(meAfterSignOut.status, 401);

		const signIn = await fetch(`${baseUrl}/auth/sign-in/email`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: webOrigin,
			},
			body: JSON.stringify({
				email,
				password,
			}),
		});
		const signInPayload = await readJson(signIn);
		assert.equal(signIn.status, 200, JSON.stringify(signInPayload));
		assertNoAuthTokenPayload(signInPayload);

		const signInCookies = getSetCookieHeaders(signIn);
		assert.ok(signInCookies.length > 0);
		const meAfterSignIn = await fetch(`${baseUrl}/me`, {
			headers: {
				cookie: toCookieHeader(signInCookies),
			},
		});
		assert.equal(meAfterSignIn.status, 200);
		const sessionAfterSignIn = await prisma.session.findFirstOrThrow({
			where: { user: { email } },
			select: { id: true },
		});
		await prisma.session.update({
			where: { id: sessionAfterSignIn.id },
			data: { expiresAt: new Date(Date.now() - 1_000) },
		});
		const expiredMe = await fetch(`${baseUrl}/me`, {
			headers: { cookie: toCookieHeader(signInCookies) },
		});
		assert.equal(expiredMe.status, 401);

		// Better Auth applies its three-request sign-in limit before creating another session.
		for (const expected of [200, 200, 429]) {
			const response = await fetch(`${baseUrl}/auth/sign-in/email`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: webOrigin,
					"x-forwarded-for": "203.0.113.11",
				},
				body: JSON.stringify({ email, password }),
			});
			assert.equal(response.status, expected);
			if (response.status === 429) {
				assert.ok(Number(response.headers.get("x-retry-after")) > 0);
				assert.equal(getSetCookieHeaders(response).length, 0);
				assert.equal(
					await prisma.session.count({ where: { user: { email }, expiresAt: { gt: new Date() } } }),
					2,
				);
			}
			await response.arrayBuffer();
		}
	} finally {
		await prisma.user.deleteMany({ where: { email } });
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

function assertNoAuthTokenPayload(payload: unknown): void {
	if (Array.isArray(payload)) {
		for (const value of payload) {
			assertNoAuthTokenPayload(value);
		}
		return;
	}

	if (!payload || typeof payload !== "object") {
		return;
	}

	for (const [key, value] of Object.entries(payload)) {
		assert.notEqual(key, "token");
		assertNoAuthTokenPayload(value);
	}
}
