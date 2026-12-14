// End-to-end test of the evals in a real browser, with a scripted stand-in for the Worker, so it needs no API key.
// Checks that evals/run.mjs asks each question, grades the answer, notices a fallback to another model, and that
// the results page draws the scorecard from what it saved.
// Run: node tests/evals.e2e.mjs   (with the playwright package installed)
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { serveSite } from "./serve.mjs";

// Canned answers by question id; the last word of each question picks its answer.
const ANSWERS = {
  "county-count": { text: "The county table has **3,233** counties." },                     // right
  "flag-count": { text: "The detector flagged 12 county-quarters." },                        // wrong
  "provider-prices": { text: "The data doesn't include prices or providers, only speed tests." }, // right decline
  "denver-latest": { text: "Denver County's median was 441 Mbps.", model: "gemini-flash-lite-latest" }, // fallback
};
const { questions } = JSON.parse(await readFile(new URL("../evals/questions.json", import.meta.url), "utf8"));
const byText = Object.fromEntries(questions.map((q) => [q.question, q.id]));

const seen = [];
const mock = createServer((req, res) => {
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Content-Type": "application/json" };
  if (req.method === "OPTIONS") { res.writeHead(204, headers).end(); return; }
  if (req.method === "GET") { res.writeHead(200, headers).end(JSON.stringify({ ok: true, live: true })); return; }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { contents, model } = JSON.parse(body);
    const id = byText[contents[0].parts[0].text];
    seen.push({ id, model });
    const a = ANSWERS[id];
    res.writeHead(200, headers).end(JSON.stringify({
      content: { role: "model", parts: [{ text: a.text }] }, model: a.model || model, model_version: "gemini-2.5-flash",
      ms: 5, input_tokens: 1000, output_tokens: 100,
    }));
  });
});
await new Promise((r) => mock.listen(8787, "127.0.0.1", r));

const out = join(await mkdtemp(join(tmpdir(), "evals-")), "results.json");
let failed = false;
let browser;
let site;
try {
  const { stdout } = await promisify(execFile)(process.execPath, [
    "evals/run.mjs", "--models", "gemini-flash-latest", "--only", Object.keys(ANSWERS).join(","),
    "--worker", "http://127.0.0.1:8787", "--pause", "0", "--out", out,
  ], { cwd: new URL("..", import.meta.url).pathname });
  console.log(stdout);

  const saved = JSON.parse(await readFile(out, "utf8"));
  const runs = saved.runs["gemini-flash-latest"];
  assert.equal(runs["county-count"].pass, true);
  assert.equal(runs["flag-count"].pass, false);
  assert.equal(runs["flag-count"].expected, "17");
  assert.equal(runs["provider-prices"].pass, true);
  assert.equal(runs["denver-latest"].fell_back, true);
  assert.ok(seen.every((s) => s.model === "gemini-flash-latest"), "the runner asks for the model under test");
  assert.match(stdout, /2\/3 correct/);

  // The results page draws the saved results.
  site = await serveSite(8000);
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log(`[page error] ${e.message}`));
  page.on("console", (m) => console.log(`[page] ${m.text()}`));
  const body = await readFile(out, "utf8");
  await page.route("**/evals/results.json", (route) => route.fulfill({ contentType: "application/json", body }));
  await page.goto("http://127.0.0.1:8000/evals/");
  await page.waitForSelector(".card");
  assert.match(await page.locator(".card .big").innerText(), /67%/);
  assert.equal(await page.locator("table.results tbody tr").count(), questions.length);
  assert.equal(await page.locator("table.results .pass").count(), 2);
  assert.equal(await page.locator("table.results .fail").count(), 1);
  assert.match(await page.locator("table.results").innerText(), /answered by gemini-flash-lite-latest, not counted/);

  // With no results file the page says so instead of showing numbers.
  const empty = await browser.newPage();
  await empty.route("**/evals/results.json", (route) => route.fulfill({ status: 404, body: "" }));
  await empty.goto("http://127.0.0.1:8000/evals/");
  await empty.waitForSelector(".empty");
  console.log("evals e2e: all checks passed");
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser?.close();
  site?.close();
  mock.close();
}
process.exit(failed ? 1 : 0);
