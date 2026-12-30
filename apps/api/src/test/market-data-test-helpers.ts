import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { jsonHeaders, type TestUser } from "./auth-test-user.js";
import { readJson } from "./http-test-app.js";

export const TEST_EMAIL_PREFIX = "test-market-data-";

export interface MarketDataEnvSnapshot {
	BRAPI_API_BASE_URL: string | undefined;
	BRAPI_TIMEOUT_MS: string | undefined;
	BRAPI_TOKEN: string | undefined;
	MARKET_DATA_PROVIDER: string | undefined;
}

export interface AssetPayload {
	id: string;
	ticker: string;
	currency: string;
}

export interface PriceSnapshotPayload {
	id: string;
	assetId: string;
	price: string;
	currency: string;
	provider: string;
	capturedAt: string;
	createdAt: string;
}

export function uniqueTicker(prefix: string): string {
	return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 8)}`.toUpperCase();
}

export async function createAsset(
	baseUrl: string,
	user: TestUser,
	ticker: string,
): Promise<AssetPayload> {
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

export function assertPriceSnapshotPayload(payload: unknown): PriceSnapshotPayload {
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

export function assertPriceSnapshotListPayload(payload: unknown): PriceSnapshotPayload[] {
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

export function captureMarketDataEnv(): MarketDataEnvSnapshot {
	return {
		BRAPI_API_BASE_URL: process.env.BRAPI_API_BASE_URL,
		BRAPI_TIMEOUT_MS: process.env.BRAPI_TIMEOUT_MS,
		BRAPI_TOKEN: process.env.BRAPI_TOKEN,
		MARKET_DATA_PROVIDER: process.env.MARKET_DATA_PROVIDER,
	};
}

export function restoreMarketDataEnv(snapshot: MarketDataEnvSnapshot): void {
	for (const [key, value] of Object.entries(snapshot)) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
}

export async function clearMarketDataRefreshLimits(prisma: {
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
