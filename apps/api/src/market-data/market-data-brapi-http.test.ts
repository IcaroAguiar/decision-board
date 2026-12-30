import assert from "node:assert/strict";
import test from "node:test";
import { manualMarketDataProviderName } from "@decision-board/market-data";
import { clearAuthRateLimits, jsonHeaders, signUpTestUser } from "../test/auth-test-user.js";
import { createTestApp, readJson } from "../test/http-test-app.js";
import {
	assertPriceSnapshotPayload,
	captureMarketDataEnv,
	clearMarketDataRefreshLimits,
	createAsset,
	restoreMarketDataEnv,
	TEST_EMAIL_PREFIX,
	uniqueTicker,
} from "../test/market-data-test-helpers.js";
import { createMockHttpServer, sendJson } from "../test/mock-http-server.js";
import type { PriceSnapshotResponse } from "./market-data.service.js";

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
		const snapshot: PriceSnapshotResponse = assertPriceSnapshotPayload(snapshotPayload);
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
