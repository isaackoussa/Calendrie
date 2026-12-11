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
const COLORS = ['#1f4fbf', '#d0343a', '#1d7a46', '#e07a1f', '#127c86', '#6b4a2f'];
const COLOR_NAMES = ['Stylo bleu', 'Stylo rouge', 'Stylo vert', 'Orange', 'Turquoise', 'Crayon brun'];
const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), 3200); };
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';

/* ---------- réglages ---------- */
const set = Object.assign({key: '', model: 'gemini-2.5-flash', lead: 15, notif: false},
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
const put = (s, o) => req(s, 'readwrite', st => st.put(o));
const del = (s, id) => req(s, 'readwrite', st => st.delete(id));
const putMany = (s, arr) => req(s, 'readwrite', st => { arr.forEach(o => st.put(o)); });
const delMany = (s, ids) => req(s, 'readwrite', st => { ids.forEach(id => st.delete(id)); });

const S = {subjects: [], sessions: [], files: [], weekOff: 0};
const subj = id => S.subjects.find(x => x.id === id);
const sessOf = id => S.sessions.filter(x => x.subjectId === id).sort((a, b) => `${a.date}${a.heure}`.localeCompare(`${b.date}${b.heure}`));
const studyOf = id => sessOf(id).filter(x => x.type === 'etude').sort((a, b) => a.ordre - b.ordre);

/* ---------- Gemini ---------- */
async function gemini(contents, {json = false, system} = {}) {
  if (!set.key) throw new Error('Ajoute ta clé Gemini (gratuite) dans Réglages.');
  const body = {contents};
  if (system) body.systemInstruction = {parts: [{text: system}]};
  if (json) body.generationConfig = {responseMimeType: 'application/json'};
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(set.model)}:generateContent`,
    {method: 'POST', headers: {'Content-Type': 'application/json', 'x-goog-api-key': set.key}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || `Erreur ${r.status}` + (r.status === 404 ? ' : modèle introuvable, choisis-en un autre dans Réglages.' : ''));
  return ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map(p => p.text || '').join('');
}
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
function fallbackPlan(s, n) {
  const parts = ['Découverte et bases', 'Pratique guidée', 'Approfondissement', 'Projet et consolidation'];
  const per = Math.ceil(n / parts.length);
  return parts.map((t, m) => ({titre: t, objectifs: '', seances: Array.from({length: Math.max(0, Math.min(per, n - m * per))}, (_, k) =>
    ({titre: `${t} — séance ${k + 1}`, contenu: `Travaille « ${s.nom} » : ${t.toLowerCase()}. Note ce que tu as compris à la fin.`, ressources: []}))})).filter(m => m.seances.length);
}
async function aiPlan(s, n) {
  const prompt = `Tu es un planificateur pédagogique. Crée un programme d'apprentissage en français.
Sujet : ${s.nom}
Objectif : ${s.objectif || 'maîtriser les bases'}
Niveau actuel : ${s.niveau}
Nombre de séances : EXACTEMENT ${n}, de ${s.duree} minutes chacune.
Réponds uniquement en JSON : {"modules":[{"titre":"","objectifs":"","seances":[{"titre":"","contenu":"ce que je fais pendant la séance, 2 à 3 phrases concrètes","ressources":[{"titre":"","url":""}]}]}]}
Regroupe les séances en 3 à 6 modules progressifs. Ressources : 0 à 2 par séance, uniquement des liens fiables et stables (documentation officielle, cours reconnus).`;
  const txt = await gemini([{role: 'user', parts: [{text: prompt}]}], {json: true});
  const j = JSON.parse(txt.replace(/^```(json)?|```$/g, '').trim());
  if (!Array.isArray(j.modules)) throw new Error('Réponse inattendue de Gemini');
  return j.modules;
}
async function buildPlan(s, useAI) {
  const n = Math.min(Math.max(studyDays(s, s.debut).length, 1), 150);
  let mods, ai = false;
  if (useAI && set.key) { try { mods = await aiPlan(s, n); ai = true; } catch (e) { toast('Gemini : ' + e.message + ' — plan simple utilisé.'); } }
  if (!mods) mods = fallbackPlan(s, n);
  const old = sessOf(s.id).filter(x => !x.fait);
  await delMany('sessions', old.map(x => x.id)); S.sessions = S.sessions.filter(x => !old.includes(x));
  const done = studyOf(s.id).length; let k = done;
  s.modules = mods.map(m => ({titre: String(m.titre || 'Module'), objectifs: String(m.objectifs || '')}));
  const items = [];
  mods.forEach((m, mi) => (m.seances || []).forEach(x => items.push({id: uid(), subjectId: s.id, type: 'etude', ordre: k++, module: mi,
    titre: String(x.titre || 'Séance'), contenu: String(x.contenu || ''), fait: false, notes: {appris: '', compris: '', flou: ''},
    liens: (x.ressources || []).filter(r => safeUrl(r.url)).map(r => ({titre: String(r.titre || r.url), url: r.url}))})));
  S.sessions.push(...items); await put('subjects', s);
  await schedule(s, s.debut > today() ? s.debut : today());
  return ai;
}

/* ---------- rendu ---------- */
const evLine = x => { const s = subj(x.subjectId) || {couleur: '#888', nom: '?'};
  return `<li class="${x.fait ? 'done' : ''}" data-sess="${esc(x.id)}" style="--c:${esc(s.couleur)}"><span class="t">${esc(x.heure)}<small>${esc(x.duree)} min</small></span>
  <span class="what"><span class="dot"></span><span class="tag">${esc(s.nom)}</span> ${x.type === 'revision' ? '<span class="tag rev">révision</span>' : ''}<br><b>${esc(x.titre)}</b>${x.fait ? ' <span class="tag">· fait</span>' : ''}</span></li>`; };
const progress = id => { const st = studyOf(id); return st.length ? Math.round(100 * st.filter(x => x.fait).length / st.length) : 0; };

function vToday() {
  const t = today(), list = S.sessions.filter(x => x.date === t).sort((a, b) => a.heure.localeCompare(b.heure));
  const next = S.sessions.filter(x => x.date > t && x.date <= ymd(addDays(new Date(), 6))).sort((a, b) => (a.date + a.heure).localeCompare(b.date + b.heure));
  if (!S.subjects.length) return `<h1>${esc(fmtDay(t))}</h1>
    <div class="empty"><p>Ton cahier est vide. Écris ce que tu veux apprendre : les séances se rangent dans l'agenda, avec un quart d'heure de révision chaque jour.</p><div class="row"><button class="pri" data-act="new">Ajouter ce que je veux apprendre</button><button data-act="demo">Voir un exemple rempli</button></div></div>`;
  const left = list.filter(x => !x.fait), mins = left.reduce((a, x) => a + x.duree, 0);
  return `<h1>${esc(fmtDay(t))}</h1>
  <p class="sum">${list.length ? (left.length ? `Il te reste <b>${left.length} séance${left.length > 1 ? 's' : ''}</b>, soit ${mins} min.` : 'Tout est fait pour aujourd\'hui.') : 'Pas de séance aujourd\'hui.'}</p>
  ${list.length ? `<ul class="day">${list.map(evLine).join('')}</ul>` : ''}
  <h2>Cette semaine</h2>${next.length ? `<ul class="day">${next.map(x => evLine(x).replace('<span class="t">', `<span class="t"><small class="wd">${esc(JOURS[parseD(x.date).getDay()])} ${esc(parseD(x.date).getDate())}</small>`)).join('')}</ul>` : '<p class="muted">Rien de prévu.</p>'}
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
    return `<button class="ev ${x.type === 'revision' ? 'rev' : ''} ${x.fait ? 'ok' : ''}" style="--c:${esc(s.couleur)}" data-sess="${esc(x.id)}"><b>${esc(x.heure)}</b> ${esc(x.titre)}</button>`; }).join('')}</div>`).join('')}</div>`;
}

