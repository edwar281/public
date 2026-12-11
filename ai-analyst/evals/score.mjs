// Turns eval results into a scorecard. Used by run.mjs for the console summary and by the results page.

export function priceFor(modelVersion, prices) {
  const v = String(modelVersion || "");
  // Longest prefix wins, so gemini-2.5-flash-lite is not priced as gemini-2.5-flash.
  return (prices?.models || []).filter((p) => v.startsWith(p.match)).sort((a, b) => b.match.length - a.match.length)[0] || null;
}

export function costOf(trace, prices) {
  const p = priceFor(trace?.model_version, prices);
  if (!p) return null;
  return (trace.input_tokens * p.input + trace.output_tokens * p.output) / 1e6;
}

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// A run counts toward a model's score only if that model answered it: no error and no fallback to another model.
export const counted = (r) => r && !r.error && !r.fell_back;

export function summarize(runs, questions, prices) {
  return Object.entries(runs || {}).map(([model, byId]) => {
    const rows = questions.map((q) => byId[q.id]).filter(counted);
    const categories = {};
    for (const q of questions) {
      const r = byId[q.id];
      if (!counted(r)) continue;
      const c = (categories[q.category] ||= { total: 0, passed: 0 });
      c.total += 1;
      c.passed += r.pass ? 1 : 0;
    }
    const costs = rows.map((r) => costOf(r.trace, prices));
    const versions = [...new Set(rows.map((r) => r.trace?.model_version).filter(Boolean))];
    return {
      model,
      versions,
      answered: rows.length,
      questions: questions.length,
      passed: rows.filter((r) => r.pass).length,
      accuracy: rows.length ? rows.filter((r) => r.pass).length / rows.length : null,
      categories,
      median_steps: median(rows.map((r) => r.trace.steps)),
      median_seconds: median(rows.map((r) => r.trace.seconds)),
      mean_tokens: mean(rows.map((r) => r.trace.input_tokens + r.trace.output_tokens)),
      // Share of answers where at least one step errored and the agent still finished.
      recovered: rows.filter((r) => r.failed_steps > 0).length,
      recovered_passed: rows.filter((r) => r.failed_steps > 0 && r.pass).length,
      cost_per_100: costs.every((c) => c !== null) && costs.length ? (100 * costs.reduce((a, b) => a + b, 0)) / costs.length : null,
      skipped: questions.length - rows.length,
      last_run: rows.map((r) => r.ran_at).sort().at(-1) || null,
    };
  });
}
