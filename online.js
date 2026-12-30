/* NF Performance — cliente online: Hoy, calendario, entreno y ficha.
 * Se carga antes que app.js y usa sus utilidades solo dentro de funciones.
 * Anotar no pasa por act(): lo escrito se ve al momento, se guarda en el móvil y se envía cuando hay conexión. */
'use strict';

/* =========================================================================
 * FORMATOS (también los usa online-admin.js)
 * ========================================================================= */
const STATES = {
  hecho: { l: 'Hecho', c: 'ok', m: '✓' }, pendiente: { l: 'Pendiente', c: '', m: '○' },
  atrasado: { l: 'Atrasado', c: 'warn', m: '!' }, saltado: { l: 'Saltado', c: 'closed', m: '–' },
};
const LEVELS = { iniciacion: 'Iniciación', intermedio: 'Intermedio', avanzado: 'Avanzado' };
const EQUIPMENT = { mancuernas: 'Mancuernas', maquina: 'Máquina', barra: 'Barra', polea: 'Polea', goma: 'Goma', kettlebell: 'Kettlebell', sin_material: 'Sin material', otro: 'Otro' };
const ZONES = { pierna: 'Pierna', gluteo: 'Glúteo', pecho: 'Pecho', espalda: 'Espalda', hombro: 'Hombro', brazo: 'Brazo', core: 'Core', cuerpo_entero: 'Cuerpo entero' };
const KINDS = { fuerza: 'Fuerza', funcional: 'Funcional', core: 'Core', movilidad: 'Movilidad', cardio: 'Cardio' };
const MEASURES = { peso_reps: 'Kilos y repeticiones', reps: 'Solo repeticiones', tiempo: 'Tiempo', distancia_tiempo: 'Distancia y tiempo' };
/** Casillas de cada tipo de ejercicio: [nombre, unidad, nombre para el lector de pantalla]. */
const SET_FIELDS = {
  peso_reps: [['reps', 'reps', 'repeticiones'], ['kilos', 'kg', 'kilos']],
  reps: [['reps', 'reps', 'repeticiones']],
  tiempo: [['min', 'min', 'minutos'], ['seg', 'seg', 'segundos']],
  distancia_tiempo: [['meters', 'metros', 'metros'], ['min', 'min', 'minutos'], ['seg', 'seg', 'segundos']],
};
const SET_MAX = { reps: 1000, kilos: 1000, seconds: 86400, meters: 300000 };
const numES = n => Number(n).toLocaleString('es-ES', { maximumFractionDigits: 2 });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const fmtSec = s => s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)}:${pad(s % 60)} min` : `${s / 60} min`;
const fmtMeters = m => m >= 1000 ? `${numES(m / 1000)} km` : `${m} m`;
/** Una serie en texto: «12 × 10 kg», «45 s», «5 km en 28 min». */
function fmtSet(s) {
  if (!s) return '';
  const a = [];
  if (s.reps != null) a.push(s.kilos != null ? `${s.reps} × ${numES(s.kilos)} kg` : `${s.reps} reps`);
  else if (s.kilos != null) a.push(`${numES(s.kilos)} kg`);
  if (s.meters != null) a.push(fmtMeters(s.meters));
  if (s.seconds != null) a.push(fmtSec(s.seconds));
  return a.join(' en ');
}
/** Igual que fmtSet, pero junta las series iguales: «3 × (12 × 10 kg)». */
function fmtSets(sets) {
  const out = [];
  for (const t of sets.map(fmtSet)) {
    const last = out[out.length - 1];
    if (last?.t === t) last.n++; else out.push({ t, n: 1 });
  }
  return out.map(x => x.n > 1 ? `${x.n} series de ${x.t || '…'}` : x.t || '…').join(' · ');
}
/** Valor de una casilla a partir de la serie guardada (los segundos se escriben como minutos y segundos). */
const partOf = (s, k) => !s ? null : k === 'min' ? (s.seconds == null ? null : Math.floor(s.seconds / 60)) : k === 'seg' ? (s.seconds == null ? null : s.seconds % 60) : s[k];
/** De lo tecleado a una serie. Vacío = sin dato. Lanza un mensaje claro si no es un número válido. */
function readSet(get, measure) {
  const n = {}, out = { reps: null, kilos: null, seconds: null, meters: null };
  for (const [k, , label] of SET_FIELDS[measure]) {
    const t = String(get(k) ?? '').trim().replace(',', '.');
    if (t === '') { n[k] = null; continue; }
    n[k] = Number(t);
    if (!Number.isFinite(n[k]) || n[k] < 0 || (k !== 'kilos' && !Number.isInteger(n[k]))) throw new Error(`Revisa ${label}: «${get(k)}» no es válido`);
  }
  for (const k of ['reps', 'kilos', 'meters']) if (n[k] != null) out[k] = n[k];
  if (n.min != null || n.seg != null) out.seconds = (n.min || 0) * 60 + (n.seg || 0);
  for (const k in SET_MAX) if (out[k] > SET_MAX[k]) throw new Error('Ese número es demasiado grande. Revísalo');
  return out;
}
const emptySet = s => ['reps', 'kilos', 'seconds', 'meters'].every(k => s[k] == null);
const stateBadge = h => `<span class="badge ${STATES[h.state].c}">${STATES[h.state].l}</span>`;
const headMeta = h => [plural(h.items, 'ejercicio', 'ejercicios'), h.minutes ? `unos ${h.minutes} min` : ''].filter(Boolean).join(' · ');
/** Ficha de un ejercicio. El vídeo solo se carga al pulsar: hasta entonces no se conecta con YouTube. */
function exerciseHTML(e) {
  const part = (t, v) => v ? `<h3>${t}</h3><p class="pre">${esc(v)}</p>` : '';
  return `<p>${[KINDS[e.kind], EQUIPMENT[e.equipment], ZONES[e.zone]].map(t => `<span class="badge">${t}</span>`).join(' ')}</p>
    ${/^[\w-]{11}$/.test(e.youtube || '') ? `<div class="video"><button type="button" class="btn gold" data-act="on-video" data-v="${e.youtube}">${icon('play')} Ver el vídeo</button></div>` : ''}
    ${part('Qué es', e.what)}${part('Cómo se hace', e.how)}${part('Recomendaciones', e.tips)}${part('Errores habituales', e.mistakes)}`;
}

/* =========================================================================
 * GUARDADO EN EL MÓVIL Y ENVÍO
 * ========================================================================= */
/** localStorage; si no se puede usar (modo privado, sin espacio), memoria. */
const disk = {
  mem: new Map(),
  get(k) { if (this.mem.has(k)) return this.mem.get(k); try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); this.mem.delete(k); } catch { this.mem.set(k, v); } },
  del(k) { this.mem.delete(k); try { localStorage.removeItem(k); } catch { /* sin acceso */ } },
};
const LAST_KEY = 'nf-online-ultimo';
const O = {
  uid: null, heads: [], full: {}, draft: { v: {}, add: {} }, id: null, from: 'hoy', month: null, day: null,
  hist: [], flushing: null, stuck: false, timer: null, coming: false, loaded: false,
};
const newId = () => crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
const readQ = (uid = authUser?.id) => disk.get(`nf-cola:${uid}`) || [];
const saveQ = (q, uid = authUser?.id) => q.length ? disk.set(`nf-cola:${uid}`, q) : disk.del(`nf-cola:${uid}`);

/** Prepara la memoria para la persona que ha entrado (en un móvil pueden entrar varias). */
function own() {
  const uid = authUser?.id;
  if (O.uid === uid) return;
  const d = disk.get(`nf-online:${uid}`);
  Object.assign(O, { uid, heads: d?.heads || [], full: d?.full || {}, draft: disk.get(`nf-borrador:${uid}`) || { v: {}, add: {} }, id: null, from: 'hoy', hist: [], loaded: !!d, stuck: readQ(uid).length > 0 });
}
const saveDraft = () => disk.set(`nf-borrador:${O.uid}`, O.draft);
/** Copia para seguir sin cobertura: lo de hace dos semanas en adelante. Las lesiones no se guardan en el móvil. */
function persist() {
  if (!S.online || !O.uid || O.uid !== authUser?.id) return;
  const min = addDays(todayISO(), -14), full = {};
  for (const [k, w] of Object.entries(O.full)) if (w.date >= min || k === O.id) full[k] = w;
  const u = me();
  disk.set(`nf-online:${O.uid}`, { me: { ...S.online, injuries: undefined }, user: { id: u.id, name: u.name, email: u.email, role: u.role, active: true, fixedSlots: [] },
    settings: S.settings, heads: O.heads.filter(h => h.date >= addDays(todayISO(), -45)), full });
  disk.set(LAST_KEY, O.uid);
}
/** Al salir de la cuenta: fuera la copia. Lo que falte por enviar se queda para cuando vuelva a entrar. */
function forgetSaved() {
  clearTimeout(O.timer); ui.offline = false;
  if (O.uid) {
    disk.del(`nf-online:${O.uid}`);
    for (const k of Object.keys(O.draft.v)) if (k.endsWith('.discomfort')) delete O.draft.v[k];   // salud: ni a medio escribir
    saveDraft();
  }
  disk.del(LAST_KEY);
  Object.assign(O, { uid: null, heads: [], full: {}, hist: [], id: null, loaded: false, stuck: false });
}

const naturalState = w => w.done_on ? 'hecho' : w.date < todayISO() ? 'atrasado' : 'pendiente';
const allResults = w => w.list.flatMap(i => [...i.sets.map(s => s.result).filter(Boolean), ...i.extras]);
/** Aplica una anotación a un entreno (completo o solo su resumen). Repetirla no cambia nada. */
function applyOp(w, { f, a }) {
  const it = w.list?.find(i => i.id === a.p_item);
  if (f === 'log_set') {
    const r = { id: a.p_id, reps: a.p_reps, kilos: a.p_kilos, seconds: a.p_seconds, meters: a.p_meters };
    const s = a.p_set && it?.sets.find(x => x.id === a.p_set);
    if (s) s.result = r;
    else if (it && !a.p_set) { const n = it.extras.findIndex(x => x.id === r.id); if (n < 0) it.extras.push(r); else it.extras[n] = r; }
    w.started = true;
    if (w.state === 'saltado') w.state = naturalState(w);
  } else if (f === 'unlog_set' && w.list) {
    for (const i of w.list) {
      i.sets.forEach(s => { if (s.result && (s.result.id === a.p_id || s.id === a.p_set)) s.result = null; });
      i.extras = i.extras.filter(x => x.id !== a.p_id);
    }
    w.started = allResults(w).length > 0;
  } else if (f === 'note_item' && it) it.client_note = a.p_text || null;
  else if (f === 'finish_workout') Object.assign(w, { state: 'hecho', done_on: w.done_on || toISO(new Date(a.p_at)), effort: a.p_effort, comment: a.p_comment, discomfort: a.p_discomfort });
  else if (f === 'skip_workout') w.state = 'saltado';
  else if (f === 'unskip_workout' && w.state === 'saltado') w.state = naturalState(w);
}
/** Vuelve a poner encima de lo que llega del servidor lo que aún no se le ha enviado, o se envió mientras respondía. */
function overlay(list, before, from) {
  const ops = [...before, ...O.hist.slice(from)];
  for (const w of list) for (const op of ops) if (op.w === w.id) applyOp(w, op);
}

/** Apunta una acción: se ve ya, se guarda en el móvil y se intenta enviar. */
function put(f, w, args = {}) {
  const op = { k: newId(), f, w, a: { p_workout: w, ...args } };
  saveQ([...readQ(), op]); O.hist.push(op);
  if (O.full[w]) applyOp(O.full[w], op);
  O.heads.filter(h => h.id === w).forEach(h => applyOp(h, op));
}
const send = () => { persist(); flush(); };

/** Envía la cola en orden. Se descarta (y se avisa) solo lo que el servidor rechaza; con cualquier otro fallo se reintenta. */
function flush() {
  if (!O.flushing) O.flushing = drain().finally(() => { O.flushing = null; paintSync(); });
  return O.flushing;
}
async function drain() {
  const uid = authUser?.id, bad = [];
  clearTimeout(O.timer);
  while (uid && authUser?.id === uid) {
    const op = readQ(uid)[0];
    if (!op) { O.stuck = false; break; }
    let error;
    try { ({ error } = await Promise.race([sb.rpc(op.f, op.a), new Promise((_, no) => setTimeout(() => no(new Error('tiempo agotado')), 20000))])); } catch (e) { error = e; }
    if (authUser?.id !== uid) return;
    if (error && !/^(P0001|22|23)/.test(error.code || '')) { O.stuck = true; O.timer = setTimeout(ui.offline ? comeBack : flush, 20000); break; }
    saveQ(readQ(uid).filter(x => x.k !== op.k), uid);
    if (error) { console.error(error); bad.push(errMsg(error)); }
  }
  if (!bad.length) return;
  toast(`No se ha podido guardar algo de lo anotado: ${[...new Set(bad)].join('. ')}`, 'error');
  if (LOADERS[ui.view] && ONLINE_VIEWS[ui.view]) { await loadView(); render(); }
}
const syncText = () => {
  const n = readQ().length;
  return ui.offline && !n ? 'Sin conexión. Ves la última copia guardada en este móvil.'
    : O.stuck && n ? `Sin conexión: ${plural(n, 'anotación guardada', 'anotaciones guardadas')} en este móvil. Se ${n === 1 ? 'enviará sola' : 'enviarán solas'} cuando vuelva.` : '';
};
const syncHTML = () => `<div id="sync" class="sync" role="status">${syncText()}</div>`;
function paintSync() { const el = $('#sync'); if (el && el.textContent !== syncText()) el.textContent = syncText(); }

/** ¿Ha fallado la sesión solo por la conexión? (entonces no hay que echar a nadie) */
const netAuth = e => e?.name === 'AuthRetryableFetchError' || isNet(e);
/** Tras entrar en la app: enviar lo que quedara pendiente. */
function startOnline() { if (!S.online) return; own(); persist(); flush(); }
/** Al volver a la app o recuperar la conexión. No bloquea ni avisa de errores: puede estar a mitad de un entreno. */
async function comeBack() {
  if (O.coming || !authUser) return;
  O.coming = true;
  try {
    if (ui.offline) {
      const { data, error } = await sb.auth.getSession();
      if (!data?.session) {
        if (!error || !netAuth(error)) { ui.offline = false; authUser = null; ui.ready = false; S.online = null; render(); }   // la sesión ha caducado de verdad
        return;
      }
      const p = must(await sb.from('profiles').select('active').eq('id', authUser.id).maybeSingle());
      if (!p?.active) { ui.offline = false; ui.noAccess = true; render(); return; }
    }
    await flush();
    if (busy || ($('#modal').open && !ONLINE_VIEWS[ui.view])) return;
    await refresh();
    if (await ensureWeeks()) await refresh();
    ui.offline = false;
    await loadView();
    persist(); render();
  } catch (e) {
    if (!isNet(e)) console.error(e);
    O.stuck = true; clearTimeout(O.timer); O.timer = setTimeout(comeBack, 30000); paintSync();
  } finally {
    O.coming = false;
    if (ui.offline && authUser) { clearTimeout(O.timer); O.timer = setTimeout(comeBack, 20000); }   // aún con la copia: se vuelve a probar
  }
}
/** Sin cobertura al abrir la app: se entra con la copia del móvil. Devuelve false si no hay copia. */
function openSaved() {
  const uid = authUser?.id || disk.get(LAST_KEY), d = uid && disk.get(`nf-online:${uid}`);
  if (!d?.me) return false;
  authUser = authUser || { id: uid };
  S.online = d.me; S.users = [d.user]; S.settings = d.settings;
  ui.offline = true; ui.ready = true; ui.view = 'hoy';
  own(); render();
  O.timer = setTimeout(comeBack, 15000);
  return true;
}
/** Cerrar la sesión también sin cobertura: signOut() necesita al servidor y, si no contesta, deja la cuenta abierta en el móvil. */
async function signOutHere() {
  const late = new Promise(ok => setTimeout(() => ok({ error: true }), 8000));
  const { error } = navigator.onLine ? await Promise.race([sb.auth.signOut(), late]).catch(() => ({ error: true })) : { error: true };
  if (error) await sb.auth._removeSession();   // privada, pero la librería está fijada en vendor/ (2.49.4); avisa con SIGNED_OUT
}
/** Antes de salir de la cuenta: intentar enviar lo pendiente y, si no se puede, avisar. */
async function leaveQueue() {
  if (!S.online || !readQ().length) return true;
  await flush();
  const n = readQ().length;
  return !n || await ask(`Hay ${plural(n, 'anotación', 'anotaciones')} sin enviar por falta de conexión. Se ${n === 1 ? 'queda' : 'quedan'} en este móvil y se ${n === 1 ? 'enviará' : 'enviarán'} cuando vuelvas a entrar en tu cuenta.`, { ok: 'Salir', cancel: 'Quedarme' }) === true;
}

/* =========================================================================
 * CARGA
 * ========================================================================= */
async function loadHeads(from, to) {
  own();
  const before = readQ(), n = O.hist.length;
  try {
    const rows = await rpc('my_workouts', { p_from: from, p_to: to });
    overlay(rows, before, n);
    O.heads = [...O.heads.filter(h => h.date < from || h.date > to), ...rows];
    O.loaded = true; persist();
  } catch (e) { if (!isNet(e) || !O.loaded) throw e; O.stuck = true; }
}
async function loadFull(id) {
  own();
  const before = readQ(), n = O.hist.length;
  try {
    const w = await rpc('my_workout', { p_id: id });
    if (!w) { delete O.full[id]; O.heads = O.heads.filter(h => h.id !== id); persist(); throw new Error('Este entreno ya no está disponible'); }
    w.at = Date.now(); overlay([w], before, n);
    O.full[id] = w; persist();
  } catch (e) { if (!isNet(e) || !O.full[id]) throw e; O.stuck = true; }
}
/** Deja preparados los entrenos de la semana, para poder hacerlos sin cobertura. */
async function prefetch() {
  for (const h of O.heads.filter(x => x.date >= mondayOf(todayISO()) && x.state !== 'hecho' && x.id !== O.id && Date.now() - (O.full[x.id]?.at || 0) > 6e5)) {
    try { await loadFull(h.id); } catch { return; }
  }
}
const ONLINE_LOADERS = {
  async hoy() { const m = mondayOf(todayISO()); await loadHeads(m, addDays(m, 6)); prefetch(); },
  async calendario() { const m = mondayOf(O.month || monthOf(todayISO())); await loadHeads(m, addDays(m, 41)); },
  async entreno() { if (O.id) await loadFull(O.id); },
};

/* =========================================================================
 * PANTALLAS
 * ========================================================================= */
const byDate = (a, b) => a.date.localeCompare(b.date);
function headCard(h, { day = true } = {}) {
  return `<button class="wcard card" data-act="on-open" data-id="${h.id}"><span class="grow">${day ? `<span class="small muted">${cap(fmtDate(h.date))}</span>` : ''}<b>${esc(h.title)}</b>
    <span class="small muted">${headMeta(h)}${h.reply ? ' · Tienes respuesta' : ''}</span></span>${stateBadge(h)}${icon('chevron')}</button>`;
}
const curWorkout = () => O.full[O.id];
const dkey = (sid, k) => `${sid}.${k}`;

/** Fila de una serie: «hecho» manda sobre «previsto», y lo que se está tecleando manda sobre los dos. */
function setRow(it, s, n, extra) {
  const r = extra ? s.result : s.result, done = !!r, plan = extra ? null : s;
  return `<form class="setrow ${done ? 'done' : ''}" id="row-${s.id}" data-form="on-set" data-item="${it.id}" data-set="${s.id}" ${extra ? 'data-extra="1"' : ''} autocomplete="off">
    <div class="plan"><span class="small muted">Serie ${n}</span><b>${extra ? 'Añadida' : esc(fmtSet(plan) || 'Libre')}</b></div>
    <div class="ins">${SET_FIELDS[it.measure].map(([k, unit, label]) => {
      const key = dkey(s.id, k), v = O.draft.v[key] ?? partOf(r, k), p = partOf(plan, k);
      return `<label><span>${unit}</span><input name="${key}" data-draft="1" inputmode="${k === 'kilos' ? 'decimal' : 'numeric'}" maxlength="7" aria-label="Serie ${n}, ${label}" value="${esc(typeof v === 'number' ? String(v).replace('.', ',') : v ?? '')}" placeholder="${p == null ? '' : esc(String(p).replace('.', ','))}"></label>`;
    }).join('')}</div>
    ${done ? `<button type="button" class="tick on" data-act="on-unlog" data-id="${s.id}" aria-pressed="true" aria-label="Serie ${n} hecha. Pulsa para quitarla">${icon('check')}</button>`
      : `<button class="tick" aria-pressed="false" aria-label="Marcar la serie ${n} como hecha">${icon('check')}</button>`}</form>`;
}
/** Todas las filas de un ejercicio: previstas, añadidas ya anotadas y añadidas a medias. */
const rowsOf = it => [
  ...it.sets.map(s => ({ s, extra: false })),
  ...it.extras.map(r => ({ s: { id: r.id, result: r }, extra: true })),
  ...(O.draft.add[it.id] || []).filter(id => !it.extras.some(r => r.id === id)).map(id => ({ s: { id, result: null }, extra: true })),
];
const itemSets = it => rowsOf(it).map(({ s, extra }, n) => setRow(it, s, n + 1, extra)).join('');
function itemCard(it, n) {
  const last = it.last && `Última vez (${fmtDate(it.last.date)}): ${fmtSets(it.last.sets)}`;
  return `<article class="card exercise" id="it-${it.id}">
    <div class="spread row"><h2 class="h3">${n}. ${esc(it.name)}</h2><button class="btn ghost sm" data-act="on-how" data-id="${it.id}">Cómo se hace</button></div>
    ${it.notes ? `<p class="pre">${esc(it.notes)}</p>` : ''}
    <p class="small muted">${[it.rest ? `Descanso ${fmtSec(it.rest)}` : '', last ? esc(last) : ''].filter(Boolean).join(' · ')}</p>
    <div class="sets">${itemSets(it)}</div>
    ${it.client_note ? `<p class="small pre quote"><b>Tu comentario:</b> ${esc(it.client_note)}</p>` : ''}
    <div class="row"><button class="btn ghost sm" data-act="on-add" data-id="${it.id}">Añadir serie</button>
      <button class="btn ghost sm" data-act="on-note" data-id="${it.id}">${it.client_note ? 'Cambiar comentario' : 'Comentario'}</button></div></article>`;
}
const progressOf = w => { const all = w.list.flatMap(i => i.sets); return { done: all.filter(s => s.result).length, total: all.length }; };
function progressHTML(w) {
  const { done, total } = progressOf(w);
  return `<div class="row spread small"><b>${done} de ${plural(total, 'serie', 'series')}</b>${stateBadge(w)}</div><div class="bar"><i style="width:${total ? Math.round(done / total * 100) : 0}%"></i></div>`;
}
function footHTML(w) {
  const { done, total } = progressOf(w);
  return `${done < total ? '<button class="btn ghost" data-act="on-all">Todo hecho</button>' : ''}
    ${w.state === 'saltado' ? '<button class="btn ghost" data-act="on-unskip">Al final sí lo hago</button>' : !w.started && w.state !== 'hecho' ? '<button class="btn ghost" data-act="on-skip">Saltar entreno</button>' : ''}
    ${w.started ? `<button class="btn gold" data-act="on-finish">${w.state === 'hecho' ? 'Cambiar esfuerzo o comentario' : 'Terminar entreno'}</button>` : ''}`;
}
/** Repinta solo lo que cambia al anotar una serie. */
function paintItem(id) {
  const w = curWorkout(), it = w?.list.find(i => i.id === id), box = $(`#it-${id} .sets`);
  if (!box) return;
  box.innerHTML = itemSets(it);
  $('#wk-prog').innerHTML = progressHTML(w); $('#wk-foot').innerHTML = footHTML(w);
  paintSync(); syncTyping();
}