function vSubjects() {
  return `<div class="spread"><h1>Sujets</h1><button class="pri" data-act="new">Nouveau sujet</button></div>
  ${S.subjects.length ? subjCards() : `<div class="empty"><p>Un cours, un module, une compétence : ajoute-le ici et le programme se range dans l'agenda.</p><button data-act="demo">Voir un exemple rempli</button></div>`}`;
}

function vSubject(id) {
  const s = subj(id); if (!s) return '<p>Sujet introuvable.</p>';
  const st = studyOf(id), files = S.files.filter(f => f.subjectId === id);
  const journal = sessOf(id).filter(x => x.notes && (x.notes.appris || x.notes.compris || x.notes.flou)).reverse();
  return `<p><a href="#sujets">← Sujets</a></p><div class="spread"><div><h1><span class="dot" style="--c:${esc(s.couleur)};width:16px;height:16px"></span>${esc(s.nom)}</h1><p class="muted">${esc(s.objectif)} · niveau ${esc(s.niveau)} · ${esc(s.jours.map(j => JOURS[j]).join(', '))} à ${esc(s.heure)}</p></div>
  <div class="row"><button data-act="resched" data-id="${esc(id)}">Réorganiser la suite</button><button data-act="regen" data-id="${esc(id)}">Regénérer le programme</button><button class="danger" data-act="delsubj" data-id="${esc(id)}">Supprimer</button></div></div>
  <div class="bar" style="--c:${esc(s.couleur)};margin-top:18px"><i style="width:${progress(id)}%"></i></div><p class="small">${st.filter(x => x.fait).length} / ${st.length} séances faites · fin prévue le ${esc(st.length ? parseD(st[st.length - 1].date).toLocaleDateString('fr-FR') : '—')}</p>
  <div class="grid2" style="align-items:start;gap:24px">
  <section><h2>Programme</h2>${(s.modules || []).map((m, mi) => `<div class="mod"><h3>${esc(m.titre)}</h3>${m.objectifs ? `<div class="muted small">${esc(m.objectifs)}</div>` : ''}<ol>${st.filter(x => x.module === mi).map(x =>
    `<li class="${x.fait ? 'ok' : ''}" data-sess="${esc(x.id)}">${esc(x.titre)} <span class="muted small">· ${esc(parseD(x.date).toLocaleDateString('fr-FR', {day: 'numeric', month: 'short'}))}</span></li>`).join('')}</ol></div>`).join('')}</section>
  <section class="side"><h2 style="margin-top:0">Assistant</h2><div class="chat" id="chat">${(s.chat || []).map(m => `<div class="msg ${m.role}"><span class="who">${m.role === 'user' ? 'Toi' : 'Assistant'}</span>${md(m.text)}</div>`).join('') || '<p class="muted small">Il connaît ton programme et ce que tu as noté dans ton journal. Demande-lui une explication, un exemple ou un quiz.</p>'}</div>
    <div class="row" style="margin:10px 0"><button data-act="ask" data-id="${esc(id)}" data-q="Fais-moi un quiz de 5 questions sur ce que j'ai appris d'après mon journal. Pose une question à la fois et corrige-moi.">Quiz</button>
    <button data-act="ask" data-id="${esc(id)}" data-q="Résume ce que j'ai appris jusqu'ici et dis-moi ce qui semble encore flou.">Bilan</button>
    <button data-act="ask" data-id="${esc(id)}" data-q="Prépare-moi la prochaine séance : points clés et 2 ressources fiables.">Prochaine séance</button></div>
    <form id="askf" data-id="${esc(id)}"><textarea id="q" placeholder="Ta question…" rows="2"></textarea>
    <div class="spread" style="margin-top:8px"><label class="small" style="display:flex;gap:6px;margin:0"><input type="checkbox" id="withFiles" style="width:auto"> Joindre les fichiers du sujet</label><button class="pri">Envoyer</button></div></form>
  <h2>Liens</h2><ul class="list">${(s.liens || []).map((l, i) => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.titre)}</a><button class="link" data-act="dellink" data-id="${esc(id)}" data-i="${i}">retirer</button></li>`).join('')}</ul>
  <form id="linkf" data-id="${esc(id)}" class="row"><input name="t" placeholder="Titre" style="flex:1 1 140px"><input name="u" type="url" placeholder="https://…" required style="flex:2 1 200px"><button>Ajouter</button></form>
  <h2>Fichiers</h2><ul class="list">${files.map(f => `<li><a href="#" data-act="openfile" data-fid="${esc(f.id)}">${esc(f.nom)}</a><span class="muted small">${esc(Math.ceil(f.taille / 1024))} Ko</span><button class="link" data-act="delfile" data-fid="${esc(f.id)}">supprimer</button></li>`).join('')}</ul>
  <label class="btn">Ajouter un fichier<input type="file" multiple hidden data-upload="${esc(id)}"></label></section></div>
  <h2>Journal</h2>${journal.length ? journal.map(x => `<div class="journal"><b>${esc(parseD(x.date).toLocaleDateString('fr-FR'))} · ${esc(x.titre)}</b>
    ${x.notes.appris ? `<div><span class="muted small">Appris :</span> ${esc(x.notes.appris)}</div>` : ''}${x.notes.compris ? `<div><span class="muted small">Compris :</span> ${esc(x.notes.compris)}</div>` : ''}${x.notes.flou ? `<div><span class="muted small">Encore flou :</span> ${esc(x.notes.flou)}</div>` : ''}</div>`).join('') : '<p class="muted">Rien encore. Après une séance, ouvre-la et note ce que tu as retenu : tout se retrouve ici, du plus récent au plus ancien.</p>'}`;
}

function vSettings() {
  return `<h1>Réglages</h1>
  <h2>Assistant Gemini</h2>
  <p class="small">Crée une clé gratuite sur <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> (aucune carte demandée), puis colle-la ici. Elle reste dans ce navigateur.</p>
  <label for="key">Clé API Gemini</label><input id="key" type="password" autocomplete="off" value="${esc(set.key)}">
  <label for="model">Modèle</label><div class="row"><select id="model" style="flex:1"><option>${esc(set.model)}</option></select><button data-act="models">Lister les modèles</button></div>
  <div class="row" style="margin-top:14px"><button class="pri" data-act="savekey">Enregistrer</button><button data-act="testkey">Tester</button></div>
  <h2>Rappels</h2>
  <label for="lead">Me prévenir avant chaque séance (minutes)</label><input id="lead" type="number" min="0" max="240" value="${esc(set.lead)}" style="max-width:140px">
  <p class="small"><b>Sur cet appareil :</b> notifications tant que Calendrie est ouverte ou installée.</p><button data-act="notif">${set.notif ? 'Notifications activées' : 'Activer les notifications'}</button>
  <p class="small"><b>Sur ton téléphone et ton ordinateur à la fois :</b> exporte tes séances vers Google Agenda (gratuit). Ses alertes arrivent partout où tu es connecté.</p>
  <button class="hi" data-act="ics">Exporter vers Google Agenda (.ics)</button>
  <p class="muted small">Dans Google Agenda sur ordinateur : Paramètres → Importer et exporter → Importer le fichier.</p>
  <h2>Sauvegarde</h2><p class="small">Tes données restent sur cet appareil. Pour les retrouver ailleurs, exporte puis importe la sauvegarde.</p>
  <div class="row"><button data-act="backup">Exporter la sauvegarde</button><label class="btn">Importer<input type="file" accept=".json" hidden id="restore"></label></div>`;
}

function md(t) {
  let h = esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return h.split(/\n{2,}/).map(p => /^\s*([-*]|\d+\.)\s/m.test(p) ? '<ul>' + p.split('\n').map(l => `<li>${l.replace(/^\s*([-*]|\d+\.)\s/, '')}</li>`).join('') + '</ul>' : `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

