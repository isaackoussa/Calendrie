'use strict';
{
/* ---------- utilitaires ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => ymd(new Date());
const JOURS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const fmtDay = s => parseD(s).toLocaleDateString('fr-FR', {weekday: 'long', day: 'numeric', month: 'long'});
const toMin = h => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
const fromMin = m => `${pad(Math.floor(((m % 1440) + 1440) % 1440 / 60))}:${pad(((m % 60) + 60) % 60)}`;
const COLORS = ['#2563eb', '#d2492a', '#2c8a4b', '#f08c00', '#0e8f9a', '#a2468f'];
const COLOR_NAMES = ['Bleu', 'Rouge piste', 'Vert pelouse', 'Orange', 'Turquoise', 'Prune'];
const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), 3200); };
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';

/* ---------- réglages ---------- */
const set = Object.assign({key: '', model: 'gemini-flash-latest', lead: 15, notif: false, auto: true, autoH: '18:00', autoD: 60, sound: 'sifflet'},
  (() => { try { return JSON.parse(localStorage.getItem('calendrie.set')) || {}; } catch { return {}; } })());
const saveSet = () => { try { localStorage.setItem('calendrie.set', JSON.stringify(set)); } catch {} };

/* ---------- base locale (IndexedDB) ---------- */
let DB;
const openDB = () => new Promise((ok, ko) => {
  const r = indexedDB.open('calendrie', 1);
  r.onupgradeneeded = () => { for (const s of ['subjects', 'sessions', 'files']) r.result.createObjectStore(s, {keyPath: 'id'}); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});
const req = (store, mode, fn) => new Promise((ok, ko) => {
  const t = DB.transaction(store, mode); const r = fn(t.objectStore(store));
  t.oncomplete = () => ok(r && r.result); t.onerror = () => ko(t.error);
});
const all = s => req(s, 'readonly', st => st.getAll());
// Chaque écriture date l'objet (maj) et chaque suppression laisse une trace (TOMB) :
// c'est ce qui permet de fusionner les données de plusieurs appareils via le compte.
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const TOMB = lsGet('calendrie.tomb', {});
const saveTomb = () => lsSet('calendrie.tomb', TOMB);
const stamp = o => { o.maj = Math.max(Date.now(), (o.maj || 0) + 1); return o; };
let changed = () => {}; // branché plus bas sur la synchro du compte
const put = (s, o) => req(s, 'readwrite', st => st.put(stamp(o))).then(r => (changed(), r));
const del = (s, id) => { TOMB[id] = Date.now(); saveTomb(); return req(s, 'readwrite', st => st.delete(id)).then(r => (changed(), r)); };
const putMany = (s, arr) => req(s, 'readwrite', st => { arr.forEach(o => st.put(stamp(o))); }).then(r => (arr.length && changed(), r));
const delMany = (s, ids) => { const t = Date.now(); ids.forEach(id => { TOMB[id] = t; }); if (ids.length) saveTomb();
  return req(s, 'readwrite', st => { ids.forEach(id => st.delete(id)); }).then(r => (ids.length && changed(), r)); };

const S = {subjects: [], sessions: [], files: [], weekOff: 0};
const subj = id => S.subjects.find(x => x.id === id);
const sessOf = id => S.sessions.filter(x => x.subjectId === id).sort((a, b) => `${a.date}${a.heure}`.localeCompare(`${b.date}${b.heure}`));
const studyOf = id => sessOf(id).filter(x => x.type === 'etude').sort((a, b) => a.ordre - b.ordre);

/* ---------- Gemini ----------
   Deux sources de clés, essayées dans l'ordre :
   1. tes clés perso (Réglages, une ou plusieurs) : on bascule sur la suivante si l'une est épuisée ;
   2. le relais du site (/api/gemini) : plusieurs clés gardées sur le serveur, même bascule. */
const myKeys = () => [...new Set(String(set.key || '').split(/[\s,;]+/).filter(Boolean))];
let serverAI = 0; // nombre de clés du relais (0 = pas de relais)
const aiOn = () => myKeys().length > 0 || serverAI > 0;
const gText = j => ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map(p => p.text || '').join('');
async function gemini(contents, {json = false, system} = {}) {
  const body = {contents};
  if (system) body.systemInstruction = {parts: [{text: system}]};
  if (json) body.generationConfig = {responseMimeType: 'application/json'};
  const keys = myKeys(); let last = null;
  if (keys.length) {
    const start = (gemini.k = (gemini.k || 0) + 1) % keys.length;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[(start + i) % keys.length];
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(set.model)}:generateContent`,
        {method: 'POST', headers: {'Content-Type': 'application/json', 'x-goog-api-key': key}, body: JSON.stringify(body)});
      const j = await r.json().catch(() => ({}));
      if (r.ok) return gText(j);
      const m = (j.error && j.error.message) || `Erreur ${r.status}`;
      last = new Error(m + (r.status === 404 ? ' : modèle introuvable, choisis-en un autre dans Réglages.' : ''));
      if (!(r.status === 429 || r.status === 403 || r.status >= 500 || (r.status === 400 && /api.?key/i.test(m)))) throw last;
    }
  }
  if (!serverAI) throw last || new Error('Ajoute ta clé Gemini (gratuite) dans Réglages.');
  const r = await fetch('/api/gemini', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({model: set.model, body})});
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Erreur ${r.status}`); }
  if (!/event-stream/.test(r.headers.get('content-type') || '')) return gText(await r.json());
  // réponse en continu : on recolle les morceaux de texte envoyés par Gemini
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', out = '';
  for (;;) { const {value, done} = await rd.read(); if (done) break; buf += dec.decode(value, {stream: true});
    let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('data:')) { try { const j = JSON.parse(line.slice(5)); if (j.error) throw new Error(j.error.message); out += gText(j); } catch (e) { if (e.message && !/JSON/.test(e.message)) throw e; } } } }
  if (!out.trim()) throw new Error('Gemini n\'a rien renvoyé, réessaie.');
  return out;
}
let serverProj = ''; // projet Claude par défaut, réglé sur Netlify (CLAUDE_PROJECT_URL)
const pingServer = () => fetch('/api/gemini?ping=1').then(r => r.ok ? r.json() : {}).then(j => { serverAI = +j.keys || 0; serverProj = j.claudeProject || ''; }).catch(() => {});
const b64 = blob => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(blob); });

/* ---------- planification ---------- */
function studyDays(s, from, n) {
  const out = []; let d = parseD(from); const end = parseD(s.fin);
  for (let guard = 0; guard < 2000 && (n ? out.length < n : d <= end); guard++, d = addDays(d, 1))
    if (s.jours.includes(d.getDay())) out.push(ymd(d));
  return out;
}
// place les séances d'étude non faites à partir de `from`, puis recrée une révision chaque jour d'étude
async function schedule(s, from) {
  const study = studyOf(s.id); const todo = study.filter(x => !x.fait);
  const days = studyDays(s, from, todo.length);
  todo.forEach((x, i) => { x.date = days[i]; x.heure = s.heure; x.duree = s.duree; });
  const oldRev = sessOf(s.id).filter(x => x.type === 'revision' && !x.fait && x.date >= from);
  await delMany('sessions', oldRev.map(x => x.id));
  S.sessions = S.sessions.filter(x => !oldRev.includes(x));
  const revs = [];
  if (s.revision > 0) todo.forEach(x => {
    const i = study.indexOf(x); if (i < 1) return;
    const prev = study[i - 1], older = i > 2 ? study[(i * 7) % (i - 1)] : null;
    revs.push({id: uid(), subjectId: s.id, type: 'revision', date: x.date, heure: fromMin(toMin(s.heure) - s.revision), duree: s.revision,
      titre: 'Révision du jour', contenu: `Revoir : « ${prev.titre} »` + (older ? `, puis un rappel de « ${older.titre} »` : '') + '. Relis ton journal et reformule sans regarder.',
      fait: false, notes: {appris: '', compris: '', flou: ''}, liens: []});
  });
  S.sessions.push(...revs);
  await putMany('sessions', [...todo, ...revs]);
}
const libDocs = () => S.files.filter(f => f.lib).sort((a, b) => (b.cree || 0) - (a.cree || 0));
const docsOf = s => (s.docIds || []).map(id => S.files.find(f => f.id === id)).filter(Boolean);
const CP1252 = {'€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C, 'Ž': 0x8E,
  '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B, 'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F};
const CONT = '[\\u0080-\\u00BF\\u0152\\u0153\\u0160\\u0161\\u0178\\u017D\\u017E\\u0192\\u02C6\\u02DC\\u2013\\u2014\\u2018-\\u201A\\u201C-\\u201E\\u2020-\\u2022\\u2026\\u2030\\u2039\\u203A\\u20AC\\u2122]';
const MOJI = new RegExp(`[\\u00C2-\\u00DF]${CONT}|[\\u00E0-\\u00EF]${CONT}{2}|[\\u00F0-\\u00F4]${CONT}{3}`, 'g');
// « BÃ¢le » → « Bâle » : texte UTF-8 lu par erreur comme Windows-1252
const fixMoji = t => String(t ?? '').replace(MOJI, m => { try { return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from([...m].map(c => CP1252[c] ?? c.charCodeAt(0)))); } catch { return m; } });
const baseName = n => String(n).replace(/\.[a-z0-9]{1,5}$/i, '');
const docKind = t => /pdf/.test(t) ? 'PDF' : /word|officedocument/.test(t) ? 'Word' : /^image\//.test(t) ? 'Image' : /^text\//.test(t) ? 'Texte' : 'Fichier';
/* ---------- parties exactes d'un doc ----------
   Le doc est découpé sur ses vrais titres (Chapitre, Partie, 1.2…), au plus près d'une taille égale par séance.
   Chaque séance garde sa plage de texte (range) : « du début jusqu'à « Chapitre 2 » · p. 1–8 ». */
const HEAD_STRONG = /^(chapitre|chap\.|partie|section|titre|module|le[çc]on|s[ée]quence|annexe|introduction|conclusion|th[èe]me|exercices?)\b/i;
const HEAD_NUM = /^((\d{1,2}(\.\d{1,2}){0,3})|[IVXLC]{1,6}|[A-H])\s*[.)\-–:]?\s+\S/;
const short = (t, n = 60) => { t = String(t).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
function outline(text) {
  const paras = [], re = /\S[\s\S]*?(?=\n\s*\n|$)/g; let m;
  while ((m = re.exec(text))) paras.push({start: m.index, t: m[0].trim()});
  const seen = {}; paras.forEach(p => { if (p.t.length < 90) seen[p.t] = (seen[p.t] || 0) + 1; });
  const heads = [];
  for (const p of paras) {
    const t = p.t;
    if (t.length > 110 || t.includes('\n') || /^[\d\s./-]+$/.test(t) || seen[t] > 2) continue; // numéros de page, en-têtes répétés
    const strong = HEAD_STRONG.test(t) || (HEAD_NUM.test(t) && t.length < 90 && !/[.;,]$/.test(t));
    const weak = t.length < 90 && !/[.!?,;:]$/.test(t) && t.split(/\s+/).length < 12;
    if (strong || weak) heads.push({start: p.start, title: t, strong});
  }
  return {paras: paras.map(p => p.start), heads};
}
const pageOf = (d, off) => { const ps = d.pageStarts; if (!ps || !ps.length) return 0; let lo = 0, hi = ps.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ps[mid] <= off) lo = mid; else hi = mid - 1; } return lo + 1; };
// Libellés d'une plage [a, b[ du doc
function rangeInfo(d, a, b, ol = outline(d.text || '')) {
  const text = d.text || '', L = text.length, {heads} = ol;
  let fromH = null; for (const h of heads) { if (h.start <= a) fromH = h; else break; }
  const inside = heads.filter(h => h.start >= a && h.start < b), toH = heads.find(h => h.start >= b && h.start - b < 400);
  const snip = off => '« ' + short(text.slice(off, off + 80).split(/(?<=[.!?])\s/)[0], 45) + ' »';
  const pa = pageOf(d, a), pb = pageOf(d, Math.max(a, b - 1));
  const pages = pa ? (pa === pb ? `p. ${pa}` : `p. ${pa}–${pb}`) : '';
  const from = a <= 0 ? 'Du début' : `De « ${short(((inside[0] && inside[0].start - a < 300) ? inside[0] : fromH || {title: ''}).title || '', 55)} »`.replace('De «  »', 'De ' + snip(a));
  const to = b >= L ? 'jusqu\'à la fin' : toH ? `jusqu'à « ${short(toH.title, 55)} » (non inclus)` : `jusqu'à ${snip(b)}`;
  const main = (inside[0] && inside[0].start - a < (b - a) * 0.25) ? inside[0] : fromH;
  const subs = inside.filter(h => h.strong).slice(0, 5).map(h => short(h.title, 50));
  return {start: a, end: b, docId: d.id, pages, where: `${from} ${to}${pages ? ' · ' + pages : ''}`, title: main ? short(main.title, 70) : `${baseName(d.nom)}${pages ? ' — ' + pages : ''}`, subs};
}
function cutDoc(d, k) {
  const text = d.text || '', L = text.length;
  if (!L) return Array.from({length: k}, (_, i) => ({docId: d.id, start: null, end: null, pages: '', where: `Partie ${i + 1} sur ${k} de « ${baseName(d.nom)} »`, title: `${baseName(d.nom)} — partie ${i + 1}/${k}`, subs: []}));
  const ol = outline(text), cuts = [0], step = L / k;
  for (let i = 1; i < k; i++) {
    const ideal = step * i, prev = cuts[cuts.length - 1];
    const ok = x => x > prev + step * 0.3 && Math.abs(x - ideal) <= step * 0.4;
    const pick = arr => arr.filter(ok).sort((x, y) => Math.abs(x - ideal) - Math.abs(y - ideal))[0];
    let c = pick(ol.heads.filter(h => h.strong).map(h => h.start));
    if (c == null) c = pick(ol.heads.map(h => h.start));
    if (c == null) c = pick(ol.paras);
    if (c == null) c = Math.round(ideal);
    cuts.push(Math.min(L - 1, Math.max(c, prev + 1)));
  }
  cuts.push(L);
  return cuts.slice(0, -1).map((a, i) => rangeInfo(d, a, cuts[i + 1], ol));
}
// Nombre de séances par doc (selon la longueur du texte), puis découpe de chacun.
function chunksFor(s, n) {
  const docs = docsOf(s); if (!docs.length) return [];
  n = Math.max(n, docs.length);
  const w = docs.map(d => Math.max((d.text || '').length || d.taille, 1)), tot = w.reduce((a, b) => a + b, 0);
  const ks = w.map(x => Math.max(1, Math.floor(n * x / tot)));
  while (ks.reduce((a, b) => a + b, 0) < n) { let best = 0; w.forEach((x, i) => { if (x / ks[i] > w[best] / ks[best]) best = i; }); ks[best]++; }
  while (ks.reduce((a, b) => a + b, 0) > n) { const i = ks.indexOf(Math.max(...ks)); ks[i]--; }
  return docs.flatMap((d, i) => cutDoc(d, ks[i]));
}
const rangeHash = x => x.docId ? `#lire-${x.docId}${x.range ? `~${x.range[0]}-${x.range[1]}` : ''}` : '';
// Séances déjà créées sans plage précise (anciens plannings) : on leur donne leur partie exacte.
async function migrateRanges() {
  let changed = [];
  for (const s of S.subjects) for (const d of docsOf(s)) {
    const st = studyOf(s.id).filter(x => x.docId === d.id); if (!st.length || st.every(x => x.range)) continue;
    if (!(await docText(d))) continue;
    const ch = cutDoc(d, st.length);
    st.forEach((x, i) => { const c = ch[i]; x.range = [c.start, c.end]; x.where = c.where;
      if (/— partie \d+\/\d+$/.test(x.titre)) x.titre = c.title;
      if (/^Lis la partie \d+ sur \d+ de/.test(x.contenu)) x.contenu = `Apprends : ${c.where}. Résume en 5 lignes et note ce qui reste flou.`;
      changed.push(x); });
  }
  if (changed.length) { await putMany('sessions', changed); route(); }
}

