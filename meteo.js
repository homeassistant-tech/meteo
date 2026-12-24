/**
 * Météo domicile : carte Home Assistant (custom:meteo-domicile)
 *
 * - Mesures de la maison : capteurs déjà présents dans Home Assistant.
 * - Carte animée : Windy (embed.windy.com).
 * - Comparaison chiffrée des modèles : Open-Meteo, qui diffuse les mêmes modèles.
 * - Si la température extérieure est une entité météo (Météo-France par exemple), sa prévision passe en premier.
 *
 * La position envoyée à Windy et à Open-Meteo est arrondie à 0,01° (environ 1 km).
 */
const VERSION = '2.4.1';
const REFRESH_MS = 30 * 60 * 1000;

// Prévision officielle, lue dans l'entité météo de Home Assistant et non chez Open-Meteo.
const OFFICIAL = { id: 'mf', label: 'Météo-France', windy: 'arome', note: 'Prévision officielle de Météo-France, reçue par Home Assistant. Le vent, et la pluie par heure au-delà de 2 jours, viennent d’AROME puis d’ECMWF.' };
const MODELS = [
  { id: 'arome', label: 'AROME', api: 'meteofrance_seamless', windy: 'arome', note: 'Météo-France : AROME sur 2 jours, puis ARPEGE jusqu’à 4 jours environ' },
  { id: 'ecmwf', label: 'ECMWF', api: 'ecmwf_ifs025', windy: 'ecmwf', note: 'Centre européen, modèle IFS mondial' },
  { id: 'icon', label: 'ICON', api: 'icon_seamless', windy: 'iconEu', note: 'Service météo allemand (DWD)' },
  { id: 'gfs', label: 'GFS', api: 'gfs_seamless', windy: 'gfs', note: 'Service météo américain (NOAA)' },
];

// Code maison, à côté des codes WMO : seulement des nuages très hauts, le soleil passe à travers.
const VEIL = 2.5;
// Conditions de Home Assistant vers codes WMO (68 : pluie et neige mêlées).
const CONDITIONS = { sunny: 0, 'clear-night': 0, partlycloudy: 2, cloudy: 3, fog: 45, rainy: 61, pouring: 65, 'snowy-rainy': 68, snowy: 73, lightning: 95, 'lightning-rainy': 95, hail: 95 };

// Open-Meteo est parfois indisponible quelques secondes : on réessaie seul, de moins en moins souvent.
const RETRY_S = [5, 15, 45, 120];

const POLLENS = {
  // Seuils faible / moyen / élevé en grains/m³, échelle du National Allergy Bureau.
  alder_pollen: ['aulne', 15, 90], birch_pollen: ['bouleau', 15, 90], olive_pollen: ['olivier', 15, 90],
  grass_pollen: ['graminées', 5, 20], mugwort_pollen: ['armoise', 10, 50], ragweed_pollen: ['ambroisie', 10, 50],
};
const AIR = `european_aqi,uv_index,${Object.keys(POLLENS).join()}`;

const LAYERS = [
  { id: 'radar', label: 'Radar' },
  { id: 'rain', label: 'Pluie' },
  { id: 'wind', label: 'Vent' },
  { id: 'gust', label: 'Rafales' },
  { id: 'temp', label: 'Température' },
  { id: 'clouds', label: 'Nuages' },
  { id: 'satellite', label: 'Satellite' },
];

const LAYERS_OF_CLOUD = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'];
const HOURLY = `${LAYERS_OF_CLOUD.join()},temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,is_day,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl`;
const DAILY = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max,sunrise,sunset';

/* ---------- Choix automatique des capteurs ---------- */