function route() {
  const h = (location.hash || '#aujourdhui').slice(1);
  const v = h.startsWith('sujet-') ? 'sujets' : h;
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.v === v));
  $('#view').innerHTML = h.startsWith('sujet-') ? vSubject(h.slice(6)) : h === 'calendrier' ? vWeek() : h === 'sujets' ? vSubjects() : h === 'reglages' ? vSettings() : vToday();
  const c = $('#chat'); if (c) c.scrollTop = c.scrollHeight;
}
const dlg = html => { $('#dlgBody').innerHTML = html; const d = $('#dlg'); if (!d.open) d.showModal(); };
const closeDlg = () => $('#dlg').close();

/* ---------- formulaires ---------- */
function newForm() {
  const t = today(), f = ymd(addDays(new Date(), 42));
  dlg(`<h2 style="margin-top:0">Que veux-tu apprendre ?</h2><form id="newf">
  <label for="n">Sujet, cours, module ou compétence</label><input id="n" name="nom" required placeholder="Ex. Python, Anatomie module 2, Excel avancé">
  <label for="o">Ton objectif</label><input id="o" name="objectif" placeholder="Ex. réussir l'examen du 20 janvier">
  <div class="grid2"><div><label for="lv">Niveau</label><select id="lv" name="niveau"><option>débutant</option><option>intermédiaire</option><option>avancé</option></select></div>
  <div><label for="c">Couleur</label><select id="c" name="couleur">${COLORS.map((c, i) => `<option value="${c}" ${i === S.subjects.length % COLORS.length ? 'selected' : ''}>${COLOR_NAMES[i]}</option>`).join('')}</select></div>
  <div><label for="d1">Début</label><input id="d1" type="date" name="debut" value="${t}" required></div><div><label for="d2">Date limite</label><input id="d2" type="date" name="fin" value="${f}" required></div>
  <div><label for="h">Heure de la séance</label><input id="h" type="time" name="heure" value="18:00" required></div><div><label for="du">Durée (min)</label><input id="du" type="number" name="duree" value="60" min="15" max="240" required></div>
  <div><label for="rv">Révision chaque jour (min)</label><input id="rv" type="number" name="revision" value="15" min="0" max="90"></div></div>
  <label>Jours d'étude</label><div class="days">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label><input type="checkbox" name="j" value="${d}" ${d > 0 && d < 6 ? 'checked' : ''}>${JOURS[d]}</label>`).join('')}</div>
  <label style="display:flex;gap:8px;font-weight:500"><input type="checkbox" name="ai" ${set.key ? 'checked' : 'disabled'} style="width:auto"> Faire le programme avec Gemini ${set.key ? '' : '<span class="muted small">(ajoute ta clé dans Réglages)</span>'}</label>
  <div class="row" style="margin-top:18px"><button class="pri" id="go">Ranger dans l'agenda</button><button type="button" data-act="close">Annuler</button></div></form>`);
}
async function createSubject(fd) {
  const s = {id: uid(), nom: fd.get('nom').trim(), objectif: fd.get('objectif').trim(), niveau: fd.get('niveau'), couleur: fd.get('couleur'),
    debut: fd.get('debut'), fin: fd.get('fin'), heure: fd.get('heure'), duree: +fd.get('duree'), revision: +fd.get('revision') || 0,
    jours: fd.getAll('j').map(Number), modules: [], liens: [], chat: [], cree: Date.now()};
  if (!s.jours.length) return toast('Choisis au moins un jour.');
  if (s.fin < s.debut) return toast('La date limite doit être après le début.');
  S.subjects.push(s); const ai = await buildPlan(s, fd.get('ai') === 'on');
  closeDlg(); location.hash = 'sujet-' + s.id; route(); toast(ai ? 'Programme créé par Gemini et placé dans ton calendrier.' : 'Planning créé.');
}