const chunkSeance = c => ({titre: c.title, contenu: `Apprends : ${c.where}.${c.subs.length > 1 ? ` Au programme : ${c.subs.join(' ; ')}.` : ''} Résume en 5 lignes et note ce qui reste flou.`, docId: c.docId, range: c.start == null ? null : [c.start, c.end], where: c.where, ressources: []});
function fallbackPlan(s, n) {
  const docs = docsOf(s);
  if (docs.length) {
    const ch = chunksFor(s, n);
    return docs.map(d => ({titre: baseName(d.nom), objectifs: `Couvrir « ${baseName(d.nom)} »`, seances: ch.filter(c => c.docId === d.id).map(chunkSeance)})).filter(m => m.seances.length);
  }
  const parts = ['Découverte et bases', 'Pratique guidée', 'Approfondissement', 'Projet et consolidation'];
  const per = Math.ceil(n / parts.length);
  return parts.map((t, m) => ({titre: t, objectifs: '', seances: Array.from({length: Math.max(0, Math.min(per, n - m * per))}, (_, k) =>
    ({titre: `${t} — séance ${k + 1}`, contenu: `Travaille « ${s.nom} » : ${t.toLowerCase()}. Note ce que tu as compris à la fin.`, ressources: []}))})).filter(m => m.seances.length);
}
async function aiPlanDocs(s, n) {
  const docs = docsOf(s), ch = chunksFor(s, n), parts = []; let budget = 150000;
  for (const [i, d] of docs.entries()) { const t = (d.text || '').slice(0, Math.max(5000, Math.floor(budget / (docs.length - i)))); budget -= t.length; parts.push({text: `--- Document ${i + 1} : ${baseName(d.nom)} ---\n${t}`}); }
  const list = ch.map((c, i) => `Séance ${i + 1} — document ${docs.findIndex(d => d.id === c.docId) + 1} : ${c.where}${c.subs.length ? ` (sections : ${c.subs.join(' ; ')})` : ''}`).join('\n');
  const prompt = `Tu es un planificateur pédagogique. Les documents ci-dessus sont découpés en ${ch.length} séances de ${s.duree} minutes, dans cet ordre (ne change PAS le découpage) :
${list}
Sujet : ${s.nom}. Objectif : ${s.objectif || 'maîtriser le contenu'}. Niveau : ${s.niveau}.
Pour CHAQUE séance, dans le même ordre, donne : "module" (nom court du grand thème, le même pour des séances qui se suivent), "titre" (ce qu'on apprend, précis, 4 à 9 mots, d'après le contenu réel de la partie), "contenu" (2 phrases concrètes : notions clés à retenir dans cette partie et ce qu'il faut faire), "ressources" (0 à 1 lien fiable et stable, ou []).
Réponds uniquement en JSON : {"seances":[{"module":"","titre":"","contenu":"","ressources":[{"titre":"","url":""}]}]} avec EXACTEMENT ${ch.length} séances.`;
  const txt = await gemini([{role: 'user', parts: [...parts, {text: prompt}]}], {json: true});
  const j = JSON.parse(txt.replace(/^```(json)?|```$/g, '').trim()), out = Array.isArray(j.seances) ? j.seances : [];
  if (!out.length) throw new Error('Réponse inattendue de Gemini');
  const mods = [];
  ch.forEach((c, i) => { const x = out[i] || {}, base = chunkSeance(c), name = String(x.module || (mods.length ? mods[mods.length - 1].titre : baseName(docs[0].nom)));
    const seance = {...base, titre: String(x.titre || base.titre), contenu: `${x.contenu ? String(x.contenu) + ' ' : ''}À apprendre : ${c.where}.`, ressources: Array.isArray(x.ressources) ? x.ressources : []};
    if (!mods.length || mods[mods.length - 1].titre !== name) mods.push({titre: name, objectifs: '', seances: []});
    mods[mods.length - 1].seances.push(seance); });
  return mods;
}
async function aiPlan(s, n) {
  if (docsOf(s).some(d => d.text)) return aiPlanDocs(s, n);
  const docs = docsOf(s), parts = []; let tot = 0;
  for (const [i, d] of docs.entries()) {
    const t = await docText(d);
    if (t) parts.push({text: `--- Document ${i + 1} : ${d.nom} ---\n${t.slice(0, 200000)}`});
    else if (d.blob && /^(application\/pdf|image\/)/.test(d.type) && (tot += d.taille) < (myKeys().length ? 18e6 : 4e6)) parts.push({inline_data: {mime_type: d.type, data: await b64(d.blob)}});
  }
  const docTxt = docs.length ? `\nDocuments joints (numérotés) : ${docs.map((d, i) => `${i + 1}. ${d.nom}`).join(' ; ')}.
Le programme doit couvrir CES documents, dans un ordre logique. Pour chaque séance, ajoute "doc" (numéro du document à étudier) et "partie" (chapitre, section ou pages précises).` : '';
  const prompt = `Tu es un planificateur pédagogique. Crée un programme d'apprentissage en français.${docTxt}
Sujet : ${s.nom}
Objectif : ${s.objectif || 'maîtriser les bases'}
Niveau actuel : ${s.niveau}
Nombre de séances : EXACTEMENT ${n}, de ${s.duree} minutes chacune.
Réponds uniquement en JSON : {"modules":[{"titre":"","objectifs":"","seances":[{"titre":"","contenu":"ce que je fais pendant la séance, 2 à 3 phrases concrètes",${docs.length ? '"doc":1,"partie":"",' : ''}"ressources":[{"titre":"","url":""}]}]}]}
Regroupe les séances en 3 à 6 modules progressifs. Ressources : 0 à 2 par séance, uniquement des liens fiables et stables (documentation officielle, cours reconnus).`;
  const txt = await gemini([{role: 'user', parts: [...parts, {text: prompt}]}], {json: true});
  const j = JSON.parse(txt.replace(/^```(json)?|```$/g, '').trim());
  if (!Array.isArray(j.modules)) throw new Error('Réponse inattendue de Gemini');
  return j.modules;
}
let busy = 0; // planning en cours : pas de rechargement depuis la base pendant ce temps
async function buildPlan(s, useAI) {
  busy++; try { if (!S.subjects.includes(s)) S.subjects.push(s); await put('subjects', s); return await buildPlan2(s, useAI); } finally { busy--; }
}
async function buildPlan2(s, useAI) {
  for (const d of docsOf(s)) await docText(d);
  const n = Math.min(Math.max(studyDays(s, s.debut).length, 1), 150);
  let mods, ai = false;
  if (useAI && aiOn()) { try { mods = await aiPlan(s, n); ai = true; } catch (e) { toast('Gemini : ' + e.message + ' — plan simple utilisé.'); } }
  if (!mods) mods = fallbackPlan(s, n);
  const old = sessOf(s.id).filter(x => !x.fait);
  await delMany('sessions', old.map(x => x.id)); S.sessions = S.sessions.filter(x => !old.includes(x));
  const done = studyOf(s.id).length; let k = done; const docs = docsOf(s);
  s.modules = mods.map(m => ({titre: String(m.titre || 'Module'), objectifs: String(m.objectifs || '')}));
  const items = [];
  mods.forEach((m, mi) => (m.seances || []).forEach(x => items.push({id: uid(), subjectId: s.id, type: 'etude', ordre: k++, module: mi,
    titre: String(x.titre || 'Séance'), docId: x.docId || (docs[(+x.doc || 0) - 1] || {}).id || null, range: x.range || null, where: x.where || '',
    contenu: String(x.contenu || '') + (!x.where && x.partie && docs[(+x.doc || 0) - 1] ? `\nÀ étudier : « ${docs[+x.doc - 1].nom} », ${x.partie}.` : ''), fait: false, notes: {appris: '', compris: '', flou: ''},
    liens: (x.ressources || []).filter(r => safeUrl(r.url)).map(r => ({titre: String(r.titre || r.url), url: r.url}))})));
  S.sessions.push(...items); await put('subjects', s);
  await schedule(s, s.debut > today() ? s.debut : today());
  return ai;
}

/* ---------- rendu ---------- */
const evLine = x => { const s = subj(x.subjectId) || {couleur: '#888', nom: '?'};
  return `<li class="${x.fait ? 'done' : ''}${x.id === S.justDone ? ' just' : ''}" data-sess="${esc(x.id)}" style="--c:${esc(s.couleur)}"><span class="t">${esc(x.heure)}<small>${esc(x.duree)} min</small></span>
  <span class="what"><span class="dot"></span><span class="tag">${esc(s.nom)}</span> ${x.type === 'revision' ? '<span class="tag rev">révision</span>' : ''}<br><b>${esc(x.titre)}</b>${x.fait ? ' <span class="tag">· fait</span>' : ''}${x.where ? `<span class="where">${esc(x.where)}</span>` : ''}${sessLinks(x)}</span></li>`; };
// liens rapides d'une séance : explication Claude + doc à lire
function sessLinks(x, mini = false) {
  if (x.type !== 'etude') return '';
  const d = x.docId && S.files.find(f => f.id === x.docId);
  if (mini) return claudeLink(sessionClaude(x), '', 'mini');
  return `<span class="slinks">${d ? `<a class="rlink" href="${esc(rangeHash(x))}">${x.range ? 'Lire cette partie' : 'Lire le doc'}</a>` : ''}${claudeLink(sessionClaude(x), d ? 'Expliquer cette partie' : 'Expliquer avec Claude', 'sm')}</span>`;
}
const progress = id => { const st = studyOf(id); return st.length ? Math.round(100 * st.filter(x => x.fait).length / st.length) : 0; };

const mainSubject = list => subj((list.find(x => !x.fait) || {}).subjectId) || S.subjects.find(z => studyOf(z.id).some(x => !x.fait)) || S.subjects[0];
const CL = 'M200 188H290A78 78 0 0 0 290 32H110A78 78 0 0 0 110 188Z';
function track(s) {
  const st = studyOf(s.id), n = st.length, d = st.filter(x => x.fait).length, p = n ? d / n : 0;
  const end = st.length ? st[st.length - 1].date : s.fin, jl = Math.max(0, Math.round((parseD(end) - parseD(today())) / 864e5));
  return `<figure class="track" data-p="${p}"><svg viewBox="0 0 400 220" role="img" aria-label="${d} séances faites sur ${n} pour ${esc(s.nom)}">
  <rect class="tartan" x="16" y="16" width="368" height="188" rx="94"/><rect class="infield" x="48" y="48" width="304" height="124" rx="62"/>
  <path class="mid" d="${CL}"/><path class="ticks" d="${CL}" pathLength="${Math.max(n, 1)}"/>
  <path class="run" d="${CL}" pathLength="100" style="--p:${(p * 100).toFixed(2)}"/>
  <g class="finish"><rect x="197" y="174" width="6" height="28"/><rect x="197" y="174" width="3" height="7"/><rect x="200" y="181" width="3" height="7"/><rect x="197" y="188" width="3" height="7"/><rect x="200" y="195" width="3" height="7"/></g>
  <text class="jl" x="200" y="112">J-${jl}</text><text class="lap" x="200" y="140">tour ${Math.min(d + 1, n)} sur ${n}</text>
  <g class="runner"><circle r="11"/><circle r="4"/></g></svg>
  <figcaption><span class="dot" style="--c:${esc(s.couleur)}"></span>${esc(s.nom)} <span class="muted">· ${Math.round(p * 100)} % du parcours</span></figcaption></figure>`;
}
/* ---------- mots de motivation ----------
   Un mot du jour (le même toute la journée), un salut selon l'heure, une phrase selon où tu en es,
   des encouragements pendant le chrono et des félicitations variées. */
const MOTS = [
  'Un tour après l\'autre. C\'est comme ça qu\'on finit la course.',
  'Les champions ne s\'entraînent pas quand ils ont envie : ils s\'entraînent.',
  'Vingt minutes aujourd\'hui valent mieux que trois heures la veille de l\'examen.',
  'Ce que tu révises ce soir, tu le sais demain.',
  'La régularité bat le talent quand le talent n\'est pas régulier.',
  'Pas besoin d\'aller vite. Il faut juste ne pas s\'arrêter.',
  'Chaque séance est un tour de piste de plus dans tes jambes.',
  'Commence. La motivation arrive en courant.',
  'Le plus dur, c\'est de lacer ses chaussures. Ouvre ton cours.',
  'Tu ne cours pas contre les autres. Tu cours contre le toi d\'hier.',
  'Un chapitre compris vaut mieux que trois chapitres survolés.',
  'Le diplôme se gagne une séance à la fois.',
  'Fatigué ? Fais juste les 10 premières minutes. Après, on verra.',
  'Ce qui est flou aujourd\'hui sera clair à la révision de demain.',
  'Les petits pas de chaque jour font les grands sprints de fin d\'année.',
  'Ta future version te remercie déjà pour cette séance.',
  'Discipline aujourd\'hui, liberté le jour de l\'examen.',
  'Respire, concentre-toi, et lance le chrono.',
  'Le dernier virage est toujours le plus beau. Tiens bon.',
  'Personne ne voit l\'entraînement. Tout le monde voit le résultat.',
  'Une page, puis une autre. C\'est déjà une victoire.',
  'Tu as déjà fait le plus difficile : tu as commencé ce parcours.',
  'Apprendre, c\'est comme courir : ça devient facile en le faisant.',
  'Garde le rythme. La ligne d\'arrivée approche.',
  'Ce n\'est pas la vitesse qui compte, c\'est la constance.',
  'Mets ton téléphone loin, ton cours devant toi, et fonce.',
  'Chaque notion apprise est un obstacle franchi.',
  'Tu es plus proche du but qu\'hier.',
  'Les grandes réussites sont faites de séances ordinaires.',
  'Aujourd\'hui, tu t\'entraînes. Le jour J, tu cours.'];
const WIN = ['Tour validé, bien joué !', 'Encore un tour dans les jambes. Bravo !', 'Excellent ! Ta régularité paie.', 'Séance bouclée. Tu avances, continue !',
  'Ligne franchie ! Note vite ce que tu as retenu.', 'Bravo ! Un pas de plus vers l\'examen.', 'Tu gères. Prends 5 minutes de pause, tu les as méritées.'];
