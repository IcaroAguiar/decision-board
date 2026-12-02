import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { createTestApp } from "../api/dist/test/http-test-app.js";

const [readyFile] = process.argv.slice(2);
assert.ok(readyFile, "O verificador precisa do caminho de prontidão.");

const web = await preview({
	root: fileURLToPath(new URL(".", import.meta.url)),
	preview: { host: "127.0.0.1", port: 0, strictPort: true },
});
const address = web.httpServer.address();
assert.ok(address && typeof address !== "string");
const webUrl = `http://127.0.0.1:${address.port}`;
process.env.WEB_ORIGIN = webUrl;

const { app, baseUrl } = await createTestApp();
const { prisma } = await import("../api/dist/auth/prisma.client.js");

async function close() {
	await Promise.all([app.close(), web.close()]);
	await prisma.$disconnect();
}

process.once("SIGINT", close);
process.once("SIGTERM", close);
await writeFile(readyFile, JSON.stringify({ webUrl, apiUrl: baseUrl }), { mode: 0o600 });