function sessDlg(id) {
  const x = S.sessions.find(y => y.id === id); if (!x) return; const s = subj(x.subjectId);
  const st = x.date.replace(/-/g, '') + 'T' + x.heure.replace(':', '') + '00', en = (() => { const d = parseD(x.date); d.setMinutes(toMin(x.heure) + x.duree); return ymd(d).replace(/-/g, '') + 'T' + pad(d.getHours()) + pad(d.getMinutes()) + '00'; })();
  const gcal = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(s.nom + ' — ' + x.titre)}&dates=${st}/${en}&details=${encodeURIComponent(x.contenu)}`;
  dlg(`<span class="dot" style="--c:${esc(s.couleur)}"></span><span class="tag">${esc(s.nom)}</span> ${x.type === 'revision' ? '<span class="tag rev">révision</span>' : ''}
  <h2 style="margin-top:6px">${esc(x.titre)}</h2><p>${esc(x.contenu)}</p>
  <form id="sessf" data-id="${esc(id)}"><div class="grid2"><div><label for="sd">Date</label><input id="sd" type="date" name="date" value="${esc(x.date)}"></div><div><label for="sh">Heure</label><input id="sh" type="time" name="heure" value="${esc(x.heure)}"></div></div>
  <label style="display:flex;gap:8px;font-weight:600;font-size:16px;margin-top:16px"><input type="checkbox" name="fait" ${x.fait ? 'checked' : ''} style="width:22px;height:22px"> Séance faite</label>
  <label for="na">Ce que j'ai appris</label><textarea id="na" name="appris">${esc(x.notes.appris)}</textarea>
  <label for="nc">Ce que j'ai compris</label><textarea id="nc" name="compris">${esc(x.notes.compris)}</textarea>
  <label for="nf">Ce qui reste flou</label><textarea id="nf" name="flou">${esc(x.notes.flou)}</textarea>
  <label>Liens de la séance</label><ul class="list">${x.liens.map(l => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.titre)}</a></li>`).join('') || '<li class="muted small">Aucun lien</li>'}</ul>
  <div class="row"><input name="lt" placeholder="Titre du lien" style="flex:1 1 140px"><input name="lu" type="url" placeholder="https://…" style="flex:2 1 200px"></div>
  <div class="row" style="margin-top:18px"><button class="pri">Enregistrer</button><a class="btn" href="${esc(gcal)}" target="_blank" rel="noopener">Ajouter à Google Agenda</a>
  <button type="button" data-act="explain" data-id="${esc(id)}">Demander à l'assistant</button><button type="button" data-act="close">Fermer</button></div></form>`);
}