const GO = ['C\'est parti ! Concentre-toi, tu peux le faire.', 'Départ ! Téléphone de côté, on fonce.', 'Top départ. Un tour à la fois.', 'À toi de jouer !'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const motDuJour = (d = today()) => MOTS[[...d].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % MOTS.length];
const hello = () => { const h = new Date().getHours(); return h < 5 ? 'Encore debout ? Ne veille pas trop' : h < 12 ? 'Bonjour' : h < 18 ? 'Bon après-midi' : 'Bonsoir'; };
function cheer(left, done, streak) {
  if (!left && done) return streak > 1 ? `${streak} jours de suite. Tu es en feu, garde cette série !` : 'Journée bouclée. Repose-toi, tu l\'as bien mérité.';
  if (!left) return 'Pas de séance aujourd\'hui : récupère, la course reprend demain.';
  if (done) return `Déjà ${done} de faite${done > 1 ? 's' : ''}. Plus que ${left}, tu y es presque !`;
  if (streak > 1) return `${streak} jours de suite : ne casse pas la série aujourd'hui !`;
  return left > 1 ? 'Commence par la première. Le reste suivra.' : 'Une seule séance et la journée est gagnée.';
}
// encouragement du chrono selon le temps écoulé
const chronoCheer = f => f >= 1 ? 'Ligne d\'arrivée ! Valide ta séance.' : f >= .9 ? 'Sprint final, plus que quelques minutes !' : f >= .75 ? 'Dernier virage, tiens bon !' :
  f >= .5 ? 'Mi-parcours. Tu fais du bon travail.' : f >= .25 ? 'Bon rythme, continue comme ça.' : 'Départ lancé. Reste concentré.';
const REST = ['Repos', 'Récupération', 'Jour off', 'Pause méritée'];

function hero(list, extra) {
  const d = new Date(), t = today(), nm = d.getHours() * 60 + d.getMinutes();
  const left = list.filter(x => !x.fait), done = list.length - left.length, mn = left.reduce((a, x) => a + x.duree, 0);
  const nx = left.find(x => toMin(x.heure) + x.duree > nm) || left[0];
  const doneDays = new Set(S.sessions.filter(x => x.fait).map(x => x.date)); let streak = 0, k = new Date();
  if (!doneDays.has(ymd(k))) k = addDays(k, -1);
  while (doneDays.has(ymd(k))) { streak++; k = addDays(k, -1); }
  const wk = S.sessions.filter(x => x.date >= t && x.date <= ymd(addDays(d, 6)) && !x.fait).reduce((a, x) => a + x.duree, 0);
  let bib = '';
  if (nx) { const s = subj(nx.subjectId), dm = toMin(nx.heure) - nm;
    const when = dm <= 0 ? 'c\'est maintenant' : 'dans ' + (dm >= 60 ? `${Math.floor(dm / 60)} h ${pad(dm % 60)}` : `${dm} min`);
    bib = `<div class="bib" style="--c:${esc(s.couleur)}"><span class="holes" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    <span class="bn" aria-hidden="true">${nx.type === 'revision' ? 'R' : nx.ordre + 1}</span>
    <div class="bt"><span class="small">${esc(s.nom)} · ${esc(nx.heure)} · ${esc(when)}</span><b>${nx.type === 'revision' ? 'Révision : ' : ''}${esc(nx.titre)}</b></div>
    <div class="row"><button class="go" data-act="chrono" data-id="${esc(nx.id)}">Lancer le chrono · ${esc(nx.duree)} min</button><button data-act="opensess" data-id="${esc(nx.id)}">Voir la séance</button></div></div>`; }
  else if (list.length) bib = `<div class="bib won"><span class="bn" aria-hidden="true">${done}</span><div class="bt"><b>Journée bouclée.</b><span class="small">${done} séance${done > 1 ? 's' : ''} validée${done > 1 ? 's' : ''} aujourd'hui. Pense à noter ce que tu as retenu.</span></div></div>`;
  const ms = mainSubject(list);
  return `<section class="hero"><div class="hero-txt"><p class="kick">${esc(fmtDay(t))} · ${esc(hello())}</p>
  ${extra || `<h1>${left.length ? `Encore <em>${left.length}</em> séance${left.length > 1 ? 's' : ''} aujourd'hui` : list.length ? 'Tout est fait, <em>bravo</em>' : 'Jour de repos'}</h1>
  <p class="cheer">${esc(cheer(left.length, done, streak))}</p>
  ${bib}
  <ul class="stats"><li><b><span data-count="${done}">${done}</span>/${list.length}</b><span>séances du jour</span></li><li><b data-count="${streak}">${streak}</b><span>jour${streak > 1 ? 's' : ''} de suite</span></li><li><b>${Math.floor(wk / 60)} h ${pad(wk % 60)}</b><span>prévues sur 7 jours</span></li></ul>`}
  <blockquote class="motiv"><span>Mot du jour</span>${esc(motDuJour())}</blockquote></div>
  ${ms ? track(ms) : `<figure class="track" data-p="0"><svg viewBox="0 0 400 220" aria-hidden="true"><rect class="tartan" x="16" y="16" width="368" height="188" rx="94"/><rect class="infield" x="48" y="48" width="304" height="124" rx="62"/><path class="mid" d="${CL}"/><text class="jl" x="200" y="124">Prêt ?</text><g class="runner"><circle r="11"/><circle r="4"/></g></svg></figure>`}</section>`;
}
function vToday() {
  const t = today(), list = S.sessions.filter(x => x.date === t).sort((a, b) => a.heure.localeCompare(b.heure));
  const next = S.sessions.filter(x => x.date > t && x.date <= ymd(addDays(new Date(), 6))).sort((a, b) => (a.date + a.heure).localeCompare(b.date + b.heure));
  if (!S.subjects.length) return hero([], `<h1>Qu'est-ce que tu veux <em>apprendre</em> ?</h1><p class="lead">Donne un sujet, un objectif et une date limite. Le programme se découpe en séances, une par jour d'étude, avec une révision de la veille avant chacune.</p><div class="row"><button class="go" data-act="new">Ajouter ce que je veux apprendre</button><button data-act="demo">Voir un exemple rempli</button></div>`);
  const now = new Date(), nm = now.getHours() * 60 + now.getMinutes(), at = list.findIndex(x => toMin(x.heure) > nm);
  const rows = list.map(evLine);
  if (list.length) rows.splice(at < 0 ? rows.length : at, 0, `<li class="now" aria-hidden="true"><span class="t">${pad(now.getHours())}:${pad(now.getMinutes())}</span><span class="what"><i class="pin"></i>maintenant</span></li>`);
  return `${hero(list)}
  ${list.length ? `<h2>Le programme du jour</h2><ul class="day">${rows.join('')}</ul>` : ''}
  <h2>Les 7 prochains jours</h2>${next.length ? `<ul class="day">${next.map(x => evLine(x).replace('<span class="t">', `<span class="t"><small class="wd">${esc(JOURS[parseD(x.date).getDay()])} ${esc(parseD(x.date).getDate())}</small>`)).join('')}</ul>` : '<p class="muted">Rien de prévu.</p>'}
  <h2>Tes sujets</h2>${subjCards()}`;
}
const subjCards = () => `<ul class="subjects">${S.subjects.map(s => `<li style="--c:${esc(s.couleur)}" data-subj="${esc(s.id)}"><span><span class="dot"></span><b>${esc(s.nom)}</b><br><span class="muted small">${esc(s.objectif || 'Sans objectif précis')} · jusqu'au ${esc(parseD(s.fin).toLocaleDateString('fr-FR', {day: 'numeric', month: 'long'}))}</span></span>
  <span><span class="bar"><i style="width:${progress(s.id)}%"></i></span><span class="pct">${progress(s.id)} % fait</span></span></li>`).join('')}</ul>`;

function vWeek() {
  const now = new Date(), mon = addDays(now, -((now.getDay() + 6) % 7) + 7 * S.weekOff), t = today();
  const days = Array.from({length: 7}, (_, i) => ymd(addDays(mon, i)));
  return `<div class="spread"><h1>Semaine du ${esc(parseD(days[0]).toLocaleDateString('fr-FR', {day: 'numeric', month: 'long'}))}</h1>
  <div class="row"><button data-act="wk" data-d="-1" aria-label="Semaine précédente">←</button><button data-act="wk" data-d="0">Aujourd'hui</button><button data-act="wk" data-d="1" aria-label="Semaine suivante">→</button></div></div>
  <div class="week">${days.map(d => `<div class="col ${d === t ? 'today' : ''}"><h3>${esc(parseD(d).toLocaleDateString('fr-FR', {weekday: 'short', day: 'numeric'}))}</h3>
  ${S.sessions.filter(x => x.date === d).sort((a, b) => a.heure.localeCompare(b.heure)).map(x => { const s = subj(x.subjectId) || {};
    return `<div class="evw"><button class="ev ${x.type === 'revision' ? 'rev' : ''} ${x.fait ? 'ok' : ''}" style="--c:${esc(s.couleur)}" data-sess="${esc(x.id)}"><b>${esc(x.heure)}</b> ${esc(x.titre)}</button>${sessLinks(x, true)}</div>`; }).join('') || `<p class="rest">${REST[parseD(d).getDate() % REST.length]}</p>`}</div>`).join('')}</div>`;
}

function vSubjects() {
  return `<div class="spread"><h1>Sujets</h1><button class="pri" data-act="new">Nouveau sujet</button></div>
  ${S.subjects.length ? subjCards() : `<div class="empty"><p>Un cours, un module, une compétence : ajoute-le ici et le programme se range dans l'agenda.</p><button data-act="demo">Voir un exemple rempli</button></div>`}`;
}

function vSubject(id) {
  const s = subj(id); if (!s) return '<p>Sujet introuvable.</p>';
  const st = studyOf(id), files = [...docsOf(s), ...S.files.filter(f => f.subjectId === id)];
  const journal = sessOf(id).filter(x => x.notes && (x.notes.appris || x.notes.compris || x.notes.flou)).reverse();
  return `<p><a href="#sujets">← Sujets</a></p><div class="spread"><div><h1><span class="dot" style="--c:${esc(s.couleur)};width:16px;height:16px"></span>${esc(s.nom)}</h1><p class="muted">${esc(s.objectif)} · niveau ${esc(s.niveau)} · ${esc(s.jours.map(j => JOURS[j]).join(', '))} à ${esc(s.heure)}</p></div>
  <div class="row"><button class="go" data-act="editplan" data-id="${esc(id)}">Modifier le planning</button><button data-act="resched" data-id="${esc(id)}">Réorganiser la suite</button><button data-act="regen" data-id="${esc(id)}">Regénérer le programme</button><button class="danger" data-act="delsubj" data-id="${esc(id)}">Supprimer</button></div></div>
  <div class="bar" style="--c:${esc(s.couleur)};margin-top:18px"><i style="width:${progress(id)}%"></i></div><p class="small">${st.filter(x => x.fait).length} / ${st.length} séances faites · fin prévue le ${esc(st.length ? parseD(st[st.length - 1].date).toLocaleDateString('fr-FR') : '—')}</p>
  <div class="grid2" style="align-items:start;gap:24px">
  <section><h2>Programme</h2>${(s.modules || []).map((m, mi) => `<div class="mod"><h3>${esc(m.titre)}</h3>${m.objectifs ? `<div class="muted small">${esc(m.objectifs)}</div>` : ''}<ol>${st.filter(x => x.module === mi).map(x =>
    `<li class="${x.fait ? 'ok' : ''}${x.id === S.justDone ? ' just' : ''}" data-sess="${esc(x.id)}"><span class="tt">${esc(x.titre)}</span>${sessLinks(x, true)} <span class="muted small">· ${esc(parseD(x.date).toLocaleDateString('fr-FR', {day: 'numeric', month: 'short'}))}</span></li>`).join('')}</ol></div>`).join('')}</section>
  <section class="side"><h2 style="margin-top:0">Assistant</h2><div class="chat" id="chat">${(s.chat || []).map(m => `<div class="msg ${m.role}"><span class="who">${m.role === 'user' ? 'Toi' : 'Assistant'}</span>${md(m.text)}</div>`).join('') || '<p class="muted small">Il connaît ton programme et ce que tu as noté dans ton journal. Demande-lui une explication, un exemple ou un quiz.</p>'}</div>
    <div class="row" style="margin:10px 0"><button data-act="ask" data-id="${esc(id)}" data-q="Fais-moi un quiz de 5 questions sur ce que j'ai appris d'après mon journal. Pose une question à la fois et corrige-moi.">Quiz</button>
    <button data-act="ask" data-id="${esc(id)}" data-q="Résume ce que j'ai appris jusqu'ici et dis-moi ce qui semble encore flou.">Bilan</button>
    <button data-act="ask" data-id="${esc(id)}" data-q="Prépare-moi la prochaine séance : points clés et 2 ressources fiables.">Prochaine séance</button></div>
    <form id="askf" data-id="${esc(id)}"><textarea id="q" placeholder="Ta question…" rows="2"></textarea>
    <div class="spread" style="margin-top:8px"><label class="small" style="display:flex;gap:6px;margin:0"><input type="checkbox" id="withFiles" style="width:auto"> Joindre les fichiers du sujet</label><button class="pri">Envoyer</button></div></form>
  <h2>Projet Claude</h2>${projOf(s) ? `<p class="small">Les liens « Expliquer » s'ouvrent dans <a href="${esc(projOf(s))}" target="_blank" rel="noopener">${PROJ_RE.test(s.claudeUrl || '') ? 'le projet de ce sujet' : 'ton projet Claude par défaut'}</a>. Pour que Claude ait tes cours, ajoute-y les docs <button class="link" data-act="projdocs" data-id="${esc(id)}">télécharger les docs</button> et les instructions <button class="link" data-act="projinstr" data-id="${esc(id)}">copier</button>. Un autre projet pour ce sujet ? Colle son lien ci-dessous.</p>`
    : `<ol class="steps small"><li>Sur Claude, crée un projet : <a href="https://claude.ai/projects" target="_blank" rel="noopener">claude.ai/projects</a> → « Créer un projet ».</li>
    <li>Ajoute tes docs dans « Fichiers du projet » ${docsOf(s).length ? `<button class="link" data-act="projdocs" data-id="${esc(id)}">${docsOf(s).length > 1 ? `télécharger les ${docsOf(s).length} docs` : 'télécharger le doc'}</button>` : ''}.</li>
    <li>Colle les instructions dans « Instructions du projet » <button class="link" data-act="projinstr" data-id="${esc(id)}">copier les instructions</button>.</li>
    <li>Copie le lien du projet (barre d'adresse) et colle-le ici.</li></ol>`}
  <div class="row"><input id="projurl" placeholder="https://claude.ai/project/…" value="${esc(s.claudeUrl || '')}" style="flex:1 1 200px"><button data-act="projsave" data-id="${esc(id)}">${PROJ_RE.test(s.claudeUrl || '') ? 'Mettre à jour' : 'Lier'}</button></div>
  <h2>Liens</h2><ul class="list">${(s.liens || []).map((l, i) => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.titre)}</a><button class="link" data-act="dellink" data-id="${esc(id)}" data-i="${i}">retirer</button></li>`).join('')}</ul>
  <form id="linkf" data-id="${esc(id)}" class="row"><input name="t" placeholder="Titre" style="flex:1 1 140px"><input name="u" type="url" placeholder="https://…" required style="flex:2 1 200px"><button>Ajouter</button></form>
  <h2>Fichiers</h2><ul class="list">${files.map(f => `<li><a href="#" data-act="openfile" data-fid="${esc(f.id)}">${esc(f.nom)}</a><span class="muted small">${f.lib ? 'doc lié · ' : ''}${esc(Math.ceil(f.taille / 1024))} Ko</span>${f.lib ? '' : `<button class="link" data-act="delfile" data-fid="${esc(f.id)}">supprimer</button>`}</li>`).join('')}</ul>
  <label class="btn">Ajouter un fichier<input type="file" multiple hidden data-upload="${esc(id)}"></label></section></div>
  <h2>Journal</h2>${journal.length ? journal.map(x => `<div class="journal"><b>${esc(parseD(x.date).toLocaleDateString('fr-FR'))} · ${esc(x.titre)}</b>
    ${x.notes.appris ? `<div><span class="muted small">Appris :</span> ${esc(x.notes.appris)}</div>` : ''}${x.notes.compris ? `<div><span class="muted small">Compris :</span> ${esc(x.notes.compris)}</div>` : ''}${x.notes.flou ? `<div><span class="muted small">Encore flou :</span> ${esc(x.notes.flou)}</div>` : ''}</div>`).join('') : '<p class="muted">Rien encore. Après une séance, ouvre-la et note ce que tu as retenu : tout se retrouve ici, du plus récent au plus ancien.</p>'}`;
}

