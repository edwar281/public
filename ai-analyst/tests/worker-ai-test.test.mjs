// Unit tests for the test-only Workers AI Worker. Run: node --test tests/worker-ai-test.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { toMessages, fromWorkersAI, textToolCall, DEFAULT_MODEL } from "../worker-ai-test/worker.js";
import { SYSTEM_PROMPT } from "../worker/worker.js";

const ORIGIN = "http://127.0.0.1:8000";
const chat = (body, origin = ORIGIN) => new Request("https://t.workers.dev/chat", {
  method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
});

const convo = [
  { role: "user", parts: [{ text: "How many counties?" }] },
  { role: "model", parts: [{ text: "Counting." }, { functionCall: { name: "run_sql", args: { purpose: "p", query: "select 1" } } }] },
  { role: "user", parts: [{ functionResponse: { name: "run_sql", response: { result: "Table: 1 rows\nn\n3144" } } }] },
];

test("turns the Gemini-style conversation into chat messages with matched call ids", () => {
  const m = toMessages(convo);
  assert.equal(m[0].role, "system");
  assert.equal(m[0].content, SYSTEM_PROMPT);
  assert.deepEqual(m[1], { role: "user", content: "How many counties?" });
  assert.equal(m[2].role, "assistant");
  assert.equal(m[2].content, "Counting.");
  assert.equal(m[2].tool_calls[0].function.name, "run_sql");
  assert.deepEqual(JSON.parse(m[2].tool_calls[0].function.arguments), { purpose: "p", query: "select 1" });
  assert.equal(m[3].role, "tool");
  assert.equal(m[3].tool_call_id, m[2].tool_calls[0].id);
  assert.equal(m[3].content, "Table: 1 rows\nn\n3144");
});

test("reads both Workers AI reply shapes and JSON-as-text tool calls", () => {
  const classic = fromWorkersAI({ response: null, tool_calls: [{ name: "run_sql", arguments: { purpose: "p", query: "q" } }],
    usage: { prompt_tokens: 10, completion_tokens: 3 } });
  assert.deepEqual(classic.content.parts, [{ functionCall: { name: "run_sql", args: { purpose: "p", query: "q" } } }]);
  assert.equal(classic.input_tokens, 10);
  const oai = fromWorkersAI({ choices: [{ message: { content: "", tool_calls: [{ function: { name: "run_python", arguments: "{\"code\":\"print(1)\"}" } }] } }] });
  assert.deepEqual(oai.content.parts, [{ functionCall: { name: "run_python", args: { code: "print(1)" } } }]);
  const answer = fromWorkersAI({ response: "There are 3,144 counties." });
  assert.deepEqual(answer.content.parts, [{ text: "There are 3,144 counties." }]);
  assert.deepEqual(textToolCall('{"type":"function","name":"run_sql","parameters":{"query":"q"}}'), { name: "run_sql", args: { query: "q" } });
  assert.equal(textToolCall('{"name":"something_else"}'), null);
  assert.equal(textToolCall("The answer is {1}"), null);
});

test("answers only the eval runner's local page and reports the model it used", async () => {
  let seen;
  const env = { AI: { run: async (model, input) => { seen = { model, input }; return { response: "Done.", usage: { prompt_tokens: 5, completion_tokens: 1 } }; } } };
  assert.equal((await worker.fetch(chat({ contents: convo }, "https://edwar281.github.io"), env)).status, 403);
  const res = await worker.fetch(chat({ contents: convo, model: DEFAULT_MODEL }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.model, DEFAULT_MODEL);
  assert.equal(seen.model, DEFAULT_MODEL);
  assert.equal(seen.input.tools.length, 2);
  assert.deepEqual(body.content.parts, [{ text: "Done." }]);
});

test("reports Workers AI quota errors as busy", async () => {
  const env = { AI: { run: async () => { throw new Error("3036: You have used up your daily free allocation of 10,000 neurons"); } } };
  const res = await worker.fetch(chat({ contents: convo }), env);
  assert.equal(res.status, 429);
});
