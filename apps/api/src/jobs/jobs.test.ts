import assert from "node:assert/strict";
import test from "node:test";
import { strategyIds } from "@decision-board/types";
import { PgBoss } from "pg-boss";
import {
	clearAuthRateLimits,
	jsonHeaders,
	signUpTestUser,
	type TestUser,
} from "../test/auth-test-user.js";
import { configureTestEnvironment, createTestApp, readJson } from "../test/http-test-app.js";
import { jobNames, reportRecommendationReasons } from "./job-names.js";
import { JobsRepository, toCycleMonthDate } from "./jobs.repository.js";
import { JobsService } from "./jobs.service.js";

const TEST_EMAIL_PREFIX = "test-jobs-";
const UNKNOWN_STRATEGY_ID = "retired_strategy";

interface PortfolioPayload {
	id: string;
}

interface ContributionPlanPayload {
	id: string;
}

interface ContributionPlanOptions {
	amount?: string;
	startsAt?: string;
	endsAt?: string | null;
	isActive?: boolean;
	defaultStrategyId?: string;
}

async function createPortfolio(
	baseUrl: string,
	user: TestUser,
	name: string,
): Promise<PortfolioPayload> {
	const response = await fetch(`${baseUrl}/portfolios`, {
		method: "POST",
		headers: jsonHeaders(user),
		body: JSON.stringify({ name }),
	});
	const payload = await readJson(response);
	assert.equal(response.status, 201, JSON.stringify(payload));
	assert.ok(isRecord(payload));
	assert.equal(typeof payload.id, "string");

	return payload as unknown as PortfolioPayload;
}

async function createContributionPlan(
	baseUrl: string,
	user: TestUser,
	portfolioId: string,
	options: ContributionPlanOptions = {},
): Promise<ContributionPlanPayload> {
	const body: Record<string, unknown> = {
		amount: options.amount ?? "1000",
		frequency: "monthly",
		dayOfMonth: 10,
		startsAt: options.startsAt ?? "2099-01-01",
		isActive: options.isActive,
		defaultStrategyId: options.defaultStrategyId ?? strategyIds.balancedGrowth,
	};

	if (options.endsAt !== undefined) {
		body.endsAt = options.endsAt;
	}

	const response = await fetch(`${baseUrl}/portfolios/${portfolioId}/contribution-plans`, {
		method: "POST",
		headers: jsonHeaders(user),
		body: JSON.stringify(body),
	});
	const payload = await readJson(response);
	assert.equal(response.status, 201, JSON.stringify(payload));
	assert.ok(isRecord(payload));
	assert.equal(typeof payload.id, "string");

	return payload as unknown as ContributionPlanPayload;
}

function isRecord(payload: unknown): payload is Record<string, unknown> {
	return Boolean(payload && typeof payload === "object" && !Array.isArray(payload));
}

test("queues each monthly cycle and report due check once per key in Postgres", async (t) => {
	configureTestEnvironment();
	const jobs = new JobsService(new JobsRepository());
	const { prisma } = await import("../auth/prisma.client.js");
	const connectionString = process.env.DATABASE_URL;
	assert.ok(connectionString);
	const queue = new PgBoss({
		connectionString,
		schema: "pgboss",
		schedule: false,
		supervise: false,
	});
	let cycleJobId: string | null = null;
	let reportJobId: string | null = null;

	try {
		await jobs.start({ registerWorkers: false, registerSchedules: false });
		await queue.start();
		const cycle = { cycleMonth: "2099-05" };
		const report = { now: "2099-06-15T12:34:56.000Z" };
		cycleJobId = await jobs.enqueueCreateMonthlyContributionCycles(cycle);
		reportJobId = await jobs.enqueueCheckReportDue(report);
		assert.ok(cycleJobId);
		assert.ok(reportJobId);
		assert.equal(await jobs.enqueueCreateMonthlyContributionCycles(cycle), null);
		assert.equal(await jobs.enqueueCheckReportDue(report), null);
		assert.deepEqual(
			(await queue.getJobById(jobNames.createMonthlyContributionCycles, cycleJobId))?.data,
			cycle,
		);
		assert.deepEqual((await queue.getJobById(jobNames.checkReportDue, reportJobId))?.data, report);

		const events: string[] = [];
		const capture = t.mock.method(console, "error", (message: unknown) =>
			events.push(String(message)),
		);
		const serviceQueue = Reflect.get(jobs, "boss");
		assert.ok(serviceQueue instanceof PgBoss);
		serviceQueue.emit("error", new Error(`Falha sintética de conexão ${connectionString}`));
		capture.mock.restore();
		assert.equal(events.length, 1);
		const log = JSON.parse(events[0] ?? "{}");
		assert.equal(log.event, "pg_boss_error");
		assert.ok(log.error.includes("[redacted-database-url]"));
		assert.ok(!log.error.includes(connectionString));
	} finally {
		try {
			if (cycleJobId) await queue.deleteJob(jobNames.createMonthlyContributionCycles, cycleJobId);
			if (reportJobId) await queue.deleteJob(jobNames.checkReportDue, reportJobId);
		} finally {
			await Promise.all([queue.stop(), jobs.stop(), prisma.$disconnect()]);
		}
	}
});

