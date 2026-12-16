# Calendrie : planning d'étude avec assistant IA

Une application web installable (PWA), **100 % gratuite** : aucun serveur, aucune base de données payante.

## Ce qu'elle fait
- **Nouveau sujet** (cours, module, compétence) : tu indiques ton objectif, ton niveau, ta date limite, tes jours et ton heure d'étude. **Gemini** découpe le sujet en modules et en séances, puis les place dans le calendrier.
- **Une révision chaque jour d'étude**, juste avant la séance. Elle reprend la séance de la veille, plus une notion plus ancienne en rotation.
- **Docs** : une bibliothèque de cours (PDF, images, texte) où tu peux aussi écrire tes propres docs. Coche un ou plusieurs docs, puis « Faire mon planning d'étude » : Gemini les lit et chaque séance indique quel doc lire et quelle partie (chapitre, pages). Sans clé Gemini, les docs sont découpés en parties égales.
- **Journal de séance** : ce que j'ai appris, ce que j'ai compris, ce qui reste flou, des liens.
- **Liens et fichiers** (PDF, images, notes) par sujet.
- **Assistant** par sujet : il connaît ton programme, ton journal et, si tu le demandes, tes fichiers. Boutons Quiz, Bilan et Prochaine séance.
- **Chrono de séance** : un minuteur à la durée de la séance. « J'ai fini » valide la séance et ouvre le journal.
- **Ta progression en piste d'athlétisme** : chaque séance est un tour, le compte à rebours (J-xx) montre les jours avant l'objectif.
- **Réorganiser la suite** : en cas de retard, les séances restantes repartent d'aujourd'hui.
- **Rappels** :
  - notifications sur l'appareil où l'application est ouverte ou installée ;
  - export `.ics` vers Google Agenda (avec alerte) pour recevoir les rappels **sur le téléphone et sur l'ordinateur** ;
  - bouton « Ajouter à Google Agenda » sur chaque séance.
- **Sauvegarde** : export et import JSON, pour passer d'un appareil à un autre.

## Démarrer
1. Ouvre `index.html` via un serveur local (`python3 -m http.server`) ou héberge le dossier gratuitement (Netlify, Cloudflare Pages…).
2. Dans **Réglages**, colle une clé Gemini gratuite créée sur https://aistudio.google.com/apikey. La clé reste dans ton navigateur.
3. Tu peux cliquer sur « Charger un exemple » pour voir un sujet déjà rempli.

## Limites de cet échantillon
- Les données sont stockées **dans le navigateur** (IndexedDB). Il n'y a pas de synchronisation automatique entre appareils pour l'instant : utilise la sauvegarde.
- Les notifications ne partent que si l'application est ouverte ou installée. Pour des rappels fiables partout, utilise l'export Google Agenda.
- Sur iPhone, les notifications demandent d'ajouter l'application à l'écran d'accueil (iOS 16.4 ou plus récent).

## Lecture des docs (reprise de Lumen)