/* ---------- actions ---------- */
async function ask(id, q) {
  const s = subj(id); if (!q.trim()) return; s.chat = s.chat || [];
  s.chat.push({role: 'user', text: q}); route(); const btn = $('#askf button'); if (btn) btn.disabled = true;
  const st = studyOf(id), notes = sessOf(id).filter(x => x.notes.appris || x.notes.compris || x.notes.flou).slice(-30)
    .map(x => `- ${x.date} « ${x.titre} » appris: ${x.notes.appris} | compris: ${x.notes.compris} | flou: ${x.notes.flou}`).join('\n');
  const system = `Tu es le tuteur de l'utilisateur pour « ${s.nom} » (objectif : ${s.objectif || '—'}, niveau ${s.niveau}). Réponds en français, clairement, avec des exemples.
Programme : ${st.map(x => (x.fait ? '[fait] ' : '') + x.titre).join(' ; ')}
Journal de l'utilisateur :\n${notes || '(vide)'}\nLiens enregistrés : ${(s.liens || []).map(l => l.titre + ' ' + l.url).join(' ; ') || 'aucun'}`;
  const contents = s.chat.slice(-20).map(m => ({role: m.role, parts: [{text: m.text}]}));
  try {
    if ($('#withFiles') && $('#withFiles').checked) {
      const fs = S.files.filter(f => f.subjectId === id && /^(application\/pdf|image\/|text\/)/.test(f.type)); let tot = 0;
      for (const f of fs) { if ((tot += f.taille) > 15e6) break; contents[contents.length - 1].parts.unshift({inline_data: {mime_type: f.type, data: await b64(f.blob)}}); }
    }
    s.chat.push({role: 'model', text: await gemini(contents, {system})});
  } catch (e) { s.chat.pop(); toast(e.message); }
  s.chat = s.chat.slice(-40); await put('subjects', s); route();
}

