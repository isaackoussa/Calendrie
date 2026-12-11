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