function vDocs() {
  const docs = libDocs(), sel = S.sel || (S.sel = new Set());
  return `<div class="spread"><div><p class="kick">Ta bibliothèque</p><h1>Mes <em>docs</em></h1></div><button data-act="docedit">Écrire un doc</button></div>
  <p class="lead">Dépose un cours, un polycopié ou tes notes : l'app le lit et crée aussitôt son planning d'étude. Tu peux aussi cocher plusieurs docs pour les regrouper dans un seul planning.</p>
  <label class="drop" id="drop"><input type="file" multiple hidden data-libupload accept=".pdf,.docx,.txt,.md,.csv,.html,.htm,.json,image/*,application/pdf,text/*">
  <span class="dsheet" aria-hidden="true"><i></i><i></i><i></i></span><b>Glisse tes fichiers ici</b><span class="muted small">ou touche pour choisir · PDF, Word, images, texte</span></label>
  ${docs.length ? `<ul class="docs">${docs.map(d => { const used = S.subjects.filter(z => (z.docIds || []).includes(d.id));
    return `<li class="doc ${sel.has(d.id) ? 'sel' : ''}"><label class="pick"><input type="checkbox" data-pick="${esc(d.id)}" ${sel.has(d.id) ? 'checked' : ''}><span class="kind k-${esc(docKind(d.type))}">${esc(docKind(d.type))}</span></label>
    <a href="#lire-${esc(d.id)}" class="dname">${esc(d.nom)}</a>
    <span class="muted small">${d.etat === 'lecture' ? '<span class="extracting">lecture du doc…</span>' : d.err ? `<span class="warn">${esc(d.err)}</span>` : d.text != null ? `${esc(d.kind || docKind(d.type))}${d.pages ? ` · ${d.pages} p.` : ''} · ~${esc(fmtMinutes(d.text.length))} d'écoute` : `${esc(Math.max(1, Math.ceil(d.taille / 1024)))} Ko`}${used.length ? ` · planifié dans ${used.map(z => esc(z.nom)).join(', ')}` : ''}</span>
    <span class="row"><a class="link" href="#lire-${esc(d.id)}">lire</a>${/^text\//.test(d.type) ? `<button class="link" data-act="docedit" data-id="${esc(d.id)}">modifier</button>` : ''}<button class="link" data-act="docdel" data-id="${esc(d.id)}">supprimer</button></span></li>`; }).join('')}</ul>`
    : `<div class="empty"><p>Aucun doc pour l'instant. Ajoute un PDF de cours ou écris tes notes : ils pourront devenir un planning d'étude.</p></div>`}
  <div class="planbar ${sel.size ? 'on' : ''}"><span><b>${sel.size}</b> doc${sel.size > 1 ? 's' : ''} sélectionné${sel.size > 1 ? 's' : ''}</span><button class="go" data-act="plandocs" ${sel.size ? '' : 'disabled'}>Faire mon planning d'étude</button></div>`;
}
function docEditor(id) {
  const d = id && S.files.find(f => f.id === id);
  const fill = async () => { if (d) $('#dtxt').value = d.blob ? await d.blob.text() : (d.text || ''); };
  dlg(`<h2 style="margin-top:0">${d ? 'Modifier le doc' : 'Nouveau doc'}</h2><form id="docf" data-id="${esc(id || '')}">
  <label for="dt">Titre</label><input id="dt" name="titre" required value="${esc(d ? baseName(d.nom) : '')}" placeholder="Ex. Chapitre 3 — Provisions techniques">
  <label for="dtxt">Contenu</label><textarea id="dtxt" name="texte" class="big" placeholder="Colle ou écris ton cours, tes notes, un plan…"></textarea>
  <div class="row" style="margin-top:16px"><button class="pri">Enregistrer</button><button type="button" data-act="close">Annuler</button></div></form>`);
  fill();
}
async function addLibFiles(list) {
  const added = [];
  for (const file of list) { const f = {id: uid(), subjectId: null, lib: true, nom: fixMoji(file.name), type: file.type || 'application/octet-stream', taille: file.size, blob: file, cree: Date.now(), etat: 'lecture'}; await put('files', f); S.files.push(f); added.push(f); }
  route(); toast(list.length > 1 ? `${list.length} docs ajoutés, lecture en cours…` : 'Doc ajouté, lecture en cours…');
  for (const f of added) { await docText(f); if (/^(docs|lire-)/.test(location.hash.slice(1))) route(); }
  if (set.auto !== false) await autoPlan(added.filter(f => f.text && f.text.trim()));
}
/* Planning automatique : chaque lot de docs ajoutés devient un sujet avec son programme.
   ~1 séance pour 6 000 caractères (lecture + notes), entre 3 et 40 séances, du lundi au vendredi. */
async function autoPlan(docs) {
  if (!docs.length) return;
  const chars = docs.reduce((n, d) => n + d.text.length, 0), n = Math.min(40, Math.max(3, Math.ceil(chars / 6000)));
  const base = {jours: [1, 2, 3, 4, 5], fin: '2100-01-01'}, debut = ymd(new Date());
  const days = studyDays({...base}, debut, n);
  const s = {id: uid(), nom: docs.length > 1 ? `${baseName(docs[0].nom)} + ${docs.length - 1} doc${docs.length > 2 ? 's' : ''}` : baseName(docs[0].nom),
    objectif: 'Maîtriser le contenu de ' + (docs.length > 1 ? 'ces documents' : 'ce document'), niveau: 'débutant', couleur: COLORS[S.subjects.length % COLORS.length],
    debut, fin: days[days.length - 1], heure: set.autoH || '18:00', duree: +set.autoD || 60, revision: 15, jours: base.jours,
    modules: [], liens: [], chat: [], cree: Date.now(), docIds: docs.map(d => d.id), auto: true};
  S.subjects.push(s);
  toast(aiOn() ? 'Gemini lit le doc et prépare ton planning d\'étude…' : 'Je prépare ton planning d\'étude…');
  const ai = await buildPlan(s, aiOn());
  location.hash = 'sujet-' + s.id; route();
  toast(`Planning créé : ${n} séance${n > 1 ? 's' : ''} jusqu'au ${parseD(s.fin).toLocaleDateString('fr-FR', {day: 'numeric', month: 'long'})}${ai ? ', programme fait par Gemini' : ''}. Tu peux le régénérer depuis le sujet.`);
}
/* ---------- lecture des docs (même chaîne que Lumen) ----------
   PDF → pdf.js (paragraphes recollés), Word → mammoth, texte/HTML → direct,
   photos et PDF scannés → transcription par Gemini. Le texte est gardé avec le doc. */
const OCR_PROMPT = "Transcris fidèlement tout le texte de ce document, dans l'ordre de lecture, sans rien résumer ni commenter. Sépare les paragraphes par une ligne vide. Pour un tableau, écris une ligne par rangée. Écris chaque formule mathématique, équation ou expression scientifique en LaTeX : $…$ dans une phrase, $$…$$ pour une formule seule sur sa ligne (fractions avec \\frac, puissances, indices, racines, sommes, intégrales, lettres grecques…). En notation actuarielle, garde exactement les symboles : indices à gauche {}_{t}p_{x}, {}_{m|}q_{x}, durées \\angl{n} (ex. \\ddot{a}_{x:\\angl{n}}, A^{1}_{x:\\angl{n}}), barres (\\bar{A}_x), exposants (i^{(m)}). Ne renvoie que la transcription.";
const ocr = (mediaType, data) => gemini([{role: 'user', parts: [{inline_data: {mime_type: mediaType, data}}, {text: OCR_PROMPT}]}]);
const fmtMinutes = chars => { const m = Math.max(1, Math.round(chars / 900)); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const extracting = new Map();
function docText(f, {force = false} = {}) {
  const needPages = /pdf/.test(f.type) && f.kind === 'pdf' && !f.pageStarts; // anciens docs : on récupère les pages
  if (f.text != null && !force && !needPages) return Promise.resolve(f.text);
  if (extracting.has(f.id)) return extracting.get(f.id);
  if (!f.blob) return Promise.resolve(null); // fichier pas encore arrivé depuis le compte
  const p = (async () => {
    f.etat = 'lecture'; delete f.err;
    try {
      const file = f.blob instanceof File ? f.blob : new File([f.blob], f.nom, {type: f.type});
      const r = await window.Extract.extractFile(file, {ocr: aiOn() ? ocr : null, forceOcr: force && aiOn(), progress: m => { const x = $('#readProg'); if (x) x.textContent = m; }});
      Object.assign(f, {text: r.text || '', kind: r.kind, pages: r.pages || null, pageStarts: r.pageStarts || null});
      if (!f.text.trim()) f.err = 'Aucun texte trouvé dans ce doc.';
    } catch (e) { f.text = null; f.err = e.message || 'Lecture impossible.'; }
    delete f.etat; await put('files', f); extracting.delete(f.id); return f.text;
  })();
  extracting.set(f.id, p); return p;
}
/* ---------- liens Claude : ouvrent claude.ai avec la demande d'explication déjà écrite ---------- */
const CLAUDE_MAX = 7000; // longueur max du lien encodé (au-delà, l'extrait est raccourci)
// Projet Claude lié à un sujet : les docs y sont déjà, donc le lien ouvre CE projet
// avec une demande courte (le début du passage suffit à le retrouver).
const PROJ_RE = /^https:\/\/claude\.ai\/(code\/)?project\/[\w-]+/;
const defProj = () => PROJ_RE.test(set.proj || '') ? set.proj : serverProj;
// projet du sujet s'il en a un, sinon le projet par défaut (Réglages ou Netlify)
const projOf = s => (s && PROJ_RE.test(s.claudeUrl || '') ? s.claudeUrl : '') || defProj();
const subjOfDoc = id => S.subjects.find(z => (z.docIds || []).includes(id));
function claudeUrl(head, extrait = '', tail = '', proj = '') {
  // Claude ne pré-remplit la demande que pour une nouvelle conversation (/new?q=) :
  // le lien principal est donc toujours celui-là ; le projet éventuel est gardé après le #.
  if (proj) return claudeUrl(head, extrait, tail) + '#proj=' + encodeURIComponent(proj);
  const build = x => 'https://claude.ai/new?q=' + encodeURIComponent(head + (x ? `\n\nExtrait du cours :\n---\n${x}\n---` : '') + (tail ? '\n\n' + tail : ''));
  let x = String(extrait || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(), url = build(x);
  while (url.length > CLAUDE_MAX && x.length > 200) { x = x.slice(0, Math.floor(x.length * Math.min(.9, CLAUDE_MAX / url.length))).replace(/\s+\S*$/, '') + ' […]'; url = build(x); }
  return url;
}
const CLAUDE_ASK = "Explique-moi clairement cette partie de mon cours, en français, comme un bon professeur : l'idée principale, les notions clés définies simplement, un exemple concret (chiffré si c'est du calcul), les pièges fréquents, puis 3 questions courtes pour vérifier que j'ai compris.";
// Partie du doc qui revient à une séance : le doc est découpé en parts égales entre les séances qui l'étudient.
function sessionExcerpt(x) {
  const d = x.docId && S.files.find(f => f.id === x.docId); if (!d || !d.text) return '';
  if (x.range) return d.text.slice(x.range[0], x.range[1]);
  const same = S.sessions.filter(y => y.type === 'etude' && y.subjectId === x.subjectId && y.docId === x.docId).sort((a, b) => a.ordre - b.ordre);
  const k = Math.max(0, same.findIndex(y => y.id === x.id)), m = Math.max(1, same.length), L = d.text.length;
  let a = Math.floor(L * k / m), b = Math.floor(L * (k + 1) / m);
  const pa = d.text.lastIndexOf('\n\n', a); if (k > 0 && pa > 0) a = pa + 2; else if (k === 0) a = 0;
  const nb = d.text.indexOf('\n\n', b); b = k === m - 1 || nb < 0 ? L : nb;
  return d.text.slice(a, b);
}
function sessionClaude(x) {
  const s = subj(x.subjectId), d = x.docId && S.files.find(f => f.id === x.docId);
  return claudeUrl(`${CLAUDE_ASK}\n\nMatière : ${s.nom}${s.objectif ? ` (objectif : ${s.objectif})` : ''}, niveau ${s.niveau}.\nSéance : « ${x.titre} » — ${x.contenu}${d ? `\nDocument : ${baseName(d.nom)}${x.where ? ` — ${x.where}` : ''}` : ''}`,
    sessionExcerpt(x), x.notes && x.notes.flou ? `Ce qui reste flou pour moi : ${x.notes.flou}` : '', projOf(s));
}
async function copyText(t) { try { await navigator.clipboard.writeText(t); return true; } catch { const a = document.createElement('textarea'); a.value = t; document.body.append(a); a.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} a.remove(); return ok; } }
// La demande est aussi copiée : si Claude ne la pré-remplit pas (dans un projet), il suffit de la coller.
function copyAsk(url) { const q = new URL(url).searchParams.get('q'); if (q) copyText(q).then(ok => ok && toast('Demande copiée : si elle n\'apparaît pas dans Claude, colle-la.')); }
// Clic sur un lien Claude : on montre la demande, puis « Copier et ouvrir Claude ».
// Marche partout (projet, appli mobile) même si Claude ne pré-remplit pas le message.
function claudeDlg(url) {
  const u = new URL(url), q = u.searchParams.get('q') || '', proj = decodeURIComponent((u.hash.match(/proj=([^&]+)/) || [])[1] || '');
  u.hash = ''; claudeDlg.url = u.toString(); claudeDlg.q = q; claudeDlg.proj = proj;
  dlg(`<h2 style="margin-top:0">Expliquer avec Claude</h2>
  <p class="small"><b>Ouvrir Claude avec la demande</b> : une nouvelle conversation s'ouvre avec la demande et l'extrait du cours déjà écrits, tu n'as plus qu'à envoyer.${proj ? `<br><b>Ouvrir mon projet</b> : Claude ne sait pas pré-remplir un message dans un projet, la demande est copiée, colle-la (appui long → Coller) puis envoie.` : ''}</p>
  <label for="cq">Ta demande (modifiable)</label><textarea id="cq" class="big" style="min-height:160px">${esc(q)}</textarea>
  <div class="row" style="margin-top:14px"><button class="go" data-act="claudego">Ouvrir Claude avec la demande</button>${proj ? '<button data-act="claudeproj">Ouvrir mon projet</button>' : ''}<button data-act="claudecopy">Copier</button><button data-act="close">Annuler</button></div>`);
}
document.addEventListener('click', e => { const a = e.target.closest && e.target.closest('a.claude'); if (!a) return; e.preventDefault(); e.stopPropagation(); claudeDlg(a.href); }, true);
const projInstructions = s => `Tu es mon tuteur pour « ${s.nom} »${s.objectif ? ` (objectif : ${s.objectif})` : ''}, niveau ${s.niveau}. Les fichiers de ce projet sont mes cours.
Quand je te demande d'expliquer une partie, retrouve-la dans les documents du projet et appuie-toi dessus : idée principale, notions clés définies simplement, exemple concret (chiffré si c'est du calcul), pièges fréquents, puis 3 questions courtes pour vérifier que j'ai compris. Indique le document et la page ou la section. Réponds en français. Écris les formules proprement (notation actuarielle conservée).
Programme : ${studyOf(s.id).map(x => x.titre).join(' ; ')}`;
const claudeLink = (url, label = 'Expliquer avec Claude', cls = '') => `<a class="claude ${cls}" href="${esc(url)}" target="_blank" rel="noopener"${label ? '' : ' title="Expliquer avec Claude" aria-label="Expliquer avec Claude"'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l1.7 6.1 6.3-2.2-4.2 5.1 5.4 3.6-6.5.4.5 6.5-3.2-5.6-3.2 5.6.5-6.5-6.5-.4 5.4-3.6L3.9 6.4l6.4 2.2z"/></svg>${esc(label)}</a>`;

/* ---------- lecteur (comme Lumen) : phrases cliquables, voix, surlignage ---------- */
const narrator = new window.Narrator();
const {sentences, detectLang, rankVoices} = window.NarratorUtil;
const R = {doc: null, playing: null};
const POS = lsGet('calendrie.pos', {}), POST = lsGet('calendrie.posT', {}); // position de lecture par doc, et sa date
const savePos = id => { lsSet('calendrie.pos', POS); if (id) { POST[id] = Date.now(); lsSet('calendrie.posT', POST); changed(true); } };
const mt = t => window.MathText ? window.MathText.renderInline(t) : esc(t);
const fmtRate = r => `${Math.round(r * 100) / 100}×`.replace('.', ',');
function vReader(arg) {
  const id = arg.split('~')[0], d = S.files.find(f => f.id === id);
  if (!d) return `<p>Ce doc n'existe plus. <a href="#docs">Retour aux docs</a></p>`;
  const used = S.subjects.filter(z => (z.docIds || []).includes(d.id));
  return `<div class="reader"><a href="#docs" class="back">← Mes docs</a>
  <p class="kick">Lecture${used.length ? ` · ${used.map(z => esc(z.nom)).join(', ')}` : ''}</p><h1 class="rtitle">${esc(baseName(d.nom))}</h1>
  <p class="muted small" id="docMeta"></p>
  <div class="row rbar"><button class="go" id="readBtn" data-act="read"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><span>Écouter</span></button>
  <button data-act="voice">Voix et vitesse</button><button data-act="claudesel">Expliquer avec Claude</button><button data-act="openfile" data-raw="1" data-fid="${esc(d.id)}">Fichier original</button>
  ${/pdf|image/.test(d.type) ? `<button class="link" data-act="reocr" data-id="${esc(d.id)}" title="Pour les formules ou un PDF mal lu">Relire avec Gemini (formules)</button>` : ''}</div>
  <div id="rangeBar"></div><div class="progress-line"><div id="docProgress"></div></div>
  <article class="doc-body" id="docBody" tabindex="0"><p class="muted" id="readProg">Lecture du doc…</p></article></div>`;
}
async function openReader(arg) {
  const [id, rg] = arg.split('~'), d = S.files.find(f => f.id === id); if (!d) return;
  const text = await docText(d);
  if (location.hash.slice(1) !== 'lire-' + arg) return;
  const m = /^(\d+)-(\d+)$/.exec(rg || ''); R.want = m ? rangeInfo(d, +m[1], +m[2]) : null;
  if (!text) { $('#docBody').innerHTML = `<p class="warn">${esc(d.err || (d.blob ? 'Lecture impossible.' : NOBLOB))}</p>${aiOn() ? '' : '<p class="muted small">Les photos et PDF scannés demandent Gemini (Réglages).</p>'}`; return; }
  buildReader({id: d.id, title: baseName(d.nom), kind: d.kind || docKind(d.type), pages: d.pages, text});
}
function buildReader(doc) {
  const lang = detectLang(doc.text), body = $('#docBody');
  body.innerHTML = ''; body.lang = lang;
  const sents = [], re = /\S[\s\S]*?(?=\n\s*\n|$)/g, frag = document.createDocumentFragment(); let m;
  const MT = window.MathText;
  while ((m = re.exec(doc.text))) {
    const para = m[0], pStart = m.index;
    const isHeading = para.length < 90 && !/[.!?,;:]$/.test(para.trim()) && !para.includes('\n') && para.split(' ').length < 12;
    const p = document.createElement(isHeading ? 'h3' : 'p');
    const withMath = MT && MT.hasMath(para);
    const masked = withMath ? para.replace(new RegExp(MT.MATH_RE.source, 'g'), f => 'x'.repeat(f.length)) : para;
    for (const s of sentences(masked, lang)) {
      const raw = para.slice(s.index, s.index + s.text.length);
      const span = document.createElement('span'); span.className = 's';
      if (withMath) span.innerHTML = mt(raw); else span.textContent = raw;
      span.dataset.i = sents.length;
      sents.push({text: raw.replace(/\s+/g, ' '), start: pStart + s.index, end: pStart + s.index + raw.length, el: span});
      p.append(span);
    }
    frag.append(p);
  }
  body.append(frag);
  R.doc = {...doc, lang, sents}; R.range = null;
  const W = R.want; R.want = null;
  if (W) { // partie de la séance : surlignée, le reste en retrait, lecture limitée à elle
    let a = sents.findIndex(x => x.end > W.start), b = sents.length - 1; while (b > 0 && sents[b].start >= W.end) b--;
    if (a >= 0 && b >= a) { R.range = {a, b, ...W}; for (let i = a; i <= b; i++) sents[i].el.classList.add('inrange'); body.classList.add('ranged');
      const chars = sents.slice(a, b + 1).reduce((n, x) => n + x.text.length, 0);
      $('#rangeBar').innerHTML = `<div class="rangebar"><span class="kick">Ta partie à apprendre</span><b>${esc(W.where)}</b><span class="muted small">~${fmtMinutes(chars)} d'écoute · ${(b - a + 1)} phrases</span>
      <div class="row"><button class="go" data-act="playrange">Écouter cette partie</button><a class="btn" href="#lire-${esc(doc.id)}">Voir tout le doc</a></div></div>`; }
  } else body.classList.remove('ranged');
  // chaque titre de partie reçoit son lien Claude (texte jusqu'au titre suivant)
  const heads = [...body.querySelectorAll('h3')];
  heads.forEach((h, i) => {
    const s0 = h.querySelector('.s'); if (!s0) return;
    const from = sents[+s0.dataset.i].start, nx = heads[i + 1] && heads[i + 1].querySelector('.s'), to = nx ? sents[+nx.dataset.i].start : doc.text.length;
    h.insertAdjacentHTML('beforeend', ' ' + claudeLink(claudeUrl(`${CLAUDE_ASK}\n\nDocument : ${doc.title}\nPartie : ${h.textContent.trim()}`, doc.text.slice(from, to), '', projOf(subjOfDoc(doc.id))), 'Expliquer'));
  });
  $('#docMeta').textContent = `${doc.kind}${doc.pages ? ` · ${doc.pages} page${doc.pages > 1 ? 's' : ''}` : ''} · ${doc.text.length.toLocaleString('fr-FR')} caractères · ~${fmtMinutes(doc.text.length)} d'écoute`;
  let pos = POS[doc.id] || 0;
  if (R.range && (pos < R.range.a || pos > R.range.b)) pos = R.range.a;
  if (R.playing && R.playing.kind === 'doc' && R.playing.id === doc.id) markCurrent(narrator.index + (R.playing.off || 0), false); else markCurrent(pos, false);
  updateReadBtn();
  if ((pos > 0 || R.range) && sents[pos]) sents[pos].el.scrollIntoView({block: 'center'});
}
function playDoc(start) {
  const d = R.doc; if (!d) return;
  const rg = R.range, inR = i => rg && i >= rg.a && i <= rg.b;
  if (start == null) { // bouton Écouter : reprend là où on en était, sinon au début de la partie
    start = R.playing && R.playing.kind === 'doc' && R.playing.id === d.id ? narrator.index + (R.playing.off || 0) : (POS[d.id] || 0);
    if (rg && !inR(start)) start = rg.a;
  }
  // dans la partie de la séance : seules ses phrases sont lues ; ailleurs : tout le doc
  const off = inR(start) ? rg.a : 0, end = inR(start) ? rg.b : d.sents.length - 1;
  if (!R.playing || R.playing.kind !== 'doc' || R.playing.id !== d.id || (R.playing.off || 0) !== off || R.playing.end !== end) {
    narrator.load(d.sents.slice(off, end + 1).map(s => ({text: s.text})), {title: d.title + (off || end < d.sents.length - 1 ? ' · ta partie' : ''), lang: d.lang}, start - off);
    R.playing = {kind: 'doc', id: d.id, off, end, whole: !off && end === d.sents.length - 1};
  } else narrator.setIndex(start - off);
  narrator.playFrom(start - off);
}
function readBtn() {
  if (R.playing && R.playing.kind === 'doc' && R.doc && R.playing.id === R.doc.id && narrator.state !== 'idle') narrator.toggle(); else playDoc();
}
function updateReadBtn() {
  const b = $('#readBtn span'); if (!b || !R.doc) return;
  const active = R.playing && R.playing.kind === 'doc' && R.playing.id === R.doc.id;
  const playing = active && (narrator.state === 'playing' || narrator.state === 'loading');
  b.textContent = playing ? 'Pause' : active || (POS[R.doc.id] || 0) > 0 ? 'Reprendre' : 'Écouter';
  $('#readBtn').classList.toggle('on', !!playing);
}
let lastMarked = null;
function markCurrent(i, scroll = true) {
  const d = R.doc; if (!d || !document.contains(d.sents[0] && d.sents[0].el)) return;
  if (lastMarked) lastMarked.classList.remove('current');
  const s = d.sents[i]; if (!s) return;
  s.el.classList.add('current'); lastMarked = s.el;
  $('#docProgress').style.width = `${((i + 1) / d.sents.length) * 100}%`;
  if (scroll && narrator.settings.follow !== false) {
    const r = s.el.getBoundingClientRect(), bottom = innerHeight - ($('#player').offsetHeight || 0) - 90;
    if (r.top < 110 || r.bottom > bottom) s.el.scrollIntoView({block: 'center', behavior: RM.matches ? 'auto' : 'smooth'});
  }
}
const engineLabel = () => ({piper: 'voix naturelle Piper', browser: 'voix du navigateur'})[narrator.settings.engine] || '';
function voiceDlg() {
  const st = narrator.settings, lang = (R.doc && R.doc.lang) || narrator.lang || 'fr';
  const engines = []; if (window.PiperInfo.supported) engines.push(['piper', 'Voix naturelles gratuites (Piper, sur l\'appareil)']); engines.push(['browser', 'Voix du navigateur (gratuit, instantané)']);
  if (!engines.some(([k]) => k === st.engine)) narrator.set({engine: engines[0][0]});
  narrator.lang = lang;
  let voices, hint;
  if (st.engine === 'browser') {
    const best = narrator.browserVoiceFor();
    voices = `<option value="auto" ${st.voice === 'auto' ? 'selected' : ''}>Automatique (meilleure voix)</option>` + rankVoices(lang).map(v => `<option value="${esc(v.name)}" ${v.name === st.voice ? 'selected' : ''}>${esc(v.name)} — ${esc(v.lang)}</option>`).join('');
    hint = best ? `Voix automatique : ${best.name}. Astuce : dans Edge, les voix « Natural » sont excellentes ; sur iPhone, choisis une voix « Améliorée ».` : 'Aucune voix trouvée sur cet appareil.';
  } else {
    const cur = narrator.premiumVoiceFor(null, {});
    voices = window.PiperInfo.voices.map(v => `<option value="${esc(v.id)}" ${v.id === cur ? 'selected' : ''}>${esc(v.name)} · ${v.size} Mo</option>`).join('');
    hint = 'Gratuit et sans compte : la voix est calculée sur ton appareil. Elle est téléchargée une seule fois (30 à 75 Mo). Si le texte est dans une autre langue, la voix de cette langue est prise automatiquement.';
  }
  dlg(`<h2 style="margin-top:0">Voix et lecture</h2>
  <label for="engineSel">Moteur de voix</label><select id="engineSel">${engines.map(([k, l]) => `<option value="${k}" ${k === narrator.settings.engine ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <label for="voiceSel">Voix de lecture</label><select id="voiceSel">${voices}</select><p class="muted small">${esc(hint)}</p>
  <label for="rateRange">Vitesse : <b id="rateVal">${fmtRate(st.rate)}</b></label><input type="range" id="rateRange" min="0.6" max="2.5" step="0.05" value="${st.rate}">
  <label style="display:flex;gap:8px;font-weight:500"><input type="checkbox" id="followChk" ${st.follow !== false ? 'checked' : ''} style="width:auto"> Faire défiler le texte pendant la lecture</label>
  <div class="row" style="margin-top:16px"><button type="button" data-act="testvoice">Tester la voix</button><button class="pri" type="button" data-act="close">Terminé</button></div>`);
}

function vSettings() {
  return `<h1>Réglages</h1>
  ${vAccount()}
  <h2>Assistant Gemini</h2>
  <p class="small">${serverAI ? `<b>Prêt sans rien faire :</b> le site a ${serverAI} clé${serverAI > 1 ? 's' : ''} Gemini et passe tout seul à la suivante quand l'une atteint sa limite gratuite.` : 'Aucune clé sur le serveur ici : ajoute la tienne ci-dessous.'}</p>
  <p class="small">Tu peux aussi coller tes propres clés (gratuites sur <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>), une par ligne. Elles passent en premier, restent dans ce navigateur, et l'app bascule de l'une à l'autre. Pour plus de quota, prends-les dans des projets Google différents.</p>
  <label for="key">Mes clés Gemini (facultatif)</label><textarea id="key" rows="3" autocomplete="off" spellcheck="false" placeholder="Une clé par ligne" style="font-family:ui-monospace,monospace;-webkit-text-security:disc">${esc(myKeys().join('\n'))}</textarea>
  <label for="model">Modèle</label><div class="row"><select id="model" style="flex:1"><option>${esc(set.model)}</option></select><button data-act="models">Lister les modèles</button></div>
  <div class="row" style="margin-top:14px"><button class="pri" data-act="savekey">Enregistrer</button><button data-act="testkey">Tester</button></div>
  <h2>Projet Claude par défaut</h2>
  <p class="small">Tous les liens « Expliquer » s'ouvrent dans ce projet (sauf un sujet qui a le sien).${serverProj && !PROJ_RE.test(set.proj || '') ? ' Projet du site déjà réglé : <a href="' + esc(serverProj) + '" target="_blank" rel="noopener">ouvrir</a>.' : ''}</p>
  <div class="row"><input id="defproj" placeholder="https://claude.ai/project/… ou https://claude.ai/code/project/…" value="${esc(set.proj || '')}" style="flex:1 1 240px"><button data-act="defproj">Enregistrer</button></div>
  <h2>Planning automatique</h2>
  <label style="display:flex;gap:8px;font-weight:500"><input type="checkbox" id="auto" ${set.auto !== false ? 'checked' : ''} style="width:auto"> Quand j'ajoute un doc, créer tout de suite son planning d'étude</label>
  <div class="grid2"><div><label for="autoH">Heure des séances</label><input id="autoH" type="time" value="${esc(set.autoH || '18:00')}"></div><div><label for="autoD">Durée (min)</label><input id="autoD" type="number" min="15" max="240" value="${esc(set.autoD || 60)}"></div></div>
  <p class="muted small">Du lundi au vendredi, environ une séance pour 6 000 caractères de cours, avec une révision chaque jour. Tu peux tout changer ensuite dans le sujet.</p>
  <h2>Sonnerie de fin de chrono</h2>
  <label for="sound">Son quand le temps est écoulé</label>
  <div class="row"><select id="sound" style="max-width:260px">${Object.entries(SOUNDS).map(([k, v]) => `<option value="${k}" ${(set.sound || 'sifflet') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select><button data-act="trysound">Essayer</button></div>
  <label for="vol">Volume de la sonnerie : <b id="volv">${esc(set.vol ?? 100)} %</b></label><input id="vol" type="range" min="20" max="100" step="5" value="${esc(set.vol ?? 100)}" style="max-width:320px;width:100%">
  <p class="muted small">La sonnerie joue deux fois si tu ne réagis pas, avec une vibration sur Android. Le son suit aussi le volume de ton téléphone : monte-le avec les boutons sur le côté. Sur un iPhone ancien, coupe le mode silencieux. Si l'écran est verrouillé, seule la notification te prévient.</p>
  <h2>Rappels</h2>
  <label for="lead">Me prévenir avant chaque séance (minutes)</label><input id="lead" type="number" min="0" max="240" value="${esc(set.lead)}" style="max-width:140px">
  <p class="small"><b>Sur cet appareil :</b> notifications tant que Calendrie est ouverte ou installée.</p><button data-act="notif">${set.notif ? 'Notifications activées' : 'Activer les notifications'}</button>
  <p class="small"><b>Sur ton téléphone et ton ordinateur à la fois :</b> exporte tes séances vers Google Agenda (gratuit). Ses alertes arrivent partout où tu es connecté.</p>
  <button class="hi" data-act="ics">Exporter vers Google Agenda (.ics)</button>
  <p class="muted small">Dans Google Agenda sur ordinateur : Paramètres → Importer et exporter → Importer le fichier.</p>
  <h2>Sauvegarde</h2><p class="small">${ACC.token ? 'Ton compte sauvegarde déjà tout en ligne. Tu peux aussi garder une copie dans un fichier.' : 'Sans compte, tes données restent sur cet appareil. Pour les garder ailleurs, exporte puis importe la sauvegarde, ou crée un compte (en haut).'}</p>
  <div class="row"><button data-act="backup">Exporter la sauvegarde</button><label class="btn">Importer<input type="file" accept=".json" hidden id="restore"></label></div>`;
}

function md(t) {
  let h = esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return h.split(/\n{2,}/).map(p => /^\s*([-*]|\d+\.)\s/m.test(p) ? '<ul>' + p.split('\n').map(l => `<li>${l.replace(/^\s*([-*]|\d+\.)\s/, '')}</li>`).join('') + '</ul>' : `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

const RM = matchMedia('(prefers-reduced-motion: reduce)');
// apparition au défilement : chaque lot qui entre à l'écran arrive en cascade
const IO = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
  es.filter(e => e.isIntersecting).forEach((e, i) => { e.target.style.transitionDelay = `${Math.min(i, 12) * 55}ms`; e.target.classList.add('in'); IO.unobserve(e.target); });
}, {rootMargin: '0px 0px -6% 0px'}) : {observe: n => n.classList.add('in'), unobserve() {}};
function countUp(n) {
  const end = +n.dataset.count, suf = n.dataset.suf || '', t0 = performance.now() + 400, D = 1100;
  const f = now => { const k = Math.max(0, Math.min(1, (now - t0) / D)); n.textContent = Math.round(end * (1 - Math.pow(1 - k, 3))) + suf; if (k < 1) requestAnimationFrame(f); };
  n.textContent = '0' + suf; requestAnimationFrame(f);
}
// confettis aux couleurs du stade quand une séance est validée
function burst(x = innerWidth / 2, y = innerHeight / 3) {
  if (RM.matches) return; const box = document.createElement('div'); box.className = 'burst'; box.style.left = x + 'px'; box.style.top = y + 'px';
  const cols = ['#d2492a', '#2c8a4b', '#e4ff3a', '#ffffff', '#2563eb'];
  box.innerHTML = Array.from({length: 34}, (_, i) => { const a = Math.random() * Math.PI * 2, r = 90 + Math.random() * 170;
    return `<i style="--x:${Math.cos(a) * r}px;--y:${Math.sin(a) * r - 60}px;--r:${Math.random() * 720 - 360}deg;--d:${Math.random() * .15}s;background:${cols[i % cols.length]}"></i>`; }).join('');
  document.body.append(box); setTimeout(() => box.remove(), 1600);
}
function route() {
  if (S.sessions.some(x => !subj(x.subjectId))) { const gone = S.sessions.filter(x => !subj(x.subjectId)); S.sessions = S.sessions.filter(x => subj(x.subjectId)); delMany('sessions', gone.map(x => x.id)).catch(() => {}); }
  const h = (location.hash || '#aujourdhui').slice(1), entering = h !== S.lastHash; S.lastHash = h;
  const v = h.startsWith('sujet-') ? 'sujets' : h.startsWith('lire-') ? 'docs' : h;
  const paint = () => {
    document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.v === v));
    const el = $('#view');
    if (!h.startsWith('lire-')) R.doc = null;
    el.innerHTML = h.startsWith('lire-') ? vReader(h.slice(5)) : h.startsWith('sujet-') ? vSubject(h.slice(6)) : h === 'calendrier' ? vWeek() : h === 'sujets' ? vSubjects() : h === 'reglages' ? vSettings() : h === 'docs' ? vDocs() : vToday();
    el.classList.toggle('enter', entering);
    if (entering && !RM.matches) {
      el.querySelectorAll('.day>li,.subjects>li,.col,.mod li,.journal,.list li,.doc,.side,h2').forEach(n => { n.classList.add('rv'); IO.observe(n); });
      el.querySelectorAll('[data-count]').forEach(countUp);
    }
    el.querySelectorAll('.track').forEach(tr => runTrack(tr, entering && !RM.matches));
    const c = $('#chat'); if (c) c.scrollTop = c.scrollHeight;
    S.justDone = null;
    if (h.startsWith('lire-')) openReader(h.slice(5));
  };
  if (entering && document.startViewTransition && !RM.matches) document.startViewTransition(paint); else paint();
}
function runTrack(tr, anim) {
  const path = tr.querySelector('.mid'), g = tr.querySelector('.runner'); if (!path || !g) return;
  const L = path.getTotalLength(), p = +tr.dataset.p;
  const put = f => { const pt = path.getPointAtLength(L * f); g.setAttribute('transform', `translate(${pt.x} ${pt.y})`); };
  if (!anim) return put(p);
  const t0 = performance.now() + 250, D = 1700; put(0);
  const step = now => { const k = Math.max(0, Math.min(1, (now - t0) / D)); put(p * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
/* ---------- sonnerie de fin de chrono ----------
   Sons fabriqués par le navigateur (Web Audio), aucun fichier à télécharger.
   Sur iPhone, le son doit être « débloqué » par un toucher : on le fait quand tu lances le chrono. */
const SOUNDS = {sifflet: 'Sifflet d\'arbitre', bips: 'Bips de montre', cloche: 'Cloche du dernier tour', aucun: 'Aucun son'};
let AC = null;
function audio() {
  const C = window.AudioContext || window.webkitAudioContext; if (!C) return null;
  // iPhone (Safari 16.4+) : son en mode « lecture » : plus fort, et joue même en mode silencieux
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  if (!AC) AC = new C(); if (AC.state === 'suspended') AC.resume().catch(() => {});
  return AC;
}
function unlockAudio() { const a = audio(); if (!a) return; const b = a.createBuffer(1, 1, 22050), s = a.createBufferSource(); s.buffer = b; s.connect(a.destination); s.start(0); }
function env(a, g, t, att, hold, rel, vol) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + att); g.gain.setValueAtTime(vol, t + att + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + att + hold + rel); }
function whistle(a, out, t, dur) {
  const o = a.createOscillator(), lfo = a.createOscillator(), lg = a.createGain(), g = a.createGain();
  o.type = 'triangle'; o.frequency.value = 3000; lfo.frequency.value = 32; lg.gain.value = 190;
  lfo.connect(lg).connect(o.frequency); o.connect(g).connect(out); env(a, g, t, .02, dur, .06, 1);
  o.start(t); lfo.start(t); o.stop(t + dur + .12); lfo.stop(t + dur + .12);
}
function beep(a, out, t) { const o = a.createOscillator(), g = a.createGain(); o.type = 'square'; o.frequency.value = 2093; o.connect(g).connect(out); env(a, g, t, .005, .1, .03, .7); o.start(t); o.stop(t + .16); }
function ding(a, out, t) {
  [[1, 1], [2.76, .55], [5.4, .3], [8.93, .15]].forEach(([k, v]) => { const o = a.createOscillator(), g = a.createGain();
    o.type = 'sine'; o.frequency.value = 1320 * k; o.connect(g).connect(out); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + .005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2 / Math.sqrt(k)); o.start(t); o.stop(t + 2.3); });
}
// joue la sonnerie choisie ; renvoie sa durée en secondes
function ring(kind = set.sound || 'sifflet') {
  if (kind === 'aucun') return 0; const a = audio(); if (!a) return 0;
  // gain fort puis compresseur-limiteur : le plus fort possible sans grésiller
  const vol = (set.vol ?? 100) / 100, out = a.createGain(), comp = a.createDynamicsCompressor(), master = a.createGain();
  out.gain.value = 3.2; comp.threshold.value = -12; comp.knee.value = 0; comp.ratio.value = 20; comp.attack.value = .002; comp.release.value = .1;
  master.gain.value = 1.9; const pre = a.createGain(), clip = a.createWaveShaper(), curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) { const x = i / 1024 - 1; curve[i] = .98 * Math.tanh(2.4 * x) / Math.tanh(2.4); } // écrêtage doux : fort mais sans grésiller
  pre.gain.value = .55; clip.curve = curve; clip.oversample = '4x';
  const fin = a.createGain(); fin.gain.value = vol;
  out.connect(comp).connect(master).connect(pre).connect(clip).connect(fin).connect(a.destination); let t = a.currentTime + .05;
  if (kind === 'bips') { for (let r = 0; r < 3; r++) { for (let i = 0; i < 4; i++) beep(a, out, t + i * .18); t += 1.1; } return 3.3; }
  if (kind === 'cloche') { for (let i = 0; i < 3; i++) ding(a, out, t + i * .45); return 3.2; }
  whistle(a, out, t, .22); whistle(a, out, t + .4, .22); whistle(a, out, t + .8, 1.1); return 2.1;
}
function endAlarm() {
  ring(); if (navigator.vibrate) try { navigator.vibrate([300, 150, 300, 150, 600]); } catch {}
  if ((set.sound || 'sifflet') !== 'aucun') setTimeout(() => { if (CH && CH.ended) ring(); }, 4000); // une 2e fois si tu n'as pas encore réagi
}

/* ---------- chrono de séance ---------- */
let CH = null;
function chrono(id) {
  const x = S.sessions.find(y => y.id === id), s = subj(x.subjectId);
  if (CH) clearInterval(CH.h);
  CH = {id, total: x.duree * 60, left: x.duree * 60, run: true, last: Date.now()};
  dlg(`<div class="chrono" style="--c:${esc(s.couleur)}"><span class="small muted">${esc(s.nom)}</span><h2 style="margin-top:4px">${esc(x.titre)}</h2>
  <div class="cwrap"><svg class="cring" viewBox="0 0 220 220" aria-hidden="true"><circle cx="110" cy="110" r="96"/><circle class="v" cx="110" cy="110" r="96" pathLength="100"/></svg><div class="clock" id="clock" role="timer">--:--</div></div>
  <p class="ccheer" id="ccheer" aria-live="polite">${esc(chronoCheer(0))}</p><p class="small">${esc(x.contenu)}</p>
  <div class="row" style="justify-content:center"><button data-act="chpause" id="chp">Pause</button><button class="go" data-act="chdone" data-id="${esc(id)}">J'ai fini</button><button data-act="chstop">Arrêter</button></div></div>`);
  tick(); CH.h = setInterval(tick, 250); toast(pick(GO));
}
function tick() {
  if (!CH) return; const c = $('#clock');
  if (!c || !$('#dlg').open) { clearInterval(CH.h); CH = null; return; }
  const now = Date.now(); if (CH.run) CH.left -= (now - CH.last) / 1000; CH.last = now;
  const l = Math.max(0, CH.left); c.textContent = l <= 0 ? 'Fini !' : `${pad(Math.floor(l / 60))}:${pad(Math.floor(l % 60))}`;
  $('.cring .v').style.strokeDashoffset = (100 * (1 - l / CH.total)).toFixed(2);
  const cc = $('#ccheer'), msg = chronoCheer(1 - l / CH.total); if (cc && cc.textContent !== msg) cc.textContent = msg;
  if (l <= 0 && !CH.ended) { CH.ended = true; c.textContent = 'Fini !'; $('.chrono').classList.add('end'); endAlarm();
    if (set.notif && 'Notification' in window && Notification.permission === 'granted') try { new Notification('Temps écoulé', {body: 'Valide ta séance et note ce que tu as retenu.'}); } catch {} }
}
const dlg = html => { $('#dlgBody').innerHTML = html; const d = $('#dlg'); if (!d.open) d.showModal(); };
const closeDlg = () => $('#dlg').close();

/* ---------- formulaires ---------- */
function newForm(docIds = []) {
  const t = today(), f = ymd(addDays(new Date(), 42)), docs = docIds.map(i => S.files.find(x => x.id === i)).filter(Boolean);
  dlg(`<h2 style="margin-top:0">${docs.length ? 'Planifier mes docs' : 'Que veux-tu apprendre ?'}</h2><form id="newf"><input type="hidden" name="docs" value="${esc(docIds.join(','))}">
  ${docs.length ? `<ul class="chips">${docs.map(d => `<li><span class="kind k-${esc(docKind(d.type))}">${esc(docKind(d.type))}</span>${esc(d.nom)}</li>`).join('')}</ul>` : ''}
  <label for="n">Sujet, cours, module ou compétence</label><input id="n" name="nom" required value="${esc(docs.length ? baseName(docs[0].nom) : '')}" placeholder="Ex. Python, Anatomie module 2, Excel avancé">
  <label for="o">Ton objectif</label><input id="o" name="objectif" placeholder="Ex. réussir l'examen du 20 janvier">
  <div class="grid2"><div><label for="lv">Niveau</label><select id="lv" name="niveau"><option>débutant</option><option>intermédiaire</option><option>avancé</option></select></div>
  <div><label for="c">Couleur</label><select id="c" name="couleur">${COLORS.map((c, i) => `<option value="${c}" ${i === S.subjects.length % COLORS.length ? 'selected' : ''}>${COLOR_NAMES[i]}</option>`).join('')}</select></div>
  <div><label for="d1">Début</label><input id="d1" type="date" name="debut" value="${t}" required></div><div><label for="d2">Date limite</label><input id="d2" type="date" name="fin" value="${f}" required></div>
  <div><label for="h">Heure de la séance</label><input id="h" type="time" name="heure" value="18:00" required></div><div><label for="du">Durée (min)</label><input id="du" type="number" name="duree" value="60" min="15" max="240" required></div>
  <div><label for="rv">Révision chaque jour (min)</label><input id="rv" type="number" name="revision" value="15" min="0" max="90"></div></div>
  <label>Jours d'étude</label><div class="days">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label><input type="checkbox" name="j" value="${d}" ${d > 0 && d < 6 ? 'checked' : ''}>${JOURS[d]}</label>`).join('')}</div>
  <label style="display:flex;gap:8px;font-weight:500"><input type="checkbox" name="ai" ${aiOn() ? 'checked' : 'disabled'} style="width:auto"> ${docs.length ? 'Gemini lit mes docs et fait le programme' : 'Faire le programme avec Gemini'} ${aiOn() ? '' : `<span class="muted small">(ajoute ta clé dans Réglages${docs.length ? ' ; sans elle, les docs sont découpés en parties égales' : ''})</span>`}</label>
  <div class="row" style="margin-top:18px"><button class="pri" id="go">Ranger dans l'agenda</button><button type="button" data-act="close">Annuler</button></div></form>`);
}
async function createSubject(fd) {
  const s = {id: uid(), nom: fd.get('nom').trim(), objectif: fd.get('objectif').trim(), niveau: fd.get('niveau'), couleur: fd.get('couleur'),
    debut: fd.get('debut'), fin: fd.get('fin'), heure: fd.get('heure'), duree: +fd.get('duree'), revision: +fd.get('revision') || 0,
    jours: fd.getAll('j').map(Number), modules: [], liens: [], chat: [], cree: Date.now(), docIds: (fd.get('docs') || '').split(',').filter(Boolean)};
  if (!s.jours.length) return toast('Choisis au moins un jour.');
  if (s.fin < s.debut) return toast('La date limite doit être après le début.');
  S.subjects.push(s); const ai = await buildPlan(s, fd.get('ai') === 'on');
  closeDlg(); location.hash = 'sujet-' + s.id; route(); toast(ai ? 'Programme créé par Gemini et placé dans ton calendrier.' : 'Planning créé.');
}

function editPlan(id) {
  const s = subj(id), docs = libDocs(), left = studyOf(id).filter(x => !x.fait).length;
  dlg(`<h2 style="margin-top:0">Modifier le planning</h2><form id="editf" data-id="${esc(id)}">
  <label for="en">Nom</label><input id="en" name="nom" required value="${esc(s.nom)}">
  <label for="eo">Objectif</label><input id="eo" name="objectif" value="${esc(s.objectif)}">
  <div class="grid2"><div><label for="elv">Niveau</label><select id="elv" name="niveau">${['débutant', 'intermédiaire', 'avancé'].map(n => `<option ${n === s.niveau ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
  <div><label for="ec">Couleur</label><select id="ec" name="couleur">${COLORS.map((c, i) => `<option value="${c}" ${c === s.couleur ? 'selected' : ''}>${COLOR_NAMES[i]}</option>`).join('')}</select></div>
  <div><label for="ed1">Reprendre à partir du</label><input id="ed1" type="date" name="debut" value="${esc(s.debut > today() ? s.debut : today())}" required></div><div><label for="ed2">Date limite</label><input id="ed2" type="date" name="fin" value="${esc(s.fin)}" required></div>
  <div><label for="eh">Heure de la séance</label><input id="eh" type="time" name="heure" value="${esc(s.heure)}" required></div><div><label for="edu">Durée (min)</label><input id="edu" type="number" name="duree" value="${esc(s.duree)}" min="15" max="240" required></div>
  <div><label for="erv">Révision chaque jour (min)</label><input id="erv" type="number" name="revision" value="${esc(s.revision)}" min="0" max="90"></div></div>
  <label>Jours d'étude</label><div class="days">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label><input type="checkbox" name="j" value="${d}" ${s.jours.includes(d) ? 'checked' : ''}>${JOURS[d]}</label>`).join('')}</div>
  ${docs.length ? `<label>Docs du planning</label><div class="chips">${docs.map(d => `<label class="chip"><input type="checkbox" name="doc" value="${esc(d.id)}" ${(s.docIds || []).includes(d.id) ? 'checked' : ''}> ${esc(baseName(d.nom))}</label>`).join('')}</div>` : ''}
  <p class="muted small" id="einfo">${left} séance${left > 1 ? 's' : ''} restante${left > 1 ? 's' : ''}. Les séances faites et ton journal sont gardés.</p>
  <label style="display:flex;gap:8px;font-weight:500"><input type="checkbox" name="refaire" style="width:auto"> Refaire le programme pour qu'il tienne pile jusqu'à la date limite${aiOn() ? ' (Gemini relit les docs)' : ''}</label>
  <div class="row" style="margin-top:16px"><button class="pri" id="esave">Enregistrer</button><button type="button" data-act="close">Annuler</button></div></form>`);
  const info = () => { const f = $('#editf'); if (!f) return; const fd = new FormData(f), jours = fd.getAll('j').map(Number);
    const n = jours.length ? studyDays({jours, fin: fd.get('fin')}, fd.get('debut')).length : 0;
    $('#einfo').textContent = !jours.length ? 'Choisis au moins un jour.' : fd.get('refaire') ? `Le programme sera refait en ${n} séance${n > 1 ? 's' : ''}.` : n >= left ? `${left} séance${left > 1 ? 's' : ''} à replacer sur ${n} jour${n > 1 ? 's' : ''} d'étude disponibles.` : `Attention : ${left} séances restantes mais seulement ${n} jours d'étude avant la date limite. Coche « Refaire le programme » ou recule la date.`; };
  $('#editf').addEventListener('input', info); $('#editf').addEventListener('change', info); info();
}
async function saveEditPlan(f) {
  const s = subj(f.dataset.id), fd = new FormData(f), jours = fd.getAll('j').map(Number);
  if (!jours.length) return toast('Choisis au moins un jour.');
  if (fd.get('fin') < fd.get('debut')) return toast('La date limite doit être après la reprise.');
  const docIds = f.querySelector('[name=doc]') ? fd.getAll('doc') : (s.docIds || []);
  const docsChanged = docIds.slice().sort().join() !== (s.docIds || []).slice().sort().join();
  Object.assign(s, {nom: fd.get('nom').trim() || s.nom, objectif: fd.get('objectif').trim(), niveau: fd.get('niveau'), couleur: fd.get('couleur'), fin: fd.get('fin'),
    heure: fd.get('heure'), duree: +fd.get('duree') || s.duree, revision: +fd.get('revision') || 0, jours, docIds});
  const from = fd.get('debut') > today() ? fd.get('debut') : today();
  if (s.debut > today() || fd.get('debut') < s.debut) s.debut = fd.get('debut');
  let msg;
  if (fd.get('refaire') === 'on' || docsChanged) {
    $('#esave').disabled = true; $('#esave').textContent = aiOn() ? 'Gemini refait le programme…' : 'Je refais le programme…';
    const keep = s.debut; s.debut = from; const ai = await buildPlan(s, aiOn()); s.debut = keep < from ? keep : from;
    msg = `Programme refait${ai ? ' par Gemini' : ''} jusqu'au ${parseD(s.fin).toLocaleDateString('fr-FR')}.`;
  } else {
    await schedule(s, from);
    const st = studyOf(s.id), last = st.length ? st[st.length - 1].date : from;
    msg = last > s.fin ? `Planning modifié, mais la dernière séance tombe le ${parseD(last).toLocaleDateString('fr-FR')}, après ta date limite.` : 'Planning modifié.';
  }
  await put('subjects', s); closeDlg(); route(); toast(msg);
}

function sessDlg(id) {
  const x = S.sessions.find(y => y.id === id); if (!x) return; const s = subj(x.subjectId);
  const st = x.date.replace(/-/g, '') + 'T' + x.heure.replace(':', '') + '00', en = (() => { const d = parseD(x.date); d.setMinutes(toMin(x.heure) + x.duree); return ymd(d).replace(/-/g, '') + 'T' + pad(d.getHours()) + pad(d.getMinutes()) + '00'; })();
  const gcal = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(s.nom + ' — ' + x.titre)}&dates=${st}/${en}&details=${encodeURIComponent(x.contenu)}`;
  dlg(`<span class="dot" style="--c:${esc(s.couleur)}"></span><span class="tag">${esc(s.nom)}</span> ${x.type === 'revision' ? '<span class="tag rev">révision</span>' : ''}
  <h2 style="margin-top:6px">${esc(x.titre)}</h2>${x.where ? `<p class="where big">${esc(x.where)}</p>` : ''}<p>${esc(x.contenu)}</p>${x.type === 'etude' ? `<p>${claudeLink(sessionClaude(x), x.docId ? 'Expliquer cette partie avec Claude' : 'Expliquer avec Claude')}</p>` : ''}
  <form id="sessf" data-id="${esc(id)}"><div class="grid2"><div><label for="sd">Date</label><input id="sd" type="date" name="date" value="${esc(x.date)}"></div><div><label for="sh">Heure</label><input id="sh" type="time" name="heure" value="${esc(x.heure)}"></div></div>
  <label style="display:flex;gap:8px;font-weight:600;font-size:16px;margin-top:16px"><input type="checkbox" name="fait" ${x.fait ? 'checked' : ''} style="width:22px;height:22px"> Séance faite</label>
  <label for="na">Ce que j'ai appris</label><textarea id="na" name="appris">${esc(x.notes.appris)}</textarea>
  <label for="nc">Ce que j'ai compris</label><textarea id="nc" name="compris">${esc(x.notes.compris)}</textarea>
  <label for="nf">Ce qui reste flou</label><textarea id="nf" name="flou">${esc(x.notes.flou)}</textarea>
  <label>Liens de la séance</label><ul class="list">${x.liens.map(l => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.titre)}</a></li>`).join('') || '<li class="muted small">Aucun lien</li>'}</ul>
  <div class="row"><input name="lt" placeholder="Titre du lien" style="flex:1 1 140px"><input name="lu" type="url" placeholder="https://…" style="flex:2 1 200px"></div>
  <div class="row" style="margin-top:18px"><button class="pri">Enregistrer</button><a class="btn" href="${esc(gcal)}" target="_blank" rel="noopener">Ajouter à Google Agenda</a>
  ${x.docId && S.files.some(f => f.id === x.docId) ? `<button type="button" class="go" data-act="opendoc" data-id="${esc(x.docId)}" data-href="${esc(rangeHash(x))}">${x.range ? 'Lire cette partie' : 'Ouvrir le doc'}</button>` : ''}<button type="button" data-act="explain" data-id="${esc(id)}">Demander à l'assistant</button><button type="button" data-act="close">Fermer</button></div></form>`);
}

/* ---------- actions ---------- */
async function ask(id, q) {
  const s = subj(id); if (!q.trim()) return; s.chat = s.chat || [];
  s.chat.push({role: 'user', text: q}); route(); const btn = $('#askf button.pri'); if (btn) btn.disabled = true;
  const ch = $('#chat'); if (ch) { ch.insertAdjacentHTML('beforeend', '<div class="msg model typing"><span class="who">L\'assistant écrit</span><span class="dots"><i></i><i></i><i></i></span></div>'); ch.scrollTop = ch.scrollHeight; }
  const st = studyOf(id), notes = sessOf(id).filter(x => x.notes.appris || x.notes.compris || x.notes.flou).slice(-30)
    .map(x => `- ${x.date} « ${x.titre} » appris: ${x.notes.appris} | compris: ${x.notes.compris} | flou: ${x.notes.flou}`).join('\n');
  const system = `Tu es le tuteur de l'utilisateur pour « ${s.nom} » (objectif : ${s.objectif || '—'}, niveau ${s.niveau}). Réponds en français, clairement, avec des exemples.
Programme : ${st.map(x => (x.fait ? '[fait] ' : '') + x.titre).join(' ; ')}
Journal de l'utilisateur :\n${notes || '(vide)'}\nLiens enregistrés : ${(s.liens || []).map(l => l.titre + ' ' + l.url).join(' ; ') || 'aucun'}`;
  const contents = s.chat.slice(-20).map(m => ({role: m.role, parts: [{text: m.text}]}));
  try {
    if ($('#withFiles') && $('#withFiles').checked) {
      const fs = [...docsOf(s), ...S.files.filter(f => f.subjectId === id)].filter(f => (f.blob || f.text) && /^(application\/pdf|image\/|text\/)/.test(f.type)); let tot = 0;
      for (const f of fs) { const t = f.lib ? await docText(f) : (/^text\//.test(f.type) && f.blob ? await f.blob.text() : '');
        if (t) { contents[contents.length - 1].parts.unshift({text: `--- ${f.nom} ---\n${t.slice(0, 150000)}`}); continue; }
        if (!f.blob || (tot += f.taille) > (myKeys().length ? 15e6 : 4e6)) continue; contents[contents.length - 1].parts.unshift({inline_data: {mime_type: f.type, data: await b64(f.blob)}}); }
    }
    s.chat.push({role: 'model', text: await gemini(contents, {system})});
  } catch (e) { s.chat.pop(); toast(e.message); }
  s.chat = s.chat.slice(-40); await put('subjects', s); route();
}

async function act(a, el) {
  const id = el.dataset.id;
  if (a === 'close') return closeDlg();
  if (a === 'accsync') { el.disabled = true; await sync({loud: true}); el.disabled = false; return; }
  if (a === 'acclogout') return dlg(`<h2 style="margin-top:0">Se déconnecter ?</h2><p>Tes données restent sur ton compte. Sur cet appareil, tu peux les garder (pratique hors ligne) ou les effacer (ordinateur partagé).</p>
    <div class="row"><button class="pri" data-act="acclogout2">Garder sur cet appareil</button><button class="danger" data-act="acclogout3">Effacer de cet appareil</button><button data-act="close">Annuler</button></div>`);
  if (a === 'acclogout2' || a === 'acclogout3') return accLogout(a === 'acclogout3');
  if (a === 'accdel') return dlg(`<h2 style="margin-top:0">Supprimer le compte ?</h2><p>Tout ce qui est sauvegardé en ligne sera effacé pour de bon. Les données présentes sur cet appareil restent.</p>
    <label for="accDelPw">Ton mot de passe</label><input id="accDelPw" type="password" autocomplete="current-password">
    <div class="row" style="margin-top:14px"><button class="pri danger" data-act="accdel2">Supprimer définitivement</button><button data-act="close">Annuler</button></div>`);
  if (a === 'accdel2') { el.disabled = true;
    try { await api('', {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({mdp: $('#accDelPw').value})}); }
    catch (e) { el.disabled = false; return toast(e.message); }
    for (const k of Object.keys(ACC)) delete ACC[k]; saveAcc(); closeDlg(); route(); return toast('Compte supprimé. Les données restent sur cet appareil.'); }
  if (a === 'new') return newForm();
  if (a === 'docedit') return docEditor(id);
  if (a === 'plandocs') return newForm([...(S.sel || [])]);
  if (a === 'docdel') { const d = S.files.find(f => f.id === id), used = S.subjects.filter(z => (z.docIds || []).includes(id));
    dlg(`<h2 style="margin-top:0">Supprimer « ${esc(d.nom)} » ?</h2><p>${used.length ? 'Il est lié à : ' + used.map(z => esc(z.nom)).join(', ') + '. Les séances restent, mais le doc ne sera plus joint.' : 'Ce doc sera effacé de cet appareil.'}</p><div class="row"><button class="pri danger" data-act="docdel2" data-id="${esc(id)}">Supprimer</button><button data-act="close">Annuler</button></div>`); return; }
  if (a === 'docdel2') { await del('files', id); S.files = S.files.filter(f => f.id !== id); if (S.sel) S.sel.delete(id);
    for (const z of S.subjects.filter(z => (z.docIds || []).includes(id))) { z.docIds = z.docIds.filter(x => x !== id); await put('subjects', z); } closeDlg(); return route(); }
  if (a === 'chrono') { unlockAudio(); return chrono(id); }
  if (a === 'trysound') { unlockAudio(); set.sound = $('#sound').value; set.vol = +$('#vol').value; saveSet(); if (set.sound === 'aucun') return toast('Aucun son choisi.'); ring(); return; }
  if (a === 'opensess') return sessDlg(id);
  if (a === 'chpause' && CH) { CH.run = !CH.run; CH.last = Date.now(); el.textContent = CH.run ? 'Pause' : 'Reprendre'; return; }
  if (a === 'chstop') { if (CH) clearInterval(CH.h); CH = null; return closeDlg(); }
  if (a === 'chdone') { if (CH) clearInterval(CH.h); CH = null; const x = S.sessions.find(y => y.id === id);
    if (!x.fait) { x.fait = true; S.justDone = id; await put('sessions', x); }
    closeDlg(); route(); burst(); sessDlg(id); return toast(pick(WIN)); }
  if (a === 'demo') return demo();
  if (a === 'wk') { S.weekOff = el.dataset.d === '0' ? 0 : S.weekOff + +el.dataset.d; return route(); }
  if (a === 'editplan') return editPlan(id);
  if (a === 'resched') { await schedule(subj(id), today()); route(); return toast('Les séances restantes repartent d\'aujourd\'hui.'); }
  if (a === 'regen') { el.disabled = true; el.textContent = 'Génération…'; const s = subj(id); s.debut = today() > s.debut ? today() : s.debut; await buildPlan(s, true); route(); return toast('Programme regénéré (les séances faites sont gardées).'); }
  if (a === 'delsubj') { const s = subj(id); dlg(`<h2 style="margin-top:0">Supprimer « ${esc(s.nom)} » ?</h2><p>Séances, journal et fichiers de ce sujet seront effacés.</p><div class="row"><button class="pri danger" data-act="delsubj2" data-id="${esc(id)}">Supprimer</button><button data-act="close">Annuler</button></div>`); return; }
  if (a === 'delsubj2') { await del('subjects', id); await delMany('sessions', sessOf(id).map(x => x.id)); await delMany('files', S.files.filter(f => f.subjectId === id).map(f => f.id));
    S.subjects = S.subjects.filter(x => x.id !== id); S.sessions = S.sessions.filter(x => x.subjectId !== id); S.files = S.files.filter(f => f.subjectId !== id); closeDlg(); location.hash = 'sujets'; return route(); }
  if (a === 'ask') return ask(id, el.dataset.q);
  if (a === 'explain') { const x = S.sessions.find(y => y.id === id); closeDlg(); location.hash = 'sujet-' + x.subjectId; route(); return ask(x.subjectId, `Explique-moi la séance « ${x.titre} » : ${x.contenu}` + (x.notes.flou ? ` Ce qui reste flou pour moi : ${x.notes.flou}` : '')); }
  if (a === 'dellink') { const s = subj(id); s.liens.splice(+el.dataset.i, 1); await put('subjects', s); return route(); }
  if (a === 'openfile') { const f = S.files.find(y => y.id === el.dataset.fid); if (f.lib && !el.dataset.raw) { closeDlg(); location.hash = 'lire-' + f.id; return; } if (!f.blob) return toast(NOBLOB); window.open(URL.createObjectURL(f.blob), '_blank'); return; }
  if (a === 'read') return readBtn();
  if (a === 'playrange') return R.range && playDoc(R.range.a);
  if (a === 'claudesel') { const d = R.doc; if (!d) return;
    let t = String(getSelection()).trim(), where = 'le passage sélectionné';
    if (!t) { const i = R.playing && R.playing.kind === 'doc' ? narrator.index : (POS[d.id] || 0); t = d.sents.slice(Math.max(0, i - 2), i + 18).map(x => x.text).join(' '); where = 'le passage où j\'en suis'; }
    return claudeDlg(claudeUrl(`${CLAUDE_ASK}\n\nDocument : ${d.title} (${where})`, t, '', projOf(subjOfDoc(d.id)))); }
  if (a === 'claudego' || a === 'claudecopy' || a === 'claudeproj') {
    const q = $('#cq') ? $('#cq').value : claudeDlg.q, u = new URL(claudeDlg.url); u.searchParams.set('q', q);
    const copied = copyText(q);
    if (a === 'claudego') { window.open(u.toString(), '_blank', 'noopener'); closeDlg(); }
    if (a === 'claudeproj') { window.open(claudeDlg.proj, '_blank', 'noopener'); closeDlg(); }
    return copied.then(ok => toast(!ok ? 'Copie impossible : sélectionne le texte et copie-le à la main.' : a === 'claudeproj' ? 'Demande copiée : dans le projet, colle-la puis envoie.' : 'Demande copiée.')); }
  if (a === 'projsave') { const s = subj(id), v = $('#projurl').value.trim();
    if (v && !PROJ_RE.test(v)) return toast('Colle le lien d\'un projet Claude : https://claude.ai/project/… ou https://claude.ai/code/project/…');
    s.claudeUrl = v; await put('subjects', s); route(); return toast(v ? 'Projet Claude lié : les liens « Expliquer » s\'ouvrent maintenant dedans.' : 'Projet Claude retiré.'); }
  if (a === 'defproj') { const v = $('#defproj').value.trim(); if (v && !PROJ_RE.test(v)) return toast('Ce n\'est pas un lien de projet Claude.'); set.proj = v; saveSet(); route();
    return toast(v ? 'Projet par défaut enregistré.' : serverProj ? 'Le projet du site est utilisé.' : 'Plus de projet par défaut.'); }
  if (a === 'projinstr') { const s = subj(id); await copyText(projInstructions(s)); return toast('Instructions copiées : colle-les dans « Instructions du projet » sur Claude.'); }
  if (a === 'projdocs') { const s = subj(id), docs = docsOf(s); if (!docs.length) return toast('Aucun doc lié à ce sujet.');
    for (const [i, d] of docs.entries()) setTimeout(() => { const t = d.text; if (t && !/pdf/.test(d.type)) download(baseName(d.nom) + '.md', t, 'text/markdown'); else if (d.blob) { const l = document.createElement('a'); l.href = URL.createObjectURL(d.blob); l.download = d.nom; document.body.append(l); l.click(); l.remove(); } }, i * 400);
    return toast(`${docs.length} doc${docs.length > 1 ? 's' : ''} téléchargé${docs.length > 1 ? 's' : ''} : ajoute-les dans « Fichiers du projet » sur Claude.`); }
  if (a === 'voice') return voiceDlg();
  if (a === 'testvoice') { narrator.load([{text: 'Bonjour ! Je suis la voix qui va te lire tes cours. Est-ce que ce ton te convient ?'}], {title: 'Test de la voix', lang: 'fr'}); R.playing = {kind: 'test'}; return narrator.playFrom(0); }
  if (a === 'reocr') { const f = S.files.find(y => y.id === id); if (!aiOn()) return toast('Il faut Gemini pour transcrire.'); $('#docBody').innerHTML = '<p class="muted" id="readProg">Gemini transcrit le doc page par page…</p>'; await docText(f, {force: true}); return route(); }
  if (a === 'opendoc') { const f = S.files.find(y => y.id === id); if (!f) return toast('Ce doc a été supprimé.'); closeDlg(); location.hash = (el.dataset.href || '#lire-' + f.id).slice(1); return; }
  if (a === 'delfile') { await del('files', el.dataset.fid); S.files = S.files.filter(f => f.id !== el.dataset.fid); return route(); }
  if (a === 'savekey' || a === 'testkey') { set.key = $('#key').value; set.key = myKeys().join(','); set.model = $('#model').value; saveSet(); if (a === 'savekey') return toast('Réglages enregistrés.');
    el.disabled = true; try { await gemini([{role: 'user', parts: [{text: 'Réponds juste : OK'}]}]); toast(myKeys().length ? `Gemini répond (${myKeys().length} clé${myKeys().length > 1 ? 's' : ''} perso${serverAI ? ` + ${serverAI} du site` : ''}).` : `Gemini répond via les ${serverAI} clés du site.`); } catch (e) { toast(e.message); } el.disabled = false; return; }
  if (a === 'models') { set.key = $('#key').value; set.key = myKeys().join(','); saveSet(); if (!aiOn()) return toast('Colle d\'abord ta clé.');
    try { const k = myKeys()[0], r = k ? await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {headers: {'x-goog-api-key': k}}) : await fetch('/api/gemini');
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || j.error);
      const ms = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace('models/', ''));
      $('#model').innerHTML = ms.map(m => `<option ${m === set.model ? 'selected' : ''}>${esc(m)}</option>`).join(''); toast(ms.length + ' modèles trouvés. Choisis un « flash » pour le gratuit.'); } catch (e) { toast(e.message || 'Erreur'); } return; }
  if (a === 'notif') { if (!('Notification' in window)) return toast('Ce navigateur ne gère pas les notifications.');
    const p = await Notification.requestPermission(); set.notif = p === 'granted'; set.lead = +$('#lead').value || 0; saveSet(); route(); return toast(set.notif ? 'Notifications activées.' : 'Notifications refusées par le navigateur.'); }
  if (a === 'ics') { set.lead = +$('#lead').value || 0; saveSet(); return download('calendrie.ics', ics(), 'text/calendar'); }
  if (a === 'backup') { const files = await Promise.all(S.files.filter(f => f.blob).map(async f => ({...f, blob: await b64(f.blob)})));
    return download('calendrie-sauvegarde.json', JSON.stringify({v: 1, subjects: S.subjects, sessions: S.sessions, files}), 'application/json'); }
}
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name; document.body.append(a); a.click(); a.remove(); }
function ics() {
  const e = t => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calendrie//FR', 'CALSCALE:GREGORIAN'];
  for (const x of S.sessions.filter(y => !y.fait && y.date >= today())) {
    const s = subj(x.subjectId), d = parseD(x.date); d.setMinutes(toMin(x.heure)); const f = dd => `${ymd(dd).replace(/-/g, '')}T${pad(dd.getHours())}${pad(dd.getMinutes())}00`;
    L.push('BEGIN:VEVENT', `UID:${x.id}@calendrie`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(d)}`, `DTEND:${f(new Date(d.getTime() + x.duree * 60000))}`,
      `SUMMARY:${e((x.type === 'revision' ? 'Révision · ' : '') + s.nom + ' — ' + x.titre)}`, `DESCRIPTION:${e(x.contenu)}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${e(x.titre)}`, `TRIGGER:-PT${set.lead}M`, 'END:VALARM', 'END:VEVENT');
  }
  L.push('END:VCALENDAR'); return L.join('\r\n');
}

/* ---------- rappels (appareil courant) ---------- */
function fired() { try { return JSON.parse(localStorage.getItem('calendrie.fired')) || []; } catch { return []; } }
async function checkReminders() {
  if (!set.notif || !('Notification' in window) || Notification.permission !== 'granted') return;
  const now = new Date(), t = today(), f = fired(), mins = now.getHours() * 60 + now.getMinutes();
  for (const x of S.sessions.filter(y => y.date === t && !y.fait && !f.includes(y.id))) {
    const st = toMin(x.heure); if (mins < st - set.lead || mins > st + 5) continue;
    const s = subj(x.subjectId), title = `${x.type === 'revision' ? 'Révision' : 'Séance'} à ${x.heure} · ${s.nom}`, opt = {body: x.titre, icon: 'icons/icon-192.png', tag: x.id};
    try { const r = navigator.serviceWorker && await navigator.serviceWorker.getRegistration(); r ? r.showNotification(title, opt) : new Notification(title, opt); } catch {}
    f.push(x.id);
  }
  try { localStorage.setItem('calendrie.fired', JSON.stringify(f.slice(-300))); } catch {}
}

/* ---------- exemple ---------- */
async function demo() {
  const s = {id: uid(), nom: 'Python — les bases', objectif: 'Écrire mes propres petits scripts', niveau: 'débutant', couleur: COLORS[0], debut: today(),
    fin: ymd(addDays(new Date(), 20)), heure: '18:00', duree: 45, revision: 15, jours: [1, 2, 3, 4, 5], modules: [], liens: [{titre: 'Tutoriel officiel Python (FR)', url: 'https://docs.python.org/fr/3/tutorial/'}], chat: [], cree: Date.now()};
  S.subjects.push(s);
  const plan = [['Premiers pas', ['Installer Python et lancer l\'interpréteur', 'Variables et types', 'Chaînes de caractères']], ['Logique', ['Conditions if / else', 'Boucles for et while', 'Listes et dictionnaires']],
    ['Organiser son code', ['Fonctions', 'Modules et import', 'Lire et écrire des fichiers']], ['Projet', ['Mini-projet : gestionnaire de tâches', 'Améliorer et tester le projet', 'Bilan et suite']]];
  s.modules = plan.map(p => ({titre: p[0], objectifs: ''})); let k = 0;
  const items = plan.flatMap((p, mi) => p[1].map(t => ({id: uid(), subjectId: s.id, type: 'etude', ordre: k++, module: mi, titre: t, contenu: `Lis la partie du tutoriel sur « ${t.toLowerCase()} », refais les exemples, puis invente 2 exercices.`,
    fait: false, notes: {appris: '', compris: '', flou: ''}, liens: [{titre: 'Tutoriel Python', url: 'https://docs.python.org/fr/3/tutorial/'}]})));
  Object.assign(items[0], {fait: true, date: ymd(addDays(new Date(), -1)), heure: s.heure, duree: s.duree}); items[0].notes = {appris: 'Lancer python3 et utiliser print()', compris: 'L\'interpréteur exécute ligne par ligne', flou: 'La différence entre script et console'};
  S.sessions.push(...items); await put('subjects', s); await putMany('sessions', items); await schedule(s, today());
  location.hash = 'sujet-' + s.id; route(); toast('Exemple chargé.');
}

/* ---------- événements ---------- */
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]'); if (a) { e.preventDefault(); act(a.dataset.act, a).catch(err => toast(err.message)); return; }
  if (e.target.closest('a[href]')) return;
  const se = e.target.closest('[data-sess]'); if (se) return sessDlg(se.dataset.sess);
  const sj = e.target.closest('[data-subj]'); if (sj) location.hash = 'sujet-' + sj.dataset.subj;
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, fd = new FormData(f);
  if (f.id === 'accf') return accSubmit(f, (e.submitter && e.submitter.value) || 'connexion');
  try {
    if (f.id === 'newf') { $('#go').disabled = true; $('#go').textContent = 'Gemini prépare le programme…';
      if (fd.get('ai') === 'on') { $('#dlg').scrollTop = 0; f.insertAdjacentHTML('afterbegin', `<div class="reading" aria-live="polite"><span class="dsheet scan" aria-hidden="true"><i></i><i></i><i></i><b></b></span><p>${fd.get('docs') ? 'Gemini lit tes docs et découpe le programme…' : 'Gemini prépare ton programme…'}</p></div>`); }
      await createSubject(fd); S.sel = new Set(); }
    if (f.id === 'docf') { const txt = fd.get('texte'), nom = fd.get('titre').trim() + '.md', blob = new Blob([txt], {type: 'text/markdown'});
      let d = f.dataset.id && S.files.find(x => x.id === f.dataset.id);
      if (d) Object.assign(d, {nom, blob, bv: uid(), taille: blob.size, text: txt.trim(), kind: 'note'}); else { d = {id: uid(), subjectId: null, lib: true, nom, type: 'text/markdown', taille: blob.size, blob, cree: Date.now(), text: txt.trim(), kind: 'note'}; S.files.push(d); }
      await put('files', d); closeDlg(); route(); toast('Doc enregistré.'); }
    if (f.id === 'editf') await saveEditPlan(f);
    if (f.id === 'askf') { const q = $('#q').value; await ask(f.dataset.id, q); }
    if (f.id === 'linkf') { const s = subj(f.dataset.id), u = safeUrl(fd.get('u')); if (!u) return toast('Le lien doit commencer par https://'); s.liens.push({titre: fd.get('t') || u, url: u}); await put('subjects', s); route(); }
    if (f.id === 'sessf') { const x = S.sessions.find(y => y.id === f.dataset.id); if (!x.fait && fd.get('fait') === 'on') S.justDone = x.id;
      Object.assign(x, {date: fd.get('date') || x.date, heure: fd.get('heure') || x.heure, fait: fd.get('fait') === 'on', notes: {appris: fd.get('appris'), compris: fd.get('compris'), flou: fd.get('flou')}});
      const u = safeUrl(fd.get('lu')); if (u) x.liens.push({titre: fd.get('lt') || u, url: u});
      await put('sessions', x); closeDlg(); const won = S.justDone === x.id; route(); if (won) burst(); toast(won ? pick(WIN) : 'Séance enregistrée.'); }
  } catch (err) { toast(err.message); const g = $('#go'); if (g) { g.disabled = false; g.textContent = 'Ranger dans l\'agenda'; } }
});
document.addEventListener('change', async e => {
  if (e.target.dataset && 'libupload' in e.target.dataset && e.target.files.length) return addLibFiles([...e.target.files]);
  if (e.target.dataset && e.target.dataset.pick) { const sel = S.sel || (S.sel = new Set()), id = e.target.dataset.pick;
    e.target.checked ? sel.add(id) : sel.delete(id); e.target.closest('.doc').classList.toggle('sel', e.target.checked);
    const bar = $('.planbar'); bar.classList.toggle('on', sel.size > 0); bar.querySelector('b').textContent = sel.size;
    bar.querySelector('span').lastChild.textContent = ` doc${sel.size > 1 ? 's' : ''} sélectionné${sel.size > 1 ? 's' : ''}`; bar.querySelector('button').disabled = !sel.size; return; }
  const up = e.target.dataset && e.target.dataset.upload;
  if (up) { for (const file of e.target.files) { const f = {id: uid(), subjectId: up, nom: file.name, type: file.type || 'application/octet-stream', taille: file.size, blob: file}; await put('files', f); S.files.push(f); } route(); toast('Fichier ajouté.'); }
  if (e.target.id === 'restore' && e.target.files[0]) {
    try { const j = JSON.parse(await e.target.files[0].text());
      const files = await Promise.all((j.files || []).map(async f => ({...f, blob: await (await fetch(`data:${f.type};base64,${f.blob}`)).blob()})));
      const keep = new Set([...(j.subjects || []), ...(j.sessions || []), ...files].map(o => o.id)), t = Date.now();
      [...S.subjects, ...S.sessions, ...S.files].forEach(o => { if (!keep.has(o.id)) TOMB[o.id] = t; }); saveTomb();
      for (const s of ['subjects', 'sessions', 'files']) await req(s, 'readwrite', st => st.clear());
      await putMany('subjects', j.subjects || []); await putMany('sessions', j.sessions || []); await putMany('files', files);
      Object.assign(S, {subjects: j.subjects || [], sessions: j.sessions || [], files}); location.hash = 'aujourdhui'; route(); toast('Sauvegarde importée.');
    } catch (err) { toast('Fichier de sauvegarde invalide.'); }
  }
  if (e.target.id === 'sound') { set.sound = e.target.value; saveSet(); }
  if (e.target.id === 'vol') { set.vol = +e.target.value; saveSet(); unlockAudio(); ring(); }
  if (e.target.id === 'lead') { set.lead = +e.target.value || 0; saveSet(); }
  if (e.target.id === 'auto') { set.auto = e.target.checked; saveSet(); toast(set.auto ? 'Planning automatique activé.' : 'Planning automatique désactivé.'); }
  if (e.target.id === 'autoH' && e.target.value) { set.autoH = e.target.value; saveSet(); }
  if (e.target.id === 'autoD') { set.autoD = Math.min(240, Math.max(15, +e.target.value || 60)); saveSet(); }
});
window.addEventListener('hashchange', route);
document.addEventListener('input', e => { if (e.target.id === 'rateRange') $('#rateVal').textContent = fmtRate(+e.target.value); if (e.target.id === 'vol') $('#volv').textContent = e.target.value + ' %'; });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'engineSel') { narrator.set({engine: t.value}); voiceDlg(); }
  if (t.id === 'voiceSel') narrator.settings.engine === 'browser' ? narrator.set({voice: t.value}) : narrator.set({premiumVoice: {...narrator.settings.premiumVoice, piper: {...(narrator.settings.premiumVoice.piper || {}), main: t.value}}});
  if (t.id === 'rateRange') narrator.set({rate: +t.value});
  if (t.id === 'followChk') narrator.set({follow: t.checked});
});
document.addEventListener('click', e => {
  const s = e.target.closest && e.target.closest('#docBody .s');
  if (s && !String(getSelection())) playDoc(+s.dataset.i);
});
// barre audio
const player = $('#player');
narrator.on('state', st => { player.hidden = st === 'idle' && !R.playing; player.dataset.state = st; updateReadBtn();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = st === 'playing' ? 'playing' : 'paused'; });
narrator.on('load', meta => { player.hidden = false; $('#playerTitle').textContent = meta.title || ''; $('#playerSub').textContent = ''; });
narrator.on('item', i => {
  $('#playerSub').textContent = `${i + 1} / ${narrator.items.length} · ${engineLabel()}`;
  if (R.playing && R.playing.kind === 'doc') { const k = i + (R.playing.off || 0); if (R.doc && R.doc.id === R.playing.id) markCurrent(k); POS[R.playing.id] = k; savePos(R.playing.id); }
});
narrator.on('end', () => { if (R.playing && R.playing.kind === 'doc') { if (R.playing.whole) POS[R.playing.id] = 0; savePos(R.playing.id); } $('#playerSub').textContent = R.playing && !R.playing.whole ? 'Partie terminée, bravo !' : 'Terminé'; });
narrator.on('stop', () => { R.playing = null; player.hidden = true; updateReadBtn(); });
narrator.on('error', m => toast(m));
const dl = {};
narrator.on('download', ({voice, url, loaded, total}) => {
  if (!url || !/\.onnx$/.test(url) || !total) return;
  const name = ((window.PiperInfo.voices.find(v => v.id === voice) || {}).name || voice).split(' — ')[0];
  if (loaded >= total) { delete dl[voice]; return toast(`Voix ${name} prête.`); }
  if (!dl[voice] || Date.now() - dl[voice] > 700) { dl[voice] = Date.now(); toast(`Téléchargement de la voix ${name}… ${Math.round(loaded / total * 100)} % (une seule fois)`); }
});
narrator.on('settings', () => { $('#pRate').textContent = fmtRate(narrator.settings.rate); if (narrator.items.length) $('#playerSub').textContent = `${narrator.index + 1} / ${narrator.items.length} · ${engineLabel()}`; });
narrator.on('voices', () => { if ($('#engineSel') && narrator.settings.engine === 'browser') voiceDlg(); });
$('#pPlay').onclick = () => narrator.toggle(); $('#pPrev').onclick = () => narrator.prev(); $('#pNext').onclick = () => narrator.next(); $('#pStop').onclick = () => narrator.stop();
const RATES = [0.75, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2];
$('#pRate').onclick = () => { const c = narrator.settings.rate; narrator.set({rate: RATES.find(r => r > c + 0.001) || RATES[0]}); };
$('#pVoice').onclick = voiceDlg;
$('#playerTitle').onclick = () => { if (R.playing && R.playing.kind === 'doc') location.hash = 'lire-' + R.playing.id; };
$('#pRate').textContent = fmtRate(narrator.settings.rate);
addEventListener('keydown', e => {
  if (e.target.closest('input, textarea, select, [contenteditable]') || $('dialog[open]')) return;
  if (e.code === 'Space' && (R.playing || R.doc)) { e.preventDefault(); R.playing ? narrator.toggle() : playDoc(); }
  else if (e.key === 'ArrowRight' && R.playing) narrator.next();
  else if (e.key === 'ArrowLeft' && R.playing) narrator.prev();
});
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { const d = e.target.closest && e.target.closest('#drop'); if (d) { e.preventDefault(); d.classList.add('over'); } }));
document.addEventListener('dragleave', e => { const d = e.target.closest && e.target.closest('#drop'); if (d && !d.contains(e.relatedTarget)) d.classList.remove('over'); });
document.addEventListener('drop', e => { const d = e.target.closest && e.target.closest('#drop'); if (!d) return; e.preventDefault(); d.classList.remove('over'); if (e.dataTransfer.files.length) addLibFiles([...e.dataTransfer.files]); });

/* ---------- compte : sauvegarde en ligne et synchro entre appareils ----------
   Les données restent d'abord sur l'appareil (IndexedDB). Connecté, l'app envoie un instantané
   (sujets, séances, journal, docs lus, positions de lecture) au compte et le fusionne avec celui
   des autres appareils : pour chaque élément, la version modifiée le plus récemment gagne, et une
   suppression gagne sur une modification plus ancienne. Les fichiers d'origine suivent à part. */
const ACC = lsGet('calendrie.compte', {}); // {token, email, rev, dirty, last, upl: {fileId: version envoyée}}
const saveAcc = () => lsSet('calendrie.compte', ACC);
const NOBLOB = 'Ce fichier arrive depuis ton compte, réessaie dans un instant.';
const SYNC = {busy: null, again: false, timer: 0, err: ''};
const PART = 4 * 1024 * 1024, MAX_FILE = 100 * 1024 * 1024;
changed = (soft = false) => { if (!ACC.token) return; if (!soft) { ACC.dirty = (ACC.dirty || 0) + 1; saveAcc(); } else SYNC.pos = true; syncSoon(soft ? 15000 : 2500); };
function syncSoon(ms = 2500) { if (!ACC.token || SYNC.timer) return; SYNC.timer = setTimeout(() => { SYNC.timer = 0; sync().catch(() => {}); }, ms); }
async function api(path, {method = 'GET', body, headers = {}, raw = false} = {}) {
  const r = await fetch('/api/compte/' + path, {method, body, headers: {...(ACC.token ? {Authorization: 'Bearer ' + ACC.token} : {}), ...headers}});
  if (r.status === 401 && ACC.token) { Object.assign(ACC, {token: '', rev: null}); saveAcc(); paintAcc(); }
  if (raw) return r;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || (r.status === 404 ? 'Comptes indisponibles ici : le site doit être hébergé sur Netlify.' : `Erreur ${r.status}`)); e.status = r.status; throw e; }
  return j;
}
const gz = async txt => {
  if (!('CompressionStream' in window)) return {body: new Blob([txt]), gz: '0'};
  return {body: await new Response(new Blob([txt]).stream().pipeThrough(new CompressionStream('gzip'))).blob(), gz: '1'};
};
const ungz = async (buf, z) => z ? new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(buf);
const fileMeta = f => { const {blob, etat, ...m} = f; return m; };
async function localSnap() {
  const [subjects, sessions, files] = await Promise.all([all('subjects'), all('sessions'), all('files')]);
  return {v: 1, subjects, sessions, files: files.map(fileMeta), tomb: {...TOMB}, pos: {...POS}, posT: {...POST}};
}
// fusion : par élément, le plus récent gagne ; les traces de suppression de plus de 120 jours sont oubliées
function merge(a, b) {
  const tomb = {...a.tomb}, old = Date.now() - 120 * 864e5;
  for (const [id, t] of Object.entries(b.tomb || {})) if (!(tomb[id] >= t)) tomb[id] = t;
  for (const id in tomb) if (tomb[id] < old) delete tomb[id];
  const pick = (x, y) => { const m = new Map(x.map(o => [o.id, o])); for (const o of y || []) { const c = m.get(o.id); if (!c || (o.maj || 0) > (c.maj || 0)) m.set(o.id, o); }
    return [...m.values()].filter(o => !(tomb[o.id] >= (o.maj || 0))); };
  const pos = {...a.pos}, posT = {...a.posT};
  for (const [id, t] of Object.entries(b.posT || {})) if (!(posT[id] >= t)) { posT[id] = t; pos[id] = b.pos[id]; }
  return {v: 1, subjects: pick(a.subjects, b.subjects), sessions: pick(a.sessions, b.sessions), files: pick(a.files, b.files), tomb, pos, posT};
}
// applique la fusion à la base locale sans écraser ce qui aurait été modifié entre-temps
async function applyLocal(m) {
  let n = 0;
  for (const store of ['subjects', 'sessions', 'files']) {
    const want = new Map(m[store].map(o => [o.id, o]));
    await req(store, 'readwrite', st => { const c = st.openCursor(); const seen = new Set();
      c.onsuccess = () => { const cur = c.result;
        if (cur) { const o = cur.value, w = want.get(o.id); seen.add(o.id);
          if (!w) { if (m.tomb[o.id] >= (o.maj || 0)) { cur.delete(); n++; } }
          else if ((w.maj || 0) > (o.maj || 0)) { const x = {...w}; if (store === 'files' && o.blob && (o.bv || '0') === (x.bv || '0')) x.blob = o.blob; cur.update(x); n++; }
          return cur.continue(); }
        for (const [id, w] of want) if (!seen.has(id)) { st.put({...w}); n++; } }; });
  }
  for (const [id, t] of Object.entries(m.posT)) if (!(POST[id] >= t)) { POST[id] = t; POS[id] = m.pos[id]; n++; }
  Object.keys(TOMB).forEach(k => delete TOMB[k]); Object.assign(TOMB, m.tomb); saveTomb(); lsSet('calendrie.pos', POS); lsSet('calendrie.posT', POST);
  return n;
}
async function pushSnap(snap, base) {
  const {body, gz: z} = await gz(JSON.stringify(snap));
  const r = await api('donnees', {method: 'PUT', body, raw: true, headers: {'X-Gz': z, ...(base ? {'If-Match': base} : {})}});
  if (r.status === 409) return null;
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
  return j.etag;
}
async function syncData() {
  for (let tries = 0; tries < 5; tries++) {
    const dirty = ACC.dirty || 0, pos = SYNC.pos; SYNC.pos = false;
    const r = await api('donnees', {raw: true, headers: ACC.rev ? {'If-None-Match': ACC.rev} : {}});
    if (!r.ok && r.status !== 304) { const j = await r.json().catch(() => ({})); throw new Error(j.error || (r.status === 404 ? 'Comptes indisponibles ici : le site doit être hébergé sur Netlify.' : `Erreur ${r.status}`)); }
    let snap = await localSnap(), base = null, got = 0;
    if (r.status === 304) { if (!dirty && !pos) return 0; base = ACC.rev; }
    else if (r.status === 200) { base = r.headers.get('etag');
      const remote = JSON.parse(await ungz(await r.arrayBuffer(), r.headers.get('x-gz') === '1'));
      snap = merge(snap, remote); got = await applyLocal(snap);
      if (!dirty && !pos && !ACC.first) { ACC.rev = base; saveAcc(); return got; } }
    const etag = await pushSnap(snap, base);
    if (!etag) { ACC.rev = null; continue; } // un autre appareil est passé entre-temps : on refusionne
    Object.assign(ACC, {rev: etag, first: false}); if ((ACC.dirty || 0) === dirty) ACC.dirty = 0; saveAcc();
    return got;
  }
  throw new Error('Synchro encombrée, nouvel essai bientôt.');
}
async function syncFiles() {
  const files = await all('files'), upl = ACC.upl || (ACC.upl = {});
  for (const id of Object.keys(upl)) if (TOMB[id]) { await api('fichier/' + encodeURIComponent(id), {method: 'DELETE'}).catch(() => {}); delete upl[id]; saveAcc(); }
  let got = 0;
  for (const f of files) {
    const bv = f.bv || '0';
    if (f.blob && upl[f.id] !== bv) {
      if (f.blob.size > MAX_FILE) { if (!SYNC.warned) { SYNC.warned = 1; toast(`« ${f.nom} » dépasse 100 Mo : il reste seulement sur cet appareil.`); } continue; }
      const parts = Math.max(1, Math.ceil(f.blob.size / PART));
      for (let n = 0; n < parts; n++)
        await api(`fichier/${encodeURIComponent(f.id)}?n=${n}&parts=${parts}&bv=${encodeURIComponent(bv)}&type=${encodeURIComponent(f.type || '')}`, {method: 'PUT', body: f.blob.slice(n * PART, (n + 1) * PART)});
      upl[f.id] = bv; saveAcc();
    } else if (!f.blob) {
      const r0 = await api(`fichier/${encodeURIComponent(f.id)}?n=0`, {raw: true});
      if (!r0.ok) continue; // pas encore envoyé par l'autre appareil
      if (r0.headers.get('x-bv') !== bv) continue;
      const parts = +r0.headers.get('x-parts') || 1, bufs = [await r0.arrayBuffer()];
      for (let n = 1; n < parts; n++) { const r = await api(`fichier/${encodeURIComponent(f.id)}?n=${n}`, {raw: true}); if (!r.ok) throw new Error('Téléchargement interrompu.'); bufs.push(await r.arrayBuffer()); }
      const blob = new Blob(bufs, {type: f.type || r0.headers.get('x-type') || ''});
      await req('files', 'readwrite', st => { const g = st.get(f.id); g.onsuccess = () => { const o = g.result; if (o && !o.blob && (o.bv || '0') === bv) { o.blob = blob; delete o.err; st.put(o); } }; });
      const mem = S.files.find(x => x.id === f.id); if (mem && !mem.blob) { mem.blob = blob; delete mem.err; }
      upl[f.id] = bv; saveAcc(); got++;
    }
  }
  return got;
}
// rafraîchit l'écran seulement si on ne coupe rien (dialogue ouvert, saisie en cours, planning ou lecture de doc)
const calm = () => !$('#dlg').open && !extracting.size && !busy && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#view input, #view textarea, #view select'));
async function sync({loud = false} = {}) {
  if (!ACC.token) return;
  if (SYNC.busy) { SYNC.again = true; return SYNC.busy; }
  SYNC.busy = (async () => {
    paintAcc('Synchronisation…');
    try {
      const got = await syncData();
      if (got && calm()) { await loadAll(); route(); } else if (got) SYNC.stale = true;
      const files = await syncFiles();
      if (files && calm() && /^(docs|lire-|sujet-)/.test(location.hash.slice(1))) route();
      ACC.last = Date.now(); SYNC.err = ''; saveAcc();
      if (loud) toast(got ? 'Synchronisé : les données des autres appareils sont arrivées.' : 'Tout est à jour.');
    } catch (e) { SYNC.err = navigator.onLine === false ? 'Hors ligne : la synchro reprendra au retour du réseau.' : e.message; if (loud) toast(SYNC.err); }
    finally { SYNC.busy = null; paintAcc(); if (SYNC.again) { SYNC.again = false; syncSoon(500); } }
  })();
  return SYNC.busy;
}
const fmtSync = t => !t ? 'jamais' : new Date(t).toDateString() === new Date().toDateString() ? 'à ' + new Date(t).toLocaleTimeString('fr-FR', {hour: '2-digit', minute: '2-digit'}) : 'le ' + new Date(t).toLocaleDateString('fr-FR', {day: 'numeric', month: 'long'});
function accStatus(now) { return now || (SYNC.err ? `<span class="warn">${esc(SYNC.err)}</span>` : `Dernière synchro ${fmtSync(ACC.last)}${ACC.dirty ? ' · modifications en attente' : ''}`); }
function paintAcc(now) { const e = $('#accState'); if (e) e.innerHTML = accStatus(now); const b = $('#accBadge'); if (b) b.classList.toggle('on', !!ACC.token); }
function vAccount() {
  if (ACC.token) return `<h2>Compte</h2><div class="acc on"><p><b>${esc(ACC.email)}</b><br><span class="muted small" id="accState">${accStatus()}</span></p>
  <p class="small">Tes sujets, séances, journal, docs et positions de lecture sont sauvegardés sur ton compte. Connecte-toi avec le même e-mail sur ton téléphone ou ton ordinateur : tout se retrouve, et chaque appareil garde une copie pour marcher hors ligne.</p>
  <div class="row"><button class="pri" data-act="accsync">Synchroniser maintenant</button><button data-act="acclogout">Se déconnecter</button><button class="link" data-act="accdel">Supprimer le compte</button></div></div>`;
  return `<h2>Compte</h2><form class="acc" id="accf" autocomplete="on">
  <p class="small">Crée un compte pour sauvegarder tes données et ta progression en ligne et les retrouver sur tous tes appareils. Sans compte, tout reste seulement dans ce navigateur.</p>
  <div class="grid2"><div><label for="accEmail">E-mail</label><input id="accEmail" name="email" type="email" autocomplete="username" required></div>
  <div><label for="accPw">Mot de passe (8 caractères min.)</label><input id="accPw" name="mdp" type="password" autocomplete="current-password" minlength="8" required></div></div>
  <div class="row" style="margin-top:14px"><button class="go" name="mode" value="connexion">Se connecter</button><button name="mode" value="inscription">Créer un compte</button></div>
  <p class="muted small">Les données déjà sur cet appareil sont ajoutées au compte. Garde bien ton mot de passe : il n'y a pas encore de récupération par e-mail.</p></form>`;
}
async function accSubmit(f, mode) {
  const email = f.email.value.trim(), mdp = f.mdp.value;
  if (!email || mdp.length < 8) return toast('Entre ton e-mail et un mot de passe de 8 caractères au moins.');
  f.querySelectorAll('button').forEach(b => { b.disabled = true; }); 
  try {
    const j = await api(mode, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({email, mdp})});
    Object.assign(ACC, {token: j.token, email: j.email, rev: null, dirty: 1, first: true, last: 0, upl: {}}); saveAcc();
    route(); toast(mode === 'inscription' ? 'Compte créé. Envoi de tes données…' : 'Connecté. Récupération de tes données…');
    await sync({loud: true});
  } catch (e) { toast(e.message); f.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
}
async function accLogout(wipe) {
  if (!wipe && ACC.dirty) await sync().catch(() => {});
  await api('deconnexion', {method: 'POST'}).catch(() => {});
  for (const k of Object.keys(ACC)) delete ACC[k]; saveAcc();
  if (wipe) { for (const s of ['subjects', 'sessions', 'files']) await req(s, 'readwrite', st => st.clear());
    for (const k of ['calendrie.tomb', 'calendrie.pos', 'calendrie.posT']) localStorage.removeItem(k);
    Object.keys(TOMB).forEach(k => delete TOMB[k]); Object.keys(POS).forEach(k => delete POS[k]); Object.keys(POST).forEach(k => delete POST[k]);
    Object.assign(S, {subjects: [], sessions: [], files: []}); }
  closeDlg(); route(); toast(wipe ? 'Déconnecté, cet appareil est vidé. Tes données restent sur ton compte.' : 'Déconnecté. Les données restent sur cet appareil.');
}
addEventListener('online', () => syncSoon(1000));
setInterval(() => { if (document.visibilityState === 'visible') syncSoon(0); }, 5 * 60e3);

// Recharge l'état depuis la base, enlève les séances dont le sujet n'existe plus et répare les accents mal décodés.
async function loadAll() {
  [S.subjects, S.sessions, S.files] = await Promise.all([all('subjects'), all('sessions'), all('files')]);
  const ids = new Set(S.subjects.map(z => z.id)), orphans = S.sessions.filter(x => !ids.has(x.subjectId));
  if (orphans.length) { S.sessions = S.sessions.filter(x => ids.has(x.subjectId)); await delMany('sessions', orphans.map(x => x.id)); }
  const fixed = {subjects: [], sessions: [], files: []};
  const fx = (o, store, keys) => { let ch = false; for (const k of keys) { const v = fixMoji(o[k]); if (o[k] != null && v !== o[k]) { o[k] = v; ch = true; } } if (ch) fixed[store].push(o); };
  S.subjects.forEach(o => fx(o, 'subjects', ['nom', 'objectif'])); S.sessions.forEach(o => fx(o, 'sessions', ['titre', 'contenu'])); S.files.forEach(o => fx(o, 'files', ['nom']));
  for (const st of ['subjects', 'sessions', 'files']) if (fixed[st].length) await putMany(st, fixed[st]);
  return orphans.length;
}
// Un autre onglet a pu changer les données : on recharge en revenant sur l'app.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden' && ACC.token && ACC.dirty) { sync().catch(() => {}); return; }
  if (document.visibilityState !== 'visible' || !DB) return;
  syncSoon(0);
  if ($('#dlg').open || extracting.size || busy) return;
  try { await loadAll(); route(); SYNC.stale = false; } catch {}
});
(async () => {
  try { DB = await openDB(); const n = await loadAll(); if (n) setTimeout(() => toast(`${n} séance${n > 1 ? 's' : ''} sans sujet retirée${n > 1 ? 's' : ''} du calendrier.`), 800); }
  catch (e) { $('#view').innerHTML = '<p>Stockage indisponible dans ce navigateur (mode privé ?).</p>'; return; }
  await Promise.race([pingServer(), new Promise(r => setTimeout(r, 2500))]);
  route(); checkReminders(); setInterval(checkReminders, 30000);
  migrateRanges().catch(() => {});
  if (ACC.token) sync();
  $('#dlg').addEventListener('close', async () => { if (SYNC.stale && calm()) { SYNC.stale = false; await loadAll(); route(); } });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
