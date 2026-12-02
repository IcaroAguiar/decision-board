import { defineConfig } from "@playwright/test";
import { browserTestGlob } from "./scripts/test-files.mjs";

export default defineConfig({
	testDir: "./qa/flows",
	testMatch: browserTestGlob,
	forbidOnly: true,
	workers: 1,
	retries: 0,
	timeout: 30_000,
	reporter: [["list"], ["json", { outputFile: process.env.DECISION_BOARD_QA_REPORT }]],
	use: {
		browserName: "chromium",
		locale: "pt-BR",
		timezoneId: "America/Bahia",
		viewport: { width: 1440, height: 900 },
	},
});
