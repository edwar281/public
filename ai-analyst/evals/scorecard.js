// Draws the eval results from results.json. Everything shown comes from that file and questions.json.
import { summarize, costOf, counted } from "./score.mjs";

const root = document.getElementById("scorecard");
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const pct = (x) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const fixed = (x, d = 1) => (x === null ? "n/a" : x.toFixed(d));
const LABELS = {
  "gemini-flash-lite-latest": "Gemini Flash-Lite",
  "gemini-flash-latest": "Gemini Flash",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": "Llama 3.3 70B (Cloudflare Workers AI)",
  "@cf/zai-org/glm-4.7-flash": "GLM-4.7-Flash (Cloudflare Workers AI)",
};
const label = (m) => LABELS[m] || m;

async function load(name) {
  const res = await fetch(name, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return res.json();
}

function card(s) {
  const c = el("article", "card");
  // Workers AI reports the model id as its version, which the label already names.
  const versions = s.versions.filter((v) => v !== s.model);
  c.append(el("h3", "", `${label(s.model)}${versions.length ? ` (${versions.join(", ")})` : ""}`));
  c.append(el("div", "big", pct(s.accuracy)));
  c.append(el("p", "muted", `${s.passed} of ${s.answered} answered questions correct${s.skipped ? `, ${s.skipped} not counted yet` : ""}`));
  const stats = el("div", "stats");
  const stat = (name, value) => { const d = el("div", "", name); d.prepend(el("b", "", value)); stats.append(d); };
  stat("median steps", fixed(s.median_steps, 0));
  stat("median seconds", fixed(s.median_seconds, 0));
  stat("tokens per answer", s.mean_tokens === null ? "n/a" : Math.round(s.mean_tokens).toLocaleString());
  stat("per 100 questions at list price", s.cost_per_100 === null ? "n/a" : `$${s.cost_per_100.toFixed(2)}`);
  stat("answers after a failed step", `${s.recovered_passed} of ${s.recovered} right`);
  stat("last run", s.last_run ? s.last_run.slice(0, 10) : "n/a");
  c.append(stats);
  return c;
}

function categoryTable(summaries, questions) {
  const cats = [...new Set(questions.map((q) => q.category))];
  const t = el("table");
  const head = el("tr");
  head.append(el("th", "", "Kind of question"), el("th", "num", "Questions"));
  summaries.forEach((s) => head.append(el("th", "num", label(s.model))));
  const thead = el("thead");
  thead.append(head);
  t.append(thead);
  const body = el("tbody");
  for (const cat of cats) {
    const tr = el("tr");
    tr.append(el("td", "", cat), el("td", "num", String(questions.filter((q) => q.category === cat).length)));
    summaries.forEach((s) => {
      const c = s.categories[cat];
      tr.append(el("td", "num", c ? `${c.passed} of ${c.total}` : "n/a"));
    });
    body.append(tr);
  }
  t.append(body);
  const wrap = el("div", "table-wrap");
  wrap.append(t);
  return wrap;
}

function resultCell(r, prices) {
  const td = el("td", "wrap");
  if (!r) { td.append(el("span", "skip", "not run")); return td; }
  if (!counted(r)) {
    td.append(el("span", "skip", r.error ? "error, not counted" : `answered by ${r.trace.model}, not counted`));
    return td;
  }
  const d = el("details");
  const sum = el("summary");
  sum.append(el("span", r.pass ? "pass" : "fail", r.pass ? "Right" : "Wrong"));
  const cost = costOf(r.trace, prices);
  sum.append(document.createTextNode(` · ${r.trace.steps} steps, ${r.trace.seconds}s${cost === null ? "" : `, $${cost.toFixed(4)}`}`));
  d.append(sum, el("p", "", r.answer));
  if (r.steps?.length) {
    const code = el("details", "code");
    code.append(el("summary", "", `Show the ${r.steps.length} step${r.steps.length > 1 ? "s" : ""}`));
    const pre = el("pre");
    pre.append(el("code", "", r.steps.map((s) => `-- ${s.lang.toUpperCase()}${s.ok ? "" : " (error)"}: ${s.purpose}\n${s.code}`).join("\n\n")));
    code.append(pre);
    d.append(code);
  }
  td.append(d);
  return td;
}

function questionTable(results, questions, models, prices) {
  const t = el("table", "results");
  const head = el("tr");
  head.append(el("th", "", "Question"), el("th", "", "Expected"));
  models.forEach((m) => head.append(el("th", "", label(m))));
  const thead = el("thead");
  thead.append(head);
  t.append(thead);
  const body = el("tbody");
  for (const q of questions) {
    const tr = el("tr");
    const qc = el("td", "wrap");
    qc.append(el("div", "", q.question), el("div", "table-meta", q.category));
    tr.append(qc);
    const any = models.map((m) => results.runs[m]?.[q.id]).find((r) => r && r.expected);
    tr.append(el("td", "wrap", any ? any.expected : ""));
    models.forEach((m) => tr.append(resultCell(results.runs[m]?.[q.id], prices)));
    body.append(tr);
  }
  t.append(body);
  const wrap = el("div", "table-wrap");
  wrap.append(t);
  return wrap;
}

async function main() {
  const [{ questions }, prices] = await Promise.all([load("questions.json"), load("prices.json")]);
  let results = null;
  try { results = await load("results.json"); } catch { /* not run yet */ }
  root.replaceChildren();
  const models = Object.keys(results?.runs || {});
  if (!models.length) {
    root.append(el("div", "empty", "No live run has been recorded yet. Results will appear here after the evals run."));
    return;
  }
  const summaries = summarize(results.runs, questions, prices);
  const cards = el("section", "cards");
  summaries.forEach((s) => cards.append(card(s)));
  root.append(cards);
  const byCat = el("section", "block");
  byCat.append(el("h2", "section-title", "By kind of question"), categoryTable(summaries, questions));
  root.append(byCat);
  const all = el("section", "block");
  all.append(el("h2", "section-title", "Every question"),
    el("p", "muted small", "Open a result to read the answer and the SQL and Python behind it."),
    questionTable(results, questions, models, prices));
  root.append(all);
  root.append(el("p", "muted small", `Prices from Google's Gemini API and Cloudflare Workers AI price lists, checked ${prices.checked}. Results updated ${results.updated?.slice(0, 10) || "n/a"}.`));
}

main().catch((err) => {
  root.replaceChildren(el("div", "empty", `The results couldn't be loaded: ${err.message}`));
});
