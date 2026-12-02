import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import test, { type TestContext } from "node:test";
import { BrapiMarketDataProvider, MarketDataProviderError } from "./index.js";

async function providerFor(t: TestContext, handler: RequestListener, timeoutMs = 1_000) {
	const server = createServer(handler).listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	t.after(
		() =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			}),
	);
	return new BrapiMarketDataProvider({ baseUrl: `http://127.0.0.1:${address.port}`, timeoutMs });
}

const observation = {
	symbol: "SINT3",
	regularMarketPrice: 42.01,
	regularMarketTime: "2026-05-17T13:00:00.000Z",
	currency: "BRL",
};

test("keeps upstream payloads out of errors when JSON parsing fails", async (t) => {
	const provider = await providerFor(t, (_req, res) => {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end("SENTINELA_DO_FORNECEDOR");
	});
	await assert.rejects(
		() => provider.getQuote("SINT3"),
		(error) =>
			error instanceof MarketDataProviderError &&
			error.code === "BRAPI_INVALID_RESPONSE" &&
			!error.message.includes("SENTINELA_DO_FORNECEDOR"),
	);
});

test("the quote deadline also covers the response body", async (t) => {
	const provider = await providerFor(
		t,
		(_req, res) => {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.flushHeaders();
			const timer = setTimeout(() => res.end(JSON.stringify({ results: [observation] })), 700);
			res.on("close", () => clearTimeout(timer));
		},
		300,
	);

	await assert.rejects(() => provider.getQuote("SINT3"), { code: "BRAPI_TIMEOUT" });
});

test("never gives a price an observation date or currency the provider omitted", async (t) => {
	let body: unknown = observation;
	const provider = await providerFor(t, (_req, res) => {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ results: [body] }));
	});

	const valid = await provider.getQuote("SINT3");
	assert.equal(valid?.capturedAt.toISOString(), observation.regularMarketTime);
	assert.equal(valid?.currency, "BRL");

	for (const unsupported of [
		{ ...observation, regularMarketTime: undefined },
		{ ...observation, regularMarketTime: "sem-data" },
		{ ...observation, currency: undefined },
	]) {
		body = unsupported;
		await assert.rejects(() => provider.getQuote("SINT3"), { code: "BRAPI_INVALID_RESPONSE" });
	}
});