async function act(a, el) {
  const id = el.dataset.id;
  if (a === 'close') return closeDlg();
  if (a === 'new') return newForm();
  if (a === 'demo') return demo();
  if (a === 'wk') { S.weekOff = el.dataset.d === '0' ? 0 : S.weekOff + +el.dataset.d; return route(); }
  if (a === 'resched') { await schedule(subj(id), today()); route(); return toast('Les séances restantes repartent d\'aujourd\'hui.'); }
  if (a === 'regen') { el.disabled = true; el.textContent = 'Génération…'; const s = subj(id); s.debut = today() > s.debut ? today() : s.debut; await buildPlan(s, true); route(); return toast('Programme regénéré (les séances faites sont gardées).'); }
  if (a === 'delsubj') { const s = subj(id); dlg(`<h2 style="margin-top:0">Supprimer « ${esc(s.nom)} » ?</h2><p>Séances, journal et fichiers de ce sujet seront effacés.</p><div class="row"><button class="pri danger" data-act="delsubj2" data-id="${esc(id)}">Supprimer</button><button data-act="close">Annuler</button></div>`); return; }
  if (a === 'delsubj2') { await del('subjects', id); await delMany('sessions', sessOf(id).map(x => x.id)); await delMany('files', S.files.filter(f => f.subjectId === id).map(f => f.id));
    S.subjects = S.subjects.filter(x => x.id !== id); S.sessions = S.sessions.filter(x => x.subjectId !== id); S.files = S.files.filter(f => f.subjectId !== id); closeDlg(); location.hash = 'sujets'; return route(); }
  if (a === 'ask') return ask(id, el.dataset.q);
  if (a === 'explain') { const x = S.sessions.find(y => y.id === id); closeDlg(); location.hash = 'sujet-' + x.subjectId; route(); return ask(x.subjectId, `Explique-moi la séance « ${x.titre} » : ${x.contenu}` + (x.notes.flou ? ` Ce qui reste flou pour moi : ${x.notes.flou}` : '')); }
  if (a === 'dellink') { const s = subj(id); s.liens.splice(+el.dataset.i, 1); await put('subjects', s); return route(); }
  if (a === 'openfile') { const f = S.files.find(y => y.id === el.dataset.fid); window.open(URL.createObjectURL(f.blob), '_blank'); return; }
  if (a === 'delfile') { await del('files', el.dataset.fid); S.files = S.files.filter(f => f.id !== el.dataset.fid); return route(); }
  if (a === 'savekey' || a === 'testkey') { set.key = $('#key').value.trim(); set.model = $('#model').value; saveSet(); if (a === 'savekey') return toast('Réglages enregistrés.');
    el.disabled = true; try { await gemini([{role: 'user', parts: [{text: 'Réponds juste : OK'}]}]); toast('Gemini répond, la clé fonctionne.'); } catch (e) { toast(e.message); } el.disabled = false; return; }
  if (a === 'models') { set.key = $('#key').value.trim(); saveSet(); if (!set.key) return toast('Colle d\'abord ta clé.');
    try { const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {headers: {'x-goog-api-key': set.key}}); const j = await r.json(); if (!r.ok) throw new Error(j.error && j.error.message);
      const ms = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace('models/', ''));
      $('#model').innerHTML = ms.map(m => `<option ${m === set.model ? 'selected' : ''}>${esc(m)}</option>`).join(''); toast(ms.length + ' modèles trouvés. Choisis un « flash » pour le gratuit.'); } catch (e) { toast(e.message || 'Erreur'); } return; }
  if (a === 'notif') { if (!('Notification' in window)) return toast('Ce navigateur ne gère pas les notifications.');
    const p = await Notification.requestPermission(); set.notif = p === 'granted'; set.lead = +$('#lead').value || 0; saveSet(); route(); return toast(set.notif ? 'Notifications activées.' : 'Notifications refusées par le navigateur.'); }
  if (a === 'ics') { set.lead = +$('#lead').value || 0; saveSet(); return download('calendrie.ics', ics(), 'text/calendar'); }
  if (a === 'backup') { const files = await Promise.all(S.files.map(async f => ({...f, blob: await b64(f.blob)})));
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
  const se = e.target.closest('[data-sess]'); if (se) return sessDlg(se.dataset.sess);
  const sj = e.target.closest('[data-subj]'); if (sj) location.hash = 'sujet-' + sj.dataset.subj;
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, fd = new FormData(f);
  try {
    if (f.id === 'newf') { $('#go').disabled = true; $('#go').textContent = 'Gemini prépare le programme…'; await createSubject(fd); }
    if (f.id === 'askf') { const q = $('#q').value; await ask(f.dataset.id, q); }
    if (f.id === 'linkf') { const s = subj(f.dataset.id), u = safeUrl(fd.get('u')); if (!u) return toast('Le lien doit commencer par https://'); s.liens.push({titre: fd.get('t') || u, url: u}); await put('subjects', s); route(); }
    if (f.id === 'sessf') { const x = S.sessions.find(y => y.id === f.dataset.id);
      Object.assign(x, {date: fd.get('date') || x.date, heure: fd.get('heure') || x.heure, fait: fd.get('fait') === 'on', notes: {appris: fd.get('appris'), compris: fd.get('compris'), flou: fd.get('flou')}});
      const u = safeUrl(fd.get('lu')); if (u) x.liens.push({titre: fd.get('lt') || u, url: u});
      await put('sessions', x); closeDlg(); route(); toast('Séance enregistrée.'); }
  } catch (err) { toast(err.message); const g = $('#go'); if (g) { g.disabled = false; g.textContent = 'Ranger dans l\'agenda'; } }
});
document.addEventListener('change', async e => {
  const up = e.target.dataset && e.target.dataset.upload;
  if (up) { for (const file of e.target.files) { const f = {id: uid(), subjectId: up, nom: file.name, type: file.type || 'application/octet-stream', taille: file.size, blob: file}; await put('files', f); S.files.push(f); } route(); toast('Fichier ajouté.'); }
  if (e.target.id === 'restore' && e.target.files[0]) {
    try { const j = JSON.parse(await e.target.files[0].text());
      const files = await Promise.all((j.files || []).map(async f => ({...f, blob: await (await fetch(`data:${f.type};base64,${f.blob}`)).blob()})));
      for (const s of ['subjects', 'sessions', 'files']) await req(s, 'readwrite', st => st.clear());
      await putMany('subjects', j.subjects || []); await putMany('sessions', j.sessions || []); await putMany('files', files);
      Object.assign(S, {subjects: j.subjects || [], sessions: j.sessions || [], files}); location.hash = 'aujourdhui'; route(); toast('Sauvegarde importée.');
    } catch (err) { toast('Fichier de sauvegarde invalide.'); }
  }
  if (e.target.id === 'lead') { set.lead = +e.target.value || 0; saveSet(); }
});
window.addEventListener('hashchange', route);

(async () => {
  try { DB = await openDB(); [S.subjects, S.sessions, S.files] = await Promise.all([all('subjects'), all('sessions'), all('files')]); }
  catch (e) { $('#view').innerHTML = '<p>Stockage indisponible dans ce navigateur (mode privé ?).</p>'; return; }
  route(); checkReminders(); setInterval(checkReminders, 30000);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
