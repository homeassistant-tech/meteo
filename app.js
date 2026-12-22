import './meteo.js';

// Le lieu vit dans l'adresse (#lieu=…&lat=…&lon=…). L'icône de l'écran d'accueil garde cette adresse,
// donc le lieu aussi, sans compte et sans rien enregistrer sur un serveur.
const $ = (id) => document.getElementById(id);
const sombre = matchMedia('(prefers-color-scheme: dark)');
let carte = null;
let hass = null;

function lire() {
  const q = new URLSearchParams(location.hash.slice(1));
  const lat = parseFloat(q.get('lat'));
  const lon = parseFloat(q.get('lon'));
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return { nom: (q.get('lieu') || 'Ma position').slice(0, 60), lat, lon, tz: fuseau(q.get('tz')) };
}

function fuseau(tz) {
  try { new Intl.DateTimeFormat('fr', { timeZone: tz }); if (tz) return tz; } catch { /* fuseau inconnu */ }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris';
}

function aller({ nom, lat, lon, tz }) {
  const q = new URLSearchParams({ lieu: nom, lat: Number(lat).toFixed(2), lon: Number(lon).toFixed(2), tz: tz || '' });
  const avant = location.hash;
  location.hash = q;
  if (location.hash === avant) afficher();
}

function afficher() {
  const lieu = lire();
  $('choix').hidden = !!lieu;
  $('tete').hidden = !lieu;
  carte?.remove();
  carte = null;
  if (!lieu) return;
  $('lieu').textContent = lieu.nom;
  hass = {
    states: {}, entities: {}, devices: {}, areas: {}, themes: { darkMode: sombre.matches },
    config: { latitude: lieu.lat, longitude: lieu.lon, time_zone: lieu.tz, country: 'FR', unit_system: { temperature: '°C' } },
  };
  carte = document.createElement('meteo-domicile');
  carte.setConfig({ standalone: true, model: 'arome' });
  carte.hass = hass;
  $('meteo').append(carte);
}

async function chercher(e) {
  e.preventDefault();
  const nom = $('ville').value.trim();
  if (!nom) return;
  $('liste').replaceChildren();
  $('etat').textContent = 'Recherche…';
  try {
    const q = new URLSearchParams({ name: nom, count: 8, language: 'fr', format: 'json' });
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${q}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { results = [] } = await r.json();
    $('etat').textContent = results.length ? '' : 'Aucune commune trouvée. Vérifie l’orthographe.';
    $('liste').append(...results.map((v) => {
      const b = document.createElement('button');
      const ou = document.createElement('small');
      ou.textContent = [v.admin2, v.admin1, v.country].filter(Boolean).join(', ');
      b.type = 'button';
      b.append(v.name, ou);
      b.onclick = () => aller({ nom: v.name, lat: v.latitude, lon: v.longitude, tz: v.timezone });
      return b;
    }));
  } catch (err) {
    console.warn('recherche', err);
    $('etat').textContent = 'La recherche ne répond pas. Réessaie dans un instant.';
  }
}

function position() {
  if (!navigator.geolocation) { $('etat').textContent = 'La position n’est pas disponible. Cherche ta commune.'; return; }
  $('etat').textContent = 'Recherche de ta position…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => aller({ nom: 'Ma position', lat: coords.latitude, lon: coords.longitude }),
    () => { $('etat').textContent = 'Position refusée ou introuvable. Cherche ta commune.'; },
    { timeout: 15000, maximumAge: 600000 },
  );
}

$('recherche').addEventListener('submit', chercher);
$('ici').addEventListener('click', position);
$('changer').addEventListener('click', () => {
  const ouvert = $('choix').hidden;
  $('choix').hidden = !ouvert;
  $('meteo').hidden = ouvert;
  $('changer').textContent = ouvert ? 'Fermer' : 'Changer';
  if (ouvert) $('ville').focus();
});
addEventListener('hashchange', () => {
  $('meteo').hidden = false;
  $('changer').textContent = 'Changer';
  $('etat').textContent = '';
  $('liste').replaceChildren();
  afficher();
  scrollTo(0, 0);
});
sombre.addEventListener('change', () => { if (carte) carte.hass = { ...hass, themes: { darkMode: sombre.matches } }; });
afficher();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('hors ligne indisponible', e));
