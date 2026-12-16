// Comptes Calendrie : inscription, connexion et synchronisation des données entre appareils.
// Tout est rangé dans Netlify Blobs (store « calendrie-comptes ») :
//   email/<sha256(email)>  → utilisateur {uid, email, sel, hash}
//   user/<uid>             → {emailKey}
//   jeton/<sha256(jeton)>  → session {uid, exp}
//   essais/<sha256(email)> → échecs de connexion récents (anti force brute)
//   u/<uid>/data           → instantané des données (JSON gzippé par l'app), version = etag
//   u/<uid>/f/<id>/<n>     → fichier d'origine découpé en morceaux de 4 Mo
// Le mot de passe n'est jamais stocké : seulement son empreinte scrypt salée.
import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const store = () => getStore({ name: "calendrie-comptes", consistency: "strong" });
const sha = (s) => createHash("sha256").update(s).digest("hex");
const hashPw = (pw, salt) =>
  new Promise((ok, ko) => scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? ko(e) : ok(k))));
const json = (status, data, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (status, error) => json(status, { error });

const SESSION_DAYS = 365;
const MAX_TRIES = 8, LOCK_MIN = 15;
const MAX_PART = 4.5 * 1024 * 1024;
const ID_RE = /^[\w-]{1,100}$/;
const normEmail = (e) => String(e || "").trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function readJSON(req) {
  try { return await req.json(); } catch { return {}; }
}

async function newSession(st, uid) {
  const token = randomBytes(32).toString("base64url");
  await st.setJSON(`jeton/${sha(token)}`, { uid, exp: Date.now() + SESSION_DAYS * 864e5 });
  return token;
}

async function auth(st, req) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const s = await st.get(`jeton/${sha(m[1])}`, { type: "json" });
  if (!s || s.exp < Date.now()) return null;
  const u = await st.get(`user/${s.uid}`, { type: "json" });
  return u ? { uid: s.uid, tokenKey: `jeton/${sha(m[1])}`, emailKey: u.emailKey } : null;
}

async function checkPassword(st, email, mdp) {
  const ek = sha(email), tk = `essais/${ek}`;
  const tries = (await st.get(tk, { type: "json" })) || { n: 0, t: 0 };
  if (tries.n >= MAX_TRIES && Date.now() - tries.t < LOCK_MIN * 60e3)
    return { error: fail(429, `Trop d'essais. Réessaie dans ${LOCK_MIN} minutes.`) };
  const user = await st.get(`email/${ek}`, { type: "json" });
  const got = await hashPw(String(mdp || ""), user ? Buffer.from(user.sel, "hex") : randomBytes(16));
  if (!user || !timingSafeEqual(got, Buffer.from(user.hash, "hex"))) {
    const n = Date.now() - tries.t < LOCK_MIN * 60e3 ? tries.n + 1 : 1;
    await st.setJSON(tk, { n, t: Date.now() });
    return { error: fail(401, "E-mail ou mot de passe incorrect.") };
  }
  if (tries.n) await st.delete(tk);
  return { user, ek };
}

