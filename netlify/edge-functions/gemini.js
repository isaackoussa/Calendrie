// Relais Gemini (Edge Function) avec plusieurs clés, même principe que Lumen.
// En Edge Function la réponse de Gemini est relayée en continu (streaming) :
// pas de coupure à 10 s comme avec une fonction classique, même pour un gros cours.
// Clés : GEMINI_API_KEYS et GEMINI_API_KEY (séparées par virgules, espaces ou ;).
// Une clé à sa limite (429) ou refusée (403) est mise de côté et l'appel repart
// aussitôt avec la suivante ; si toutes sont épuisées, on tente un modèle plus léger.

const API = "https://generativelanguage.googleapis.com/v1beta";
const env = (k) => (globalThis.Netlify ? Netlify.env.get(k) : undefined) || "";
const DEFAULT_MODEL = () => env("GEMINI_MODEL") || "gemini-flash-latest";
const FALLBACK_MODELS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"];

const keys = () => [...new Set([env("GEMINI_API_KEYS"), env("GEMINI_API_KEY")].join(",").split(/[\s,;]+/).filter(Boolean))];

const parked = new Map(); // clé → fin de la mise de côté (mémoire de l'instance)
let cursor = Math.floor(Math.random() * 1000);
function ordered() {
  const all = keys(), now = Date.now(), start = cursor++ % Math.max(all.length, 1);
  const rot = [...all.slice(start), ...all.slice(0, start)];
  const free = rot.filter((k) => !(parked.get(k) > now));
  const busy = rot.filter((k) => parked.get(k) > now).sort((a, b) => parked.get(a) - parked.get(b));
  return [...free, ...busy];
}

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

function sameSite(req) {
  const from = req.headers.get("origin") || req.headers.get("referer");
  if (!from) return false;
  try {
    const h = new URL(from).hostname;
    return h === new URL(req.url).hostname || h === "localhost" || h === "127.0.0.1";
  } catch {
    return false;
  }
}

async function call(path, init) {
  let last = null;
  for (const key of ordered()) {
    const res = await fetch(`${API}${path}`, { ...init, headers: { ...(init?.headers || {}), "x-goog-api-key": key } });
    if (res.ok) return { res };
    const text = await res.text();
    last = { status: res.status, text };
    if (res.status === 429) {
      parked.set(key, Date.now() + (/per.?day|daily|PerDay/i.test(text) ? 60 : 1) * 60_000);
      continue;
    }
    if (res.status === 403 || (res.status === 400 && /api.?key/i.test(text))) {
      parked.set(key, Date.now() + 60 * 60_000);
      continue;
    }
    if (res.status >= 500) continue;
    return { error: last };
  }
  return { error: last || { status: 500, text: "Aucune clé Gemini configurée sur le serveur." }, exhausted: true };
}

function message(err) {
  let m = err.text;
  try {
    m = JSON.parse(err.text).error.message;
  } catch {}
  if (err.status === 429) return `Les ${keys().length} clés Gemini ont toutes atteint leur limite gratuite : réessaie dans une minute (ou demain si c'est la limite du jour).`;
  if (err.status === 403) return "Toutes les clés Gemini du serveur sont refusées.";
  return m || "Erreur Gemini.";
}

export default async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.has("ping")) {
    const proj = env("CLAUDE_PROJECT_URL").trim();
    return json(200, { keys: keys().length, stream: true, claudeProject: /^https:\/\/claude\.ai\/[\w\/-]+$/.test(proj) ? proj : "" });
  }
  if (!keys().length) return json(503, { error: "Aucune clé Gemini sur le serveur (variable GEMINI_API_KEYS)." });
  if (!sameSite(req)) return json(403, { error: "Accès réservé à l'app Calendrie." });

  if (req.method === "GET") {
    const r = await call("/models?pageSize=200");
    if (r.error) return json(r.error.status || 500, { error: message(r.error) });
    return json(200, { ...(await r.res.json()), keys: keys().length });
  }
  if (req.method !== "POST") return json(405, { error: "Méthode non permise." });

  let input;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "Requête illisible." });
  }
  const wanted = String(input.model || DEFAULT_MODEL()).replace(/^models\//, "");
  if (!/^[\w.-]+$/.test(wanted)) return json(400, { error: "Modèle invalide." });
  const body = JSON.stringify(input.body || {});

  let err = null;
  for (const model of [wanted, ...FALLBACK_MODELS.filter((m) => m !== wanted)]) {
    const r = await call(`/models/${model}:streamGenerateContent?alt=sse`, { method: "POST", headers: { "content-type": "application/json" }, body });
    if (r.res) return new Response(r.res.body, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-model": model } });
    err = r.error;
    if (!(err.status === 404 || r.exhausted)) break;
  }
  return json(err?.status === 429 ? 429 : err?.status || 500, { error: message(err || { status: 500 }) });
};

export const config = { path: "/api/gemini" };
