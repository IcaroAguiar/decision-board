import { expect, test } from "@playwright/test";

test("confirma o aporte e relê o relatório do ciclo salvo", async ({ page }, evidence) => {
	const webUrl = process.env.DECISION_BOARD_QA_WEB_URL;
	const apiUrl = process.env.DECISION_BOARD_QA_API_URL;
	if (!webUrl || !apiUrl) throw new Error("Inicie pela verificação local do Decision Board.");

	const session = await page.request.post(`${apiUrl}/auth/sign-up/email`, {
		headers: { Origin: webUrl },
		data: {
			email: `qa-aporte-${crypto.randomUUID()}@example.test`,
			name: "Carteira sintética",
			password: crypto.randomUUID(),
		},
	});
	expect(session.status()).toBe(200);

	const created = await page.request.post(`${apiUrl}/portfolios`, {
		data: { name: "Carteira de verificação", baseCurrency: "brl" },
	});
	expect(created.status()).toBe(201);
	const { id: portfolioId } = await created.json();

	const cash = await page.request.post(`${apiUrl}/portfolios/${portfolioId}/cash-accounts`, {
		data: { name: "Reserva de verificação", type: "CDB", balance: "1500.50", liquidity: "D+0" },
	});
	expect(cash.status()).toBe(201);
	const { id: cashAccountId } = await cash.json();

	const plan = await page.request.post(`${apiUrl}/portfolios/${portfolioId}/contribution-plans`, {
		data: {
			amount: "1000",
			frequency: "monthly",
			dayOfMonth: 10,
			startsAt: "2099-01-01",
			defaultStrategyId: "balanced_growth",
			cashAccountId,
		},
	});
	expect(plan.status()).toBe(201);

	await page.goto(webUrl);
	await expect(page.getByRole("heading", { name: "Aporte do mês" })).toBeVisible();
	await page.getByLabel("API", { exact: true }).fill(apiUrl);
	await page.getByLabel("Portfolio ID").fill(portfolioId);
	await page.getByRole("button", { name: "Carregar" }).click();
	await expect(page.getByText("Dados carregados.", { exact: false })).toBeVisible();
	await expect(page.getByText(/R\$\s*1\.500,50/)).toBeVisible();
	await page.getByLabel("Mês do ciclo").fill("2099-05");
	await expect(page.getByRole("button", { name: "Gerar relatório" })).toBeDisabled();
	await page.getByRole("button", { name: "Criar ciclo" }).click();
	await expect(page.getByText("Ciclo mensal criado.", { exact: false })).toBeVisible();
	const value = page.getByRole("textbox", { name: "Valor confirmado" });
	await value.fill("-1");
	await expect(value).toHaveAttribute("aria-invalid", "true");
	await expect(page.getByRole("button", { name: "Salvar confirmação" })).toBeDisabled();

	await value.fill("1234,56");
	await page.getByLabel("Notas operacionais").fill("Verificação do mês sintético");
	await page.getByRole("button", { name: "Salvar confirmação" }).click();
	await expect(page.getByText("Ciclo confirmado.", { exact: false })).toBeVisible();
	await expect(page.getByText(/R\$\s*1\.234,56/)).toBeVisible();
	await page.getByRole("button", { name: "Gerar relatório" }).click();
	await expect(page.getByText("Relatório salvo para revisão externa.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Gerar relatório" })).toBeDisabled();

	const cycles = await page.request.get(`${apiUrl}/portfolios/${portfolioId}/contribution-cycles`);
	expect(cycles.status()).toBe(200);
	expect(await cycles.json()).toMatchObject([
		{
			cycleMonth: "2099-05",
			status: "reported",
			confirmedAmount: "1234.56",
			notes: "Verificação do mês sintético",
		},
	]);

	const reports = await page.request.get(`${apiUrl}/portfolios/${portfolioId}/reports`);
	expect(reports.status()).toBe(200);
	const history = await reports.json();
	expect(history).toHaveLength(1);
	const reportUrl = `${apiUrl}/portfolios/${portfolioId}/reports/${history[0].id}`;
	const snapshot = await page.request.get(`${reportUrl}.json`);
	expect(snapshot.status()).toBe(200);
	expect(await snapshot.json()).toMatchObject({
		schemaVersion: "1.0",
		contribution: { latestCycles: [{ cycleMonth: "2099-05", confirmedAmount: 1234.56 }] },
	});
	const markdown = await page.request.get(`${reportUrl}.md`);
	expect(markdown.status()).toBe(200);
	expect(await markdown.text()).toContain("1234.56");

	await page.screenshot({ path: evidence.outputPath("aporte-1440.png"), fullPage: true });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByText("Relatório salvo para revisão externa.")).toBeVisible();
	await page.screenshot({ path: evidence.outputPath("aporte-390.png"), fullPage: true });
});