const HEALTH_VERSION = '2026-12-30';
const HEALTH_TEXT = 'Doy permiso a NF Performance para guardar las lesiones y molestias que yo escriba, solo para adaptar mi entrenamiento. Las verán únicamente las responsables del centro. Es voluntario, y puedo retirar el permiso cuando quiera desde esta pantalla: entonces se borran.';
const PAIN = 'Si notas dolor o mareo, para y consulta con un profesional sanitario.';

const ONLINE_VIEWS = {
  hoy() {
    const t = todayISO(), m = mondayOf(t), week = O.heads.filter(h => h.date >= m && h.date <= addDays(m, 6)).sort(byDate);
    const today = week.filter(h => h.date === t), main = today.find(h => h.state !== 'hecho' && h.state !== 'saltado');
    const late = week.filter(h => h.state === 'atrasado'), next = week.filter(h => h.date > t && h.state !== 'hecho'), rest = today.filter(h => h !== main);
    const block = (title, list) => list.length ? `<section class="section"><h2>${title}</h2><div class="wlist">${list.map(h => headCard(h)).join('')}</div></section>` : '';
    return `<div class="hello"><div><p class="eyebrow">${cap(fmtLong(t))}</p><h1>Hoy</h1></div>${bellInline()}</div>${syncHTML()}${onlyOnline() ? installBanner() : ''}
      ${!O.loaded || (ui.loadError && !week.length) ? waiting() : `
      ${main ? `<div class="hero"><p class="eyebrow">Tu entreno de hoy</p><p class="hero-big"><b>${esc(main.title)}</b></p><span class="small">${headMeta(main)}</span>
        ${main.intro ? `<p class="pre" style="margin:0">${esc(main.intro)}</p>` : ''}<button class="btn gold" data-act="on-open" data-id="${main.id}">${main.started ? 'Seguir' : 'Empezar'}</button></div>`
      : `<div class="card"><p style="margin:0">${today.some(h => h.state === 'hecho') ? 'Entreno de hoy hecho. Buen trabajo.' : 'Hoy no tienes ningún entreno previsto.'}</p></div>`}
      ${rest.length ? `<div class="wlist" style="margin-top:1rem">${rest.map(h => headCard(h, { day: false })).join('')}</div>` : ''}
      ${block('Pendientes de la semana', late)}${block('Próximos días', next)}`}
      ${onlyOnline() ? '' : '<div class="quick" style="margin-top:1.4rem"><button class="btn ghost" data-act="nav" data-view="calendario">Ver el calendario</button><button class="btn ghost" data-act="nav" data-view="ficha">Mi ficha</button></div>'}`;
  },
  calendario() {
    const t = todayISO(), month = O.month || monthOf(t), day = O.day || t, first = mondayOf(month);
    const weeks = addDays(first, 35) < addMonths(month, 1) ? 6 : addDays(first, 28) < addMonths(month, 1) ? 5 : 4;
    const cells = Array.from({ length: weeks * 7 }, (_, n) => {
      const d = addDays(first, n), hs = O.heads.filter(h => h.date === d);
      return `<button class="mday ${monthOf(d) === month ? '' : 'out'} ${d === t ? 'today' : ''}" data-act="on-day" data-d="${d}" aria-pressed="${d === day}" aria-label="${fmtLong(d)}: ${hs.length ? esc(hs.map(h => `${h.title}, ${STATES[h.state].l.toLowerCase()}`).join('; ')) : 'sin entreno'}">
        <span>${fromISO(d).getDate()}</span><span class="marks">${hs.slice(0, 3).map(h => `<i class="mark ${h.state}">${STATES[h.state].m}</i>`).join('')}</span></button>`;
    }).join('');
    const list = O.heads.filter(h => h.date === day);
    return `${onlyOnline() ? '' : `<button class="back" data-act="nav" data-view="hoy">${icon('back')}Entreno</button>`}<div class="hello"><h1>Calendario</h1>${bellInline()}</div>${syncHTML()}
      ${!O.loaded || ui.loadError ? waiting() : ''}
      <div class="weeknav"><button class="btn ghost sm" data-act="on-month" data-d="-1" aria-label="Mes anterior">‹</button><b>${cap(fmtMonth(month))}</b>
        <button class="btn ghost sm" data-act="on-month" data-d="1" aria-label="Mes siguiente">›</button><button class="btn ghost sm" data-act="on-month" data-d="0">Hoy</button></div>
      <div class="month"><div class="mhead" aria-hidden="true">${DAYS_SHORT.map(x => `<span>${x}</span>`).join('')}</div><div class="mgrid">${cells}</div></div>
      <p class="legend small muted">${Object.entries(STATES).map(([k, s]) => `<span><i class="mark ${k}">${s.m}</i> ${s.l}</span>`).join('')}</p>
      <h2 class="dayhead">${cap(fmtLong(day))}</h2>
      ${list.length ? `<div class="wlist">${list.map(h => headCard(h, { day: false })).join('')}</div>` : '<p class="muted">Sin entreno este día.</p>'}`;
  },
  entreno() {
    const w = curWorkout(), back = `<button class="back" data-act="nav" data-view="${O.from}">${icon('back')}${O.from === 'calendario' ? 'Calendario' : onlyOnline() ? 'Hoy' : 'Entreno'}</button>`;
    if (!w) return `${back}<h1>Entreno</h1>${waiting()}`;
    let html = '', circuit = null;
    w.list.forEach((it, n) => {
      if (it.circuit !== circuit) {
        circuit = it.circuit;
        if (circuit) html += `<h2 class="circuit">Circuito ${circuit} <span class="small muted">Haz una serie de cada ejercicio y repite</span></h2>`;
      }
      html += itemCard(it, n + 1);
    });
    return `${back}<h1><small class="eyebrow">${cap(fmtLong(w.date))}</small>${esc(w.title)}</h1>${syncHTML()}
      ${w.reply ? `<div class="card reply"><b>${esc(S.online.trainer || 'Tu entrenadora')} te ha contestado</b><p class="pre">${esc(w.reply)}</p></div>` : ''}
      ${w.state === 'hecho' ? `<div class="card"><b>Hecho el ${fmtLong(w.done_on)}</b>${w.effort ? `<p>Esfuerzo: ${w.effort} de 10</p>` : ''}${w.comment ? `<p class="pre">Tu comentario: ${esc(w.comment)}</p>` : ''}${w.discomfort ? `<p class="pre">Molestias: ${esc(w.discomfort)}</p>` : ''}</div>` : ''}
      ${w.intro ? `<p class="pre">${esc(w.intro)}</p>` : ''}
      <p class="small muted">${headMeta(w)}. ${PAIN}</p>
      <div id="wk-prog" class="wkprog">${progressHTML(w)}</div>
      <div class="exlist">${html}</div>
      <div id="wk-foot" class="wkfoot">${footHTML(w)}</div>`;
  },
  ficha() {
    const o = S.online, line = (l, v) => `<dt>${l}</dt><dd class="pre">${esc(v || 'Sin rellenar')}</dd>`;
    return `<h1>Mi ficha deportiva</h1>${syncHTML()}
      <div class="card"><dl class="facts">${line('Entrenadora', o.trainer || 'NF Performance')}${line('Nivel', LEVELS[o.level])}${line('Objetivos', o.goals)}${line('Observaciones', o.observations)}</dl>
        <p class="small muted" style="margin:0">La rellena tu entrenadora. Si algo no es correcto, díselo en el comentario de un entreno.</p></div>
      <section class="section"><h2>Lesiones y molestias</h2><div class="card">
        ${o.consent_at ? `<form data-form="on-health">${field('Lesiones o molestias que debamos tener en cuenta', `<textarea name="injuries" maxlength="2000">${esc(o.injuries || '')}</textarea>`)}
          <p class="small muted">Diste tu permiso el ${fmtLong(toISO(new Date(o.consent_at)))}. ${PAIN}</p>
          <div class="actions"><button type="button" class="btn danger" data-act="on-health-off">Retirar permiso y borrar</button><button class="btn">Guardar</button></div></form>`
        : `<form data-form="on-health"><p>Si quieres, puedes contarnos tus lesiones y molestias. Son datos de salud, así que antes necesitamos tu permiso. Si no lo das, todo lo demás funciona igual.</p>
          <label class="check"><input type="checkbox" name="accept" required> <span>${HEALTH_TEXT}</span></label>
          <div class="actions"><button class="btn">Dar permiso</button></div></form>`}</div></section>`;
  },
};

