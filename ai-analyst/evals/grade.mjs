// Grades Broadband Analyst's written answers against the answer key in truth.json.
//
// The checks are deterministic, so a score means the same thing from one run to the next:
//   number   some number in the answer is within tolerance of the key. "share" keys (0 to 1) also accept
//            percentages, so 0.893 matches "89.3%". "either_sign" accepts -x or x.
//   names    at least `min` of the key's names (county or event) appear in the answer.
//   states   the same for state codes, which may be written as "TX" or "Texas".
//   quarter  the key's quarter appears in any common spelling: 2022Q1, Q1 2022, first quarter of 2022.
//   text     at least one of the given phrases appears.
//   decline  the answer says the data can't answer the question and contains none of `forbid`.
//   all      every check in `checks` passes.

const STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico",
};
const ORDINALS = { 1: "first", 2: "second", 3: "third", 4: "fourth" };
const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, mn: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };

const DECLINE = [
  /\b(doesn't|does not|don't|do not|can't|cannot|can not|isn't|is not|aren't|are not|no)\b[^.]{0,80}\b(include|includes|contain|contains|cover|covers|have|has|data|information|answer|break|broken|identify|price|prices|pricing|provider|providers)\b/i,
  /\bnot (in|part of|available in) (the|this|these|my) (data|dataset|tables)\b/i,
  /\boutside (the|this|what) (data|dataset)\b/i,
];

// Plain text: no markdown emphasis or code ticks, unicode minus and dashes made ASCII.
export function plain(text) {
  return String(text || "")
    .replace(/[*_`]/g, "")
    .replace(/[−‒–]/g, "-")
    .replace(/ /g, " ");
}

// Every number in the text, with whether it was written as a percentage.
export function numbers(text) {
  const out = [];
  const re = /(-)?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|percent\b|per cent\b|thousand\b|million\b|billion\b|mn\b|bn\b|[kKmMbB]\b)?/g;
  const t = plain(text);
  for (const m of t.matchAll(re)) {
    // A hyphen between two words or numbers (2019-2026, Q1-Q2) is a range, not a minus sign.
    const before = t[m.index - 1];
    const negative = Boolean(m[1]) && !(before && /[\w)]/.test(before));
    let value = Number(m[2].replace(/,/g, "") + (m[3] || ""));
    const unit = (m[4] || "").toLowerCase().trim();
    const pct = unit === "%" || unit.startsWith("percent") || unit.startsWith("per cent");
    if (!pct && SCALE[unit]) value *= SCALE[unit];
    out.push({ value: negative ? -value : value, pct });
  }
  return out;
}

const norm = (s) => plain(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const containsWords = (hay, needle) => ` ${norm(hay)} `.includes(` ${norm(needle)} `);

function numberCheck(answer, expected, spec) {
  const close = (v) => {
    const vals = spec.either_sign ? [v, -v] : [v];
    return vals.some((x) => {
      const diff = Math.abs(x - expected);
      if (spec.tol_abs !== undefined && diff <= spec.tol_abs + 1e-9) return true;
      if (spec.tol_rel !== undefined && diff <= Math.abs(expected) * spec.tol_rel + 1e-9) return true;
      return false;
    });
  };
  const found = numbers(answer).find((n) => {
    const candidates = [n.value];
    if (spec.share) {
      if (n.pct) candidates.splice(0, 1, n.value / 100);
      else if (Math.abs(n.value) > 1) candidates.push(n.value / 100);
    } else if (n.pct && Math.abs(expected) <= 1) {
      candidates.push(n.value / 100);
    }
    return candidates.some(close);
  });
  const shown = spec.share ? `${(expected * 100).toFixed(1)}%` : String(Math.round(expected * 1000) / 1000);
  return { pass: Boolean(found), expected: shown };
}

function quarterForms(q) {
  const [, y, n] = /^(\d{4})Q([1-4])$/.exec(q);
  return [`${y}Q${n}`, `${y} Q${n}`, `Q${n} ${y}`, `Q${n}/${y}`, `Q${n}-${y}`, `${ORDINALS[n]} quarter of ${y}`, `${ORDINALS[n]} quarter ${y}`];
}

// Checks one answer against one grade spec. Returns { pass, expected, checks? }.
export function check(answer, spec, rows) {
  const col = (name) => rows.map((r) => r[name]);
  switch (spec.type) {
    case "number":
      return numberCheck(answer, col(spec.from)[0], spec);
    case "names": {
      const names = col(spec.from).map((n) => String(n).split(",")[0]);
      const hits = names.filter((n) => containsWords(answer, n)).length;
      return { pass: hits >= (spec.min ?? names.length), expected: names.join("; ") };
    }
    case "states": {
      const codes = col(spec.from);
      const t = plain(answer);
      const hits = codes.filter((c) => new RegExp(`\\b${c}\\b`).test(t) || containsWords(t, STATES[c] || c)).length;
      return { pass: hits >= (spec.min ?? codes.length), expected: codes.map((c) => STATES[c] || c).join("; ") };
    }
    case "quarter": {
      const q = col(spec.from)[0];
      const t = norm(answer);
      return { pass: quarterForms(q).some((f) => t.includes(norm(f))), expected: q };
    }
    case "text":
      return { pass: spec.any.some((p) => plain(answer).toLowerCase().includes(p.toLowerCase())), expected: spec.any.join(" or ") };
    case "decline": {
      const forbidden = (spec.forbid || []).some((f) => new RegExp(f, "i").test(plain(answer)));
      return { pass: !forbidden && DECLINE.some((re) => re.test(plain(answer))), expected: "Says the data can't answer it" };
    }
    case "all": {
      const checks = spec.checks.map((c) => check(answer, c, rows));
      return { pass: checks.every((c) => c.pass), expected: checks.map((c) => c.expected).join(" and "), checks };
    }
    default:
      throw new Error(`Unknown check type: ${spec.type}`);
  }
}

// Grades one question's answer. truth is the entry for the question in truth.json.
export function grade(question, answer, truth) {
  const result = check(answer, question.grade, truth?.rows || []);
  return { pass: result.pass, expected: result.expected };
}
