import assert from "node:assert/strict";
import test from "node:test";
import { createTestApp } from "../test/http-test-app.js";

test("requires a session for every private API route", async () => {
	const { app, baseUrl } = await createTestApp();
	const id = "7ff8dd7c-7b4f-46f3-a8c0-f352597b21f1";
	const portfolio = `/portfolios/${id}`;
	const asset = `/assets/${id}`;
	const snapshots = `${asset}/price-snapshots`;
	const reports = `${portfolio}/reports`;
	const routes = [
		["GET", "/me"],
		["GET", "/portfolios"],
		["POST", "/portfolios"],
		["GET", portfolio],
		["PATCH", portfolio],
		["DELETE", portfolio],
		["GET", "/assets"],
		["POST", "/assets"],
		["GET", asset],
		["PATCH", `${asset}/override`],
		["GET", `${portfolio}/positions`],
		["POST", `${portfolio}/positions`],
		["PATCH", `/positions/${id}`],
		["GET", `${portfolio}/cash-accounts`],
		["POST", `${portfolio}/cash-accounts`],
		["PATCH", `/cash-accounts/${id}`],
		["GET", `${portfolio}/contribution-plans`],
		["POST", `${portfolio}/contribution-plans`],
		["PATCH", `/contribution-plans/${id}`],
		["GET", `${portfolio}/contribution-cycles`],
		["POST", `/contribution-plans/${id}/cycles`],
		["PATCH", `/contribution-cycles/${id}`],
		["GET", snapshots],
		["POST", snapshots],
		["POST", `${snapshots}/refresh`],
		["GET", reports],
		["POST", reports],
		["GET", `${reports}/current.json`],
		["GET", `${reports}/current.md`],
		["GET", `${reports}/${id}.json`],
		["GET", `${reports}/${id}.md`],
	] satisfies [method: string, path: string][];

	try {
		for (const [method, path] of routes) {
			const response = await fetch(`${baseUrl}${path}`, { method });
			assert.equal(response.status, 401, `${method} ${path}`);
			await response.arrayBuffer();
		}
	} finally {
		await app.close();
	}
});