/* =========================================================================
 * ACCIONES
 * ========================================================================= */
const clearRow = sid => { for (const k of Object.keys(O.draft.v)) if (k.startsWith(`${sid}.`)) delete O.draft.v[k]; };
const dropAdded = (item, sid) => { if (O.draft.add[item]) O.draft.add[item] = O.draft.add[item].filter(x => x !== sid); };
/** Anota una serie. `v` son los valores ya leídos. */
function logRow(w, it, sid, extra, v) {
  const s = extra ? null : it.sets.find(x => x.id === sid);
  put('log_set', w.id, { p_id: extra ? sid : s.result?.id || newId(), p_item: it.id, p_set: extra ? null : sid, p_reps: v.reps, p_kilos: v.kilos, p_seconds: v.seconds, p_meters: v.meters, p_at: new Date().toISOString() });
  clearRow(sid); if (extra) dropAdded(it.id, sid);
}
/** Lo tecleado en una fila; si no se ha tocado nada de una casilla, lo previsto. */
function valuesOf(it, s, typed) {
  const v = readSet(k => typed(k), it.measure);
  if (s) {
    for (const k of ['reps', 'kilos', 'meters', 'seconds']) if (v[k] == null) v[k] = s[k] ?? null;
  }
  return v;
}
function finishModal(w) {
  const { done, total } = progressOf(w), d = k => O.draft.v[`${w.id}.${k}`];
  const eff = d('effort') ?? w.effort;
  openModal(`${modalHead(w.state === 'hecho' ? 'Tu entreno' : 'Terminar entreno')}<form data-form="on-finish">
    ${done < total && w.state !== 'hecho' ? `<p class="notice">${total - done === 1 ? 'Queda 1 serie sin anotar' : `Quedan ${total - done} series sin anotar`}. Puedes terminar igualmente.</p>` : ''}
    <fieldset class="group"><legend>¿Cuánto te ha costado?</legend><div class="effort">${Array.from({ length: 10 }, (_, n) => `<label><input type="radio" class="sr-only" name="${w.id}.effort" data-draft="1" value="${n + 1}" ${String(eff) === String(n + 1) ? 'checked' : ''}><span>${n + 1}</span></label>`).join('')}</div>
      <p class="row spread small muted" style="margin:.3rem 0 0"><span>1: muy suave</span><span>10: al límite</span></p></fieldset>
    ${S.online.consent_at ? field('Molestias (opcional)', `<textarea name="${w.id}.discomfort" data-draft="1" maxlength="1000">${esc(d('discomfort') ?? w.discomfort ?? '')}</textarea>`) : ''}
    ${field('Comentario para tu entrenadora (opcional)', `<textarea name="${w.id}.comment" data-draft="1" maxlength="2000">${esc(d('comment') ?? w.comment ?? '')}</textarea>`)}
    ${S.online.consent_at ? '' : '<p class="small muted">Para contar molestias o lesiones, primero da tu permiso en «Mi ficha».</p>'}
    <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn gold">${w.state === 'hecho' ? 'Guardar' : 'Terminar'}</button></div></form>`);
}
const ONLINE_ACTIONS = {
  'on-open': async d => {
    if (ui.view === 'hoy' || ui.view === 'calendario') O.from = ui.view;
    O.id = d.id; ui.view = 'entreno'; ui.loadError = null; render(); window.scrollTo(0, 0);
    await loadView();
    if (ui.view === 'entreno') render();
  },
  'on-month': async d => {
    const n = num(d.d); O.month = n ? addMonths(O.month || monthOf(todayISO()), n) : monthOf(todayISO());
    O.day = O.month === monthOf(todayISO()) ? todayISO() : O.month;
    render(); await loadView(); if (ui.view === 'calendario') render();
  },
  'on-day': async d => {
    O.day = d.d;
    const other = monthOf(d.d) !== (O.month || monthOf(todayISO()));
    if (other) O.month = monthOf(d.d);
    render();
    if (other) { await loadView(); if (ui.view === 'calendario') render(); }
  },
  'on-how': d => { const it = curWorkout()?.list.find(i => i.id === d.id); if (it) openModal(`${modalHead(it.name)}${exerciseHTML(it.exercise)}<p class="small muted">${PAIN}</p>`, 'sheet'); },
  'on-video': (d, el) => { el.parentElement.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(d.v)}?autoplay=1&playsinline=1&rel=0" title="Vídeo del ejercicio" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`; },
  'on-unlog': async d => {
    const w = curWorkout(), it = w?.list.find(i => rowsOf(i).some(r => r.s.id === d.id));
    if (!it) return;
    const { s, extra } = rowsOf(it).find(r => r.s.id === d.id);
    if (w.state === 'hecho' && allResults(w).length === 1) return toast('Un entreno terminado necesita al menos una serie anotada. Puedes corregirla.', 'error');
    if (extra && !await ask('¿Quitar esta serie añadida?', { ok: 'Quitar', danger: true })) return;
    put('unlog_set', w.id, { p_id: s.result.id, p_set: extra ? null : s.id });
    clearRow(s.id); saveDraft(); send(); paintItem(it.id);
  },
  'on-add': d => {
    const id = newId(); (O.draft.add[d.id] ||= []).push(id); saveDraft(); paintItem(d.id);
    $(`#row-${id} input`)?.focus();
  },
  'on-note': d => {
    const w = curWorkout(), it = w?.list.find(i => i.id === d.id); if (!it) return;
    openModal(`${modalHead('Comentario')}<p>${esc(it.name)}</p><form data-form="on-note" data-id="${it.id}">${field('Lo leerá tu entrenadora', `<textarea name="${it.id}.note" data-draft="1" maxlength="1000">${esc(O.draft.v[`${it.id}.note`] ?? it.client_note ?? '')}</textarea>`)}
      <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Guardar</button></div></form>`);
  },
  'on-all': async () => {
    const w = curWorkout(); if (!w) return;
    const todo = [];
    let skipped = 0;
    try {
      for (const it of w.list) for (const s of it.sets.filter(x => !x.result)) {
        const v = valuesOf(it, s, k => O.draft.v[dkey(s.id, k)]);
        if (emptySet(v)) skipped++; else todo.push([it, s.id, v]);
      }
    } catch (e) { return toast(errMsg(e), 'error'); }
    if (!todo.length) return toast('Escribe lo que has hecho en las series que faltan', 'error');
    if (!await ask(`Se ${todo.length === 1 ? 'anotará la serie que falta' : `anotarán las ${todo.length} series que faltan`} tal como ${todo.length === 1 ? 'estaba prevista' : 'estaban previstas'}. Después puedes corregir lo que quieras.`, { ok: 'Todo hecho' })) return;
    todo.forEach(([it, sid, v]) => logRow(w, it, sid, false, v));
    saveDraft(); send(); render();
    if (skipped) toast(`${plural(skipped, 'serie no tenía', 'series no tenían')} nada previsto: anótalas a mano`);
  },
  'on-skip': async () => {
    const w = curWorkout();
    if (!w || !await ask(`¿Saltar «${w.title}»? Tu entrenadora lo verá. Si cambias de idea, puedes hacerlo otro día.`, { ok: 'Saltar entreno' })) return;
    put('skip_workout', w.id); send(); render();
  },
  'on-unskip': () => { put('unskip_workout', O.id); send(); render(); },
  'on-finish': () => { const w = curWorkout(); if (w) finishModal(w); },
  'on-health-off': async () => {
    if (!await ask('Se borrarán tus lesiones y las molestias que hayas contado en los entrenos. No se puede deshacer.', { ok: 'Retirar y borrar', danger: true })) return;
    await act(async () => {
      await rpc('save_my_health', { p_accept: false });
      Object.values(O.full).forEach(w => { w.discomfort = null; });
      saveQ(readQ().map(o => o.f === 'finish_workout' ? { ...o, a: { ...o.a, p_discomfort: null } } : o));
      for (const k of Object.keys(O.draft.v)) if (k.endsWith('.discomfort')) delete O.draft.v[k];
      saveDraft();
    }, 'Permiso retirado y datos borrados');
    persist();
  },
};
const ONLINE_FORMS = {
  'on-set'(fd, f) {
    const w = curWorkout(), it = w?.list.find(i => i.id === f.dataset.item); if (!it) return;
    const sid = f.dataset.set, extra = !!f.dataset.extra, s = extra ? null : it.sets.find(x => x.id === sid);
    const done = extra ? it.extras.some(x => x.id === sid) : !!s?.result;
    const v = done ? readSet(k => fd.get(dkey(sid, k)), it.measure) : valuesOf(it, s, k => fd.get(dkey(sid, k)));
    if (emptySet(v)) throw new Error('Escribe lo que has hecho en la serie');
    document.activeElement?.blur?.();
    logRow(w, it, sid, extra, v); saveDraft(); send(); paintItem(it.id);
    $(`#row-${sid} .tick`)?.focus({ preventScroll: true });
  },
  'on-note'(fd, f) {
    const id = f.dataset.id, k = `${id}.note`;
    put('note_item', O.id, { p_item: id, p_text: String(fd.get(k)).trim() });
    delete O.draft.v[k]; saveDraft(); send(); closeModal(); render(); toast('Comentario guardado');
  },
  'on-finish'(fd) {
    const w = curWorkout(), was = w.state === 'hecho', g = k => fd.get(`${w.id}.${k}`), eff = g('effort');
    put('finish_workout', w.id, { p_effort: eff ? num(eff) : null, p_comment: String(g('comment') || '').trim(), p_discomfort: S.online.consent_at ? String(g('discomfort') || '').trim() || null : null, p_at: new Date().toISOString() });
    clearRow(w.id); saveDraft(); send(); closeModal(); render(); window.scrollTo(0, 0);
    toast(was ? 'Guardado' : 'Entreno terminado. Buen trabajo.');
  },
  async 'on-health'(fd) {
    const first = !S.online.consent_at;
    await act(() => rpc('save_my_health', { p_accept: true, p_injuries: fd.get('injuries') || '', p_version: HEALTH_VERSION }), first ? 'Gracias. Ya puedes contarnos lo que quieras' : 'Guardado');
  },
};

/* =========================================================================
 * ESCUCHAS
 * ========================================================================= */
// Lo que se teclea se guarda al momento: sobrevive a un repintado, a cambiar de app y a cerrarla.
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.dataset?.draft || !O.uid) return;
  O.draft.v[t.name] = t.value; saveDraft();
});
// Corregir una serie ya anotada: se guarda al salir de la casilla.
document.addEventListener('change', e => {
  const f = e.target.closest?.('form.setrow.done');
  if (!f) return;
  const w = curWorkout(), it = w?.list.find(i => i.id === f.dataset.item), sid = f.dataset.set;
  if (!it) return;
  try {
    const fd = new FormData(f), v = readSet(k => fd.get(dkey(sid, k)), it.measure);
    if (emptySet(v)) throw new Error('Para quitar la serie, pulsa la marca de hecho');
    logRow(w, it, sid, !!f.dataset.extra, v); send(); $('#wk-prog').innerHTML = progressHTML(w);
  } catch (err) { clearRow(sid); paintItem(it.id); toast(errMsg(err), 'error'); }
  saveDraft();
});
window.addEventListener('online', () => { if (S.online) comeBack(); });
