import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { analyzePhoto, backendUrl } from "../public/nutrition.js";

const origin = "https://nutrisnap.example";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const meal = { name: "Sushi", kcal: 250, protein: 13, carbs: 35, fat: 6, fiber: 2, items: ["rice"], note: "Estimate" };
const request = (body, headers = {}) => new Request("https://nutrisnap.example/api/analyze", {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
});

test("backend sends only the photo and the Worker asks Claude with its secret key", async (t) => {
  const env = { ANTHROPIC_API_KEY: "worker-secret", ANTHROPIC_MODEL: "claude-test" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === backendUrl) {
      assert.deepEqual(JSON.parse(options.body), { image: png });
      assert.deepEqual(options.headers, { "content-type": "application/json" });
      return worker.fetch(new Request(new URL(url, origin), options), env);
    }
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(options.headers["x-api-key"], "worker-secret");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "claude-test");
    assert.equal(body.messages[0].content[0].source.media_type, "image/png");
    assert.equal(body.messages[0].content[0].source.data, png);
    return Response.json({ content: [{ type: "text", text: JSON.stringify(meal) }] });
  });
  assert.deepEqual(await analyzePhoto(png, { aiMode: "backend" }, "unused-key"), meal);
});

test("the Worker is unavailable until the ANTHROPIC_API_KEY secret is set", async () => {
  const result = await worker.fetch(request({ image: png }), {});
  assert.equal(result.status, 503);
});

test("upstream Claude errors never leak details to the client", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("secret detail", { status: 401 }));
  const result = await worker.fetch(request({ image: png }), { ANTHROPIC_API_KEY: "k" });
  assert.equal(result.status, 502);
  assert.doesNotMatch(JSON.stringify(await result.json()), /secret|401/);
});

test("custom provider needs a key, uses the given base URL/format and never falls back", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://llm.example/v1/chat/completions");
    assert.equal(options.headers.authorization, "Bearer test-only");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "selected-model");
    assert.equal(body.messages[0].content[1].image_url.url, "data:image/jpeg;base64,photo");
    return Response.json({ choices: [{ message: { content: JSON.stringify(meal) } }] });
  });
  const settings = { aiMode: "byok", format: "openai", baseUrl: "https://llm.example/v1/", model: "selected-model" };
  await assert.rejects(analyzePhoto("photo", settings, ""), /key/);
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(await analyzePhoto("photo", settings, "test-only"), meal);
  mock.mock.mockImplementation(async () => new Response(null, { status: 401 }));
  await assert.rejects(analyzePhoto("photo", settings, "test-only"), /key/);
  await assert.rejects(analyzePhoto("photo", { ...settings, baseUrl: "http://evil.example" }, "k"), /Base URL/);
  await assert.rejects(analyzePhoto("photo", { ...settings, baseUrl: "https://u:p@llm.example" }, "k"), /Base URL/);
  assert.equal(mock.mock.callCount(), 2);
});

test("legacy BYOK settings still call Anthropic", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(options.headers["x-api-key"], "test-only");
    assert.equal(JSON.parse(options.body).model, "selected-model");
    return Response.json({ content: [{ type: "text", text: JSON.stringify(meal) }] });
  });
  assert.deepEqual(await analyzePhoto("photo", { aiMode: "byok", model: "selected-model" }, "test-only"), meal);
});

test("rejects invalid photos, cross-site calls and excess traffic before inference", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; });
  const env = { ANTHROPIC_API_KEY: "k", ANALYSIS_LIMIT: { limit: async () => ({ success: false }) } };
  for (const [req, status] of [
    [request(null), 400],
    [request({ image: "invalid" }), 400],
    [request({ image: "a".repeat(5_001_025) }), 413],
    [request({ image: png }, { origin: "https://other.example" }), 403],
    [request({ image: png }), 429],
  ]) assert.equal((await worker.fetch(req, env)).status, status);
  assert.equal(calls, 0);
});

test("non-food and malformed model output are never logged as meals", async (t) => {
  for (const [value, status] of [[{error: "Not food"}, 422], [{...meal, kcal: -1}, 502], ["invalid", 502]]) {
    t.mock.method(globalThis, "fetch", async () => Response.json({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] }));
    const result = await worker.fetch(request({ image: png }), { ANTHROPIC_API_KEY: "k" });
    assert.equal(result.status, status);
    assert.ok((await result.json()).error);
    t.mock.restoreAll();
  }
});

test("the API accepts this site and non-browser clients, and only POST", async () => {
  for (const headers of [{}, { origin }]) {
    assert.equal((await worker.fetch(request({ image: png }, headers), {})).status, 503);
  }
  const other = await worker.fetch(request({ image: png }, { origin: "https://other.example" }), {});
  assert.equal(other.status, 403);
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  assert.equal((await worker.fetch(new Request(origin + "/api/analyze"), {})).status, 405);
  assert.equal((await worker.fetch(new Request(origin + "/missing"), {})).status, 404);
});
