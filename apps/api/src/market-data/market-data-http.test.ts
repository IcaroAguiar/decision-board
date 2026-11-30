import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { manualMarketDataProviderName } from "@decision-board/market-data";
import {
	clearAuthRateLimits,
	jsonHeaders,
	signUpTestUser,
	type TestUser,
} from "../test/auth-test-user.js";
import { createTestApp, readJson } from "../test/http-test-app.js";
import { createMockHttpServer, sendJson } from "../test/mock-http-server.js";

const TEST_EMAIL_PREFIX = "test-market-data-";

interface MarketDataEnvSnapshot {
	BRAPI_API_BASE_URL: string | undefined;
	BRAPI_TIMEOUT_MS: string | undefined;
	BRAPI_TOKEN: string | undefined;
	MARKET_DATA_PROVIDER: string | undefined;
}

interface AssetPayload {
	id: string;
	ticker: string;
	currency: string;
}

interface PriceSnapshotPayload {
	id: string;
	assetId: string;
	price: string;
	currency: string;
	provider: string;
	capturedAt: string;
	createdAt: string;
}

function uniqueTicker(prefix: string): string {
	return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 8)}`.toUpperCase();
}

async function createAsset(baseUrl: string, user: TestUser, ticker: string): Promise<AssetPayload> {
	const response = await fetch(`${baseUrl}/assets`, {
		method: "POST",
		headers: jsonHeaders(user),
		body: JSON.stringify({
			ticker,
			name: `${ticker} Asset`,
			assetType: "fii",
			riskCategory: "paper",
			currency: "brl",
		}),
	});
	const payload = await readJson(response);
	assert.equal(response.status, 201, JSON.stringify(payload));
	assert.ok(isRecord(payload));
	assert.equal(typeof payload.id, "string");
	assert.equal(payload.ticker, ticker);
	assert.equal(payload.currency, "BRL");

	return {
		id: readStringField(payload, "id"),
		ticker: readStringField(payload, "ticker"),
		currency: readStringField(payload, "currency"),
	};
}

function assertPriceSnapshotPayload(payload: unknown): PriceSnapshotPayload {
	assert.ok(isRecord(payload));
	assert.equal(typeof payload.id, "string");
	assert.equal(typeof payload.assetId, "string");
	assert.equal(typeof payload.price, "string");
	assert.equal(typeof payload.currency, "string");
	assert.equal(typeof payload.provider, "string");
	assert.equal(typeof payload.capturedAt, "string");
	assert.equal(typeof payload.createdAt, "string");
	assert.equal("userId" in payload, false);
	assert.equal("rawPayloadJson" in payload, false);

	return {
		id: readStringField(payload, "id"),
		assetId: readStringField(payload, "assetId"),
		price: readStringField(payload, "price"),
		currency: readStringField(payload, "currency"),
		provider: readStringField(payload, "provider"),
		capturedAt: readStringField(payload, "capturedAt"),
		createdAt: readStringField(payload, "createdAt"),
	};
}

function assertPriceSnapshotListPayload(payload: unknown): PriceSnapshotPayload[] {
	assert.ok(Array.isArray(payload));
	return payload.map(assertPriceSnapshotPayload);
}

function isRecord(payload: unknown): payload is Record<string, unknown> {
	return Boolean(payload && typeof payload === "object" && !Array.isArray(payload));
}

function readStringField(payload: Record<string, unknown>, field: string): string {
	const value = payload[field];
	if (typeof value !== "string") {
		assert.fail(`${field} must be a string`);
	}

	return value;
}

function captureMarketDataEnv(): MarketDataEnvSnapshot {
	return {
		BRAPI_API_BASE_URL: process.env.BRAPI_API_BASE_URL,
		BRAPI_TIMEOUT_MS: process.env.BRAPI_TIMEOUT_MS,
		BRAPI_TOKEN: process.env.BRAPI_TOKEN,
		MARKET_DATA_PROVIDER: process.env.MARKET_DATA_PROVIDER,
	};
}

function restoreMarketDataEnv(snapshot: MarketDataEnvSnapshot): void {
	for (const [key, value] of Object.entries(snapshot)) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
}

async function clearMarketDataRefreshLimits(prisma: {
	rateLimit: {
		deleteMany(args: { where: { key: { startsWith: string } } }): Promise<unknown>;
	};
}): Promise<void> {
	await prisma.rateLimit.deleteMany({
		where: {
			key: {
				startsWith: "market-data-refresh:",
			},
		},
	});
}

test("requires authentication and validates manual price snapshot DTOs", async () => {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	const user = await signUpTestUser(baseUrl, "market-data-validation");
	const ticker = uniqueTicker("MDV");
	const asset = await createAsset(baseUrl, user, ticker);

	try {
		const anonymousCreate = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
			},
			body: JSON.stringify({ price: "100.25" }),
		});
		assert.equal(anonymousCreate.status, 401);

		const unknownField = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({
				price: "100.25",
				userId: user.userId,
			}),
		});
		assert.equal(unknownField.status, 400);

		const invalidPrice = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "0" }),
		});
		assert.equal(invalidPrice.status, 400);

		const invalidCurrency = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "100.25", currency: "BRL1" }),
		});
		assert.equal(invalidCurrency.status, 400);

		const mismatchedCurrency = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "100.25", currency: "USD" }),
		});
		assert.equal(mismatchedCurrency.status, 400);

		const invalidTimestamp = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "100.25", capturedAt: "2026-05-17" }),
		});
		assert.equal(invalidTimestamp.status, 400);

		const invalidAssetId = await fetch(`${baseUrl}/assets/not-a-uuid/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "100.25" }),
		});
		assert.equal(invalidAssetId.status, 400);

		const missingAsset = await fetch(`${baseUrl}/assets/${randomUUID()}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({ price: "100.25" }),
		});
		assert.equal(missingAsset.status, 404);

		const invalidLimit = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots?limit=200`, {
			headers: jsonHeaders(user),
		});
		assert.equal(invalidLimit.status, 400);
	} finally {
		await prisma.user.deleteMany({ where: { email: user.email } });
		await prisma.asset.deleteMany({ where: { ticker } });
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

test("saves manual price snapshots and keeps user histories isolated", async () => {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	const userA = await signUpTestUser(baseUrl, "market-data-user-a");
	const userB = await signUpTestUser(baseUrl, "market-data-user-b");
	const ticker = uniqueTicker("MDI");
	const asset = await createAsset(baseUrl, userA, ticker);

	try {
		const createForA = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(userA),
			body: JSON.stringify({
				price: "100.25",
				capturedAt: "2026-05-17T12:00:00.000Z",
			}),
		});
		const snapshotForA = assertPriceSnapshotPayload(await readJson(createForA));
		assert.equal(createForA.status, 201);
		assert.equal(snapshotForA.assetId, asset.id);
		assert.equal(snapshotForA.price, "100.25");
		assert.equal(snapshotForA.currency, "BRL");
		assert.equal(snapshotForA.provider, manualMarketDataProviderName);
		assert.equal(snapshotForA.capturedAt, "2026-05-17T12:00:00.000Z");

		const listForA = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			headers: jsonHeaders(userA),
		});
		assert.deepEqual(
			assertPriceSnapshotListPayload(await readJson(listForA)).map((snapshot) => snapshot.id),
			[snapshotForA.id],
		);

		const emptyListForB = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			headers: jsonHeaders(userB),
		});
		assert.deepEqual(assertPriceSnapshotListPayload(await readJson(emptyListForB)), []);

		const createForB = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(userB),
			body: JSON.stringify({
				price: "101.00",
				capturedAt: "2026-05-18T12:00:00.000Z",
			}),
		});
		const snapshotForB = assertPriceSnapshotPayload(await readJson(createForB));
		assert.equal(createForB.status, 201);
		assert.equal(snapshotForB.price, "101");

		const refreshedListForA = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			headers: jsonHeaders(userA),
		});
		assert.deepEqual(
			assertPriceSnapshotListPayload(await readJson(refreshedListForA)).map(
				(snapshot) => snapshot.id,
			),
			[snapshotForA.id],
		);
	} finally {
		await prisma.user.deleteMany({
			where: {
				email: {
					in: [userA.email, userB.email],
				},
			},
		});
		await prisma.asset.deleteMany({ where: { ticker } });
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

test("refreshes a price snapshot from brapi when the optional provider is enabled", async (context) => {
	const env = captureMarketDataEnv();
	const providerCalls: Array<{ authorization: string | undefined; url: string | undefined }> = [];
	const brapi = await createMockHttpServer((request, response) => {
		providerCalls.push({ authorization: request.headers.authorization, url: request.url });
		const ticker = request.url?.split("/").at(-1);

		sendJson(response, 200, {
			results: [
				{
					symbol: ticker,
					regularMarketPrice: 123.45,
					regularMarketTime: "2026-05-17T13:00:00.000Z",
					currency: "BRL",
					privateProviderField: "synthetic-upstream-only-marker",
				},
			],
		});
	});

	process.env.MARKET_DATA_PROVIDER = "brapi";
	process.env.BRAPI_API_BASE_URL = brapi.baseUrl;
	process.env.BRAPI_TIMEOUT_MS = "1000";
	process.env.BRAPI_TOKEN = ["unit", "test", "value"].join("-");

	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	await clearMarketDataRefreshLimits(prisma);
	const user = await signUpTestUser(baseUrl, "market-data-brapi");
	const otherUser = await signUpTestUser(baseUrl, "market-data-brapi-other");
	const asset = await createAsset(baseUrl, user, "MDP12345");
	const otherAsset = await createAsset(baseUrl, user, "MDP67890");

	try {
		const refreshUrl = `${baseUrl}/assets/${asset.id}/price-snapshots/refresh`;
		const windowMidpoint = Math.floor(Date.now() / 60_000) * 60_000 + 30_000;
		context.mock.method(Date, "now", () => windowMidpoint);
		const [first, second] = await Promise.all([
			fetch(refreshUrl, { method: "POST", headers: jsonHeaders(user) }),
			fetch(refreshUrl, { method: "POST", headers: jsonHeaders(user) }),
		]);
		assert.deepEqual([first.status, second.status].sort(), [201, 409]);
		const [refresh, limitedRefresh] = first.status === 201 ? [first, second] : [second, first];
		await limitedRefresh.arrayBuffer();
		const snapshotPayload = await readJson(refresh);
		const snapshot = assertPriceSnapshotPayload(snapshotPayload);
		assert.doesNotMatch(
			JSON.stringify(snapshotPayload),
			/rawPayload|synthetic-upstream-only-marker|unit-test-value/,
		);
		assert.equal(snapshot.assetId, asset.id);
		assert.equal(snapshot.price, "123.45");
		assert.equal(snapshot.currency, "BRL");
		assert.equal(snapshot.provider, "brapi");
		assert.equal(snapshot.capturedAt, "2026-05-17T13:00:00.000Z");
		assert.deepEqual(providerCalls, [
			{ authorization: "Bearer unit-test-value", url: "/api/quote/MDP12345" },
		]);

		const storedSnapshot = await prisma.priceSnapshot.findUniqueOrThrow({
			where: {
				id: snapshot.id,
			},
		});
		assert.equal(storedSnapshot.userId, user.userId);
		assert.deepEqual(storedSnapshot.rawPayloadJson, {
			symbol: "MDP12345",
			regularMarketPrice: 123.45,
			regularMarketTime: "2026-05-17T13:00:00.000Z",
			currency: "BRL",
		});

		assert.equal(
			await prisma.priceSnapshot.count({ where: { userId: user.userId, assetId: asset.id } }),
			1,
		);
		for (const [session, assetId] of [
			[otherUser, asset.id],
			[user, otherAsset.id],
		] as const) {
			const independentRefresh = await fetch(
				`${baseUrl}/assets/${assetId}/price-snapshots/refresh`,
				{
					method: "POST",
					headers: jsonHeaders(session),
				},
			);
			assert.equal(independentRefresh.status, 201);
			const independentSnapshot = assertPriceSnapshotPayload(await readJson(independentRefresh));
			assert.equal(independentSnapshot.assetId, assetId);
			assert.equal(
				await prisma.priceSnapshot.count({ where: { userId: session.userId, assetId } }),
				1,
			);
		}
	} finally {
		await prisma.user.deleteMany({ where: { email: { in: [user.email, otherUser.email] } } });
		await prisma.asset.deleteMany({ where: { id: { in: [asset.id, otherAsset.id] } } });
		await clearMarketDataRefreshLimits(prisma);
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
		await brapi.close();
		restoreMarketDataEnv(env);
	}
});

test("keeps manual snapshots available when brapi is disabled", async () => {
	const env = captureMarketDataEnv();
	delete process.env.BRAPI_API_BASE_URL;
	delete process.env.BRAPI_TOKEN;
	process.env.MARKET_DATA_PROVIDER = "manual";

	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	await clearMarketDataRefreshLimits(prisma);
	const user = await signUpTestUser(baseUrl, "market-data-provider-disabled");
	const asset = await createAsset(baseUrl, user, uniqueTicker("MDD"));

	try {
		const disabledRefresh = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots/refresh`, {
			method: "POST",
			headers: jsonHeaders(user),
		});
		assert.equal(disabledRefresh.status, 503);

		const manualCreate = await fetch(`${baseUrl}/assets/${asset.id}/price-snapshots`, {
			method: "POST",
			headers: jsonHeaders(user),
			body: JSON.stringify({
				price: "77.77",
				capturedAt: "2026-05-17T14:00:00.000Z",
			}),
		});
		const snapshot = assertPriceSnapshotPayload(await readJson(manualCreate));
		assert.equal(manualCreate.status, 201);
		assert.equal(snapshot.provider, manualMarketDataProviderName);
		assert.equal(snapshot.price, "77.77");
	} finally {
		await prisma.user.deleteMany({ where: { email: user.email } });
		await prisma.asset.deleteMany({ where: { ticker: asset.ticker } });
		await clearMarketDataRefreshLimits(prisma);
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
		restoreMarketDataEnv(env);
	}
});

test("keeps provider errors opaque and preserves existing manual snapshots", async () => {
	const env = captureMarketDataEnv();
	const providerMarker = "synthetic-upstream-error-marker";
	const upstream = [
		{
			ticker: "MDM12345",
			status: 200,
			body: { results: [{ symbol: "OTHER123", regularMarketPrice: 123.45, currency: "BRL" }] },
			expected: 502,
		},
		{
			ticker: "MDC12345",
			status: 200,
			body: { results: [{ symbol: "MDC12345", regularMarketPrice: 123.45, currency: "USD" }] },
			expected: 502,
		},
		{ ticker: "MDN12345", status: 200, body: { results: [] }, expected: 404 },
		{ ticker: "MDE12345", status: 503, body: { error: providerMarker }, expected: 502 },
	];
	const brapi = await createMockHttpServer((request, response) => {
		const fixture = upstream.find(({ ticker }) => request.url === `/api/quote/${ticker}`);
		if (!fixture) {
			sendJson(response, 400, {});
			return;
		}
		sendJson(response, fixture.status, fixture.body);
	});

	process.env.MARKET_DATA_PROVIDER = "brapi";
	process.env.BRAPI_API_BASE_URL = brapi.baseUrl;
	process.env.BRAPI_TIMEOUT_MS = "1000";
	delete process.env.BRAPI_TOKEN;

	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	await clearMarketDataRefreshLimits(prisma);
	const user = await signUpTestUser(baseUrl, "market-data-brapi-mismatch");

	try {
		for (const { ticker, expected } of upstream) {
			const asset = await createAsset(baseUrl, user, ticker);
			const snapshotsUrl = `${baseUrl}/assets/${asset.id}/price-snapshots`;
			const manual = await fetch(snapshotsUrl, {
				method: "POST",
				headers: jsonHeaders(user),
				body: JSON.stringify({ price: "77.77" }),
			});
			assert.equal(manual.status, 201);
			const original = assertPriceSnapshotPayload(await readJson(manual));
			const refresh = await fetch(`${snapshotsUrl}/refresh`, {
				method: "POST",
				headers: jsonHeaders(user),
			});
			assert.equal(refresh.status, expected, ticker);
			const errorBody = await refresh.text();
			assert.equal(errorBody.includes(providerMarker), false);
			assert.equal(errorBody.includes(brapi.baseUrl), false);
			const snapshots = await prisma.priceSnapshot.findMany({
				where: { userId: user.userId, assetId: asset.id },
				select: { id: true, price: true, provider: true },
			});
			assert.deepEqual(
				snapshots.map(({ id, price, provider }) => ({
					id,
					price: price.toString(),
					provider,
				})),
				[{ id: original.id, price: "77.77", provider: manualMarketDataProviderName }],
			);
		}
	} finally {
		await prisma.user.deleteMany({ where: { email: user.email } });
		await prisma.asset.deleteMany({
			where: { ticker: { in: upstream.map(({ ticker }) => ticker) } },
		});
		await clearMarketDataRefreshLimits(prisma);
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
		await brapi.close();
		restoreMarketDataEnv(env);
	}
});
