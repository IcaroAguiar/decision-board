import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import test, { type TestContext } from "node:test";
import { BrapiMarketDataProvider, MarketDataProviderError } from "./index.js";

async function serveQuote(t: TestContext, handler: RequestListener) {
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
	return `http://127.0.0.1:${address.port}`;
}

test("reads several tickers over HTTP without a token and keeps only normalized quote fields", async (t) => {
	const received: Array<{ url?: string; authorization?: string }> = [];
	const capture = "2026-05-17T12:00:00.000Z";
	const baseUrl = await serveQuote(t, (req, res) => {
		received.push({ url: req.url, authorization: req.headers.authorization });
		res.setHeader("Content-Type", "application/json");
		res.end(
			JSON.stringify({
				results: [
					{
						symbol: "SINT3",
						regularMarketPrice: 31.1,
						regularMarketTime: capture,
						currency: "BRL",
						ignored: "sentinela",
					},
					{
						symbol: "SINT4",
						regularMarketPrice: 62.42,
						regularMarketTime: capture,
						currency: "BRL",
					},
				],
			}),
		);
	});

	const provider = new BrapiMarketDataProvider({ baseUrl });
	const quotes = await provider.getQuotes(["sint3", "sint4"]);
	assert.deepEqual(
		quotes.map(({ ticker, price, capturedAt, rawPayload }) => ({
			ticker,
			price,
			capturedAt: capturedAt.toISOString(),
			fields: Object.keys(rawPayload ?? {}).sort(),
		})),
		[
			{
				ticker: "SINT3",
				price: "31.1",
				capturedAt: capture,
				fields: ["currency", "regularMarketPrice", "regularMarketTime", "symbol"],
			},
			{
				ticker: "SINT4",
				price: "62.42",
				capturedAt: capture,
				fields: ["currency", "regularMarketPrice", "regularMarketTime", "symbol"],
			},
		],
	);
	assert.deepEqual(received, [{ url: "/api/quote/SINT3,SINT4", authorization: undefined }]);
});

test("blocks an invalid ticker before HTTP and returns an opaque error for a provider refusal", async (t) => {
	let requests = 0;
	const baseUrl = await serveQuote(t, (_req, res) => {
		requests++;
		res.writeHead(429, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ message: "SENTINELA_INTERNA" }));
	});
	const provider = new BrapiMarketDataProvider({ baseUrl });

	await assert.rejects(
		() => provider.getQuote("SINT3,SINT4"),
		(error) => error instanceof MarketDataProviderError && error.code === "BRAPI_INVALID_TICKER",
	);
	assert.equal(requests, 0);
	await assert.rejects(
		() => provider.getQuote("SINT3"),
		(error) =>
			error instanceof MarketDataProviderError &&
			error.code === "BRAPI_REQUEST_FAILED" &&
			error.status === 429 &&
			!error.message.includes("SENTINELA_INTERNA"),
	);
	assert.equal(requests, 1);
	assert.throws(() => new BrapiMarketDataProvider({ baseUrl: "http://example.test" }), {
		code: "BRAPI_INVALID_BASE_URL",
	});
});
