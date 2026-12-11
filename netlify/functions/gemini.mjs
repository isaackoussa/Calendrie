// Relais Gemini avec plusieurs clés (même principe que Lumen).
// Les clés restent sur le serveur (variable GEMINI_API_KEYS ou GEMINI_API_KEY,
// séparées par des virgules, espaces ou points-virgules). Quand une clé atteint
// sa limite (429) ou est refusée (403), elle est mise de côté et l'appel repart
// aussitôt avec la suivante. Si toutes sont épuisées, on tente un modèle plus léger.

const API = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";
const FALLBACK_MODELS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"];

const keys = () => [
  ...new Set(
    [process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY]
      .filter(Boolean)
      .join(",")
      .split(/[\s,;]+/)
      .filter(Boolean),
  ),
];

// Clés mises de côté : clé → horodatage de fin (mémoire de l'instance).
const parked = new Map();
let cursor = Math.floor(Math.random() * 1000);

function ordered() {
  const all = keys();
  const now = Date.now();
  const start = cursor++ % Math.max(all.length, 1);
  const rot = [...all.slice(start), ...all.slice(0, start)];
  const free = rot.filter((k) => !(parked.get(k) > now));
  const busy = rot.filter((k) => parked.get(k) > now).sort((a, b) => parked.get(a) - parked.get(b));
  return [...free, ...busy];
}

const json = (status, data) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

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
  const list = ordered();
  let last = null;
  for (const key of list) {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { ...(init?.headers || {}), "x-goog-api-key": key },
    });
    if (res.ok) return { res };
    const text = await res.text();
    last = { status: res.status, text };
    const daily = /per.?day|daily|PerDay/i.test(text);
    if (res.status === 429) {
      parked.set(key, Date.now() + (daily ? 60 : 1) * 60_000);
      continue;
    }
    if (res.status === 403 || (res.status === 400 && /api.?key/i.test(text))) {
      parked.set(key, Date.now() + 60 * 60_000);
      continue;
    }
    if (res.status >= 500) continue;
    return { error: last }; // 400 / 404 : la requête elle-même pose problème
  }
  return { error: last || { status: 500, text: "Aucune clé Gemini configurée sur le serveur." }, exhausted: true };
}

function message(err) {
  let m = err.text;
  try {
    m = JSON.parse(err.text).error.message;
  } catch {}
  if (err.status === 429)
    return `Les ${keys().length} clés Gemini ont toutes atteint leur limite gratuite : réessaie dans une minute (ou demain si c'est la limite du jour).`;
  if (err.status === 403) return "Toutes les clés Gemini du serveur sont refusées.";
  return m || "Erreur Gemini.";
}

export default async (req) => {
  if (!keys().length) return json(503, { error: "Aucune clé Gemini sur le serveur (variable GEMINI_API_KEYS)." });
  if (!sameSite(req)) return json(403, { error: "Accès réservé à l'app Calendrie." });

  if (req.method === "GET" && new URL(req.url).searchParams.has("ping")) return json(200, { keys: keys().length });
  if (req.method === "GET") {
    const r = await call("/models?pageSize=200");
    if (r.error) return json(r.error.status || 500, { error: message(r.error) });
    const data = await r.res.json();
    return json(200, { ...data, keys: keys().length });
  }
  if (req.method !== "POST") return json(405, { error: "Méthode non permise." });

  let input;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "Requête illisible." });
  }
  const wanted = String(input.model || DEFAULT_MODEL).replace(/^models\//, "");
  if (!/^[\w.-]+$/.test(wanted)) return json(400, { error: "Modèle invalide." });
  const models = [wanted, ...FALLBACK_MODELS.filter((m) => m !== wanted)];
  const body = JSON.stringify(input.body || {});

  let err = null;
  for (const model of models) {
    const r = await call(`/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    if (r.res) {
      const data = await r.res.json();
      return json(200, { ...data, servedBy: model });
    }
    err = r.error;
    // On ne change de modèle que s'il est introuvable ou si toutes les clés sont épuisées.
    if (!(err.status === 404 || r.exhausted)) break;
  }
  return json(err?.status === 429 ? 429 : err?.status || 500, { error: message(err || { status: 500 }) });
};

export const config = { path: "/api/gemini" };
