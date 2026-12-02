import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { ReportEnvelope } from "@decision-board/reports";
import { clearAuthRateLimits, jsonHeaders, signUpTestUser } from "../test/auth-test-user.js";
import { createTestApp } from "../test/http-test-app.js";

async function portfolioScenario(t: TestContext) {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await clearAuthRateLimits(prisma);
	const user = await signUpTestUser(baseUrl, "report-valuation");
	const portfolio = await prisma.portfolio.create({
		data: { userId: user.userId, name: "Carteira sintética", baseCurrency: "BRL" },
	});
	const assets = await Promise.all(
		["BRL", "USD"].map((currency) =>
			prisma.asset.create({
				data: {
					ticker: `SINT${randomUUID().slice(0, 8)}`,
					name: "Ativo sintético",
					assetType: "STOCK",
					riskCategory: "OTHER",
					currency,
				},
			}),
		),
	);
	const [domestic, foreign] = assets;
	assert.ok(domestic && foreign);
	t.after(async () => {
		try {
			await prisma.user.delete({ where: { id: user.userId } });
			await prisma.asset.deleteMany({ where: { id: { in: assets.map(({ id }) => id) } } });
			await clearAuthRateLimits(prisma);
		} finally {
			await app.close();
			await prisma.$disconnect();
		}
	});
	const position = {
		userId: user.userId,
		portfolioId: portfolio.id,
		assetId: domestic.id,
		quantity: "1",
	};
	const cash = {
		userId: user.userId,
		portfolioId: portfolio.id,
		name: "Caixa sintético",
		type: "CDB",
		balance: "5",
	};
	const reports = `${baseUrl}/portfolios/${portfolio.id}/reports`;

	return {
		prisma,
		position,
		cash,
		foreign,
		async read(path = "current.json"): Promise<ReportEnvelope> {
			const response = await fetch(`${reports}/${path}`, { headers: jsonHeaders(user) });
			assert.equal(response.status, 200);
			return response.json() as Promise<ReportEnvelope>;
		},
		async save() {
			const response = await fetch(reports, {
				method: "POST",
				headers: jsonHeaders(user),
				body: "{}",
			});
			assert.equal(response.status, 201);
			return ((await response.json()) as { id: string }).id;
		},
	};
}

test("reports the known subtotal but withholds totals and allocation when a price or exchange rate is missing", async (t) => {
	const scenario = await portfolioScenario(t);
	await scenario.prisma.position.createMany({
		data: [
			{ ...scenario.position, manualCurrentPrice: "10" },
			{ ...scenario.position, manualCurrentPrice: "0" },
		],
	});
	await scenario.prisma.cashAccount.create({ data: scenario.cash });
	const complete = await scenario.read();
	assert.equal(complete.portfolio.totalValue, 15);
	assert.equal(complete.portfolio.positionsValue, 10);
	assert.equal(complete.allocation.estimatedDividends, null);

	await scenario.prisma.position.createMany({
		data: [
			{ ...scenario.position, manualCurrentPrice: null },
			{ ...scenario.position, assetId: scenario.foreign.id, manualCurrentPrice: "100" },
		],
	});

	const partial = await scenario.read();
	assert.equal(partial.portfolio.totalValue, null);
	assert.equal(partial.portfolio.positionsValue, null);
	assert.equal(partial.portfolio.cashValue, 5);
	assert.deepEqual(partial.portfolio.valuation, {
		status: "partial",
		knownSubtotal: 15,
		reasons: ["price_missing", "exchange_rate_missing"],
	});
	assert.ok(
		partial.positions.some(
			(row) => row && typeof row === "object" && "currency" in row && row.currency === "USD",
		),
	);
	assert.equal(partial.allocation.byAsset, null);
	assert.equal(partial.allocation.byRiskCategory, null);
	assert.equal(partial.allocation.bySegment, null);

	const saved = await scenario.read(`${await scenario.save()}.json`);
	assert.deepEqual(saved.portfolio.valuation, partial.portfolio.valuation);
	assert.equal(saved.portfolio.totalValue, null);
});

test("shows actual record counts when the report caps its displayed positions and cash accounts", async (t) => {
	const scenario = await portfolioScenario(t);
	await scenario.prisma.position.createMany({
		data: Array.from({ length: 201 }, () => ({ ...scenario.position, manualCurrentPrice: "1" })),
	});
	await scenario.prisma.cashAccount.createMany({
		data: Array.from({ length: 202 }, () => ({ ...scenario.cash, balance: "1" })),
	});

	const report = await scenario.read();
	assert.equal(report.positions.length, 200);
	assert.equal(report.portfolio.positionCount, 201);
	assert.equal(report.portfolio.cashAccountCount, 202);
	assert.equal(report.portfolio.totalValue, null);
	assert.equal(report.cash.totalValue, null);
	assert.deepEqual(report.portfolio.valuation, {
		status: "partial",
		knownSubtotal: 400,
		reasons: ["positions_truncated", "cash_accounts_truncated"],
	});
});
