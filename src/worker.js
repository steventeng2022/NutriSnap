import { parseNutrition, providerRequest, providerText, defaultModel, defaultBaseUrl } from "../public/nutrition.js";

const MAX_IMAGE_B64 = 5_000_000;
const MAX_BODY = MAX_IMAGE_B64 + 1024;

function error(message, status, headers) {
  return Response.json({ error: message }, {
    status, headers: { "Cache-Control": "no-store", ...headers },
  });
}

async function readPhoto(request) {
  if (!request.body) return error("Missing image", 400);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) {
    return error("Expected JSON", 415);
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY) {
    return error("Image too large", 413);
  }
  // Keep the same limit for clients that stream without Content-Length.
  const chunks = [];
  let total = 0;
  for await (const chunk of request.body) {
    total += chunk.byteLength;
    if (total > MAX_BODY) return error("Image too large", 413);
    chunks.push(chunk);
  }
  const body = await new Response(new Blob(chunks)).json();
  if (typeof body?.image !== "string" || !body.image) return error("Missing image", 400);
  const data = body.image.replace(/^data:image\/(jpeg|png|webp);base64,/i, "");
  if (data.length > MAX_IMAGE_B64) return error("Image too large", 413);
  if (data.length < 16 || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data) || data.slice(0, -2).includes("=")) {
    return error("Invalid image", 400);
  }
  const head = atob(data.slice(0, 16));
  let mime;
  if (head.startsWith("\xff\xd8\xff")) mime = "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) mime = "image/png";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") mime = "image/webp";
  if (!mime) return error("Choose a JPEG, PNG or WebP image.", 400);
  return { mime, data };
}

async function analyze(request, env) {
  // The Claude key is a Worker secret: set it with `wrangler secret put ANTHROPIC_API_KEY` or in the dashboard.
  if (!env.ANTHROPIC_API_KEY) return error("Photo analysis is unavailable.", 503);
  let photo;
  try {
    photo = await readPhoto(request);
  } catch {
    return error("Invalid request", 400);
  }
  if (photo instanceof Response) return photo;

  const key = request.headers.get("CF-Connecting-IP") || "local";
  if (env.ANALYSIS_LIMIT && !(await env.ANALYSIS_LIMIT.limit({ key })).success) {
    return error("Too many photos. Try again in a minute.", 429, { "Retry-After": "60" });
  }
  let data;
  try {
    const req = providerRequest({
      baseUrl: env.ANTHROPIC_BASE_URL || defaultBaseUrl, format: "anthropic",
      model: env.ANTHROPIC_MODEL || defaultModel,
    }, env.ANTHROPIC_API_KEY, photo.data, photo.mime);
    const response = await fetch(req.url, {
      method: "POST", headers: req.headers, body: JSON.stringify(req.body),
      redirect: "manual", signal: AbortSignal.timeout(50000),
    });
    if (!response.ok) {
      // Log only the status and error type for debugging; never the key or the photo.
      const detail = await response.json().catch(() => null);
      console.error("anthropic_upstream", response.status, detail?.error?.type, detail?.error?.message);
      throw new Error("upstream " + response.status);
    }
    data = await response.json();
  } catch (e) {
    if (!String(e?.message).startsWith("upstream")) console.error("anthropic_fetch_failed", e?.name, e?.message);
    return error("Photo analysis is temporarily unavailable. Please try again.", 502);
  }
  try {
    const meal = parseNutrition(providerText("anthropic", data));
    if (meal.error) return error("No food detected. Try a clearer photo.", 422);
    return Response.json(meal, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return error("Could not read the nutrition estimate. Please try again.", 502);
  }
}

// Static files in public/ are served before this code runs (see [assets] in wrangler.toml),
// so only the API and unknown paths reach it.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/analyze") return error("Not found", 404);
    // Browsers may only call the API from this site. Android and other non-browser clients send no Origin.
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return error("Origin not allowed", 403);
    if (request.method !== "POST") return error("Method not allowed", 405, { Allow: "POST" });
    return analyze(request, env);
  },
};