- **Extraction dans le navigateur** : PDF via pdf.js (lignes recollées en paragraphes), Word (.docx) via mammoth, texte/Markdown/HTML directement, photos et PDF scannés transcrits par Gemini (formules en LaTeX, notation actuarielle conservée). Le texte est gardé avec le doc.
- **Lecteur** (`#lire-<id>`) : chaque phrase est cliquable, la phrase lue est surlignée et suivie à l'écran, barre de progression, reprise là où on s'était arrêté, formules affichées avec KaTeX.
- **Voix** : Piper (voix naturelles gratuites calculées sur l'appareil, téléchargées une fois) ou voix du navigateur ; vitesse, choix de la voix, touches Espace / ← / →.
- Le planning et l'assistant travaillent sur le texte extrait.
- **Planning automatique** : chaque doc ajouté devient un sujet avec son planning (≈ 1 séance pour 6 000 caractères, 3 à 40 séances, lundi→vendredi, révision chaque jour). Désactivable dans Réglages.
- **Liens Claude** : dans chaque séance (« Expliquer cette partie avec Claude »), à côté de chaque titre de partie dans le lecteur, et le bouton « Expliquer avec Claude » du lecteur (passage sélectionné ou passage en cours). Ils ouvrent claude.ai avec la demande et l’extrait déjà écrits.
- **Modifier le planning** (dans chaque sujet) : nom, objectif, niveau, couleur, date de reprise, date limite, heure, durée, révision, jours, docs liés ; les séances restantes sont replacées, ou le programme est refait pour tenir jusqu’à la date limite. Les liens Claude et « Lire le doc » apparaissent aussi dans Aujourd’hui, les 7 prochains jours, le calendrier et le programme.
- **Projet Claude par sujet** : on crée un projet sur claude.ai, on y met les docs (bouton de téléchargement) et les instructions (bouton copier), puis on colle son lien dans le sujet. Les liens « Expliquer » s’ouvrent alors dans ce projet ; la demande est aussi copiée dans le presse-papiers.
- **Projet Claude par défaut** : variable Netlify `CLAUDE_PROJECT_URL` (ou Réglages). Les liens de projet Claude Code (`claude.ai/code/project/…`) sont acceptés.

## Comptes et synchronisation

- **Réglages → Compte** : créer un compte (e-mail + mot de passe) ou se connecter. Sujets, séances, journal, progression, docs (texte lu et fichier d'origine) et positions de lecture sont sauvegardés en ligne et suivent sur chaque appareil connecté.
- Les données restent aussi sur l'appareil (marche hors ligne). La synchro part quelques secondes après chaque modification, au retour sur l'app et toutes les 5 minutes.
- Fusion : pour chaque élément, la modification la plus récente gagne ; une suppression gagne sur une modification plus ancienne. À la première connexion, les données de l'appareil sont ajoutées à celles du compte.
- Fonction Netlify `netlify/functions/compte.mjs` (`/api/compte/…`), stockage Netlify Blobs (store `calendrie-comptes`), rien à configurer. Mots de passe hachés avec scrypt, blocage 15 min après 8 essais ratés.
- Non synchronisés : clés Gemini, réglages de l'appareil, voix. Pas de récupération de mot de passe par e-mail pour l'instant. Fichiers de plus de 100 Mo : gardés seulement sur l'appareil.

## Sonnerie de fin de chrono

Quand le chrono arrive à zéro, l'app joue un son au choix (Réglages : sifflet d'arbitre, bips de montre, cloche du dernier tour ou aucun son), une deuxième fois 4 secondes plus tard si la séance n'est pas validée, avec une vibration sur Android. Un curseur règle le volume (100 % = le plus fort possible sans grésiller, grâce à un compresseur et un écrêtage doux). Les sons sont fabriqués par le navigateur (Web Audio), sans fichier. Sur iPhone, le son est débloqué au toucher de « Lancer le chrono » et ne joue pas en mode silencieux.

## Décor

Une grande piste d'athlétisme vue du ciel est dessinée en fond de toute l'app, avec un coureur qui en fait le tour (`bg.js`). Elle se couche sur ordinateur et se met debout sur téléphone. Le coureur s'arrête si l'appareil demande moins d'animations.

## La partie exacte à apprendre

Chaque doc est découpé sur ses vrais titres (Chapitre, Partie, 1.2…) au plus près d'une taille égale par séance. Chaque séance indique donc où commencer et où s'arrêter, par exemple « Du début jusqu'à « Chapitre 2 » (non inclus) · p. 1–2 ».

- « Lire cette partie » ouvre le doc sur ce passage : le reste est grisé.
- « Écouter cette partie » lit à voix haute ce passage seulement.
- Les anciens plannings « partie 1/11 » sont convertis automatiquement au chargement.

## Clés Gemini (bascule automatique)

- Edge Function Netlify `netlify/edge-functions/gemini.js` (`/api/gemini`, réponse en continu, donc pas de coupure à 10 s sur les gros cours) : lit `GEMINI_API_KEYS` (plusieurs clés séparées par des virgules), passe à la clé suivante sur 429/403/5xx, met de côté une clé épuisée (1 min, ou 1 h si limite du jour), puis essaie un modèle plus léger si toutes le sont.
- Les clés perso dans Réglages (une par ligne) passent en premier, avec la même bascule.
- Le quota gratuit est par projet Google : des clés du même projet partagent la même limite.

Build : `npm install && npm run build` prépare `vendor/` (pdf.js, mammoth, KaTeX, Piper + onnxruntime).