const words = (s) => new Set(String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const hasAny = (set, list) => list.some((w) => set.has(w));

const OUTDOOR_WORDS = ['exterieur', 'exterieure', 'ext', 'outdoor', 'outside', 'dehors', 'jardin', 'terrasse', 'balcon', 'garden'];
// Températures qui ne sont pas celles d'une pièce : appareils, eau, consignes, prévisions.
const NOT_ROOM_WORDS = ['cpu', 'processor', 'processeur', 'chip', 'soc', 'gpu', 'disk', 'disque', 'ssd', 'nvme', 'hdd', 'battery', 'batterie', 'frigo', 'refrigerateur', 'fridge', 'freezer', 'congelateur', 'four', 'oven', 'eau', 'water', 'ballon', 'chaudiere', 'boiler', 'target', 'consigne', 'piscine', 'pool', 'forecast', 'prevision', 'dew', 'rosee', 'ressenti', 'ressentie', 'apparent', 'feels', 'windchill', 'imprimante', 'printer', 'nozzle', 'bed', 'onduleur', 'inverter'];
const NOT_ROOM_PLATFORMS = ['meteo_france', 'openweathermap', 'met', 'accuweather', 'open_meteo', 'systemmonitor', 'synology_dsm', 'proxmoxve', 'glances', 'hassio', 'smart_meter_texas', 'octoprint', 'bambu_lab'];

const number = (st) => {
  if (!st || st.state === '' || st.state === null) return null;
  const n = Number(st.state);
  return Number.isFinite(n) ? n : null;
};
const toC = (v, unit) => (v === null ? null : unit === '°F' ? ((v - 32) * 5) / 9 : v);

function placeOf(hass, id) {
  const e = hass.entities?.[id];
  const d = e?.device_id ? hass.devices?.[e.device_id] : undefined;
  const areaId = e?.area_id || d?.area_id || null;
  return { e, device: e?.device_id || null, area: areaId ? hass.areas?.[areaId]?.name || null : null };
}

function friendly(st) {
  return st?.attributes?.friendly_name || st?.entity_id || '';
}

function isOutdoor(hass, id) {
  const { area, device } = placeOf(hass, id);
  const text = [id, friendly(hass.states[id]), area, device ? hass.devices[device]?.name_by_user || hass.devices[device]?.name : ''].join(' ');
  return hasAny(words(text), OUTDOOR_WORDS);
}

function companion(hass, id, deviceClass) {
  const { device, area } = placeOf(hass, id);
  const all = Object.keys(hass.states).filter((k) => k.startsWith('sensor.') && hass.states[k].attributes.device_class === deviceClass);
  const usable = all.filter((k) => !hass.entities?.[k]?.hidden);
  return (device && usable.find((k) => placeOf(hass, k).device === device)) || (area && usable.find((k) => placeOf(hass, k).area === area)) || null;
}

export function findSensors(hass, config = {}) {
  const exclude = new Set(config.exclude || []);
  const temps = Object.keys(hass.states).filter((id) => {
    const st = hass.states[id];
    if (!id.startsWith('sensor.') || st.attributes.device_class !== 'temperature' || exclude.has(id)) return false;
    const e = hass.entities?.[id];
    if (e?.hidden || e?.entity_category) return false;
    if (e?.platform && NOT_ROOM_PLATFORMS.includes(e.platform)) return false;
    return !hasAny(words(`${id} ${friendly(st)}`), NOT_ROOM_WORDS);
  });

  let outdoor = config.outdoor_temperature || null;
  if (!outdoor) {
    const candidates = temps.filter((id) => isOutdoor(hass, id));
    outdoor = candidates.find((id) => number(hass.states[id]) !== null) || candidates[0] || null;
  }

  let ids;
  // Une pièce choisie s'écrit « sensor.x » ou { entity: sensor.x, name: Salon }.
  const chosen = (config.rooms || []).map((r) => (typeof r === 'string' ? { entity: r } : r)).filter((r) => r?.entity);
  const names = Object.fromEntries(chosen.map((r) => [r.entity, r.name]));
  if (chosen.length) {
    ids = chosen.map((r) => r.entity).filter((id) => id !== outdoor);
  } else {
    ids = temps.filter((id) => id !== outdoor);
    // Un thermostat ne sert que si sa pièce n'a pas de capteur dédié.
    const covered = new Set(ids.map((id) => placeOf(hass, id).area).filter(Boolean));
    for (const id of Object.keys(hass.states)) {
      if (!id.startsWith('climate.') || exclude.has(id) || hass.entities?.[id]?.hidden) continue;
      if (typeof hass.states[id].attributes.current_temperature !== 'number') continue;
      const { area } = placeOf(hass, id);
      if (area && covered.has(area)) continue;
      ids.push(id);
    }
  }

  const perArea = {};
  ids.forEach((id) => { const a = placeOf(hass, id).area; if (a) perArea[a] = (perArea[a] || 0) + 1; });
  const rooms = ids.map((id) => {
    const { area } = placeOf(hass, id);
    const own = friendly(hass.states[id]).replace(/\s*(temp[ée]rature|temperature)\s*/gi, ' ').trim() || id;
    return {
      id,
      name: names[id] || (area && perArea[area] === 1 ? area : own),
      humidity: companion(hass, id, 'humidity'),
      co2: companion(hass, id, 'carbon_dioxide'),
    };
  });
  // L'ordre choisi dans les réglages est respecté ; sinon, ordre alphabétique.
  if (!chosen.length) rooms.sort((a, b) => a.name.localeCompare(b.name, 'fr'));

  const outdoorSensor = (cls) => Object.keys(hass.states).find((id) => id.startsWith('sensor.')
    && hass.states[id].attributes.device_class === cls && !hass.entities?.[id]?.hidden && !exclude.has(id)
    && number(hass.states[id]) !== null
    && ((outdoor && placeOf(hass, outdoor).device && placeOf(hass, id).device === placeOf(hass, outdoor).device) || isOutdoor(hass, id))) || null;

  if (outdoor?.startsWith('weather.')) {
    // Entité météo (Météo-France par exemple) : les mesures sont ses attributs.
    return {
      outdoor, outdoorHumidity: config.outdoor_humidity || `${outdoor}|humidity`, wind: config.outdoor_wind || `${outdoor}|wind_speed`,
      pressure: config.outdoor_pressure || `${outdoor}|pressure`, rain: config.outdoor_rain || null, rooms,
    };
  }
  return {
    outdoor,
    outdoorHumidity: config.outdoor_humidity || outdoorSensor('humidity'),
    wind: config.outdoor_wind || outdoorSensor('wind_speed'),
    pressure: config.outdoor_pressure || outdoorSensor('atmospheric_pressure') || outdoorSensor('pressure'),
    rain: config.outdoor_rain || outdoorSensor('precipitation') || outdoorSensor('precipitation_intensity'),
    rooms,
  };
}

/* ---------- Outils d'affichage ---------- */

const nf = (v, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const deg = (v, d = 0) => (Number.isFinite(v) ? `${nf(v, d)}°` : '–');
const hourLabel = (t) => `${Number(t.slice(11, 13))}\u00a0h`;
const dayDate = (t) => new Date(`${t.slice(0, 10)}T12:00:00Z`);
const dayName = (t, style = 'long') => dayDate(t).toLocaleDateString('fr-FR', { weekday: style, timeZone: 'UTC' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const compass = (d) => (Number.isFinite(d) ? ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest'][Math.round(d / 45) % 8] : '');

export function localHour(tz, date = new Date()) {
  return `${date.toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T').slice(0, 13)}:00`;
}

function sky(code, day = true) {
  if (!Number.isFinite(code)) return { kind: 'cloud', text: 'Temps indisponible' };
  if (code === 0) return { kind: 'clear', text: day ? 'Ensoleillé' : 'Ciel dégagé' };
  if (code === VEIL) return { kind: 'veil', text: 'Ciel voilé' };
  if (code <= 2) return { kind: 'partly', text: code === 1 ? 'Peu nuageux' : 'Partiellement nuageux' };
  if (code === 3) return { kind: 'cloud', text: 'Couvert' };
  if (code <= 48) return { kind: 'fog', text: 'Brouillard' };
  if (code <= 57) return { kind: 'drizzle', text: 'Bruine' };
  if (code === 66 || code === 67) return { kind: 'sleet', text: 'Pluie verglaçante' };
  if (code <= 65) return { kind: ['drizzle', 'rain', 'heavy'][(code - 61) >> 1] || 'rain', text: ['Pluie faible', 'Pluie', 'Forte pluie'][(code - 61) >> 1] || 'Pluie' };
  if (code === 68) return { kind: 'sleet', text: 'Pluie et neige' };
  if (code <= 77) return { kind: 'snow', text: 'Neige' };
  if (code <= 82) return { kind: 'heavy', text: 'Averses' };
  if (code <= 86) return { kind: 'snow', text: 'Averses de neige' };
  return { kind: 'storm', text: 'Orage' };
}

// Un ciel « couvert » par les seuls nuages hauts est un ciel voilé. Corrige les codes reçus, sur place.
function unveil(hourly, daily) {
  const [low, mid, high] = LAYERS_OF_CLOUD.map((k) => hourly[k] || []);
  hourly.weather_code = hourly.weather_code.map((c, i) => ((c === 2 || c === 3) && [low[i], mid[i], high[i]].every(Number.isFinite) && low[i] + mid[i] < 25 && high[i] >= 50 ? VEIL : c));
  // Le code du jour est le pire de ses 24 heures : une heure couverte la nuit suffirait à griser la journée.
  daily.weather_code = daily.weather_code?.map((c, d) => {
    if (!Number.isFinite(c) || c > 3) return c;
    // On retient donc le ciel médian des heures de jour.
    const codes = hourly.weather_code.filter((k, i) => hourly.time[i].startsWith(daily.time[d]) && hourly.is_day?.[i] && Number.isFinite(k)).sort((a, b) => a - b);
    return codes.length ? codes[codes.length >> 1] : c;
  });
}

function fill(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const h = (tag, attrs, ...kids) => fill(document.createElement(tag), attrs, kids);
const s = (tag, attrs, ...kids) => fill(document.createElementNS('http://www.w3.org/2000/svg', tag), attrs, kids);
const icon = (name, cls) => h('ha-icon', { icon: name, class: cls, 'aria-hidden': 'true' });

/* ---------- Symboles animés ---------- */

const CLOUD = 'M20 46a10 10 0 0 1-1-19.9A14 14 0 0 1 46 24a11 11 0 0 1 0 22z';

function symbol(kind, day, label) {
  const sun = (cx, cy, r) => s('g', { transform: `translate(${cx} ${cy})` },
    s('g', { class: 'a-spin' }, [0, 45, 90, 135, 180, 225, 270, 315].map((a) => s('line', { x1: 0, x2: 0, y1: -(r + 4), y2: -(r + 9), transform: `rotate(${a})`, class: 'c-sun-l' }))),
    s('circle', { r, class: 'c-sun' }));
  const moon = (cx, cy, k) => s('g', { transform: `translate(${cx} ${cy}) scale(${k})` }, s('g', { class: 'a-sway' }, s('path', { d: 'M5-15A16 16 0 1 0 15 7 13 13 0 0 1 5-15z', class: 'c-moon' })));
  const cloud = (dy = 0, cls = 'c-cloud', dx = 0, k = 1) => s('g', { transform: `translate(${dx} ${dy}) scale(${k})` }, s('g', { class: 'a-drift' }, s('path', { d: CLOUD, class: cls })));
  const drops = (n, cls = 'c-rain') => Array.from({ length: n }, (_, i) => {
    const x = 32 + (i - (n - 1) / 2) * (n > 3 ? 8 : 11);
    return s('line', { x1: x + 1.5, x2: x - 1.5, y1: 43, y2: 50, class: `${cls} a-fall`, style: `animation-delay:${-(i * 0.37) % 1.1}s` });
  });
  const flakes = (xs) => xs.map((x, i) => s('circle', { cx: x, cy: 45, r: 2.6, class: 'c-snow a-snow', style: `animation-delay:${-i * 0.7}s` }));
  const star = day ? (...a) => sun(...a) : (cx, cy, r) => moon(cx, cy, r / 13);
  const parts = {
    clear: () => (day ? sun(32, 32, 13) : moon(32, 32, 1.25)),
    partly: () => [star(41, 22, 10), cloud(6, 'c-cloud', -1, 0.95)],
    veil: () => [star(32, 28, 11), [35, 44, 53].map((y, i) => s('line', { x1: 10 + i * 5, x2: 54 - i * 4, y1: y, y2: y, class: 'c-veil a-drift', style: `animation-delay:${-i * 1.8}s` }))],
    cloud: () => [cloud(-3, 'c-cloud2', 14, 0.75), cloud(5)],
    fog: () => [cloud(-7), [47, 54].map((y, i) => s('line', { x1: 14 + i * 5, x2: 50 - i * 3, y1: y, y2: y, class: 'c-fog a-drift', style: `animation-delay:${-i * 1.8}s` }))],
    drizzle: () => [star(43, 17, 8), cloud(-6), drops(2)],
    rain: () => [cloud(-7), drops(3)],
    heavy: () => [cloud(-7, 'c-cloud2'), drops(5)],
    sleet: () => [cloud(-7), drops(2), flakes([32])],
    snow: () => [cloud(-7), flakes([21, 32, 43])],
    storm: () => [cloud(-7, 'c-cloud2'), drops(2), s('path', { d: 'M34 36l-8 12h6l-3 11 11-15h-7l4-8z', class: 'c-bolt a-bolt' })],
  }[kind];
  return s('svg', { viewBox: '0 0 64 64', class: 'sym', role: 'img', 'aria-label': label }, parts ? parts() : cloud(2, 'c-cloud2'));
}

/* ---------- Ciel animé ---------- */

const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const rgb = (c, a = 1) => `rgba(${c.map((v) => Math.round(v)).join(',')},${a})`;
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (v) => { const k = clamp(v); return k * k * (3 - 2 * k); };

const SKY = {
  day: [[36, 104, 176], [111, 171, 219]], dusk: [[52, 62, 118], [226, 132, 92]], night: [[9, 16, 38], [34, 50, 88]],
  greyDay: [[78, 96, 116], [136, 152, 168]], greyNight: [[18, 24, 36], [42, 52, 68]],
};
const WET = ['drizzle', 'rain', 'heavy', 'sleet', 'snow', 'storm'];
const COVER = { clear: 0.04, veil: 0.24, partly: 0.42, cloud: 0.9, fog: 0.8, drizzle: 0.8, rain: 0.95, heavy: 1, sleet: 0.95, snow: 0.9, storm: 1 };
const still = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ---------- Décor : Venelles ---------- */

// Dessin original, d'après la silhouette de Venelles-le-Haut : l'ancien clocher carré, le château d'eau
// rond collé à sa droite, les toits de tuiles, les pins, et la Sainte-Victoire à gauche.
// Maisons : [x, bas, largeur, hauteur, mur, toit pignon]. Origine au pied du clocher, y vers le haut.
const HOUSES = [
  [-58, 8, 25, 21, 0, 0], [-36, 11, 21, 25, 2, 1], [44, 8, 22, 23, 1, 0], [64, 3, 26, 21, 3, 1],
  [-76, -5, 26, 21, 3, 1], [-52, -6, 24, 24, 1, 0], [-30, -4, 28, 23, 4, 0], [-3, -5, 24, 24, 0, 1], [20, -6, 27, 21, 2, 0], [46, -8, 24, 23, 4, 1], [69, -12, 27, 21, 0, 0], [92, -10, 22, 19, 1, 1],
  [-90, -21, 27, 21, 0, 0], [-64, -22, 25, 23, 2, 1], [-40, -21, 27, 21, 3, 0], [-14, -23, 25, 24, 1, 1], [11, -22, 29, 21, 4, 0], [39, -24, 25, 23, 0, 1], [63, -26, 28, 21, 3, 0], [90, -26, 24, 21, 2, 0],
];
const WALLS = [[238, 212, 170], [226, 178, 134], [244, 226, 198], [217, 160, 118], [234, 199, 150]];
const ROOFS = [[190, 104, 70], [176, 92, 62], [203, 122, 84]];

function paintVillage(g, w, h, { light, grey, snow, warm, haze }) {
  const night = [20, 27, 46];
  const lit = (c) => mix(mix(mix(c, [150, 156, 166], grey * 0.34), [240, 150, 96], warm * 0.2), night, (1 - light) * 0.8);
  const shade = (c) => lit(c.map((v) => v * 0.72));
  const tile = (c) => lit(mix(c, [238, 243, 250], snow * 0.85));
  const poly = (c, ...p) => { g.fillStyle = rgb(c); g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); };
  const lamp = (a) => `rgba(255,206,116,${a * smooth((0.75 - light) * 2)})`;

  // La Sainte-Victoire : longue crête bleutée, puis falaise claire qui tombe vers la droite.
  const m = Math.min(w, 760) * 0.62; const my = h * 0.76; const mh = h * 0.2;
  const M = (x, y) => [x * m, my - y * mh];
  const back = (c) => mix(lit(c), haze, 0.34);
  poly(back([150, 168, 186]), [0, h], M(0, 0.42), M(0.14, 0.52), M(0.28, 0.62), M(0.42, 0.78), M(0.52, 0.86), M(0.6, 1), M(0.66, 0.95), M(0.74, 0.84), M(0.82, 0.55), M(0.92, 0.32), M(1.1, 0.2), M(1.4, 0.1), [w, my - mh * 0.14], [w, h]);
  poly(back([238, 224, 212]), M(0.6, 1), M(0.66, 0.95), M(0.74, 0.84), M(0.82, 0.55), M(0.92, 0.32), M(0.8, 0.36), M(0.72, 0.5), M(0.66, 0.6), M(0.6, 0.72), M(0.56, 0.82));
  poly(back([128, 148, 160]), [0, h], [0, my - mh * 0.16], [w * 0.2, my - mh * 0.24], [w * 0.42, my - mh * 0.12], [w * 0.7, my - mh * 0.2], [w, my - mh * 0.08], [w, h]);

  const k = Math.min(h / 350, 1.15) * Math.min(1, w / 340);
  const ox = w > 700 ? w * 0.72 : w - 128 * k; const oy = h * 0.655;
  g.save(); g.translate(ox, oy); g.scale(k, -k); // y vers le haut, comme les coordonnées des maisons

  const pine = (x, y, r, c = [58, 88, 62]) => {
    g.fillStyle = rgb(lit([96, 72, 54])); g.fillRect(x - 1, y, 2, r * 1.1);
    g.fillStyle = rgb(lit(c.map((v) => v * 0.8))); g.beginPath(); g.ellipse(x, y + r * 1.25, r * 1.1, r * 0.66, 0, 0, 7); g.fill();
    g.fillStyle = rgb(lit(mix(c, [238, 243, 250], snow * 0.5))); g.beginPath(); g.ellipse(x + r * 0.12, y + r * 1.42, r * 0.9, r * 0.46, 0, 0, 7); g.fill();
  };
  const cypress = (x, y, t) => { g.fillStyle = rgb(lit([44, 72, 54])); g.beginPath(); g.moveTo(x, y + t); g.quadraticCurveTo(x + t * 0.17, y + t * 0.4, x + t * 0.08, y); g.lineTo(x - t * 0.08, y); g.quadraticCurveTo(x - t * 0.17, y + t * 0.4, x, y + t); g.fill(); };

  // Butte boisée.
  g.fillStyle = rgb(lit([92, 112, 76])); g.beginPath(); g.moveTo(-230, -70);
  g.bezierCurveTo(-170, -34, -110, -8, -62, 8); g.bezierCurveTo(-30, 17, 50, 17, 84, 4); g.bezierCurveTo(120, -10, 150, -24, 420, -44); g.lineTo(420, -120); g.lineTo(-230, -120); g.fill();
  [[-122, -14, 9], [-108, -9, 12], [-94, -4, 11], [-81, 1, 13], [-69, 5, 12], [104, -4, 11], [119, -12, 10], [150, -22, 11], [190, -28, 12], [240, -34, 11]].forEach((p) => pine(...p));

  // Clocher : tour carrée vue d'angle, sommet presque plat, sans flèche.
  const H = 74;
  poly(shade([222, 198, 162]), [-32, 4], [-32, 30], [-13, 39], [-13, 4]);
  poly(tile(ROOFS[1]), [-34, 29], [-13, 40], [-13, 36.5], [-34, 26]);
  poly(shade([206, 184, 152]), [-13, 0], [-13, H], [-2, H + 1], [-2, 0]);
  poly(lit([226, 203, 166]), [-2, 0], [-2, H + 1], [13, H], [13, 0]);
  poly(lit(mix([240, 222, 190], [245, 248, 252], snow)), [-14.5, H - 1], [-14.5, H + 2], [-2, H + 3.2], [14.5, H + 2], [14.5, H - 1], [-2, H]);
  const slot = (x, y, a, b) => { g.fillStyle = rgb(lit([70, 58, 52])); g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + b - a / 2); g.arc(x + a / 2, y + b - a / 2, a / 2, Math.PI, 0, true); g.lineTo(x + a, y); g.fill(); g.fillStyle = lamp(0.5); g.fillRect(x, y, a, b - a / 2); };
  slot(1.6, H - 21, 3.2, 14); slot(7, H - 21, 3.2, 14); slot(-9, H - 20, 2.8, 12);

  // Château d'eau : cylindre plus bas et plus large, collé à droite.
  const cw = 44; const ch = 54; const cx = 12;
  const f = g.createLinearGradient(cx, 0, cx + cw, 0);
  f.addColorStop(0, rgb(shade([190, 176, 160]))); f.addColorStop(0.38, rgb(lit([236, 214, 184]))); f.addColorStop(0.72, rgb(lit([255, 232, 196]))); f.addColorStop(1, rgb(lit([222, 198, 166])));
  g.fillStyle = f; g.fillRect(cx, 0, cw, ch);
  g.fillStyle = rgb(shade([176, 150, 124])); g.fillRect(cx, ch * 0.47, cw, 2.2);
  poly(tile([164, 116, 92]), [cx - 2.5, ch - 0.5], [cx + cw / 2, ch + 9], [cx + cw + 2.5, ch - 0.5]);
  g.strokeStyle = rgb(lit([92, 84, 80])); g.lineWidth = 0.9; g.beginPath(); g.moveTo(cx + cw / 2, ch + 8); g.lineTo(cx + cw / 2, ch + 24); g.stroke();
  g.fillStyle = rgb(lit([84, 70, 62])); g.fillRect(cx + 15, ch * 0.62, 2.4, 11); g.fillRect(cx + 28, ch * 0.62, 2.4, 11);

  // Maisons, du haut vers le bas de la butte.
  HOUSES.forEach(([x, y, a, b, c, gable], i) => {
    const top = y + b; const wall = WALLS[c]; const roof = ROOFS[i % 3];
    poly(lit(wall), [x, y - 14], [x, top], [x + a, top], [x + a, y - 14]);
    poly(shade(wall), [x + a * 0.8, y - 14], [x + a * 0.8, top], [x + a, top], [x + a, y - 14]);
    if (gable) { poly(lit(wall), [x, top - 0.2], [x + a / 2, top + 6], [x + a, top - 0.2]); poly(tile(roof), [x - 1.6, top - 1], [x + a / 2, top + 7.6], [x + a + 1.6, top - 1], [x + a + 1.6, top + 1.4], [x + a / 2, top + 10], [x - 1.6, top + 1.4]); }
    else { poly(tile(roof), [x - 1.6, top - 0.5], [x + 2.6, top + 7], [x + a - 2.6, top + 7], [x + a + 1.6, top - 0.5]); g.fillStyle = rgb(lit(mix(wall, [255, 246, 230], 0.5))); g.fillRect(x - 0.6, top - 1.6, a + 1.2, 1.2); }
    const n = a > 25 ? 3 : 2; const shut = lit([[120, 146, 176], [122, 152, 128], [150, 132, 168]][i % 3]);
    for (let q = 0; q < n; q++) {
      const wx = x + a * ((q + 0.55) / (n + 0.25)) - 1.3; const wy = top - 9.5;
      g.fillStyle = rgb(shut); g.fillRect(wx - 1.7, wy, 6, 5.4);
      g.fillStyle = rgb(lit([74, 66, 66])); g.fillRect(wx, wy, 2.6, 5.4);
      if ((i * 7 + q * 5) % 4 < 2) { g.fillStyle = lamp(0.95); g.fillRect(wx, wy, 2.6, 5.4); }
    }
  });
  [[-97, -26, 26], [-68, -12, 21], [-6, -27, 23], [37, -13, 22], [88, -29, 27], [117, -34, 24]].forEach((p) => cypress(...p));
  [[-150, -50, 12], [-128, -44, 14], [-108, -42, 11], [126, -46, 13], [156, -50, 12], [196, -52, 14], [240, -54, 12]].forEach((p) => pine(p[0], p[1], p[2], [84, 108, 66]));
  g.restore();

  // Premier plan sombre, sous les commandes : oliviers et vergers.
  const ground = mix([14, 21, 32], [44, 68, 56], light);
  g.fillStyle = rgb(mix(ground, [170, 182, 196], snow * 0.25)); g.beginPath(); g.moveTo(0, h); g.lineTo(0, h * 0.775);
  g.bezierCurveTo(w * 0.22, h * 0.755, w * 0.42, h * 0.8, w * 0.62, h * 0.785); g.bezierCurveTo(w * 0.8, h * 0.77, w * 0.9, h * 0.785, w, h * 0.775); g.lineTo(w, h); g.fill();
  for (let i = 0; i < w / 17; i++) { const r = 6 + ((i * 37) % 7); g.beginPath(); g.ellipse(i * 17 + ((i * 13) % 9), h * 0.785 + ((i * 29) % 6), r, r * 0.72, 0, 0, 7); g.fill(); }
}

class Scene {
  constructor(canvas, onFrame) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.onFrame = onFrame;
    this.now = { cover: 0.9, rain: 0, snow: 0, fog: 0, storm: 0, wind: 10, time: 12, rise: 8, set: 17 };
    this.goal = { ...this.now };
    this.seen = true;
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    this.drops = Array.from({ length: 170 }, () => ({ x: rnd(), y: rnd(), v: 0.8 + rnd() * 0.5 }));
    this.flakes = Array.from({ length: 90 }, () => ({ x: rnd(), y: rnd(), v: 0.07 + rnd() * 0.08, r: 1 + rnd() * 2.2, p: rnd() * 6 }));
    this.stars = Array.from({ length: 70 }, () => ({ x: rnd(), y: rnd() * 0.62, r: 0.5 + rnd(), p: rnd() * 6 }));
    this.clouds = Array.from({ length: 14 }, (_, i) => ({ x: ((i * 0.618) % 1) * 1.7 - 0.5, y: rnd() * 0.3 - 0.04, k: 0.7 + rnd() * 0.8, v: 0.5 + rnd() * 0.6, at: i / 14 }));
    this.puff = this._puff();
    this.watch = new IntersectionObserver((e) => { this.seen = e[e.length - 1].isIntersecting; this.run(); });
    this.watch.observe(canvas);
    this.size = new ResizeObserver(() => this.fit());
    this.size.observe(canvas);
    this.onVis = () => this.run();
    document.addEventListener('visibilitychange', this.onVis);
  }

  _puff() {
    const c = document.createElement('canvas');
    c.width = 300; c.height = 150;
    const g = c.getContext('2d');
    // Beaucoup de bouffées douces, plus hautes au centre, posées sur une base plate.
    for (let i = 0; i < 46; i++) {
      const p = (i * 0.618) % 1;
      const dome = Math.sin(Math.PI * p);
      const r = 20 + 26 * dome;
      const x = 40 + p * 220;
      const y = 112 - r * 0.6 - ((i * 0.377) % 1) * 38 * dome;
      const f = g.createRadialGradient(x, y, 0, x, y, r);
      f.addColorStop(0, 'rgba(255,255,255,.34)'); f.addColorStop(0.55, 'rgba(255,255,255,.2)'); f.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = f; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    return c;
  }

  set(goal, jump) {
    Object.assign(this.goal, goal);
    if (jump || still()) { this.now = { ...this.goal }; if (!this.raf) this.draw(0); }
  }

  fit() {
    const r = Math.min(globalThis.devicePixelRatio || 1, 2);
    this.w = this.c.clientWidth; this.h = this.c.clientHeight;
    if (!this.w) return;
    this.c.width = this.w * r; this.c.height = this.h * r;
    this.g.setTransform(r, 0, 0, r, 0, 0);
    this.draw(0);
    this.run();
  }

  run() {
    const go = this.seen && !document.hidden && this.w && !still() && !this.dead;
    if (!go) { cancelAnimationFrame(this.raf); this.raf = 0; return; }
    if (this.raf) return;
    let last = performance.now();
    const step = (t) => {
      this.raf = requestAnimationFrame(step);
      if (t - last < 30) return; // 30 images par seconde suffisent et ménagent la batterie
      const dt = Math.min((t - last) / 1000, 0.08);
      last = t;
      this.onFrame(dt);
      this.draw(dt);
    };
    this.raf = requestAnimationFrame(step);
  }

  stop() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.watch.disconnect(); this.size.disconnect();
    document.removeEventListener('visibilitychange', this.onVis);
  }

  // Le village n'est repeint que si la lumière ou le temps change ; sinon, on recopie l'image.
  _village(light, warm, haze) {
    const { w, h, now: n } = this;
    const look = { light, grey: smooth(n.cover * 1.1 - 0.15), snow: clamp(n.snow * 1.5), warm: warm * clamp(1.2 - n.cover), haze };
    const key = [w, h, ...[look.light, look.grey, look.snow, look.warm].map((v) => Math.round(v * 40)), Math.round(haze[0] / 6)].join();
    if (key !== this.townKey) {
      this.townKey = key;
      this.town = this.town || document.createElement('canvas');
      const r = Math.min(globalThis.devicePixelRatio || 1, 2);
      this.town.width = w * r; this.town.height = h * r;
      const g = this.town.getContext('2d');
      g.setTransform(r, 0, 0, r, 0, 0);
      paintVillage(g, w, h, look);
    }
    this.g.drawImage(this.town, 0, 0, w, h);
  }

  draw(dt) {
    const { g, w, h, now: n, goal } = this;
    if (!w) return;
    this.t = (this.t || 0) + dt;
    const k = 1 - Math.exp(-dt * 3.5);
    for (const key of ['cover', 'rain', 'snow', 'fog', 'storm', 'wind']) n[key] += (goal[key] - n[key]) * k;
    n.time = goal.time; n.rise = goal.rise; n.set = goal.set;

    const light = smooth((n.time - n.rise + 0.6) / 1.2) * smooth((n.set + 0.6 - n.time) / 1.2);
    const near = Math.max(1 - Math.abs(n.time - n.rise) / 1.3, 1 - Math.abs(n.time - n.set) / 1.3, 0);
    const col = [0, 1].map((i) => mix(mix(mix(SKY.night[i], SKY.day[i], light), SKY.dusk[i], near * 0.85), mix(SKY.greyNight[i], SKY.greyDay[i], light), smooth(n.cover * 1.1 - 0.15)));
    const f = g.createLinearGradient(0, 0, 0, h);
    f.addColorStop(0, rgb(col[0])); f.addColorStop(1, rgb(col[1]));
    g.fillStyle = f; g.fillRect(0, 0, w, h);

    const open = 1 - n.cover;
    if (light < 0.6) {
      for (const q of this.stars) { g.globalAlpha = (1 - light) * clamp(open * 1.4) * (0.55 + 0.45 * Math.sin(this.t * 1.4 + q.p)); g.fillStyle = '#fff'; g.beginPath(); g.arc(q.x * w, q.y * h, q.r, 0, 7); g.fill(); }
      g.globalAlpha = 1;
    }
    // Le soleil et la lune parcourent la moitié droite, pour laisser le texte lisible.
    const arc = (p) => [w * (0.52 + 0.4 * p), h * (0.66 - 0.48 * Math.sin(Math.PI * p))];
    const dayP = (n.time - n.rise) / (n.set - n.rise);
    const nightLen = 24 - (n.set - n.rise);
    const nightP = ((n.time - n.set + 24) % 24) / nightLen;
    const orb = (x, y, r, c, glow, a) => {
      if (a <= 0.01) return;
      const q = g.createRadialGradient(x, y, r * 0.5, x, y, r * glow);
      q.addColorStop(0, rgb(c, 0.55 * a)); q.addColorStop(1, rgb(c, 0));
      g.fillStyle = q; g.fillRect(x - r * glow, y - r * glow, r * glow * 2, r * glow * 2);
      g.fillStyle = rgb(c, a); g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    };
    const shine = clamp(1.08 - n.cover * 1.15);
    if (dayP > -0.04 && dayP < 1.04) orb(...arc(clamp(dayP)), 24, [255, 214, 110], 4.2 + 0.25 * Math.sin(this.t * 0.9), shine);
    else {
      const [x, y] = arc(clamp(nightP));
      orb(x, y, 17, [226, 232, 246], 3.2, shine);
      if (shine > 0.05) { g.fillStyle = rgb(mix(col[0], col[1], y / h), shine); g.beginPath(); g.arc(x + 7, y - 5, 15, 0, 7); g.fill(); }
    }

    const tint = mix([70, 82, 104], mix([255, 255, 255], [178, 190, 204], clamp(n.cover * 1.2 - 0.4)), 0.12 + 0.88 * light);
    const pace = (0.004 + n.wind * 0.0004);
    if (!this.dye || Math.abs(this.dyed - tint[0]) > 5) {
      this.dye = this.dye || document.createElement('canvas');
      this.dye.width = 300; this.dye.height = 150;
      const d = this.dye.getContext('2d');
      d.drawImage(this.puff, 0, 0); d.globalCompositeOperation = 'source-in'; d.fillStyle = rgb(tint); d.fillRect(0, 0, 300, 150);
      this.dyed = tint[0];
    }
    for (const q of this.clouds) {
      q.x += dt * pace * q.v; if (q.x > 1.25) q.x = -0.6;
      g.globalAlpha = clamp((n.cover - q.at * 0.85) * 4) * 0.88;
      if (g.globalAlpha > 0.01) { const cw = Math.max(w, 420) * 0.55 * q.k; g.drawImage(this.dye, q.x * w, q.y * h, cw, cw / 2); }
    }
    g.globalAlpha = 1;

    this._village(light, near, col[1]);

    const lean = clamp(n.wind / 60) * 0.5;
    if (n.rain > 0.02) {
      g.strokeStyle = 'rgba(205,226,248,.62)'; g.lineWidth = 1.3; g.beginPath();
      for (const q of this.drops.slice(0, Math.round(this.drops.length * n.rain))) {
        q.y += dt * q.v * 1.5; q.x += dt * q.v * lean * 0.7; if (q.y > 1) { q.y -= 1.1; } if (q.x > 1.05) q.x -= 1.1;
        const L = 9 + 7 * q.v; g.moveTo(q.x * w, q.y * h); g.lineTo(q.x * w - L * lean, q.y * h - L);
      }
      g.stroke();
    }
    if (n.snow > 0.02) {
      g.fillStyle = 'rgba(255,255,255,.9)';
      for (const q of this.flakes.slice(0, Math.round(this.flakes.length * n.snow))) {
        q.y += dt * q.v; q.x += dt * (lean * 0.12 + Math.sin(this.t + q.p) * 0.012); if (q.y > 1) q.y -= 1.05; if (q.x > 1.02) q.x -= 1.04;
        g.beginPath(); g.arc(q.x * w, q.y * h, q.r, 0, 7); g.fill();
      }
    }

    if (n.fog > 0.02) {
      for (let i = 0; i < 3; i++) {
        const y = h * (0.42 + i * 0.13); const q = g.createLinearGradient(0, y, 0, y + h * 0.24);
        const a = n.fog * (0.4 + 0.1 * Math.sin(this.t * 0.5 + i * 2)); const c = mix([120, 130, 146], [226, 232, 238], light);
        q.addColorStop(0, rgb(c, 0)); q.addColorStop(0.5, rgb(c, a)); q.addColorStop(1, rgb(c, 0)); g.fillStyle = q; g.fillRect(0, y, w, h * 0.24);
      }
    }
    // Lueur d'orage lente et douce, sans clignotement.
    if (n.storm > 0.3) { const p = this.t % 6; const a = p < 1.2 ? Math.sin((p / 1.2) * Math.PI) * 0.2 : 0; if (a) { g.fillStyle = `rgba(232,236,255,${a})`; g.fillRect(0, 0, w, h); } }
  }
}

const CSS = `
:host { display:block; }
.app { --ink:var(--primary-text-color,#191919); --ink2:var(--secondary-text-color,#666); --card:var(--ha-card-background,var(--card-background-color,#fff));
  --line:var(--divider-color,#e2e2e2); --s-arome:#257de0; --s-ecmwf:#f47230; --s-icon:#00b894; --s-gfs:#f2a600; --s-mf:#7c4dcc;
  container-type:inline-size; color:var(--ink); max-width:1180px; margin:0 auto; padding:12px; box-sizing:border-box; font-size:15px; line-height:1.4; }
.app.dark { --s-arome:#338ced; --s-ecmwf:#e76624; --s-icon:#00a888; --s-gfs:#d28e05; --s-mf:#a27be8; }
* { box-sizing:border-box; }
h2 { font-size:17px; font-weight:600; margin:0; }
p { margin:0; }
button { font:inherit; color:inherit; background:none; border:0; cursor:pointer; }
button:focus-visible, .plot:focus-visible, summary:focus-visible, .hours:focus-visible { outline:2px solid var(--primary-color,#257de0); outline-offset:2px; }
section { background:var(--card); border-radius:var(--ha-card-border-radius,12px); border:1px solid var(--line); padding:16px; min-width:0; }
.grid { display:grid; gap:12px; }
.head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 12px; margin-bottom:12px; }
.muted { color:var(--ink2); font-size:13px; }
.num { font-variant-numeric:tabular-nums; }

.hero { padding:0; overflow:hidden; }
.scene { position:relative; height:350px; color:#fff; background:#3b5b7c; }
.scene canvas { position:absolute; inset:0; width:100%; height:100%; display:block; }
.over { position:absolute; inset:0; padding:18px 20px 14px; display:flex; flex-direction:column; text-shadow:0 1px 5px rgba(0,0,0,.55); background:linear-gradient(90deg, rgba(12,24,44,.55), rgba(12,24,44,.28) 45%, transparent 75%); pointer-events:none; }
.over > * { pointer-events:auto; }
.when { font-size:15px; font-weight:600; }
.t { font-size:76px; line-height:1.05; font-weight:300; padding:0; margin:2px 0; text-align:left; align-self:flex-start; }
.what { font-size:20px; } .src { font-size:13px; }
.play { margin-top:auto; display:flex; align-items:center; gap:12px; }
.play button { width:48px; height:48px; flex:none; border-radius:50%; background:#fff; color:#16233a; display:grid; place-items:center; }
.play button svg { width:22px; height:22px; fill:currentColor; }
.play input { flex:1; min-width:0; height:44px; margin:0; accent-color:#fff; }
.facts { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px 10px; padding:14px 20px 16px; margin:0; }
.facts dt { font-size:13px; color:var(--ink2); } .facts dd { margin:0; font-size:17px; } .facts small { display:block; font-size:12px; color:var(--ink2); }

.sym { width:100%; height:100%; display:block; overflow:visible; }
.sym line { stroke-width:3; stroke-linecap:round; }
.c-sun { fill:#fbb315; } .c-sun-l { stroke:#fbb315; } .c-moon { fill:#93a5cf; } .c-cloud { fill:#b9c6d5; } .c-cloud2 { fill:#8496ab; }
.c-rain { stroke:#338ced; } .c-snow { fill:#6aabf1; } .c-fog { stroke:#9aa9ba; } .c-veil { stroke:#b9c6d5; opacity:.85; } .c-bolt { fill:#fbb315; }
.a-spin, .a-sway, .a-drift, .a-bolt { transform-box:fill-box; transform-origin:center; }
.a-spin { animation:spin 18s linear infinite; } .a-sway { animation:sway 6s ease-in-out infinite; } .a-drift { animation:drift 6s ease-in-out infinite; }
.a-fall { animation:fall 1.1s linear infinite; } .a-snow { animation:snow 2.6s linear infinite; } .a-bolt { animation:bolt 4s ease-in-out infinite; }
@keyframes spin { to { transform:rotate(360deg); } }
@keyframes sway { 50% { transform:rotate(-10deg); } }
@keyframes drift { 0%,100% { transform:translateX(-2px); } 50% { transform:translateX(2.5px); } }
@keyframes fall { 0% { transform:translate(1.5px,-5px); opacity:0; } 25%,65% { opacity:1; } 100% { transform:translate(-2px,10px); opacity:0; } }
@keyframes snow { 0% { transform:translate(-1px,-4px); opacity:0; } 25%,70% { opacity:1; } 50% { transform:translate(2px,5px); } 100% { transform:translate(-1px,13px); opacity:0; } }
@keyframes bolt { 0%,100% { opacity:1; } 50% { opacity:.45; } }
@media (prefers-reduced-motion:reduce) { .sym * { animation:none !important; } }

.tips { list-style:none; margin:0; padding:0; display:grid; gap:12px; }
.tips li { display:grid; grid-template-columns:26px minmax(0,1fr); gap:12px; align-items:start; }
.tips svg { width:26px; height:26px; fill:none; stroke:var(--s-arome); stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.tips b { font-weight:600; }
.quarters { display:grid; grid-template-columns:repeat(8,minmax(0,1fr)); gap:4px; margin-top:12px; }
.quarters div { text-align:center; font-size:12px; color:var(--ink2); white-space:nowrap; }
.quarters .col { height:56px; border-radius:6px; background:color-mix(in srgb, var(--ink) 7%, transparent); display:flex; align-items:flex-end; overflow:hidden; margin-bottom:4px; }
.quarters .col i { width:100%; background:var(--s-arome); border-radius:4px 4px 0 0; }
.airs { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:16px 28px; }
.airs dt { font-size:14px; } .airs dd { margin:0; } .airs strong { font-size:21px; font-weight:600; }
.meter { height:8px; border-radius:4px; background:var(--line); margin:6px 0; overflow:hidden; } .meter i { display:block; height:100%; border-radius:4px; }

.rooms { display:grid; grid-template-columns:repeat(auto-fill,minmax(146px,1fr)); gap:4px 16px; }
.room { text-align:left; padding:10px 0; border-top:1px solid var(--line); min-width:0; }
.room .n { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:14px; }
.room .v { font-size:25px; line-height:1.25; display:flex; align-items:center; gap:4px; }
.room .v ha-icon { --mdc-icon-size:18px; color:var(--ink2); }
.room.off .v { font-size:16px; color:var(--ink2); min-height:31px; }

.seg { display:flex; flex-wrap:wrap; gap:4px; }
.seg button { min-height:40px; padding:0 13px; border-radius:8px; border:1px solid var(--line); font-size:14px; }
.seg button[aria-pressed=true] { background:var(--ink); color:var(--card); border-color:var(--ink); font-weight:600; }
.bar { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px 16px; padding:4px 2px 0; }
.bar p { flex-basis:100%; }

.hours { display:flex; overflow-x:auto; gap:2px; padding-bottom:6px; scrollbar-width:thin; }
.hour { flex:0 0 62px; text-align:center; padding:8px 0; border-radius:12px; }
.hour[aria-pressed=true] { background:color-mix(in srgb, var(--ink) 9%, transparent); }
.hour b { display:block; font-size:17px; font-weight:500; margin-top:2px; }
.hour .ic { display:block; width:44px; height:44px; margin:2px auto 0; }
.hour .r, .hour .w { display:block; font-size:12px; color:var(--ink2); min-height:17px; }
.hour .r.wet { color:var(--ink); font-weight:600; }

.legend { display:flex; flex-wrap:wrap; gap:6px 16px; font-size:13px; margin-bottom:6px; }
.key { display:inline-flex; align-items:center; gap:6px; } .key i { width:16px; height:3px; border-radius:2px; }
.plot { position:relative; touch-action:pan-y; }
.plot svg { display:block; width:100%; overflow:visible; }
.plot text { fill:var(--ink2); font-size:12px; font-family:inherit; }
.tip { position:absolute; top:0; pointer-events:none; background:var(--card); border:1px solid var(--line); border-radius:8px; padding:8px 10px; font-size:13px; box-shadow:0 2px 10px rgba(0,0,0,.18); min-width:142px; z-index:2; }
.tip div { display:flex; align-items:center; gap:6px; } .tip b { min-width:44px; } .tip i { width:12px; height:3px; border-radius:2px; }
.sub { font-size:13px; color:var(--ink2); margin:12px 0 2px; }
details { margin-top:10px; font-size:14px; } summary { cursor:pointer; padding:8px 0; }
.scroll { overflow:auto; max-height:320px; } table { border-collapse:collapse; width:100%; } th,td { text-align:right; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; } th:first-child,td:first-child { text-align:left; } th { font-weight:600; position:sticky; top:0; background:var(--card); }

.day { display:grid; grid-template-columns:88px 44px minmax(0,1fr); gap:0 10px; align-items:center; padding:8px; margin:0 -8px; width:calc(100% + 16px); text-align:left; border-radius:12px; }
.day .ic { width:44px; height:44px; } .day[aria-pressed=true] { background:color-mix(in srgb, var(--ink) 9%, transparent); }
.link { min-height:40px; padding:0; text-decoration:underline; font-size:14px; }
.range { display:grid; grid-template-columns:34px 1fr 34px; gap:8px; align-items:center; }
.range span:last-child { text-align:right; font-weight:600; }
.track { height:6px; border-radius:3px; background:var(--line); position:relative; } .track i { position:absolute; inset:0 auto 0 0; border-radius:3px; }
.day .muted { display:block; }

iframe { display:block; width:100%; border:0; border-radius:8px; background:var(--line); }
.map { height:400px; }
.more > summary { font-size:17px; font-weight:600; padding:0; min-height:28px; } .more { margin:0; } .more > div { margin-top:14px; }
.alert { padding:10px 12px; border:1px solid var(--line); border-left:4px solid #dc3c3d; border-radius:8px; background:var(--card); display:flex; justify-content:space-between; align-items:center; gap:12px; font-size:14px; }
.alert button { text-decoration:underline; min-height:40px; }
.foot { padding:4px 2px 12px; } .foot a { color:inherit; }
@container (min-width:860px) {
  .grid { grid-template-columns:minmax(0,3fr) minmax(0,2fr); }
  .wide { grid-column:1/-1; }
  .scene { height:400px; } .t { font-size:92px; } .facts { grid-template-columns:repeat(6,minmax(0,1fr)); }
  .hero { grid-column:1/-1; }
  .map { height:520px; }
}`;

const BaseElement = globalThis.HTMLElement || class {};

export class MeteoDomicile extends BaseElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._data = {};
    this._history = {};
    this._span = 48;
    this._layer = 'rain';
    this._day = null;
    this._pos = 0;
    this._playing = false;
    this._loading = false;
    this._sensorKey = null;
  }

  setConfig(config) {
    if (config.model && ![OFFICIAL, ...MODELS].some((m) => m.id === config.model)) {
      throw new Error(`Modèle inconnu : ${config.model}. Choix possibles : ${[OFFICIAL, ...MODELS].map((m) => m.id).join(', ')}.`);
    }
    this._config = config;
    this._model = config.model || null;
    this._sensorKey = null;
    this._unfollow();
    if (this._hass) { this._defaultModel(); this._buildFrame(); this._start(true); }
  }

  _defaultModel() {
    if (this._model === 'mf' && !this._official) this._model = null;
    const { country } = this._hass.config;
    this._model ||= this._official ? 'mf' : !country || country === 'FR' ? 'arome' : 'ecmwf';
  }

  static getStubConfig() { return {}; }

  static getConfigForm() {
    const sensor = (cls, multiple = false) => ({ entity: { multiple, filter: { domain: 'sensor', device_class: cls } } });
    const labels = {
      model: 'Modèle affiché par défaut', outdoor_temperature: 'Température extérieure', outdoor_humidity: 'Humidité extérieure',
      rooms: 'Pièces à afficher (vide : choix automatique)', exclude: 'Capteurs à masquer',
    };
    return {
      schema: [
        { name: 'outdoor_temperature', selector: { entity: { filter: [{ domain: 'weather' }, { domain: 'sensor', device_class: 'temperature' }] } } },
        { name: 'outdoor_humidity', selector: sensor('humidity') },
        { name: 'rooms', selector: { entity: { multiple: true, filter: [{ domain: 'sensor', device_class: 'temperature' }, { domain: 'climate' }] } } },
        { name: 'exclude', selector: { entity: { multiple: true, filter: { domain: ['sensor', 'climate'] } } } },
        { name: 'model', selector: { select: { mode: 'dropdown', options: [OFFICIAL, ...MODELS].map((m) => ({ value: m.id, label: m.label })) } } },
      ],
      computeLabel: (f) => labels[f.name] || f.name,
    };
  }

  getCardSize() { return 20; }
  getGridOptions() { return { columns: 'full' }; }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) {
      this._defaultModel();
      this._buildFrame();
      if (this.isConnected) this._start();
    }
    this._root.classList.toggle('dark', !!hass.themes?.darkMode);
    this._updateSensors();
  }

  get hass() { return this._hass; }

  connectedCallback() {
    this._resize = new ResizeObserver(() => {
      const w = this._slots?.chart.clientWidth;
      if (w && w !== this._chartWidth) this._renderChart();
    });
    this._onVisible = () => {
      if (document.hidden) return;
      if (Date.now() - (this._loadedAt || 0) > REFRESH_MS) this._load();
      else if (Date.now() - (this._extrasAt || 0) > 5 * 60 * 1000) this._loadExtras();
    };
    document.addEventListener('visibilitychange', this._onVisible);
    if (this._hass) this._start();
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    clearTimeout(this._retry);
    clearInterval(this._quick);
    clearTimeout(this._extrasRetry);
    this._quick = null;
    this._timer = null;
    this._unfollow();
    this._stopPlay();
    this._scene?.stop();
    this._scene = null;
    this._resize?.disconnect();
    document.removeEventListener('visibilitychange', this._onVisible);
  }

  _start(force) {
    if (!this.isConnected) return;
    this._resize.disconnect();
    this._resize.observe(this._slots.chart);
    if (!this._scene) {
      this._scene = new Scene(this._ui.canvas, (dt) => this._tick(dt));
      this._renderHero(true);
    }
    this._follow();
    if (!this._timer) this._timer = setInterval(() => { if (!document.hidden) this._load(); }, REFRESH_MS);
    if (!this._quick) this._quick = setInterval(() => { if (!document.hidden) this._loadExtras(); }, 10 * 60 * 1000);
    if (force || Date.now() - (this._loadedAt || 0) > REFRESH_MS) this._load();
  }

  // Entité météo dont la prévision passe avant les modèles.
  get _official() {
    const id = this._config.outdoor_temperature;
    return !this._config.standalone && id?.startsWith('weather.') && this._hass.states[id] && this._hass.connection?.subscribeMessage ? id : null;
  }

  get _models() { return this._official ? [OFFICIAL, ...MODELS] : MODELS; }

  get _place() {
    const round = (v) => Math.round(Number(v) * 100) / 100;
    return { lat: round(this._config.latitude ?? this._hass.config.latitude), lon: round(this._config.longitude ?? this._hass.config.longitude) };
  }

  /* ----- Données ----- */

  async _load(only = MODELS) {
    clearTimeout(this._retry);
    if (this._loading) return;
    if (only === MODELS) { this._tries = 0; this._loadExtras(); }
    this._loading = true;
    const { lat, lon } = this._place;
    const fetchModel = async (m) => {
      const q = new URLSearchParams({
        latitude: lat, longitude: lon, models: m.api, hourly: HOURLY, daily: DAILY,
        timezone: this._hass.config.time_zone, forecast_days: 7, wind_speed_unit: 'kmh',
      });
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (!j.hourly?.time?.length) throw new Error('réponse vide');
      if (m.id === 'arome') await this._cloudLayers(j.hourly);
      unveil(j.hourly, j.daily);
      return { hourly: j.hourly, daily: j.daily, at: new Map(j.hourly.time.map((t, i) => [t, i])) };
    };
    const results = await Promise.allSettled(only.map(fetchModel));
    this._failed = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') this._data[only[i].id] = r.value;
      else { this._failed.push(only[i]); console.warn(`[meteo-domicile] ${only[i].label}`, r.reason); }
    });
    // En cas d'échec, on réessaie au prochain retour sur la page plutôt que dans 30 minutes.
    if (this._failed.length < MODELS.length) this._loadedAt = Date.now();
    this._loading = false;
    if (this._failed.length && this.isConnected && this._tries < RETRY_S.length) {
      const again = this._failed;
      this._retry = setTimeout(() => this._load(again), RETRY_S[this._tries++] * 1000);
    }
    this._mergeOfficial();
    this._renderForecast();
    this._loadHistory();
  }

  // Dans la série « seamless », un nuage haut peut glisser à l'étage moyen : on relit les couches à la source.
  async _cloudLayers(hourly) {
    const { lat, lon } = this._place;
    const from = ['meteofrance_arome_france', 'meteofrance_arpege_europe'];
    try {
      const q = new URLSearchParams({ latitude: lat, longitude: lon, models: from.join(), hourly: LAYERS_OF_CLOUD.join(), timezone: this._hass.config.time_zone, forecast_days: 7 });
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()).hourly;
      const at = new Map(d.time.map((t, i) => [t, i]));
      hourly.time.forEach((t, i) => {
        const k = at.get(t);
        const m = from.find((x) => LAYERS_OF_CLOUD.every((key) => Number.isFinite(d[`${key}_${x}`]?.[k])));
        if (m) for (const key of LAYERS_OF_CLOUD) hourly[key][i] = d[`${key}_${m}`][k];
      });
    } catch (e) {
      console.warn('[meteo-domicile] couches nuageuses', e);
    }
  }

  /* Prévision officielle (entité météo) : reçue par abonnement, puis complétée par les modèles. */

  _follow() {
    const id = this._official;
    if (this._followed || !id) return;
    this._followed = ['hourly', 'daily'].map((type) => this._hass.connection.subscribeMessage((e) => {
      this._forecast = { ...this._forecast, [type]: e.forecast || [] };
      this._mergeOfficial();
      this._renderForecast();
    }, { type: 'weather/subscribe_forecast', entity_id: id, forecast_type: type }).catch((e) => console.warn(`[meteo-domicile] prévision ${type} de ${id}`, e)));
  }

  _unfollow() {
    this._followed?.forEach((p) => p.then((stop) => stop?.()).catch(() => {}));
    this._followed = null;
  }

  _mergeOfficial() {
    const id = this._official;
    const base = MODELS.map((m) => this._data[m.id]).find(Boolean);
    if (!id || !base || !this._forecast?.hourly?.length) { delete this._data.mf; return; }
    const tz = this._hass.config.time_zone;
    const now = this._hass.states[id].attributes;
    const temp = (v) => (typeof v === 'number' ? toC(v, now.temperature_unit) : null);
    const code = (c) => CONDITIONS[c] ?? null;
    const points = this._forecast.hourly.map((f) => ({ ms: Date.parse(f.datetime), temp: temp(f.temperature), feels: temp(f.apparent_temperature), code: code(f.condition), rain: f.precipitation ?? null, hum: f.humidity ?? null }))
      .filter((q) => q.temp !== null && Number.isFinite(q.ms)).sort((a, b) => a.ms - b.ms);
    // La prévision commence à l'heure suivante ; l'heure en cours est l'état actuel de l'entité.
    const hour = Math.floor(Date.now() / 36e5) * 36e5;
    if (temp(now.temperature) !== null) {
      while (points.length && points[0].ms <= hour) points.shift();
      points.unshift({ ms: hour, temp: temp(now.temperature), feels: temp(now.apparent_temperature), code: code(this._hass.states[id].state), rain: null, hum: now.humidity ?? null, live: true });
    }
    const relay = (key, t) => { for (const m of MODELS) { const v = this._at(m.id, key, t); if (v !== null) return v; } return null; };
    const found = new Map();
    points.forEach((a, i) => {
      const b = points[i + 1];
      const steps = b ? Math.round((b.ms - a.ms) / 36e5) : 1;
      for (let k = 0; k < Math.max(steps, 1); k++) {
        // Au-delà de 2 jours le pas passe à 3 h puis 6 h : la température s'interpole, le ciel est celui du point le plus proche.
        const near = steps <= 1;
        const w = near ? 0 : k / steps;
        const blend = (key) => (a[key] === null ? null : near ? a[key] : b[key] === null ? null : a[key] + (b[key] - a[key]) * w);
        found.set(localHour(tz, new Date(a.ms + k * 36e5)), { temp: blend('temp'), feels: blend('feels'), code: (near || w < 0.5 ? a : b).code, rain: near ? a.rain : null, hum: near ? a.hum : null });
      }
    });
    const hourly = { ...base.hourly };
    for (const key of Object.keys(base.hourly)) if (key !== 'time') hourly[key] = base.hourly.time.map((t) => relay(key, t));
    base.hourly.time.forEach((t, i) => {
      const q = found.get(t);
      if (!q) { hourly.temperature_2m[i] = null; return; }
      const gap = hourly.apparent_temperature[i] !== null && relay('temperature_2m', t) !== null ? hourly.apparent_temperature[i] - relay('temperature_2m', t) : 0;
      hourly.temperature_2m[i] = q.temp;
      hourly.apparent_temperature[i] = q.feels ?? q.temp + gap;
      if (q.hum !== null) hourly.relative_humidity_2m[i] = q.hum;
      // « partlycloudy » couvre aussi le ciel voilé : les couches nuageuses tranchent.
      // Sans pluie officielle à l'heure, une pluie prévue par les modèles garde son symbole.
      const wet = q.rain === null && (hourly.precipitation[i] || 0) >= 0.1 && WET.includes(sky(hourly.weather_code[i]).kind);
      if (q.code !== null && !wet) hourly.weather_code[i] = q.code === 2 && hourly.weather_code[i] === VEIL ? VEIL : q.code;
      if (q.rain !== null) hourly.precipitation[i] = q.rain;
    });
    const days = new Map((this._forecast.daily || []).map((f) => [f.datetime.slice(0, 10), f]));
    const day = (key, t) => { for (const m of MODELS) { const d = this._data[m.id]?.daily; const v = d?.[key]?.[d.time.indexOf(t)]; if (v !== null && v !== undefined) return v; } return null; };
    const daily = { ...base.daily };
    for (const key of Object.keys(base.daily)) if (key !== 'time') daily[key] = base.daily.time.map((t) => day(key, t));
    base.daily.time.forEach((t, i) => {
      const f = days.get(t);
      daily.temperature_2m_max[i] = temp(f?.temperature);
      daily.temperature_2m_min[i] = temp(f?.templow);
      if (!f) return;
      const c = code(f.condition);
      if (c !== null) daily.weather_code[i] = c === 2 && daily.weather_code[i] === VEIL ? VEIL : c;
      if (Number.isFinite(f.precipitation)) daily.precipitation_sum[i] = f.precipitation;
    });
    this._data.mf = { hourly, daily, at: base.at };
  }

  /* Pluie au quart d'heure, air, UV et pollens. */
  async _loadExtras(again) {
    clearTimeout(this._extrasRetry);
    this._extrasAt = Date.now();
    const { lat, lon } = this._place;
    const get = async (url, params) => {
      const q = new URLSearchParams({ latitude: lat, longitude: lon, timezone: this._hass.config.time_zone, ...params });
      const r = await fetch(`${url}?${q}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    };
    const quarters = async (params) => {
      const d = (await get('https://api.open-meteo.com/v1/forecast', { minutely_15: 'precipitation', forecast_minutely_15: 10, ...params })).minutely_15;
      if (!d?.precipitation?.some(Number.isFinite)) throw new Error('réponse vide');
      return { ...d, source: params.models ? 'AROME' : 'Open-Meteo' };
    };
    const [rain, air] = await Promise.allSettled([
      // AROME d'abord ; hors de sa zone, le meilleur modèle disponible.
      quarters({ models: 'meteofrance_seamless' }).catch(() => quarters({})),
      get('https://air-quality-api.open-meteo.com/v1/air-quality', { hourly: AIR, forecast_days: 4 }).then((j) => { if (!j.hourly?.time?.length) throw new Error('réponse vide'); return j.hourly; }),
    ]);
    this._quarters = rain.status === 'fulfilled' ? rain.value : null;
    // L'air change lentement : la dernière réponse reste valable si la nouvelle échoue.
    if (air.status === 'fulfilled') this._air = air.value;
    for (const x of [rain, air]) if (x.status === 'rejected') console.warn('[meteo-domicile] complément', x.reason);
    this._extrasDone = true;
    if ((rain.status === 'rejected' || air.status === 'rejected') && !again && this.isConnected) this._extrasRetry = setTimeout(() => this._loadExtras(true), 20000);
    this._renderExtras();
  }

  async _loadHistory() {
    const found = this._sensors;
    const ids = [found?.outdoor, ...(found?.rooms || []).map((r) => r.id)].filter((id) => id?.startsWith('sensor.'));
    if (!ids.length || !this._hass.callWS) return;
    try {
      this._history = await this._hass.callWS({
        type: 'history/history_during_period', start_time: new Date(Date.now() - 864e5).toISOString(), end_time: new Date().toISOString(),
        entity_ids: ids, minimal_response: true, no_attributes: true, significant_changes_only: false,
      });
    } catch (e) {
      console.warn('[meteo-domicile] historique indisponible', e);
      this._history = {};
    }
    this._renderHome();
    this._renderHero();
  }

  _past(id) {
    const unit = this._hass.states[id]?.attributes.unit_of_measurement;
    return (this._history[id] || []).map((p) => ({ t: p.lu * 1000, v: p.s === '' ? null : toC(number({ state: p.s }), unit) })).filter((p) => p.v !== null);
  }

  _trend(id, now) {
    const past = this._past(id).filter((p) => p.t <= Date.now() - 36e5);
    if (!past.length || now === null) return null;
    const diff = now - past[past.length - 1].v;
    return Math.abs(diff) < 0.3 ? null : diff > 0 ? { icon: 'mdi:arrow-up-thin', text: 'en hausse depuis une heure' } : { icon: 'mdi:arrow-down-thin', text: 'en baisse depuis une heure' };
  }

  _at(model, key, time) {
    const d = this._data[model];
    const i = d?.at.get(time);
    const v = i === undefined ? null : d.hourly[key]?.[i];
    return Number.isFinite(v) ? v : null;
  }

  get _now() { return localHour(this._hass.config.time_zone); }

  _times(count) {
    const any = this._data[this._model] || Object.values(this._data)[0];
    if (!any) return [];
    const i = any.at.get(this._now) ?? 0;
    return any.hourly.time.slice(i, i + count);
  }

  /* ----- Structure ----- */

  _buildFrame() {
    const slot = (cls, tag = 'section') => h(tag, { class: cls });
    this._stopPlay();
    this._scene?.stop();
    this._scene = null;
    this._slots = {
      home: slot('home'), tips: slot('tipbox'), rain: slot('rainbox'), air: slot('wide'), alert: slot('wide', 'div'), hours: slot('wide'), bar: h('div', { class: 'bar' }),
      chart: h('div'), days: slot(this._config.standalone ? 'days wide' : 'days'), map: slot('wide'),
    };
    this._chartWidth = 0;
    const S = this._slots;
    this._frames = {};
    const ui = this._ui = {
      canvas: h('canvas', { 'aria-hidden': 'true' }), when: h('p', { class: 'when' }), temp: h('button', { class: 't num', type: 'button', onclick: () => this._sensors?.outdoor && this._moreInfo(this._sensors.outdoor) }),
      what: h('p', { class: 'what' }), src: h('p', { class: 'src' }), facts: h('dl', { class: 'facts num' }),
      play: h('button', { type: 'button', onclick: () => this._toggle() }),
      range: h('input', { type: 'range', min: 0, max: 23, step: 1, value: 0, 'aria-label': 'Heure de la prévision', oninput: (e) => { this._stopPlay(); this._go(Number(e.target.value)); } }),
    };
    const hero = h('section', { class: 'hero wide' }, h('div', { class: 'scene' }, ui.canvas,
      h('div', { class: 'over' }, ui.when, ui.temp, ui.what, ui.src, h('div', { class: 'play' }, ui.play, ui.range))), ui.facts);
    this._root = h('div', { class: 'app' },
      h('div', { class: 'grid' }, hero, S.alert, S.tips, S.rain, S.hours, S.days, this._config.standalone ? null : S.home, S.air, S.map,
        h('section', { class: 'wide' }, h('details', { class: 'more' }, h('summary', {}, 'Comparer les modèles'), h('div', { class: 'grid', style: 'grid-template-columns:minmax(0,1fr)' }, S.bar, S.chart))),
        h('p', { class: 'foot muted wide' },
          this._config.standalone ? 'Carte : ' : 'Mesures : Home Assistant. Carte : ', h('a', { href: 'https://www.windy.com', target: '_blank', rel: 'noopener' }, 'Windy'),
          this._official ? '. Prévisions : Météo-France, complétées par ' : '. Prévisions chiffrées : ', h('a', { href: 'https://open-meteo.com', target: '_blank', rel: 'noopener' }, 'Open-Meteo'),
          '. Air, UV et pollens : ', h('a', { href: 'https://atmosphere.copernicus.eu', target: '_blank', rel: 'noopener' }, 'CAMS'), ' via Open-Meteo.')));
    this.shadowRoot.replaceChildren(h('style', {}, CSS), this._root);
    this._sensorKey = null;
    this._playIcon();
    this._renderBar();
    this._renderForecast();
  }

  _segment(label, items, current, pick) {
    return h('div', { class: 'seg', role: 'group', 'aria-label': label },
      items.map((it) => h('button', { type: 'button', 'aria-pressed': String(it.id === current), onclick: () => pick(it.id) }, it.label)));
  }

  _renderBar() {
    const m = this._models.find((x) => x.id === this._model);
    this._slots.bar.replaceChildren(
      this._segment('Modèle météo', this._models, this._model, (id) => { this._model = id; this._renderBar(); this._renderForecast(); }),
      h('p', { class: 'muted' }, m.note));
  }

  _renderForecast() {
    this._renderAlert();
    this._renderHours();
    this._renderHero();
    this._renderChart();
    this._renderDays();
    this._renderExtras();
    this._renderWindy();
  }

  _renderAlert() {
    const el = this._slots.alert;
    const failed = this._failed || [];
    el.hidden = !failed.length;
    if (!failed.length) return;
    const all = failed.length === MODELS.length;
    const stale = failed.some((m) => this._data[m.id]);
    el.replaceChildren(h('div', { class: 'alert', role: 'status' },
      h('span', {}, all ? `Les prévisions ne répondent pas.${this._tries < RETRY_S.length ? ' Nouvel essai automatique dans un instant.' : ''}` : `Modèle sans réponse : ${failed.map((m) => m.label).join(', ')}.`,
        stale ? ' Les dernières valeurs reçues restent affichées.' : ''),
      h('button', { type: 'button', onclick: () => this._load() }, 'Réessayer')));
  }

  /* ----- Maison ----- */

  _updateSensors() {
    const found = findSensors(this._hass, this._config);
    const ids = [found.outdoor, found.outdoorHumidity, found.wind, found.pressure, found.rain, ...found.rooms.flatMap((r) => [r.id, r.humidity, r.co2])].filter(Boolean);
    const key = JSON.stringify([found, ids.map((id) => { const st = this._hass.states[id]; return [st?.state, st?.attributes.current_temperature, id.startsWith('weather.') && st?.attributes]; })]);
    if (key === this._sensorKey) return;
    const live = this._official && JSON.stringify([this._hass.states[this._official].state, this._hass.states[this._official].attributes]);
    const moved = live !== this._liveKey;
    this._liveKey = live;
    const listChanged = JSON.stringify(this._sensors) !== JSON.stringify(found);
    this._sensorKey = key;
    this._sensors = found;
    if (moved && this._data.mf) { this._mergeOfficial(); this._renderHours(); this._renderExtras(); }
    this._renderHero();
    this._renderHome();
    if (listChanged && this._loadedAt) this._loadHistory();
  }

  _moreInfo(entityId) {
    this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId } }));
  }

  _temp(id) {
    const st = this._hass.states[id];
    if (!st) return null;
    if (id.startsWith('climate.')) {
      const v = st.attributes.current_temperature;
      return typeof v === 'number' ? toC(v, this._hass.config.unit_system?.temperature) : null;
    }
    if (id.startsWith('weather.')) {
      const v = st.attributes.temperature;
      return typeof v === 'number' ? toC(v, st.attributes.temperature_unit) : null;
    }
    return toC(number(st), st.attributes.unit_of_measurement);
  }

  _measure(id, digits = 0) {
    if (id?.includes('|')) {
      const [entity, key] = id.split('|');
      const a = this._hass.states[entity]?.attributes;
      if (typeof a?.[key] !== 'number') return null;
      return `${nf(a[key], digits)} ${key === 'humidity' ? '%' : a[`${key}_unit`] || ''}`.trim();
    }
    const st = id && this._hass.states[id];
    const v = number(st);
    return v === null ? null : `${nf(v, digits)} ${st.attributes.unit_of_measurement || ''}`.trim();
  }

  /* ----- Ciel animé et lecture ----- */

  get _chain() { return [this._model, ...(this._model === 'mf' ? ['arome'] : []), 'ecmwf', 'icon', 'gfs']; }

  // AROME s'arrête après quelques jours : un autre modèle prend le relais au-delà.
  _source(time) {
    return this._chain.find((m) => this._at(m, 'temperature_2m', time) !== null) || null;
  }

  _get(key, time) {
    const m = this._source(time);
    return m ? this._at(m, key, time) : null;
  }

  _strip() {
    const any = this._data[this._model] || Object.values(this._data)[0];
    if (!any) return [];
    const list = this._day ? any.hourly.time.filter((t) => t.startsWith(this._day) && t >= this._now) : this._times(24);
    return list.filter((t) => this._source(t));
  }

  _tick(dt) {
    if (!this._playing) return;
    const max = this._list.length - 1;
    const next = Math.min(this._pos + dt * 2, max);
    this._go(next, true);
    if (next >= max) this._stopPlay();
  }

  _toggle() {
    if (this._playing) { this._stopPlay(); return; }
    if (!this._list?.length) return;
    if (this._pos >= this._list.length - 1) this._go(0);
    this._playing = true;
    this._playIcon();
    // Sans animation souhaitée, on avance heure par heure.
    if (still()) this._stepper = setInterval(() => this._tick(0.5), 900);
  }

  _stopPlay() {
    clearInterval(this._stepper);
    if (!this._playing) return;
    this._playing = false;
    this._playIcon();
  }

  _playIcon() {
    const p = this._playing;
    this._ui.play.setAttribute('aria-label', p ? 'Mettre en pause' : 'Lire les prévisions heure par heure');
    this._ui.play.replaceChildren(s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: p ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z' })));
  }

  _go(pos, playing) {
    const before = Math.round(this._pos);
    this._pos = pos;
    if (Math.round(pos) !== before || !playing) { this._renderHero(); this._markHour(true); } else this._paintSky();
  }

  _pick(day) {
    this._stopPlay();
    this._day = day;
    this._pos = 0;
    this._renderHours();
    this._renderDays();
    this._renderExtras();
    if (day) { const noon = this._list.findIndex((t) => t.slice(11, 13) === '12'); this._pos = Math.max(noon, 0); }
    this._renderHero();
    this._markHour(true);
    if (day) this._root.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
  }

  _paintSky(jump) {
    const list = this._list || [];
    if (!this._scene || !list.length) return;
    const t = list[Math.min(Math.round(this._pos), list.length - 1)];
    const { kind } = sky(this._get('weather_code', t) ?? NaN, true);
    const mm = this._get('precipitation', t) || 0;
    const d = Object.values(this._data)[0].daily;
    const i = Math.max(d.time.indexOf(t.slice(0, 10)), 0);
    const clock = (v, def) => (v ? Number(v.slice(11, 13)) + Number(v.slice(14, 16)) / 60 : def);
    const wet = ['drizzle', 'rain', 'heavy', 'sleet', 'storm'].includes(kind);
    const frac = this._pos === 0 && !this._day ? Number(new Date().toLocaleString('sv-SE', { timeZone: this._hass.config.time_zone }).slice(14, 16)) / 60 : this._pos - Math.round(this._pos);
    this._scene.set({
      time: Number(t.slice(11, 13)) + frac, rise: clock(d.sunrise?.[i], 7), set: clock(d.sunset?.[i], 19), cover: COVER[kind],
      rain: wet ? clamp((kind === 'drizzle' ? 0.14 : 0.3) + mm / 6) : 0, snow: kind === 'snow' ? clamp(0.45 + mm / 3) : kind === 'sleet' ? 0.25 : 0,
      fog: kind === 'fog' ? 1 : 0, storm: kind === 'storm' ? 1 : 0, wind: this._get('wind_speed_10m', t) ?? 10,
    }, jump);
  }

  _renderHero(jump) {
    const ui = this._ui;
    const f = this._sensors || {};
    const list = this._list || [];
    const i = Math.min(Math.round(this._pos), Math.max(list.length - 1, 0));
    const t = list[i];
    const live = !this._day && i === 0;
    const m = t ? this._source(t) : null;
    const label = this._models.find((x) => x.id === m)?.label;
    const get = (key) => (t ? this._get(key, t) : null);
    const measured = live && f.outdoor ? this._temp(f.outdoor) : null;
    const sk = sky(get('weather_code') ?? NaN, get('is_day') !== 0);

    ui.when.textContent = live ? 'Maintenant' : `${t.slice(0, 10) === this._now.slice(0, 10) ? 'Aujourd’hui' : cap(dayName(t))}, ${hourLabel(t)}`;
    ui.temp.textContent = measured !== null ? deg(measured, 1) : deg(get('temperature_2m'));
    ui.temp.disabled = measured === null;
    ui.what.textContent = t ? sk.text : this._failed ? 'Prévisions indisponibles' : 'Chargement…';
    ui.src.textContent = measured !== null ? this._config.outdoor_label || 'Dehors, mesuré à la maison' : label ? `Prévision ${label}` : '';
    ui.range.max = Math.max(list.length - 1, 1);
    ui.range.value = i;
    ui.range.disabled = ui.play.disabled = list.length < 2;
    ui.range.setAttribute('aria-valuetext', `${ui.when.textContent}, ${ui.temp.textContent}, ${ui.what.textContent}`);

    const own = (id, digits) => (live ? this._measure(id, digits) : null);
    const v = { feels: get('apparent_temperature'), hum: get('relative_humidity_2m'), wind: get('wind_speed_10m'), gust: get('wind_gusts_10m'), rain: get('precipitation'), dir: get('wind_direction_10m') };
    const d = Object.values(this._data)[0]?.daily;
    const di = d && t ? d.time.indexOf(t.slice(0, 10)) : -1;
    const time = (x) => (x ? x.slice(11, 16).replace(':', ' h ') : '–');
    const fact = (name, value, sub) => h('div', {}, h('dt', {}, name), h('dd', {}, value, h('small', {}, sub || '\u00a0')));
    const wind = own(f.wind);
    ui.facts.replaceChildren(
      fact('Ressenti', deg(v.feels)),
      fact('Pluie', own(f.rain, 1) ?? (v.rain === null ? '–' : v.rain < 0.1 && WET.includes(sk.kind) ? '< 0,1 mm' : `${nf(v.rain, 1)} mm`), 'sur une heure'),
      fact('Vent', wind ?? (v.wind === null ? '–' : `${nf(v.wind)} km/h`), compass(v.dir)),
      fact('Rafales', v.gust === null ? '–' : `${nf(v.gust)} km/h`),
      fact('Humidité', own(f.outdoorHumidity) ?? (v.hum === null ? '–' : `${nf(v.hum)} %`)),
      fact('Soleil', di >= 0 ? time(d.sunrise?.[di]) : '–', di >= 0 ? `coucher ${time(d.sunset?.[di])}` : ''));
    this._paintSky(jump);
  }

  _renderHome() {
    const rooms = this._sensors?.rooms || [];
    this._slots.home.replaceChildren(h('div', { class: 'head' }, h('h2', {}, 'À la maison')),
      rooms.length ? h('div', { class: 'rooms' }, rooms.map((r) => {
        const v = this._temp(r.id);
        const trend = r.id.startsWith('sensor.') ? this._trend(r.id, v) : null;
        const sub = [this._measure(r.humidity), this._measure(r.co2)].filter(Boolean);
        return h('button', { class: `room ${v === null ? 'off' : ''}`, type: 'button', onclick: () => this._moreInfo(r.id) },
          h('span', { class: 'n', title: r.name }, r.name),
          h('span', { class: 'v num' }, v === null ? 'Indisponible' : deg(v, 1), trend ? h('ha-icon', { icon: trend.icon, role: 'img', 'aria-label': trend.text, title: trend.text }) : null),
          h('span', { class: 'muted num' }, sub.join(', ') || '\u00a0'));
      })) : h('p', { class: 'muted' }, 'Aucun capteur de température trouvé. Choisis les pièces dans les réglages de la carte.'));
  }

  /* ----- Prévisions ----- */

  _empty(text) { return h('p', { class: 'muted' }, this._loading || !this._failed ? 'Chargement des prévisions…' : text); }

  _outlook(list) {
    const at = (t, i) => (i === 0 && !this._day ? 'en ce moment' : `vers ${hourLabel(t)}`);
    const wet = list.findIndex((t) => (this._get('precipitation', t) || 0) >= 0.2);
    const damp = list.findIndex((t) => WET.includes(sky(this._get('weather_code', t) ?? NaN).kind));
    let rain = damp < 0 ? 'Pas de pluie prévue' : `Quelques ${sky(this._get('weather_code', list[damp])).kind === 'snow' ? 'flocons' : 'gouttes'} possibles ${at(list[damp], damp)}`;
    if (wet >= 0) {
      const snow = sky(this._get('weather_code', list[wet]) ?? NaN).kind === 'snow';
      const total = list.reduce((n, t) => n + (this._get('precipitation', t) || 0), 0);
      rain = `${snow ? 'Neige' : 'Pluie'} ${at(list[wet], wet)}, ${nf(total, 1)} mm en tout`;
    }
    const temps = list.map((t) => this._get('temperature_2m', t));
    const low = temps.indexOf(Math.min(...temps));
    return `${rain}. ${temps[low] <= 1 ? `Risque de gel ${at(list[low], low)}, ${deg(temps[low])}.` : `Minimum ${deg(temps[low])}, maximum ${deg(Math.max(...temps))}.`}`;
  }

  _renderHours() {
    const list = this._list = this._strip();
    if (this._pos > list.length - 1) this._pos = 0;
    const title = this._day ? (this._day === this._now.slice(0, 10) ? 'Aujourd’hui' : cap(dayName(this._day))) : 'Prochaines 24 heures';
    this._slots.hours.replaceChildren(
      h('div', { class: 'head' }, h('div', {}, h('h2', {}, title), list.length ? h('p', { class: 'muted' }, this._outlook(list)) : null),
        this._day ? h('button', { class: 'link', type: 'button', onclick: () => this._pick(null) }, 'Revenir à maintenant') : null),
      list.length ? h('div', { class: 'hours', role: 'group', 'aria-label': 'Prévisions heure par heure' }, list.map((t, i) => {
        const day = this._get('is_day', t) !== 0;
        const sk = sky(this._get('weather_code', t) ?? NaN, day);
        const rain = this._get('precipitation', t);
        return h('button', { class: 'hour num', type: 'button', 'aria-pressed': 'false', onclick: () => { this._stopPlay(); this._go(i); } },
          h('span', { class: 'muted' }, i || this._day ? hourLabel(t) : 'Maint.'), h('span', { class: 'ic' }, symbol(sk.kind, day, sk.text)),
          h('b', {}, deg(this._get('temperature_2m', t))),
          h('span', { class: `r ${rain >= 0.1 ? 'wet' : ''}` }, rain >= 0.1 ? `${nf(rain, 1)} mm` : '\u00a0'));
      })) : this._empty('Les prévisions ne répondent pas pour le moment.'));
    this._markHour();
  }

  _markHour(scroll) {
    const box = this._slots.hours.querySelector('.hours');
    if (!box) return;
    const at = Math.round(this._pos);
    [...box.children].forEach((el, i) => el.setAttribute('aria-pressed', String(i === at)));
    const el = box.children[at];
    // On fait défiler la bande seulement, jamais la page.
    if (scroll && el) box.scrollTo({ left: el.offsetLeft - box.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2, behavior: still() ? 'auto' : 'smooth' });
  }

  _renderDays() {
    const today = this._now.slice(0, 10);
    const daily = (id) => this._data[id]?.daily;
    const value = (id, key, t) => { const d = daily(id); const k = d ? d.time.indexOf(t) : -1; const v = k < 0 ? null : d[key]?.[k]; return Number.isFinite(v) ? v : null; };
    const base = Object.values(this._data)[0]?.daily.time.filter((t) => t >= today) || [];
    const rows = base.map((t) => ({ t, m: this._chain.find((id) => value(id, 'temperature_2m_max', t) !== null && value(id, 'temperature_2m_min', t) !== null) })).filter((q) => q.m)
      .map((q) => ({ ...q, min: value(q.m, 'temperature_2m_min', q.t), max: value(q.m, 'temperature_2m_max', q.t) }));
    const el = this._slots.days;
    const title = h('div', { class: 'head' }, h('div', {}, h('h2', {}, 'Jour par jour'), h('p', { class: 'muted' }, 'Touche un jour pour voir ses heures.')));
    if (!rows.length) { el.replaceChildren(title, this._empty('Les prévisions ne répondent pas pour le moment.')); return; }
    const lo = Math.min(...rows.map((q) => q.min));
    const hi = Math.max(...rows.map((q) => q.max));
    const pct = (v) => ((v - lo) / (hi - lo || 1)) * 100;
    const relay = rows.find((q) => q.m !== rows[0].m);
    el.replaceChildren(title, h('div', {}, rows.map(({ t, m, min, max }) => {
      const sk = sky(value(m, 'weather_code', t) ?? NaN);
      const rain = value(m, 'precipitation_sum', t);
      const gust = value(m, 'wind_gusts_10m_max', t);
      const notes = [sk.text, rain >= 0.1 ? `${nf(rain, 1)} mm` : null, gust >= 40 ? `rafales ${nf(gust)} km/h` : null].filter(Boolean);
      return h('button', { class: 'day num', type: 'button', 'aria-pressed': String(this._day === t), onclick: () => this._pick(this._day === t ? null : t) },
        h('span', {}, t === today ? 'Aujourd’hui' : cap(dayName(t))), h('span', { class: 'ic' }, symbol(sk.kind, true, sk.text)),
        h('span', {}, h('span', { class: 'range' }, h('span', {}, deg(min)),
          h('span', { class: 'track' }, h('i', { style: `left:${pct(min)}%;width:${Math.max(pct(max) - pct(min), 3)}%;background:var(--s-arome)` })), h('span', {}, deg(max))),
        h('span', { class: 'muted' }, notes.join(', '))));
    })), ...(relay ? [h('p', { class: 'muted', style: 'margin-top:8px' }, `Prévision ${this._models.find((x) => x.id === rows[0].m).label}, puis ${this._models.find((x) => x.id === relay.m).label} à partir de ${dayName(relay.t)}.`)] : []));
  }

  /* ----- Conseil, pluie proche, air ----- */

  _renderExtras() {
    this._renderTips();
    this._renderRain();
    this._renderAir();
  }

  // Le jour choisi, sinon aujourd'hui, ou demain à partir de 20 h.
  get _target() {
    if (this._day) return this._day;
    const today = this._now.slice(0, 10);
    if (Number(this._now.slice(11, 13)) < 20) return today;
    return new Date(Date.parse(`${today}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
  }

  _dayWord(day) {
    const today = this._now.slice(0, 10);
    const gap = Math.round((Date.parse(day) - Date.parse(today)) / 864e5);
    return gap === 0 ? 'aujourd’hui' : gap === 1 ? 'demain' : dayName(day);
  }

  // Maximum d'une mesure de l'air sur un jour, avec son heure.
  _airMax(key, day) {
    const a = this._air;
    let best = null;
    a?.time.forEach((t, i) => {
      const v = a[key]?.[i];
      if (t.startsWith(day) && t >= this._now && Number.isFinite(v) && (!best || v > best.v)) best = { v, t };
    });
    return best;
  }

  _pollen(day) {
    const all = Object.entries(POLLENS).map(([key, [name, mid, high]]) => {
      const m = this._airMax(key, day);
      return m && { name, v: m.v, level: m.v < 1 ? 0 : m.v < mid ? 1 : m.v < high ? 2 : 3 };
    }).filter(Boolean).sort((a, b) => b.level - a.level || b.v - a.v);
    return all.length ? all : null;
  }

  _tips(day) {
    const any = Object.values(this._data)[0];
    const hours = any ? any.hourly.time.filter((t) => t.startsWith(day) && t >= this._now && this._source(t)) : [];
    const awake = hours.filter((t) => { const n = Number(t.slice(11, 13)); return n >= 7 && n <= 22; });
    if (!awake.length) return [];
    const list = (key, from = awake) => from.map((t) => this._get(key, t)).filter((v) => v !== null);
    const felt = list('apparent_temperature');
    const tips = [];
    if (felt.length) {
      const lo = Math.min(...felt);
      const hi = Math.max(...felt);
      // Le milieu de la journée ressentie : un matin froid compte autant qu'un après-midi doux.
      const mid = (lo + hi) / 2;
      const wear = hi >= 32 ? 'Reste au frais et bois souvent' : mid < 3 ? 'Gros manteau, bonnet et gants' : mid < 10 ? 'Manteau chaud' : mid < 16 ? 'Veste ou pull' : mid < 22 ? 'Tenue légère, avec une veste' : 'Tenue d’été';
      const range = Math.round(lo) === Math.round(hi) ? `ressenti autour de ${deg(lo)}` : `ressenti de ${deg(lo)} à ${deg(hi)}`;
      tips.push(['wear', wear, `${range}${hi - lo >= 10 && mid < 22 ? ', habille-toi en couches' : ''}.`]);
    }
    const span = (a) => (a.length === 1 ? `vers ${hourLabel(a[0])}` : `entre ${hourLabel(a[0])} et ${hourLabel(a[a.length - 1])}`);
    const gust = Math.max(0, ...list('wind_gusts_10m'));
    const snowy = awake.filter((t) => sky(this._get('weather_code', t) ?? NaN).kind === 'snow');
    const wet = awake.filter((t) => (this._get('precipitation', t) || 0) >= 0.2 && !snowy.includes(t));
    if (snowy.length) tips.push(['cold', 'Neige possible', `${span(snowy)}. Prudence sur la route.`]);
    if (wet.length) {
      const mm = wet.reduce((n, t) => n + this._get('precipitation', t), 0);
      tips.push(['rain', gust >= 50 ? 'Imperméable plutôt que parapluie' : 'Prends un parapluie', `pluie ${span(wet)}, ${nf(mm, 1)} mm.`]);
    } else if (!snowy.length) tips.push(['rain', 'Pas besoin de parapluie', 'aucune pluie notable prévue.']);
    const dawn = list('temperature_2m', hours.filter((t) => Number(t.slice(11, 13)) <= 9));
    if (dawn.length && Math.min(...dawn) <= 0.5) tips.push(['cold', 'Gel au petit matin', `${deg(Math.min(...dawn))}. Pense à dégivrer la voiture.`]);
    if (gust >= 50) tips.push(['wind', 'Vent fort', `rafales jusqu’à ${nf(gust)} km/h.`]);
    const uv = this._airMax('uv_index', day);
    if (uv && uv.v >= 2.5) tips.push(['sun', uv.v >= 5.5 ? 'Crème solaire, chapeau et lunettes' : 'Crème solaire et lunettes', `UV ${nf(uv.v)} vers ${hourLabel(uv.t)}.`]);
    const aqi = this._airMax('european_aqi', day);
    if (aqi && aqi.v > 60) tips.push(['air', 'Air de mauvaise qualité', 'évite le sport intense dehors.']);
    const pollen = this._pollen(day)?.filter((q) => q.level === 3);
    if (pollen?.length) tips.push(['air', 'Pollens élevés', `${pollen.map((q) => q.name).join(', ')}.`]);
    return tips;
  }

  _renderTips() {
    const day = this._target;
    const tips = this._tips(day);
    const art = {
      wear: 'M8 3L3 7l3 4 2-1v11h8V10l2 1 3-4-5-4a4 4 0 0 1-8 0z', rain: 'M12 3v1M3 13a9 9 0 0 1 18 0zM12 13v6a2 2 0 0 1-4 0', cold: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5',
      wind: 'M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3M3 19h6', sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.400M17.6 17.600L19 19M19 5l-1.4 1.400M6.4 17.600L5 19', air: 'M5 20c0-9 5-14 15-15 0 10-5 14-12 14M5 20c2-5 5-8 9-10',
    };
    this._slots.tips.replaceChildren(h('div', { class: 'head' }, h('h2', {}, `Conseil pour ${this._dayWord(day)}`)),
      tips.length ? h('ul', { class: 'tips num' }, tips.map(([kind, lead, rest]) => h('li', {}, s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: art[kind] })), h('span', {}, h('b', {}, lead), ` : ${rest}`))))
        : this._empty('Pas assez de prévisions pour un conseil.'));
  }

  _renderRain() {
    const el = this._slots.rain;
    const title = h('h2', {}, 'Pluie dans les 2 heures');
    const now = new Date().toLocaleString('sv-SE', { timeZone: this._hass.config.time_zone }).replace(' ', 'T').slice(0, 16);
    const d = this._quarters;
    // Chaque valeur est le cumul du quart d'heure qui se termine à l'heure indiquée.
    const list = d ? d.time.map((t, i) => ({ t, mm: d.precipitation[i] })).filter((q) => q.t > now && Number.isFinite(q.mm)).slice(0, 8) : [];
    if (list.length < 4) { el.replaceChildren(title, h('p', { class: 'muted' }, this._extrasDone ? 'La prévision par quart d’heure ne répond pas pour le moment.' : 'Chargement…')); return; }
    const clock = (t) => `${Number(t.slice(11, 13))} h ${t.slice(14, 16)}`;
    const start = (i) => (i === 0 ? now : list[i - 1].t);
    const wet = (q) => q.mm >= 0.1;
    const first = list.findIndex(wet);
    let text;
    if (first < 0) text = list.some((q) => q.mm > 0) ? 'Quelques gouttes tout au plus.' : 'Pas de pluie prévue.';
    else {
      const dry = list.findIndex((q, i) => i > first && !wet(q));
      const end = dry < 0 ? 'et elle devrait durer' : `accalmie vers ${clock(start(dry))}`;
      text = first === 0 ? `Pluie en ce moment, ${end}.` : `Pluie vers ${clock(start(first))}, ${end}.`;
    }
    const max = Math.max(1, ...list.map((q) => q.mm));
    el.replaceChildren(title, h('p', {}, text), h('div', { class: 'quarters num', role: 'img', 'aria-label': `Pluie par quart d’heure : ${list.map((q, i) => `${clock(start(i))}, ${nf(q.mm, 1)} millimètre`).join(' ; ')}` },
      list.map((q, i) => h('div', { title: `${clock(start(i))} à ${clock(q.t)} : ${nf(q.mm, 1)} mm` },
        h('span', { class: 'col' }, h('i', { style: `height:${q.mm > 0 ? Math.max((q.mm / max) * 100, 6) : 0}%` })), i === 0 ? 'Maint.' : i % 2 ? '\u00a0' : clock(start(i)).replace(' h ', 'h')))),
    h('p', { class: 'muted' }, first < 0 ? `Prévision ${d.source}, par quart d’heure.` : `Jusqu’à ${nf(Math.max(...list.map((q) => q.mm)), 1)} mm par quart d’heure, prévision ${d.source}.`));
  }

  _renderAir() {
    const el = this._slots.air;
    const day = this._target;
    const title = h('div', { class: 'head' }, h('h2', {}, `Air, UV et pollens ${this._dayWord(day)}`));
    const aqi = this._airMax('european_aqi', day);
    const uv = this._airMax('uv_index', day);
    const pollen = this._pollen(day);
    if (!aqi && !uv && !pollen) { el.replaceChildren(title, h('p', { class: 'muted' }, !this._extrasDone ? 'Chargement…' : this._air ? 'Pas de prévision de l’air au-delà de 4 jours.' : 'La qualité de l’air ne répond pas pour le moment.')); return; }
    const C = ['#0aac23', '#fbb315', '#f18a59', '#dc3c3d'];
    const item = (name, word, share, color, note) => h('div', {}, h('dt', {}, name), h('dd', {}, h('strong', {}, word),
      h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${clamp(share, 0.03) * 100}%;background:${color}` })), h('span', { class: 'muted' }, note)));
    const items = [];
    if (aqi) {
      const k = [20, 40, 60, 80, 100].filter((x) => aqi.v > x).length;
      items.push(item('Qualité de l’air', ['Bonne', 'Correcte', 'Moyenne', 'Mauvaise', 'Très mauvaise', 'Extrêmement mauvaise'][k], aqi.v / 100, C[[0, 0, 1, 2, 3, 3][k]], `Indice européen ${nf(aqi.v)} au plus haut, vers ${hourLabel(aqi.t)}`));
    }
    if (uv) {
      const n = Math.round(uv.v);
      const k = [3, 6, 8, 11].filter((x) => n >= x).length;
      items.push(item('UV', ['Faible', 'Modéré', 'Élevé', 'Très élevé', 'Extrême'][k], uv.v / 11, C[[0, 1, 2, 3, 3][k]], n ? `Indice ${n} au plus haut, vers ${hourLabel(uv.t)}` : 'Indice 0'));
    }
    if (pollen) {
      const top = pollen[0].level;
      const names = pollen.filter((q) => q.level === top && top > 0).map((q) => q.name).join(', ');
      items.push(item('Pollens', ['Rien à signaler', 'Faibles', 'Moyens', 'Élevés'][top], top / 3, C[top], `${names ? `${cap(names)}. ` : ''}Le cyprès n’est pas mesuré.`));
    }
    el.replaceChildren(title, h('dl', { class: 'airs num' }, items));
  }

  _renderChart() {
    const box = this._slots.chart;
    const W = box.clientWidth;
    this._chartWidth = W;
    const head = h('div', { class: 'head' }, h('h2', {}, 'Comparaison des modèles'),
      this._segment('Durée', [{ id: 48, label: '48 h' }, { id: 168, label: '7 jours' }], this._span, (n) => { this._span = n; this._renderChart(); }));
    const times = this._times(this._span);
    const series = this._models.map((m) => ({ ...m, v: times.map((t) => this._at(m.id, 'temperature_2m', t)) })).filter((x) => x.v.some((v) => v !== null));
    if (!series.length || times.length < 2) { box.replaceChildren(head, this._empty('Aucun modèle ne répond pour le moment.')); return; }
    if (!W) { box.replaceChildren(head); return; }

    const HT = 210; const HR = 74; const L = 34; const R = 8; const T = 10;
    const x = (i) => L + (i / (times.length - 1)) * (W - L - R);
    const vals = series.flatMap((q) => q.v).filter((v) => v !== null);
    const step = Math.max(...vals) - Math.min(...vals) > 16 ? 5 : 2;
    const lo = Math.floor(Math.min(...vals) / step) * step;
    const hi = Math.max(Math.ceil(Math.max(...vals) / step) * step, lo + step);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (HT - T - 24);
    const path = (v) => { let d = ''; let pen = false; v.forEach((p, i) => { if (p === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p).toFixed(1)}`; pen = true; }); return d; };

    const yt = []; for (let v = lo; v <= hi; v += step) yt.push(v);
    const every = this._span === 48 ? (W < 420 ? 12 : 6) : 24;
    const xt = times.map((t, i) => ({ t, i })).filter(({ t }) => Number(t.slice(11, 13)) % every === 0);
    const xText = ({ t }) => (t.slice(11, 13) === '00' ? cap(dayName(t, 'short').replace('.', '')) : hourLabel(t));
    const grid = (height) => xt.filter(({ t }) => t.slice(11, 13) === '00').map(({ i }) => s('line', { x1: x(i), x2: x(i), y1: T, y2: height - 24, stroke: 'var(--line)' }));
    const cross = () => s('line', { y1: 0, y2: HT - 24, stroke: 'var(--ink2)', visibility: 'hidden' });
    const c1 = cross();
    const order = [...series].sort((a, b) => (a.id === this._model) - (b.id === this._model));
    const svg = s('svg', { viewBox: `0 0 ${W} ${HT}`, height: HT, 'aria-hidden': 'true' },
      yt.map((v) => [s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }), s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, `${v}°`)]),
      grid(HT), xt.filter(({ i }) => x(i) < W - 24).map((q) => s('text', { x: x(q.i), y: HT - 6, 'text-anchor': 'middle' }, xText(q))),
      order.map((q) => s('path', { d: path(q.v), fill: 'none', stroke: `var(--s-${q.id})`, 'stroke-width': q.id === this._model ? 3 : 2, 'stroke-linejoin': 'round' })), c1);

    const sel = this._models.find((m) => m.id === this._model);
    const rain = times.map((t) => this._at(this._model, 'precipitation', t));
    const rmax = Math.max(2, ...rain.map((v) => v || 0));
    const ry = (v) => HR - 4 - (v / rmax) * (HR - 18);
    const bw = Math.max((W - L - R) / times.length - (this._span === 48 ? 2 : 0.5), 1);
    const c2 = s('line', { y1: 0, y2: HR - 4, stroke: 'var(--ink2)', visibility: 'hidden' });
    const bars = s('svg', { viewBox: `0 0 ${W} ${HR}`, height: HR, 'aria-hidden': 'true' },
      s('line', { x1: L, x2: W - R, y1: HR - 4, y2: HR - 4, stroke: 'var(--line)' }), s('text', { x: L - 6, y: 18, 'text-anchor': 'end' }, nf(rmax, rmax < 10 ? 1 : 0)), s('text', { x: L - 6, y: HR - 2, 'text-anchor': 'end' }, '0'),
      rain.map((v, i) => (v > 0 ? s('rect', { x: Math.max(L, x(i) - bw / 2), y: ry(v), width: bw, height: HR - 4 - ry(v), rx: Math.min(2, bw / 3), fill: `var(--s-${sel.id})` }) : null)), c2);

    const tip = h('div', { class: 'tip num', hidden: true });
    let at = 0;
    const show = (i) => {
      at = Math.min(Math.max(i, 0), times.length - 1);
      for (const c of [c1, c2]) { c.setAttribute('x1', x(at)); c.setAttribute('x2', x(at)); c.setAttribute('visibility', 'visible'); }
      tip.replaceChildren(h('p', {}, `${cap(dayName(times[at]))}, ${hourLabel(times[at])}`),
        ...series.map((q) => h('div', {}, h('i', { style: `background:var(--s-${q.id})` }), h('b', {}, deg(q.v[at], 1)), q.label)),
        h('div', {}, h('b', {}, `${nf(rain[at], 1)} mm`), 'pluie'));
      tip.hidden = false;
      const w = tip.offsetWidth;
      tip.style.left = `${x(at) + 12 + w > W ? Math.max(x(at) - w - 12, 0) : x(at) + 12}px`;
    };
    const hide = () => { tip.hidden = true; for (const c of [c1, c2]) c.setAttribute('visibility', 'hidden'); };
    const move = (e) => show(Math.round(((e.clientX - plot.getBoundingClientRect().left - L) / (W - L - R)) * (times.length - 1)));
    const plot = h('div', {
      class: 'plot', tabindex: '0', role: 'group', 'aria-label': 'Courbes de température par modèle. Flèches gauche et droite pour lire les valeurs.',
      onpointermove: move, onpointerdown: move, onpointerleave: hide, onfocus: () => show(at), onblur: hide,
      onkeydown: (e) => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (k) { e.preventDefault(); show(at + k); } },
    }, svg, h('p', { class: 'sub' }, `Pluie en mm par heure, ${sel.label}`), bars, tip);

    const open = box.querySelector('details')?.open;
    box.replaceChildren(head,
      h('div', { class: 'legend' }, series.map((q) => h('span', { class: 'key' }, h('i', { style: `background:var(--s-${q.id})` }), q.label))), plot,
      h('details', { open }, h('summary', {}, 'Voir les valeurs'), h('div', { class: 'scroll' }, h('table', { class: 'num' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Heure'), series.map((q) => h('th', {}, q.label)), h('th', {}, `Pluie ${sel.label}`))),
        h('tbody', {}, times.map((t, i) => ({ t, i })).filter(({ i }) => i % 3 === 0).map(({ t, i }) => h('tr', {}, h('td', {}, `${cap(dayName(t, 'short'))} ${hourLabel(t)}`),
          series.map((q) => h('td', {}, deg(q.v[i], 1))), h('td', {}, `${nf(rain[i], 1)} mm`))))))));
  }

  /* ----- Windy ----- */

  _windyUrl() {
    const { lat, lon } = this._place;
    const q = new URLSearchParams({
      type: 'map', location: 'coordinates', metricTemp: '°C', metricRain: 'mm', metricWind: 'km/h', lat, lon, detailLat: lat, detailLon: lon, lang: 'fr',
      zoom: 7, overlay: this._layer, level: 'surface', marker: 'true', message: 'true', play: 'true',
    });
    // Le radar et le satellite sont des observations : aucun modèle à préciser.
    if (!['radar', 'satellite'].includes(this._layer)) q.set('product', this._models.find((m) => m.id === this._model).windy);
    return `https://embed.windy.com/embed.html?${q}`;
  }

  _frame(name, cls, title, url) {
    // L'iframe est conservée tant que son adresse ne change pas, pour ne pas recharger la carte.
    if (!this._frames[name]) this._frames[name] = h('iframe', { class: cls, title, loading: 'lazy', allowfullscreen: true });
    if (this._frames[name].getAttribute('src') !== url) this._frames[name].setAttribute('src', url);
    return this._frames[name];
  }

  _renderWindy() {
    const label = this._models.find((m) => m.id === this._model).label;
    const observed = ['radar', 'satellite'].includes(this._layer);
    const place = (el, head, frame) => {
      if (frame.parentNode === el) { while (el.firstChild !== frame) el.firstChild.remove(); el.prepend(head); } else el.replaceChildren(head, frame);
    };
    place(this._slots.map, h('div', { class: 'head' }, h('h2', {}, observed ? 'Carte animée Windy' : `Carte animée Windy, modèle ${label}`),
      this._segment('Couche de la carte', LAYERS, this._layer, (id) => { this._layer = id; this._renderWindy(); })),
    this._frame('map', 'map', 'Carte météo Windy', this._windyUrl()));
  }
}

if (globalThis.customElements && !customElements.get('meteo-domicile')) {
  customElements.define('meteo-domicile', MeteoDomicile);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'meteo-domicile', name: 'Météo domicile', description: 'Capteurs de la maison, modèles météo et carte Windy.' });
  console.info(`Météo domicile ${VERSION}`);
}
