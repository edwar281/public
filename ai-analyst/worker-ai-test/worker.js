// Test-only Cloudflare Worker: Broadband Analyst on Cloudflare Workers AI instead of Gemini.
//
// It exists only so the evals can compare a Workers AI model with Gemini Flash-Lite. The live site keeps
// using ../worker (the "broadband-analyst" Worker); this one is deployed separately as
// "broadband-analyst-workers-ai" and only answers the eval runner's local page.
//
// It speaks the same request and reply format as ../worker, so the page and the eval runner work unchanged:
// it turns the page's Gemini-style conversation into chat messages, asks Workers AI, and turns the reply back.
// The system prompt and the two tool definitions are imported from ../worker, so both models get the same ones.

import { SYSTEM_PROMPT, TOOLS, validContents } from "../worker/worker.js";

export const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const ORIGINS = ["http://localhost:8000", "http://127.0.0.1:8000"];
const MAX_BODY_BYTES = 400_000;
const TOOL_NAMES = TOOLS.map((t) => t.name);

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

const textOf = (parts) => parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("");

// Gemini-style contents -> OpenAI-style chat messages. Gemini has no call ids, so each call gets one from
// its position, and the function responses in the next user turn are matched to them in order.
export function toMessages(contents) {
  const messages = [{ role: "system", content: SYSTEM_PROMPT }];
  let callIds = [];
  contents.forEach((c, i) => {
    if (c.role === "model") {
      const calls = c.parts.filter((p) => p.functionCall).map((p, j) => ({
        id: `call_${i}_${j}`,
        type: "function",
        function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) },
      }));
      callIds = calls.map((x) => x.id);
      messages.push(calls.length
        ? { role: "assistant", content: textOf(c.parts), tool_calls: calls }
        : { role: "assistant", content: textOf(c.parts) });
      return;
    }
    c.parts.filter((p) => p.functionResponse).forEach((p, j) => {
      const r = p.functionResponse.response;
      const result = r && typeof r === "object" && "result" in r ? r.result : r;
      messages.push({
        role: "tool",
        tool_call_id: callIds[j] || `call_${i}_${j}`,
        name: p.functionResponse.name,
        content: typeof result === "string" ? result : JSON.stringify(result),
      });
    });
    const text = textOf(c.parts);
    if (text) messages.push({ role: "user", content: text });
    callIds = [];
  });
  return messages;
}

function parseArgs(a) {
  if (a && typeof a === "object") return a;
  try { return JSON.parse(a || "{}"); } catch { return {}; }
}

// Some open models write a tool call as JSON text instead of using the tool-call field. Accept it only when the
// whole reply is one such object naming one of our two tools.
export function textToolCall(text) {
  const t = String(text || "").replace(/^<\|python_tag\|>/, "").trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  try {
    const o = JSON.parse(t);
    const name = o.name || o.function?.name;
    if (!TOOL_NAMES.includes(name)) return null;
    return { name, args: parseArgs(o.parameters ?? o.arguments ?? o.function?.arguments) };
  } catch { return null; }
}

// Workers AI reply (either the classic { response, tool_calls } shape or the OpenAI choices shape) -> Gemini-style turn.
export function fromWorkersAI(out) {
  let text = "";
  let calls = [];
  if (Array.isArray(out?.choices)) {
    const m = out.choices[0]?.message || {};
    text = m.content || "";
    calls = (m.tool_calls || []).map((t) => ({ name: t.function?.name ?? t.name, args: parseArgs(t.function?.arguments ?? t.arguments) }));
  } else {
    const r = out?.response;
    text = typeof r === "string" ? r : r ? JSON.stringify(r) : "";
    calls = (out?.tool_calls || []).map((t) => ({ name: t.name ?? t.function?.name, args: parseArgs(t.arguments ?? t.function?.arguments) }));
  }
  if (!calls.length) {
    const c = textToolCall(text);
    if (c) { calls = [c]; text = ""; }
  }
  const parts = [];
  if (text) parts.push({ text });
  for (const c of calls) parts.push({ functionCall: { name: c.name, args: c.args } });
  if (!parts.length) parts.push({ text: "" });
  const usage = out?.usage || {};
  return {
    content: { role: "model", parts },
    input_tokens: usage.prompt_tokens || 0,
    output_tokens: usage.completion_tokens || 0,
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = ORIGINS.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" }
      : { Vary: "Origin" };
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return json({ ok: true, live: Boolean(env.AI) }, 200, cors);
    }
    if (url.pathname !== "/chat" || request.method !== "POST") return json({ error: "Not found." }, 404, cors);
    if (!ORIGINS.includes(origin)) return json({ error: "This test endpoint only serves the eval runner." }, 403, cors);
    if (!env.AI) return json({ error: "Workers AI isn't bound to this Worker." }, 503, cors);

    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return json({ error: "This conversation got too long. Start a new question." }, 413, cors);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400, cors); }
    if (!validContents(body?.contents)) return json({ error: "Bad request." }, 400, cors);

    const model = typeof body.model === "string" && body.model.startsWith("@cf/") ? body.model : (env.WORKERS_AI_MODEL || DEFAULT_MODEL);
    const started = Date.now();
    let out;
    try {
      out = await env.AI.run(model, {
        messages: toMessages(body.contents),
        tools: TOOLS.map((t) => ({ type: "function", function: t })),
        max_tokens: 4096,
      });
    } catch (err) {
      const detail = String(err?.message || err).slice(0, 300);
      console.log(JSON.stringify({ event: "error", kind: "workers-ai", model, detail }));
      // Daily free allocation used up (3036), capacity (3040) or rate limits read as "busy", like Gemini's 429s.
      const busy = /3036|3040|429|capacity|rate limit|neurons/i.test(detail);
      return json({ error: busy ? "Workers AI is busy or out of today's free allocation." : "Workers AI returned an error.", detail },
        busy ? 429 : 502, cors);
    }
    const turn = fromWorkersAI(out);
    const ms = Date.now() - started;
    console.log(JSON.stringify({ event: "llm", ms, model, input_tokens: turn.input_tokens, output_tokens: turn.output_tokens,
                                 turns: body.contents.length }));
    return json({ ...turn, finish: "", model, model_version: model, ms }, 200, cors);
  },
};
