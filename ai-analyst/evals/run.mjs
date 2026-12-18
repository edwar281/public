// Asks Broadband Analyst every eval question live, grades each answer and saves the results.
//
// It drives the real page in a headless browser, so the agent, the Worker and the in-browser Python and
// DuckDB are the same ones visitors use. Results go to evals/results.json, which the results page reads.
//
//   node evals/run.mjs                          both default models, questions not yet answered
//   node evals/run.mjs --models gemini-flash-lite-latest --only county-count,flag-count
//   node evals/run.mjs --fresh                  ask everything again
//   node evals/run.mjs --worker http://127.0.0.1:8787 --pause 0 --out /tmp/results.json   (tests)
//   node evals/run.mjs --models @cf/meta/llama-3.3-70b-instruct-fp8-fast --worker <test Worker URL> --neurons 8000
//                                               Workers AI: stop once this run has used about 8,000 Neurons, inside the
//                                               free 10,000 a day, using the neuron rates in prices.json
//
// The Worker only answers its allowed origins, which include http://127.0.0.1:8000, the address this
// script serves the page from. A run counts for a model only if that model answered every turn; when it
// was busy and the Worker fell back to another model, the run is kept but left out of the score.
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { serveSite } from "../tests/serve.mjs";
import { grade } from "./grade.mjs";
import { summarize, priceFor } from "./score.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const DIR = new URL("./", import.meta.url);
const OUT = arg("out") ? new URL(arg("out"), `file://${process.cwd()}/`) : new URL("results.json", DIR);
const MODELS = arg("models", "gemini-flash-latest,gemini-flash-lite-latest").split(",").map((s) => s.trim()).filter(Boolean);
const ONLY = arg("only", "").split(",").map((s) => s.trim()).filter(Boolean);
const PAUSE_MS = Number(arg("pause", "20")) * 1000; // stays well inside the Worker's 12 calls a minute
const GIVE_UP_AFTER = 3; // a model that fails this many questions in a row is out of quota for today
const QUESTION_TIMEOUT_MS = 6 * 60_000;
const NEURON_BUDGET = Number(arg("neurons", "0")); // 0 = no budget

const { questions: all } = JSON.parse(await readFile(new URL("questions.json", DIR), "utf8"));
const truth = JSON.parse(await readFile(new URL("truth.json", DIR), "utf8"));
const prices = JSON.parse(await readFile(new URL("prices.json", DIR), "utf8"));
const questions = ONLY.length ? all.filter((q) => ONLY.includes(q.id)) : all;
if (!questions.length) throw new Error(`No questions match --only ${ONLY.join(",")}`);

let saved = { updated: null, runs: {} };
try { saved = JSON.parse(await readFile(OUT, "utf8")); } catch { /* first run */ }
const save = async () => {
  saved.updated = new Date().toISOString();
  await writeFile(OUT, `${JSON.stringify(saved, null, 1)}\n`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const site = await serveSite(8000);
const browser = await chromium.launch();
let asked = 0;
let neurons = 0;
const neuronsOf = (trace) => {
  const p = priceFor(trace?.model_version, prices);
  return p?.neurons_in ? (trace.input_tokens * p.neurons_in + trace.output_tokens * p.neurons_out) / 1e6 : 0;
};
try {
  for (const model of MODELS) {
    const runs = (saved.runs[model] ||= {});
    let failuresInARow = 0;
    for (const q of questions) {
      if (!flag("fresh") && runs[q.id] && !runs[q.id].error && !runs[q.id].fell_back) continue;
      if (NEURON_BUDGET && neurons >= NEURON_BUDGET) {
        console.log(`${model}: used about ${Math.round(neurons)} Neurons, the budget for this run; the rest can run another day.`);
        break;
      }
      if (failuresInARow >= GIVE_UP_AFTER) {
        console.log(`${model}: stopping after ${GIVE_UP_AFTER} failures in a row; the rest can run another day.`);
        break;
      }
      // A fresh page per question, so nothing carries over from the last one.
      const page = await browser.newPage();
      page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`));
      page.on("console", (m) => { if (m.type() === "warning" && m.text().startsWith("AI service:")) console.log(`  [${m.text().slice(0, 300)}]`); });
      if (arg("worker")) {
        await page.addInitScript((url) => { window.ANALYST_CONFIG = { workerUrl: url }; }, arg("worker"));
      }
      let record;
      try {
        await page.goto("http://127.0.0.1:8000/");
        await page.evaluate(() => window.analyst.ready);
        const started = new Date().toISOString();
        const last = await Promise.race([
          page.evaluate(async ({ question, model }) => {
            window.analyst.last = null;
            await window.analyst.ask({ question, model });
            return window.analyst.last;
          }, { question: q.question, model }),
          sleep(QUESTION_TIMEOUT_MS).then(() => ({ error: "Timed out." })),
        ]);
        if (!last || last.error) {
          record = { ran_at: started, error: last?.error || "No answer came back." };
        } else {
          const { pass, expected } = grade(q, last.answer, truth[q.id]);
          const steps = (last.transcript || []).map((s) => ({ lang: s.lang, purpose: s.purpose, code: s.code, ok: s.result.ok }));
          record = {
            ran_at: started,
            answer: last.answer,
            pass,
            expected,
            fell_back: last.trace.model !== model,
            failed_steps: steps.filter((s) => !s.ok).length,
            trace: {
              model: last.trace.model, model_version: last.trace.model_version, steps: last.trace.steps,
              llm_calls: last.trace.llm_calls, input_tokens: last.trace.input_tokens,
              output_tokens: last.trace.output_tokens, seconds: last.trace.seconds,
            },
            steps,
          };
        }
      } catch (err) {
        record = { ran_at: new Date().toISOString(), error: String(err.message || err).slice(0, 300) };
      } finally {
        await page.close();
      }
      runs[q.id] = record;
      asked += 1;
      if (record.trace) neurons += neuronsOf(record.trace);
      await save();
      if (record.error) {
        failuresInARow += 1;
        console.log(`${model} ${q.id}: error: ${record.error}`);
      } else if (record.fell_back) {
        failuresInARow += 1;
        console.log(`${model} ${q.id}: answered by ${record.trace.model} instead, not counted`);
      } else {
        failuresInARow = 0;
        console.log(`${model} ${q.id}: ${record.pass ? "PASS" : "FAIL"} in ${record.trace.steps} steps, ${record.trace.seconds}s` +
          `${record.pass ? "" : ` (expected ${record.expected})`}`);
      }
      if (PAUSE_MS) await sleep(PAUSE_MS);
    }
  }
} finally {
  await browser.close();
  site.close();
}

for (const s of summarize(saved.runs, all, prices)) {
  const pct = s.accuracy === null ? "n/a" : `${Math.round(s.accuracy * 100)}%`;
  console.log(`${s.model}: ${s.passed}/${s.answered} correct (${pct}), ${s.skipped} not yet answered, ` +
    `median ${s.median_steps} steps and ${s.median_seconds}s` +
    `${s.cost_per_100 === null ? "" : `, about $${s.cost_per_100.toFixed(2)} per 100 questions at list price`}`);
}
console.log(`Asked ${asked} questions${neurons ? `, about ${Math.round(neurons)} Workers AI Neurons` : ""}; results in ${OUT.pathname}`);
process.exit(0);
