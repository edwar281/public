// Fills in the Broadband Analyst eval scores from ai-analyst/evals/results.json, so they update after each run.
// The page keeps the numbers written into its HTML if the results can't be read.
const dir = new URL("../ai-analyst/evals/", import.meta.url);
const LABELS = {
  "gemini-flash-lite-latest": "Gemini Flash-Lite",
  "gemini-flash-latest": "Gemini Flash",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": "Llama 3.3 70B (Cloudflare Workers AI)",
  "@cf/zai-org/glm-4.7-flash": "GLM-4.7-Flash (Cloudflare Workers AI)",
};
const label = (m) => LABELS[m] || m;
const load = (name) => fetch(new URL(name, dir), { cache: "no-cache" }).then((r) => {
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.json();
});

async function main() {
  const spots = document.querySelectorAll("[data-evals]");
  if (!spots.length) return;
  const [{ summarize }, { questions }, prices, results] = await Promise.all([
    import(new URL("score.mjs", dir).href), load("questions.json"), load("prices.json"), load("results.json"),
  ]);
  // Fullest runs first, so the model with every question answered leads.
  const rows = summarize(results.runs, questions, prices).filter((s) => s.answered)
    .sort((a, b) => b.answered - a.answered);
  if (!rows.length) return;
  for (const spot of spots) {
    const list = document.createElement("ul");
    for (const s of rows) {
      const li = document.createElement("li");
      const score = document.createElement("b");
      score.textContent = `${s.passed} of ${s.answered}`;
      li.append(`${label(s.model)} `, score, " right");
      if (s.skipped) li.append(`, ${s.skipped} not scored yet`);
      list.append(li);
    }
    spot.querySelector("ul")?.replaceWith(list);
    const total = spot.querySelector("[data-evals-total]");
    if (total) total.textContent = String(questions.length);
  }
}

main().catch(() => { /* keep the numbers already on the page */ });