test("creates monthly contribution cycles idempotently from active plans", async () => {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	const userA = await signUpTestUser(baseUrl, "jobs-cycle-a");
	const userB = await signUpTestUser(baseUrl, "jobs-cycle-b");
	const portfolioA = await createPortfolio(baseUrl, userA, "Jobs cycles A");
	const portfolioB = await createPortfolio(baseUrl, userB, "Jobs cycles B");
	const planA = await createContributionPlan(baseUrl, userA, portfolioA.id, { amount: "1000" });
	const planB = await createContributionPlan(baseUrl, userB, portfolioB.id, { amount: "900" });
	const inactivePlan = await createContributionPlan(baseUrl, userA, portfolioA.id, {
		amount: "800",
		isActive: false,
	});
	const futurePlan = await createContributionPlan(baseUrl, userA, portfolioA.id, {
		amount: "700",
		startsAt: "2099-06-01",
	});
	const endedPlan = await createContributionPlan(baseUrl, userA, portfolioA.id, {
		amount: "600",
		endsAt: "2099-04-30",
	});

	try {
		const jobs = new JobsService(new JobsRepository());
		const cycleMonth = "2099-05";
		const cycleMonthDate = toCycleMonthDate(cycleMonth);

		const firstRun = await jobs.runCreateMonthlyContributionCycles({ cycleMonth });
		assert.equal(firstRun.cycleMonth, cycleMonth);
		assert.ok(firstRun.createdCycles >= 2);

		const createdCycles = await prisma.contributionCycle.findMany({
			where: {
				contributionPlanId: {
					in: [planA.id, planB.id],
				},
				cycleMonth: cycleMonthDate,
			},
			orderBy: {
				contributionPlanId: "asc",
			},
		});
		assert.equal(createdCycles.length, 2);
		const cyclesByPlan = new Map(
			createdCycles.map((contributionCycle) => [
				contributionCycle.contributionPlanId,
				contributionCycle,
			]),
		);
		assert.equal(cyclesByPlan.get(planA.id)?.userId, userA.userId);
		assert.equal(cyclesByPlan.get(planA.id)?.portfolioId, portfolioA.id);
		assert.equal(cyclesByPlan.get(planA.id)?.plannedAmount.toString(), "1000");
		assert.equal(cyclesByPlan.get(planB.id)?.userId, userB.userId);
		assert.equal(cyclesByPlan.get(planB.id)?.portfolioId, portfolioB.id);
		assert.equal(cyclesByPlan.get(planB.id)?.plannedAmount.toString(), "900");

		const skippedPlanCycleCount = await prisma.contributionCycle.count({
			where: {
				contributionPlanId: {
					in: [inactivePlan.id, futurePlan.id, endedPlan.id],
				},
				cycleMonth: cycleMonthDate,
			},
		});
		assert.equal(skippedPlanCycleCount, 0);

		const secondRun = await jobs.runCreateMonthlyContributionCycles({ cycleMonth });
		assert.equal(secondRun.createdCycles, 0);
		const totalCreatedCycles = await prisma.contributionCycle.count({
			where: {
				contributionPlanId: {
					in: [planA.id, planB.id],
				},
				cycleMonth: cycleMonthDate,
			},
		});
		assert.equal(totalCreatedCycles, 2);
	} finally {
		await prisma.user.deleteMany({
			where: {
				email: {
					in: [userA.email, userB.email],
				},
			},
		});
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

test("marks confirmed cycles as report due once the strategy cadence has elapsed", async () => {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	const user = await signUpTestUser(baseUrl, "jobs-report-due");
	const portfolio = await createPortfolio(baseUrl, user, "Jobs report due");
	const confirmedPlan = await createContributionPlan(baseUrl, user, portfolio.id, {
		amount: "1000",
		defaultStrategyId: strategyIds.balancedGrowth,
	});
	const pendingPlan = await createContributionPlan(baseUrl, user, portfolio.id, {
		amount: "500",
		defaultStrategyId: strategyIds.opportunistic,
	});

	try {
		const jobs = new JobsService(new JobsRepository());
		const cycleMonth = "2099-05";
		const cycleMonthDate = toCycleMonthDate(cycleMonth);
		await jobs.runCreateMonthlyContributionCycles({ cycleMonth });

		const confirmedCycle = await prisma.contributionCycle.findFirstOrThrow({
			where: {
				contributionPlanId: confirmedPlan.id,
				cycleMonth: cycleMonthDate,
			},
		});
		const pendingCycle = await prisma.contributionCycle.findFirstOrThrow({
			where: {
				contributionPlanId: pendingPlan.id,
				cycleMonth: cycleMonthDate,
			},
		});

		await prisma.contributionCycle.update({
			where: {
				id: confirmedCycle.id,
			},
			data: {
				status: "CONFIRMED",
				confirmedAmount: "1200",
			},
		});

		const firstRun = await jobs.runCheckReportDue({
			now: "2099-06-15T00:00:00.000Z",
		});
		assert.ok(firstRun.markedCycles >= 1);

		const markedCycle = await prisma.contributionCycle.findUniqueOrThrow({
			where: {
				id: confirmedCycle.id,
			},
		});
		assert.equal(markedCycle.reportRecommendedAt?.toISOString(), "2099-06-15T00:00:00.000Z");
		assert.equal(
			markedCycle.reportRecommendationReason,
			reportRecommendationReasons.strategyReportIntervalElapsed,
		);

		const stillPendingCycle = await prisma.contributionCycle.findUniqueOrThrow({
			where: {
				id: pendingCycle.id,
			},
		});
		assert.equal(stillPendingCycle.reportRecommendedAt, null);
		assert.equal(stillPendingCycle.reportRecommendationReason, null);

		const secondRun = await jobs.runCheckReportDue({
			now: "2099-06-15T00:00:00.000Z",
		});
		assert.equal(secondRun.markedCycles, 0);
	} finally {
		await prisma.user.deleteMany({ where: { email: user.email } });
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

test("continues report due checks past unknown strategy batches", async () => {
	const { app, baseUrl } = await createTestApp();
	const { prisma } = await import("../auth/prisma.client.js");
	await prisma.user.deleteMany({ where: { email: { startsWith: TEST_EMAIL_PREFIX } } });
	await clearAuthRateLimits(prisma);
	const user = await signUpTestUser(baseUrl, "jobs-report-due-pagination");
	const portfolio = await createPortfolio(baseUrl, user, "Jobs report pagination");
	const plan = await createContributionPlan(baseUrl, user, portfolio.id, {
		amount: "1000",
		defaultStrategyId: strategyIds.balancedGrowth,
	});

	try {
		const jobs = new JobsService(new JobsRepository());
		const validCycleId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
		const now = new Date("2100-01-01T00:00:00.000Z");
		const unknownCycleCount = 500;

		await prisma.contributionCycle.createMany({
			data: [
				...Array.from({ length: unknownCycleCount }, (_item, index) => ({
					id: orderedTestUuid(index + 1),
					userId: user.userId,
					portfolioId: portfolio.id,
					contributionPlanId: plan.id,
					cycleMonth: addUtcMonths("2050-01", index),
					plannedAmount: "1000",
					confirmedAmount: "1000",
					status: "CONFIRMED" as const,
					strategyId: UNKNOWN_STRATEGY_ID,
					createdAt: now,
					updatedAt: now,
				})),
				{
					id: validCycleId,
					userId: user.userId,
					portfolioId: portfolio.id,
					contributionPlanId: plan.id,
					cycleMonth: toCycleMonthDate("2099-05"),
					plannedAmount: "1000",
					confirmedAmount: "1000",
					status: "CONFIRMED" as const,
					strategyId: strategyIds.balancedGrowth,
					createdAt: now,
					updatedAt: now,
				},
			],
		});

		const result = await jobs.runCheckReportDue({
			now: now.toISOString(),
		});
		assert.equal(result.checkedCycles, unknownCycleCount + 1);
		assert.equal(result.skippedUnknownStrategies, unknownCycleCount);
		assert.equal(result.markedCycles, 1);

		const markedCycle = await prisma.contributionCycle.findUniqueOrThrow({
			where: {
				id: validCycleId,
			},
		});
		assert.equal(markedCycle.reportRecommendedAt?.toISOString(), now.toISOString());

		const markedUnknownCycles = await prisma.contributionCycle.count({
			where: {
				userId: user.userId,
				strategyId: UNKNOWN_STRATEGY_ID,
				reportRecommendedAt: {
					not: null,
				},
			},
		});
		assert.equal(markedUnknownCycles, 0);
	} finally {
		await prisma.user.deleteMany({ where: { email: user.email } });
		await clearAuthRateLimits(prisma);
		await app.close();
		await prisma.$disconnect();
	}
});

function addUtcMonths(cycleMonth: string, offset: number): Date {
	const [yearText, monthText] = cycleMonth.split("-");
	return new Date(Date.UTC(Number(yearText), Number(monthText) - 1 + offset, 1));
}

function orderedTestUuid(index: number): string {
	return `00000000-0000-0000-0000-${index.toString(16).padStart(12, "0")}`;
}