async function wipeUser(st, uid) {
  const { blobs } = await st.list({ prefix: `u/${uid}/` });
  await Promise.all(blobs.map((b) => st.delete(b.key)));
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/compte\/?/, "").split("/").filter(Boolean);
  const [what, id] = path;
  const st = store();

  try {
    /* ---------- sans connexion ---------- */
    if (what === "inscription" && req.method === "POST") {
      const { email: e, mdp } = await readJSON(req), email = normEmail(e);
      if (!EMAIL_RE.test(email) || email.length > 200) return fail(400, "Adresse e-mail invalide.");
      if (String(mdp || "").length < 8) return fail(400, "Le mot de passe doit faire au moins 8 caractères.");
      const ek = sha(email), uid = randomBytes(16).toString("hex"), sel = randomBytes(16);
      const hash = await hashPw(String(mdp), sel);
      const w = await st.setJSON(`email/${ek}`, { uid, email, sel: sel.toString("hex"), hash: hash.toString("hex"), cree: Date.now() }, { onlyIfNew: true });
      if (!w.modified) return fail(409, "Un compte existe déjà avec cet e-mail. Connecte-toi.");
      await st.setJSON(`user/${uid}`, { emailKey: ek });
      return json(200, { token: await newSession(st, uid), email });
    }
    if (what === "connexion" && req.method === "POST") {
      const { email: e, mdp } = await readJSON(req), email = normEmail(e);
      const r = await checkPassword(st, email, mdp);
      if (r.error) return r.error;
      return json(200, { token: await newSession(st, r.user.uid), email: r.user.email });
    }

    /* ---------- connecté ---------- */
    const me = await auth(st, req);
    if (!me) return fail(401, "Session expirée : reconnecte-toi dans Réglages.");

    if (what === "deconnexion" && req.method === "POST") {
      await st.delete(me.tokenKey);
      return json(200, { ok: true });
    }
    if (!what && req.method === "DELETE") {
      const user = await st.get(`email/${me.emailKey}`, { type: "json" });
      const r = await checkPassword(st, user && user.email, (await readJSON(req)).mdp);
      if (r.error) return r.error;
      await wipeUser(st, me.uid);
      await Promise.all([st.delete(`user/${me.uid}`), st.delete(`email/${me.emailKey}`), st.delete(me.tokenKey)]);
      return json(200, { ok: true });
    }

    // données : GET (304 si la version n'a pas bougé) et PUT conditionnel (409 si un autre appareil est passé avant)
    if (what === "donnees") {
      const key = `u/${me.uid}/data`;
      if (req.method === "GET") {
        const meta = await st.getMetadata(key);
        if (!meta) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
        if (req.headers.get("if-none-match") === meta.etag) return new Response(null, { status: 304, headers: { etag: meta.etag, "cache-control": "no-store" } });
        const r = await st.getWithMetadata(key, { type: "arrayBuffer" });
        return new Response(r.data, { headers: { "content-type": "application/octet-stream", etag: r.etag, "x-gz": r.metadata.gz ? "1" : "0", "cache-control": "no-store" } });
      }
      if (req.method === "PUT") {
        const base = req.headers.get("if-match");
        const body = await req.arrayBuffer();
        if (!body.byteLength) return fail(400, "Données vides.");
        const opt = { metadata: { gz: req.headers.get("x-gz") === "1", t: Date.now() } };
        if (base) opt.onlyIfMatch = base; else opt.onlyIfNew = true;
        const w = await st.set(key, body, opt);
        if (!w.modified) return fail(409, "Un autre appareil vient de synchroniser.");
        return json(200, { etag: w.etag });
      }
    }

    // fichiers d'origine (PDF, Word…), par morceaux pour rester sous la limite de taille des fonctions
    if (what === "fichier" && id && ID_RE.test(id)) {
      const pre = `u/${me.uid}/f/${id}/`;
      if (req.method === "GET") {
        const n = Math.max(0, parseInt(url.searchParams.get("n") || "0", 10) || 0);
        const first = await st.getMetadata(`${pre}0`);
        if (!first || !first.metadata.parts) return fail(404, "Fichier absent du compte.");
        const r = await st.getWithMetadata(`${pre}${n}`, { type: "arrayBuffer" });
        if (!r) return fail(404, "Morceau absent.");
        return new Response(r.data, { headers: { "content-type": "application/octet-stream", "x-parts": String(first.metadata.parts || 1),
          "x-bv": String(first.metadata.bv || "0"), "x-type": String(first.metadata.type || ""), "cache-control": "no-store" } });
      }
      if (req.method === "PUT") {
        const n = Math.max(0, parseInt(url.searchParams.get("n") || "0", 10) || 0);
        const parts = Math.min(40, Math.max(1, parseInt(url.searchParams.get("parts") || "1", 10) || 1));
        const body = await req.arrayBuffer();
        if (body.byteLength > MAX_PART) return fail(413, "Morceau trop gros.");
        if (n === 0) { const { blobs } = await st.list({ prefix: pre }); await Promise.all(blobs.map((b) => st.delete(b.key))); }
        // le morceau 0 porte les infos et n'est écrit qu'en dernier : le fichier n'apparaît qu'une fois complet
        await st.set(`${pre}${n}`, body);
        if (n === parts - 1) {
          const zero = n === 0 ? body : await st.get(`${pre}0`, { type: "arrayBuffer" });
          await st.set(`${pre}0`, zero, { metadata: { parts, bv: url.searchParams.get("bv") || "0", type: url.searchParams.get("type") || "" } });
        }
        return json(200, { ok: true });
      }
      if (req.method === "DELETE") {
        const { blobs } = await st.list({ prefix: pre });
        await Promise.all(blobs.map((b) => st.delete(b.key)));
        return json(200, { ok: true });
      }
    }
    return fail(404, "Route inconnue.");
  } catch (e) {
    console.error(e);
    return fail(500, "Erreur du serveur de comptes, réessaie.");
  }
};

export const config = { path: ["/api/compte", "/api/compte/*"] };
