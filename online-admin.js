/* NF Performance — sección Online de la administración: clientes, semanas, editor de entrenos, ejercicios y plantillas.
 * Se carga después de online.js y antes de app.js; usa las utilidades de app.js solo dentro de funciones. */
'use strict';

const ADMIN_ONLINE = ['admin-online', 'admin-ejercicios', 'admin-plantillas', 'admin-cliente', 'admin-entreno'];
const WEEKS = 4;   // semanas que se ven a la vez en la ficha de un cliente
const A = {
  clients: null, uid: null, week: null, data: null, ex: null, tpl: null, ed: null, pick: null, busyEx: false,
  f: { q: '', kind: '', equipment: '', zone: '', state: '' }, tplState: '',
};
const trainers = () => S.users.filter(u => u.role === 'admin' && u.active).map(u => [u.id, u.name]);
const daysBetween = (a, b) => Math.round((fromISO(b) - fromISO(a)) / 864e5);
const entries = o => Object.entries(o);
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const curClient = () => A.clients?.find(c => c.user_id === A.uid);
const activeOnline = () => (A.clients || []).filter(c => c.active && c.account_active).map(c => [c.user_id, c.name]);
const exOf = id => byId(A.ex || [], id);
/** Identificador del vídeo a partir de un enlace de YouTube. Vacío = sin vídeo. */
function youtubeId(v) {
  const t = String(v || '').trim();
  if (!t) return null;
  const m = /^[\w-]{11}$/.test(t) ? [0, t] : /^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})(?![\w-])/.exec(t);
  if (!m) throw new Error('Ese enlace no parece de YouTube. Copia el enlace del vídeo y pégalo aquí');
  return m[1];
}

/* ---------- carga ---------- */
const loadClients = async () => { A.clients = await rpc('admin_online_clients'); };
const loadExercises = async () => { A.ex = must(await sb.from('exercises').select('*').order('name')); };
const ONLINE_ADMIN_LOADERS = {
  'admin-online': loadClients,
  async 'admin-cliente'() {
    const uid = A.uid; A.week ||= mondayOf(todayISO());
    const [, data] = await Promise.all([loadClients(), rpc('admin_client_workouts', { p_user: uid, p_from: A.week, p_to: addDays(A.week, WEEKS * 7 - 1) })]);
    if (A.uid === uid) A.data = data;
  },
  'admin-ejercicios': loadExercises,
  async 'admin-plantillas'() { const [t] = await Promise.all([sb.from('workout_templates').select('*').order('name').then(must), loadExercises(), loadClients()]); A.tpl = t; },
  async 'admin-entreno'() { if (!A.ex) await loadExercises(); },
};

/* ---------- editor: modelo ---------- */
const txt = n => n == null ? '' : String(n).replace('.', ',');
const edSet = (s = {}) => ({ id: s.id || null, done: !!s.result, t: { reps: txt(s.reps), kilos: txt(s.kilos), meters: txt(s.meters), min: txt(partOf(s, 'min')), seg: txt(partOf(s, 'seg')) } });
const edItem = i => ({ id: i.id || null, exercise_id: i.exercise_id, name: i.name || exOf(i.exercise_id)?.name || 'Ejercicio', measure: i.measure || exOf(i.exercise_id)?.measure || 'peso_reps',
  circuit: i.circuit || '', rest: txt(i.rest), notes: i.notes || '', noted: !!i.client_note || !!i.extras?.length, sets: (i.sets || []).map(edSet) });
const edDay = d => ({ day: d.day || 1, title: d.title || '', intro: d.intro || '', items: (d.list || d.items || []).map(edItem) });
const DEFAULTS = { n: '3', reps: '10', seg: '30', rest: '60' };
const edWorkout = w => ({ kind: 'entreno', id: w.id || null, user: w.user_id, date: w.date, status: w.status || 'borrador', cur: 0, days: [edDay(w)], def: { ...DEFAULTS }, dirty: false });
const edTemplate = t => ({ kind: 'plantilla', id: t.id || null, name: t.name || '', tkind: t.kind || 'entreno', level: t.level || 'iniciacion', goal: t.goal || '', cur: 0, days: (t.content?.length ? t.content : [{ day: 1, title: 'Entreno' }]).map(edDay), def: { ...DEFAULTS }, dirty: false });
const curDay = () => A.ed.days[A.ed.cur];
const touched = it => it.noted || it.sets.some(s => s.done);
function defaultSets(measure, old = []) {
  const { n, reps, seg } = A.ed.def, secs = num(seg);
  return Array.from({ length: Math.min(Math.max(num(n, 1), 1), 20) }, (_, k) => {
    const s = old[k] || edSet();
    if (measure === 'peso_reps' || measure === 'reps') s.t.reps = reps;
    else Object.assign(s.t, { min: secs >= 60 ? String(Math.floor(secs / 60)) : '', seg: secs % 60 || secs < 60 ? String(secs % 60) : '' });
    return s;
  });
}
/** Del editor a lo que espera el servidor. Los errores dicen en qué ejercicio están. */
function dayJSON(d, ids) {
  return {
    day: d.day, title: d.title.trim(), intro: d.intro.trim(),
    items: d.items.map(it => {
      const at = f => { try { return f(); } catch (e) { throw new Error(`${it.name}: ${errMsg(e)}`); } };
      const rest = it.rest === '' ? null : Number(it.rest);
      if (rest != null && !(Number.isInteger(rest) && rest >= 0 && rest <= 1800)) throw new Error(`${it.name}: el descanso va en segundos, de 0 a 1800`);
      return { ...(ids && it.id ? { id: it.id } : {}), exercise_id: it.exercise_id, circuit: it.circuit || null, rest, notes: it.notes.trim(),
        sets: it.sets.map(s => ({ ...(ids && s.id ? { id: s.id } : {}), ...at(() => readSet(k => s.t[k], it.measure)) })) };
    }),
  };
}
/** Antes de salir del editor con cambios sin guardar. */
async function leaveEditor() {
  if (ui.view !== 'admin-entreno' || !A.ed) return true;
  if (A.ed.dirty && await ask('Hay cambios sin guardar.', { ok: 'Salir sin guardar', cancel: 'Seguir editando', danger: true }) !== true) return false;
  A.ed = null; return true;
}
window.addEventListener('beforeunload', e => { if (A.ed?.dirty) e.preventDefault(); });

/* =========================================================================
 * PANTALLAS
 * ========================================================================= */
const adminTabs = () => `<div class="subtabs" role="group" aria-label="Secciones de Online">${[['admin-online', 'Clientes'], ['admin-ejercicios', 'Ejercicios'], ['admin-plantillas', 'Plantillas']].map(([v, l]) =>
  `<button class="btn ghost sm" data-act="nav" data-view="${v}" aria-pressed="${ui.view === v}">${l}</button>`).join('')}</div>`;
const unreviewedBadge = '<span class="badge warn">Sin revisar</span>';
const modeLabel = c => c.mode === 'online' ? 'Solo online' : 'Online y centro';
const untilText = c => !c.plan_until ? 'Sin entrenos publicados' : c.plan_until < todayISO() ? `Plan terminado el ${fmtDate(c.plan_until)}` : `Plan hasta el ${fmtDate(c.plan_until)}`;
const exTags = e => [EQUIPMENT[e.equipment], ZONES[e.zone], KINDS[e.kind]].join(' · ');
function filteredExercises() {
  const { q, kind, equipment, zone, state } = A.f, words = norm(q).split(/\s+/).filter(Boolean);
  return (A.ex || []).filter(e => (state === 'archivados') === e.archived && (state !== 'pendientes' || !e.reviewed) && (!kind || e.kind === kind) && (!equipment || e.equipment === equipment)
    && (!zone || e.zone === zone) && words.every(w => norm(e.name).includes(w)));
}
const exFilters = pick => `<div class="fields exfilters">${field('Buscar', `<input type="search" name="af-q" data-af="q" value="${esc(A.f.q)}" placeholder="Nombre">`)}
  ${field('Material', `<select name="af-equipment" data-af="equipment">${options(entries(EQUIPMENT), A.f.equipment, { empty: 'Todo' })}</select>`)}
  ${field('Zona', `<select name="af-zone" data-af="zone">${options(entries(ZONES), A.f.zone, { empty: 'Todas' })}</select>`)}
  ${field('Tipo', `<select name="af-kind" data-af="kind">${options(entries(KINDS), A.f.kind, { empty: 'Todos' })}</select>`)}
  ${pick ? '' : field('Mostrar', `<select name="af-state" data-af="state">${options([['pendientes', 'Sin revisar'], ['archivados', 'Archivados']], A.f.state, { empty: 'Todos' })}</select>`)}</div>`;
function exListHTML(pick) {
  const list = filteredExercises();
  return `<p class="small muted" role="status">${plural(list.length, 'ejercicio', 'ejercicios')}</p><ul class="plist">${list.map(e => pick
    ? `<li><button class="prow" type="button" data-act="oa-pick" data-id="${e.id}"><span class="grow">${esc(e.name)}<br><span class="small muted">${exTags(e)}</span></span>${e.reviewed ? '' : unreviewedBadge}${icon('plus')}</button></li>`
    : `<li class="exrow"><button class="prow" data-act="oa-ex" data-id="${e.id}"><span class="grow">${esc(e.name)}<br><span class="small muted">${exTags(e)}${e.youtube ? ' · Con vídeo' : ''}</span></span></button>
        ${e.reviewed || e.archived ? '' : `<button class="btn sm" data-act="oa-ex-ok" data-id="${e.id}" aria-label="Dar por bueno: ${esc(e.name)}">Dar por bueno</button>`}</li>`).join('')}</ul>`;
}
/** Un entreno dentro de la semana. */
function chipHTML(w) {
  const draft = w.status === 'borrador';
  return `<button class="wchip ${draft ? 'draft' : w.state}" data-act="oa-open" data-id="${w.id}"><b>${esc(w.title)}</b><span class="small">${draft ? 'Borrador' : STATES[w.state].l}${w.unreviewed ? ' · ejercicios sin revisar' : ''}${!draft && w.has_notes && !w.reviewed ? ' · comentario' : ''}</span></button>`;
}
function weekHTML(mon) {
  const ws = A.data.workouts.filter(w => w.date >= mon && w.date <= addDays(mon, 6)), drafts = ws.filter(w => w.status === 'borrador').length;
  return `<section class="card weekcard"><div class="row spread"><h3>${mon === mondayOf(todayISO()) ? 'Esta semana' : `Semana del ${fmtDate(mon).replace(/^\S+ /, '')}`}</h3>
      <div class="row">${ws.length ? `<button class="btn ghost sm" data-act="oa-copy" data-kind="semana" data-d="${mon}">Duplicar</button><button class="btn ghost sm" data-act="oa-as-tpl" data-kind="semana" data-d="${mon}">Guardar como plantilla</button>` : ''}
      ${drafts ? `<button class="btn gold sm" data-act="oa-publish-week" data-d="${mon}">Publicar semana (${drafts})</button>` : ''}</div></div>
    <div class="wkgrid">${DAYS_SHORT.map((n, k) => {
      const d = addDays(mon, k), list = ws.filter(w => w.date === d);
      return `<div class="wkday ${d === todayISO() ? 'today' : ''}"><div class="wkname"><span>${n}</span> ${fromISO(d).getDate()}</div><div class="wklist">${list.map(chipHTML).join('')}</div>
        <button class="addday" data-act="oa-day" data-d="${d}" aria-label="Añadir entreno el ${fmtLong(d)}">${icon('plus')}</button></div>`;
    }).join('')}</div></section>`;
}
/** Casillas de una serie en el editor. */
function edSetHTML(it, s, i, j) {
  return `<div class="edset"><span class="small muted">${j + 1}</span>${SET_FIELDS[it.measure].map(([k, unit, label]) =>
    `<label><span>${unit}</span><input name="ed-${i}-${j}-${k}" data-ed="${i}.${j}.${k}" value="${esc(s.t[k])}" inputmode="${k === 'kilos' ? 'decimal' : 'numeric'}" maxlength="7" aria-label="${esc(it.name)}, serie ${j + 1}, ${label}" ${s.done ? 'disabled' : ''}></label>`).join('')}
    ${s.done ? '<span class="badge ok">Hecha</span>' : `<button type="button" class="x" data-act="oa-set-del" data-id="${i}" data-d="${j}" aria-label="Quitar la serie ${j + 1}">×</button>`}</div>`;
}
function edItemHTML(it, i, n) {
  const ex = exOf(it.exercise_id);
  return `<article class="card editem"><div class="row spread"><h3>${i + 1}. ${esc(it.name)} ${ex && !ex.reviewed ? unreviewedBadge : ''}</h3>
      <div class="row"><button type="button" class="btn ghost sm" data-act="oa-move" data-id="${i}" data-d="-1" ${i ? '' : 'disabled'} aria-label="Subir ${esc(it.name)}">↑</button>
        <button type="button" class="btn ghost sm" data-act="oa-move" data-id="${i}" data-d="1" ${i < n - 1 ? '' : 'disabled'} aria-label="Bajar ${esc(it.name)}">↓</button>
        <button type="button" class="btn ghost sm" data-act="oa-see" data-id="${i}">Ver</button>
        ${touched(it) ? '<span class="small muted">Con resultados</span>' : `<button type="button" class="btn ghost sm" data-act="oa-swap" data-id="${i}">Cambiar</button><button type="button" class="btn danger sm" data-act="oa-del" data-id="${i}">Quitar</button>`}</div></div>
    <div class="edsets">${it.sets.map((s, j) => edSetHTML(it, s, i, j)).join('')}</div>
    <div class="row"><button type="button" class="btn ghost sm" data-act="oa-set-add" data-id="${i}">Añadir serie</button>${it.sets.length > 1 ? `<button type="button" class="btn ghost sm" data-act="oa-set-same" data-id="${i}">Igualar a la primera</button>` : ''}</div>
    <div class="fields" style="margin-top:.8rem">${field('Descanso (segundos)', `<input name="ed-${i}-rest" data-ed="${i}.rest" inputmode="numeric" maxlength="4" value="${esc(it.rest)}">`)}
      ${field('Circuito', `<select name="ed-${i}-circuit" data-ed="${i}.circuit">${options([...'ABCDEF'].map(c => [c, `Circuito ${c}`]), it.circuit, { empty: 'Ninguno' })}</select>`)}</div>
    ${field('Indicaciones para el cliente', `<input name="ed-${i}-notes" data-ed="${i}.notes" maxlength="500" value="${esc(it.notes)}">`)}</article>`;
}

const ONLINE_ADMIN_VIEWS = {
  'admin-online'() {
    if (!A.clients || ui.loadError) return `<h1>Online</h1>${adminTabs()}${waiting()}`;
    const on = A.clients.filter(c => c.active), off = A.clients.filter(c => !c.active);
    const item = c => `<button class="wcard card" data-act="oa-client" data-id="${c.user_id}"><span class="grow"><b>${esc(c.name)}</b>
      <span class="small muted">${modeLabel(c)} · ${LEVELS[c.level]} · ${c.trainer ? esc(c.trainer) : '<b class="warnt">Sin entrenadora</b>'}</span><span class="small muted">${untilText(c)}</span></span>
      <span class="badges">${c.account_active ? '' : '<span class="badge closed">De baja</span>'}${c.to_review ? `<span class="badge warn">${c.to_review} sin revisar</span>` : ''}${c.comments ? `<span class="badge free">${plural(c.comments, 'comentario', 'comentarios')}</span>` : ''}${c.drafts ? `<span class="badge">${plural(c.drafts, 'borrador', 'borradores')}</span>` : ''}</span></button>`;
    return `<h1>Online</h1>${adminTabs()}<div class="section-head"><h2>${plural(on.length, 'cliente', 'clientes')}</h2><button class="btn" data-act="oa-new-client">Añadir cliente online</button></div>
      ${on.length ? `<div class="wlist">${on.map(item).join('')}</div>` : '<p class="muted">Todavía no hay clientes online. Añade el primero: tiene que estar dado de alta en Clientes.</p>'}
      ${off.length ? `<section class="section"><h2>Sin servicio ahora</h2><div class="wlist">${off.map(item).join('')}</div></section>` : ''}`;
  },
  'admin-cliente'() {
    const c = curClient(), back = `<button class="back" data-act="nav" data-view="admin-online">${icon('back')}Clientes online</button>`;
    if (!c || !A.data || ui.loadError) return `${back}<h1>${esc(c?.name || userName(A.uid))}</h1>${waiting()}`;
    const fact = (l, v) => v ? `<dt>${l}</dt><dd class="pre">${esc(v)}</dd>` : '';
    return `${back}<div class="section-head"><h1>${esc(c.name)}</h1><div class="row"><button class="btn ghost" data-act="on-sheet" data-id="${c.user_id}">Ficha deportiva</button>${c.active ? '<button class="btn" data-act="oa-day" data-d="' + todayISO() + '">Preparar entreno</button>' : ''}</div></div>
      ${c.active ? '' : '<p class="notice">No tiene activado el servicio online: no ve sus entrenos. Puedes activarlo en su ficha.</p>'}
      <p>${modeLabel(c)} · ${LEVELS[c.level]} · ${untilText(c)} · ${c.trainer ? `Entrenadora: ${esc(c.trainer)}` : '<b class="warnt">Sin entrenadora</b>'}</p>
      ${c.goals || c.injuries || c.observations ? `<div class="card"><dl class="facts">${fact('Objetivos', c.goals)}${fact('Lesiones', c.injuries)}${fact('Observaciones', c.observations)}</dl></div>` : ''}
      ${A.data.review.length ? `<section class="section"><h2>Por revisar</h2><div class="wlist">${A.data.review.map(w => `<button class="wcard card" data-act="oa-open" data-id="${w.id}"><span class="grow"><span class="small muted">${cap(fmtDate(w.done_on || w.date))}</span><b>${esc(w.title)}</b>
        <span class="small muted">${[w.effort ? `Esfuerzo ${w.effort} de 10` : '', w.has_notes ? 'Con comentario' : ''].filter(Boolean).join(' · ') || 'Sin comentarios'}</span></span>${stateBadge(w)}${icon('chevron')}</button>`).join('')}</div></section>` : ''}
      <section class="section"><h2>Plan</h2><div class="weeknav"><button class="btn ghost sm" data-act="oa-week" data-d="-7" aria-label="Semanas anteriores">‹</button><b>${fmtDate(A.week).replace(/^\S+ /, '')} – ${fmtDate(addDays(A.week, WEEKS * 7 - 1)).replace(/^\S+ /, '')}</b>
        <button class="btn ghost sm" data-act="oa-week" data-d="7" aria-label="Semanas siguientes">›</button><button class="btn ghost sm" data-act="oa-week" data-d="0">Hoy</button></div>
      <div class="weeks">${Array.from({ length: WEEKS }, (_, k) => weekHTML(addDays(A.week, k * 7))).join('')}</div></section>`;
  },
  'admin-ejercicios'() {
    if (!A.ex || ui.loadError) return `<h1>Ejercicios</h1>${adminTabs()}${waiting()}`;
    const left = A.ex.filter(e => !e.reviewed && !e.archived).length;
    return `<h1>Ejercicios</h1>${adminTabs()}
      ${left ? `<p class="notice">${plural(left, 'ejercicio está', 'ejercicios están')} sin revisar. Se pueden usar en borradores, pero para publicar un entreno hay que darlos por buenos.</p>` : ''}
      <div class="row" style="margin-bottom:1rem"><button class="btn" data-act="oa-ex">Crear ejercicio</button></div>${exFilters()}<div id="exlist">${exListHTML()}</div>`;
  },
  'admin-plantillas'() {
    if (!A.tpl || ui.loadError) return `<h1>Plantillas</h1>${adminTabs()}${waiting()}`;
    const list = A.tpl.filter(t => A.tplState === 'archivadas' ? t.archived : !t.archived);
    return `<h1>Plantillas</h1>${adminTabs()}<p class="muted">Entrenos o semanas ya preparados. Se copian a un cliente en borrador y después se adaptan.</p>
      <div class="row spread" style="margin-bottom:1rem"><button class="btn" data-act="oa-tpl-edit">Crear plantilla</button><button class="linkbtn" data-act="oa-tpl-archived">${A.tplState ? 'Ver las activas' : 'Ver las archivadas'}</button></div>
      ${list.length ? `<div class="grid">${list.map(t => `<div class="card tplcard"><div><b>${esc(t.name)}</b> ${t.reviewed ? '' : unreviewedBadge}</div>
        <p class="small muted">${t.kind === 'semana' ? `Semana de ${plural(t.content.length, 'entreno', 'entrenos')}` : 'Un entreno'} · ${LEVELS[t.level]}</p>${t.goal ? `<p class="small">${esc(t.goal)}</p>` : ''}
        <div class="row">${t.archived ? '' : `<button class="btn sm" data-act="oa-tpl-use" data-id="${t.id}">Usar</button>`}<button class="btn ghost sm" data-act="oa-tpl-edit" data-id="${t.id}">Ver y editar</button>
          ${t.reviewed || t.archived ? '' : `<button class="btn ghost sm" data-act="oa-tpl-set" data-id="${t.id}" data-kind="reviewed" data-v="1">Dar por buena</button>`}
          <button class="btn ghost sm" data-act="oa-tpl-set" data-id="${t.id}" data-kind="archived" data-v="${t.archived ? '' : '1'}">${t.archived ? 'Recuperar' : 'Archivar'}</button></div></div>`).join('')}</div>` : '<p class="muted">No hay ninguna.</p>'}`;
  },
  'admin-entreno'() {
    const e = A.ed;
    if (!e) return `<h1>Entreno</h1><p class="muted">No hay ningún entreno abierto.</p><button class="btn" data-act="nav" data-view="admin-online">Ver clientes online</button>`;
    if (!A.ex) return `<h1>Entreno</h1>${waiting()}`;
    const tpl = e.kind === 'plantilla', d = curDay(), week = tpl && e.tkind === 'semana';
    return `<button class="back" data-act="nav" data-view="${tpl ? 'admin-plantillas' : 'admin-cliente'}">${icon('back')}${tpl ? 'Plantillas' : esc(userName(e.user))}</button>
      <h1>${tpl ? 'Plantilla' : e.id ? 'Editar entreno' : 'Entreno nuevo'}</h1>
      ${!tpl && e.status === 'publicado' ? '<p class="notice">Ya está publicado: al guardar, el cliente verá los cambios.</p>' : ''}
      <div class="card">${tpl ? `<div class="fields">${field('Nombre', `<input name="ed-name" data-ed="name" maxlength="80" value="${esc(e.name)}">`)}
          ${field('Contiene', `<select name="ed-tkind" data-ed="tkind">${options([['entreno', 'Un entreno'], ['semana', 'Una semana']], e.tkind)}</select>`)}
          ${field('Nivel', `<select name="ed-level" data-ed="level">${options(entries(LEVELS), e.level)}</select>`)}</div>${field('Objetivo', `<input name="ed-goal" data-ed="goal" maxlength="200" value="${esc(e.goal)}">`)}` : ''}
        ${week ? `<div class="subtabs">${e.days.map((x, k) => `<button type="button" class="btn ghost sm" data-act="oa-tab" data-id="${k}" aria-pressed="${k === e.cur}">${DAYS[x.day - 1]}</button>`).join('')}${e.days.length < 7 ? '<button type="button" class="btn ghost sm" data-act="oa-tab-add">Añadir día</button>' : ''}</div>` : ''}
        <div class="fields">${field('Título del entreno', `<input name="ed-title" data-ed="title" maxlength="80" value="${esc(d.title)}" placeholder="Por ejemplo, Tren superior">`)}
          ${week ? field('Día', `<select name="ed-day" data-ed="day">${options(DAYS.map((n, k) => [k + 1, n]), d.day)}</select>`) : tpl ? '' : field('Fecha', `<input name="ed-date" data-ed="date" type="date" value="${e.date}">`)}</div>
        ${field('Introducción para el cliente', `<textarea name="ed-intro" data-ed="intro" maxlength="1000">${esc(d.intro)}</textarea>`)}
        ${week && e.days.length > 1 ? '<button type="button" class="btn danger sm" data-act="oa-tab-del">Quitar este día</button>' : ''}</div>
      <div class="card" style="margin-top:1rem"><h3>Para todos los ejercicios</h3><div class="fields four">${[['n', 'Series'], ['reps', 'Repeticiones'], ['seg', 'Tiempo (segundos)'], ['rest', 'Descanso (segundos)']].map(([k, l]) =>
        field(l, `<input name="ed-def-${k}" data-ed="def.${k}" inputmode="numeric" maxlength="4" value="${esc(e.def[k])}">`)).join('')}</div>
        <p class="small muted" style="margin:0 0 .6rem">Lo llevarán los ejercicios que añadas. El tiempo solo se usa en los que se miden por tiempo.</p>${d.items.length ? '<button type="button" class="btn ghost sm" data-act="oa-apply-def">Aplicar también a los que ya hay</button>' : ''}</div>
      <div class="exlist">${d.items.map((it, i) => edItemHTML(it, i, d.items.length)).join('')}</div>
      <button type="button" class="btn block" style="margin-top:1rem" data-act="oa-add">Añadir ejercicios</button>
      <div class="actions edfoot">${tpl ? '<button class="btn gold" data-act="oa-save">Guardar plantilla</button>'
        : `${e.id ? `<button class="btn danger" data-act="oa-delete" data-id="${e.id}">Borrar</button>` : ''}${e.status === 'publicado' ? '<button class="btn gold" data-act="oa-save">Guardar cambios</button>'
          : '<button class="btn ghost" data-act="oa-save">Guardar borrador</button><button class="btn gold" data-act="oa-save" data-v="publicar">Guardar y publicar</button>'}`}</div>`;
  },
};

/* =========================================================================
 * VENTANAS
 * ========================================================================= */
async function modalSheet(id) {
  await loadClients();
  const c = A.clients.find(x => x.user_id === id), n = c || { active: true, mode: 'online', level: 'iniciacion', goals: '', observations: '', trainer_id: trainers().some(t => t[0] === S.settings.defaultTrainer) ? S.settings.defaultTrainer : authUser.id };
  openModal(`${modalHead(`Ficha online de ${userName(id)}`)}<p class="notice">El cliente puede ver esta información.</p><form data-form="oa-sheet" data-id="${id}">
    <label class="check"><input type="checkbox" name="active" ${n.active ? 'checked' : ''}> Tiene el servicio online</label>
    <div class="fields">${field('Modalidad', `<select name="mode">${options([['online', 'Solo online'], ['mixto', 'Online y centro']], n.mode)}</select>`)}
      ${field('Entrenadora', `<select name="trainer">${options(trainers(), n.trainer_id, { empty: 'Sin entrenadora' })}</select>`)}${field('Nivel', `<select name="level">${options(entries(LEVELS), n.level)}</select>`)}</div>
    ${field('Objetivos', `<textarea name="goals" maxlength="2000">${esc(n.goals)}</textarea>`)}
    ${c?.consent_at ? field('Lesiones y molestias', `<textarea name="injuries" maxlength="2000">${esc(c.injuries || '')}</textarea>`) : '<p class="small muted">Las lesiones aparecerán aquí cuando el cliente dé su permiso desde la app. No las escribas en otros campos.</p>'}
    ${field('Observaciones', `<textarea name="observations" maxlength="2000">${esc(n.observations)}</textarea>`)}
    <p class="small muted">Con «Solo online» no puede reservar en el centro. La cuota se cobra como siempre, según el plan que tenga en Clientes.</p>
    <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Guardar ficha</button></div></form>`);
}
/** Seguimiento: lo previsto junto a lo hecho, comentarios y respuesta. */
function modalWorkout(w) {
  const row = it => {
    const lines = [...it.sets.map((s, n) => [n + 1, fmtSet(s) || 'Libre', s.result ? fmtSet(s.result) : '—']), ...it.extras.map(r => ['+', 'Añadida', fmtSet(r)])];
    return `<section class="track"><h3>${it.circuit ? `${it.circuit} · ` : ''}${esc(it.name)}</h3><table><thead><tr><th scope="col">Serie</th><th scope="col">Previsto</th><th scope="col">Hecho</th></tr></thead><tbody>${lines.map(l => `<tr>${l.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>
      ${it.last ? `<p class="small muted">La vez anterior (${fmtDate(it.last.date)}): ${esc(fmtSets(it.last.sets))}</p>` : ''}${it.client_note ? `<p class="pre quote"><b>Comentario:</b> ${esc(it.client_note)}</p>` : ''}</section>`;
  };
  openModal(`${modalHead(w.title)}<p>${cap(fmtLong(w.date))} ${stateBadge(w)}${w.done_on && w.done_on !== w.date ? ` <span class="small muted">Hecho el ${fmtDate(w.done_on)}</span>` : ''}</p>
    ${w.effort ? `<p><b>Esfuerzo:</b> ${w.effort} de 10</p>` : ''}${w.discomfort ? `<p class="pre notice"><b>Molestias:</b> ${esc(w.discomfort)}</p>` : ''}${w.comment ? `<p class="pre quote"><b>Comentario:</b> ${esc(w.comment)}</p>` : ''}
    ${w.list.map(row).join('')}
    ${w.started || w.has_notes || w.state === 'hecho' ? `<form data-form="oa-review" data-id="${w.id}">${field('Respuesta para el cliente', `<textarea name="reply" maxlength="2000">${esc(w.reply)}</textarea>`)}
      <div class="actions">${w.reviewed ? `<button type="button" class="btn ghost" data-act="oa-unreview" data-id="${w.id}">Dejar sin revisar</button>` : ''}<button class="btn gold">${w.reviewed ? 'Guardar respuesta' : 'Marcar como revisado'}</button></div></form>` : ''}
    <div class="row" style="margin-top:1rem">${w.state === 'hecho' ? '' : `<button class="btn ghost sm" data-act="oa-edit" data-id="${w.id}">Editar</button>`}
      <button class="btn ghost sm" data-act="oa-copy" data-kind="entreno" data-id="${w.id}" data-d="${w.date}">Duplicar</button><button class="btn ghost sm" data-act="oa-as-tpl" data-kind="entreno" data-id="${w.id}">Guardar como plantilla</button>
      ${w.started || w.has_notes || w.state === 'hecho' || w.state === 'saltado' ? '' : `<button class="btn ghost sm" data-act="oa-unpublish" data-id="${w.id}">Retirar</button><button class="btn danger sm" data-act="oa-delete" data-id="${w.id}">Borrar</button>`}</div>`);
}
function modalExercise(e, copy) {
  const n = e || { kind: 'fuerza', equipment: 'mancuernas', zone: 'pierna', measure: 'peso_reps', name: '', what: '', how: '', tips: '', mistakes: '' }, id = copy ? '' : e?.id || '';
  const area = (l, k) => field(l, `<textarea name="${k}" maxlength="2000">${esc(n[k])}</textarea>`), sel = (l, k, o) => field(l, `<select name="${k}">${options(entries(o), n[k])}</select>`);
  openModal(`${modalHead(id ? 'Ejercicio' : 'Ejercicio nuevo')}<form data-form="oa-ex" data-id="${id}">${id && !n.reviewed ? `<p>${unreviewedBadge}</p>` : ''}
    ${field('Nombre', `<input name="name" required maxlength="80" value="${esc(n.name)}${copy ? ' (copia)' : ''}">`)}
    <div class="fields">${sel('Tipo', 'kind', KINDS)}${sel('Material', 'equipment', EQUIPMENT)}${sel('Zona', 'zone', ZONES)}${sel('Se anota', 'measure', MEASURES)}</div>
    ${area('Qué es', 'what')}${area('Cómo se hace', 'how')}${area('Recomendaciones', 'tips')}${area('Errores habituales', 'mistakes')}
    ${field('Vídeo (enlace de YouTube)', `<input name="youtube" inputmode="url" value="${n.youtube ? `https://youtu.be/${esc(n.youtube)}` : ''}" placeholder="https://youtu.be/…">`)}
    <p class="small muted">Usa vídeos vuestros o que tengáis permiso para usar. Los vuestros pueden estar en YouTube como «no listados».</p>
    <div class="actions">${id ? `<button type="button" class="btn ghost" data-act="oa-ex-copy" data-id="${id}">Duplicar</button><button type="button" class="btn ghost" data-act="oa-ex-archive" data-id="${id}">${n.archived ? 'Recuperar' : 'Archivar'}</button>` : ''}
      ${id && !n.reviewed ? '<button class="btn ghost" name="ok" value="0">Guardar</button>' : ''}<button class="btn gold" name="ok" value="1">${id && !n.reviewed ? 'Guardar y dar por bueno' : 'Guardar'}</button></div></form>`);
}
function modalPick(swap) {
  A.pick = swap;
  if (A.f.state) A.f.state = '';
  openModal(`${modalHead(swap == null ? 'Añadir ejercicios' : 'Cambiar por otro')}<p class="small muted" id="picked" role="status">${swap == null ? 'Pulsa cada ejercicio que quieras añadir.' : ''}</p>${exFilters(true)}<div id="exlist" data-pick="1">${exListHTML(true)}</div>
    <div class="actions pickfoot"><button type="button" class="btn" data-act="close-modal">${swap == null ? 'Listo' : 'Volver'}</button></div>`);
}
function modalCopy(d) {
  const week = d.kind === 'semana', ids = d.kind === 'entreno' ? [d.id] : A.data.workouts.filter(w => week ? w.date >= d.d && w.date <= addDays(d.d, 6) : w.date === d.d).map(w => w.id);
  openModal(`${modalHead({ entreno: 'Duplicar entreno', dia: 'Duplicar día', semana: 'Duplicar semana' }[d.kind])}<form data-form="oa-copy" data-ids="${ids.join()}" data-kind="${d.kind}" data-d="${d.d}">
    ${field('Para', `<select name="user">${options(activeOnline(), A.uid)}</select>`)}${field(week ? 'Un día de la semana de destino' : 'Fecha', `<input type="date" name="date" required value="${addDays(d.d, 7)}">`)}
    <p class="small muted">Se ${ids.length === 1 ? 'copia' : `copian ${ids.length} entrenos`} en borrador, sin resultados. No se sustituye nada de lo que ya haya.</p>
    <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Duplicar</button></div></form>`);
}
function modalUseTemplate(t, user, date) {
  openModal(`${modalHead(t ? `Usar «${t.name}»` : 'Usar una plantilla')}<form data-form="oa-tpl-use">
    ${t ? `<input type="hidden" name="tpl" value="${t.id}">` : field('Plantilla', `<select name="tpl" required>${options(A.tpl.filter(x => !x.archived).map(x => [x.id, `${x.name} (${x.kind === 'semana' ? 'semana' : 'un entreno'})${x.reviewed ? '' : ', sin revisar'}`]))}</select>`)}
    ${user ? `<input type="hidden" name="user" value="${user}">` : field('Cliente', `<select name="user" required>${options(activeOnline())}</select>`)}
    ${field('Fecha', `<input type="date" name="date" required value="${date || todayISO()}">`)}<p class="small muted">Si es una plantilla de semana, se reparte en la semana de esa fecha. Todo queda en borrador para que lo adaptes.</p>
    <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Copiar al plan</button></div></form>`);
}

/* =========================================================================
 * ACCIONES
 * ========================================================================= */
/** Abre una pantalla con datos propios: pinta, carga y vuelve a pintar. */
async function show(view) {
  ui.view = view; ui.loadError = null; closeModal(); render(); window.scrollTo(0, 0);
  await loadView(); if (ui.view === view) render();
}
const openEditor = ed => { A.ed = ed; return show('admin-entreno'); };
/** Cambios en el editor que obligan a repintar. */
const edit = f => { f(curDay()); A.ed.dirty = true; render(); };
/** Lee algo del servidor antes de abrir una ventana, con aviso si falla. */
async function fetchThen(load, open) {
  if (A.wait) return;
  A.wait = true;
  try { open(await load()); } catch (e) { console.error(e); toast(errMsg(e), 'error'); } finally { A.wait = false; }
}
const warnPast = async dates => !dates.some(d => d < todayISO()) || await ask(dates.length === 1 ? 'La fecha ya ha pasado: al cliente le saldrá como atrasado.' : 'Algunas fechas ya han pasado: esos entrenos le saldrán al cliente como atrasados.', { ok: 'Publicar igualmente' }) === true;

const ONLINE_ADMIN_ACTIONS = {
  'on-sheet': d => fetchThen(() => modalSheet(d.id), () => {}),
  'oa-client': d => { if (A.uid !== d.id) { A.uid = d.id; A.data = null; A.week = mondayOf(todayISO()); } return show('admin-cliente'); },
  'oa-new-client': () => {
    const have = new Set(A.clients.map(c => c.user_id)), list = clients().filter(u => u.active && !have.has(u.id)).map(u => [u.id, u.name]);
    if (!list.length) return toast('Todos los clientes activos ya tienen ficha online. Da de alta a la persona en Clientes.', 'error');
    openModal(`${modalHead('Añadir cliente online')}<form data-form="oa-new">${field('Cliente', `<select name="user">${options(list)}</select>`)}<p class="small muted">¿No aparece? Primero dale de alta en la sección Clientes.</p>
      <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Continuar</button></div></form>`);
  },
  'oa-week': async d => {
    A.week = num(d.d) ? addDays(A.week, num(d.d)) : mondayOf(todayISO());
    await loadView(); render();
  },
  'oa-day': d => {
    const has = A.data.workouts.some(w => w.date === d.d);
    if (!curClient().active) return toast('Activa primero el servicio online en su ficha', 'error');
    openModal(`${modalHead(cap(fmtLong(d.d)))}<ul class="plist"><li><button class="prow" data-act="oa-new" data-d="${d.d}"><span class="grow">Entreno nuevo</span>${icon('chevron')}</button></li>
      <li><button class="prow" data-act="oa-from-tpl" data-d="${d.d}"><span class="grow">Usar una plantilla</span>${icon('chevron')}</button></li>
      ${has ? `<li><button class="prow" data-act="oa-copy" data-kind="dia" data-d="${d.d}"><span class="grow">Duplicar este día en otra fecha</span>${icon('chevron')}</button></li>` : ''}</ul>`, 'sheet');
  },
  'oa-new': d => openEditor(edWorkout({ user_id: A.uid, date: d.d })),
  'oa-from-tpl': d => fetchThen(ONLINE_ADMIN_LOADERS['admin-plantillas'], () => A.tpl.some(t => !t.archived) ? modalUseTemplate(null, A.uid, d.d) : toast('Todavía no hay plantillas', 'error')),
  'oa-open': d => fetchThen(() => rpc('admin_workout', { p_id: d.id }), w => !w ? toast('Este entreno ya no existe', 'error') : w.status === 'borrador' ? openEditor(edWorkout(w)) : modalWorkout(w)),
  'oa-edit': d => fetchThen(() => rpc('admin_workout', { p_id: d.id }), w => openEditor(edWorkout(w))),
  'oa-copy': d => modalCopy(d),
  'oa-publish-week': async d => {
    const list = A.data.workouts.filter(w => w.status === 'borrador' && w.date >= d.d && w.date <= addDays(d.d, 6));
    if (!await warnPast(list.map(w => w.date))) return;
    return act(() => rpc('admin_publish_workouts', { p_ids: list.map(w => w.id) }), n => `${plural(n, 'entreno publicado', 'entrenos publicados')}. El cliente ya lo ve`);
  },
  'oa-unpublish': async d => { closeModal(); return act(() => rpc('admin_unpublish_workout', { p_id: d.id }), 'Entreno retirado: vuelve a ser un borrador'); },
  'oa-delete': async d => {
    if (!await ask('¿Borrar este entreno? No se puede deshacer.', { ok: 'Borrar', danger: true })) return;
    closeModal();
    return act(async () => { await rpc('admin_delete_workout', { p_id: d.id }); if (A.ed) { A.ed = null; ui.view = 'admin-cliente'; } }, 'Entreno borrado');
  },
  'oa-unreview': d => { closeModal(); return act(() => rpc('admin_review_workout', { p_id: d.id, p_reviewed: false }), 'Vuelve a estar sin revisar'); },
  'oa-as-tpl': d => {
    const n = d.kind === 'semana', c = curClient();
    openModal(`${modalHead('Guardar como plantilla')}<form data-form="oa-as-tpl" data-kind="${d.kind}" data-id="${d.id || ''}" data-d="${d.d || ''}">${field('Nombre', '<input name="name" required maxlength="80">')}
      ${field('Nivel', `<select name="level">${options(entries(LEVELS), c?.level)}</select>`)}${field('Objetivo', '<input name="goal" maxlength="200">')}<p class="small muted">Se ${n ? 'guardan los entrenos de la semana' : 'guarda el entreno'}, sin datos del cliente ni resultados. Revisa que las indicaciones no digan nada personal.</p>
      <div class="actions"><button type="button" class="btn ghost" data-act="close-modal">Volver</button><button class="btn">Guardar</button></div></form>`);
  },
  /* ---------- ejercicios ---------- */
  'oa-ex': d => modalExercise(d.id ? exOf(d.id) : null),
  'oa-ex-copy': d => modalExercise(exOf(d.id), true),
  'oa-ex-ok': async d => {   // sin recargar toda la app: se suelen dar por buenos muchos seguidos
    const e = exOf(d.id);
    try { must(await sb.from('exercises').update({ reviewed: true }).eq('id', d.id)); e.reviewed = true; } catch (err) { return toast(errMsg(err), 'error'); }
    const all = [...document.querySelectorAll('[data-act="oa-ex-ok"]')], after = all[all.findIndex(b => b.dataset.id === d.id) + 1]?.dataset.id;
    render(); if (after) $(`[data-act="oa-ex-ok"][data-id="${after}"]`)?.focus({ preventScroll: true });
  },
  'oa-ex-archive': d => { const e = exOf(d.id); closeModal(); return act(async () => must(await sb.from('exercises').update({ archived: !e.archived }).eq('id', d.id)), e.archived ? 'Ejercicio recuperado' : 'Ejercicio archivado. Los entrenos que lo usan no cambian'); },
  /* ---------- plantillas ---------- */
  'oa-tpl-archived': () => { A.tplState = A.tplState ? '' : 'archivadas'; render(); },
  'oa-tpl-edit': d => openEditor(edTemplate(d.id ? byId(A.tpl, d.id) : {})),
  'oa-tpl-set': d => act(async () => must(await sb.from('workout_templates').update({ [d.kind]: !!d.v }).eq('id', d.id)), 'Plantilla guardada'),
  'oa-tpl-use': d => activeOnline().length ? modalUseTemplate(byId(A.tpl, d.id)) : toast('Primero añade un cliente online', 'error'),
  /* ---------- editor ---------- */
  'oa-add': () => modalPick(null),
  'oa-swap': d => modalPick(num(d.id)),
  'oa-pick': d => {
    const ex = exOf(d.id), items = curDay().items;
    if (A.pick != null) {
      const it = items[A.pick], keep = it.measure === ex.measure;
      Object.assign(it, { exercise_id: ex.id, name: ex.name, measure: ex.measure }); if (!keep) it.sets = defaultSets(ex.measure);
      closeModal();
    } else {
      items.push({ ...edItem({ exercise_id: ex.id, name: ex.name, measure: ex.measure }), rest: A.ed.def.rest, sets: defaultSets(ex.measure) });
      $('#picked').textContent = `Añadido: ${ex.name}. Ya son ${plural(items.length, 'ejercicio', 'ejercicios')}.`;
    }
    A.ed.dirty = true; render();
  },
  'oa-see': d => { const it = curDay().items[d.id]; openModal(`${modalHead(it.name)}${exerciseHTML(exOf(it.exercise_id))}`, 'sheet'); },
  'oa-move': d => edit(x => { const i = num(d.id), [it] = x.items.splice(i, 1); x.items.splice(i + num(d.d), 0, it); }),
  'oa-del': d => edit(x => x.items.splice(num(d.id), 1)),
  'oa-set-add': d => edit(x => { const s = x.items[d.id].sets; s.push({ id: null, done: false, t: { ...(s[s.length - 1]?.t || edSet().t) } }); }),
  'oa-set-del': d => edit(x => x.items[d.id].sets.splice(num(d.d), 1)),
  'oa-set-same': d => edit(x => { const s = x.items[d.id].sets; s.slice(1).forEach(y => { if (!y.done) y.t = { ...s[0].t }; }); }),
  'oa-apply-def': () => {
    const skip = curDay().items.filter(touched).length;
    edit(x => x.items.filter(it => !touched(it)).forEach(it => { it.sets = defaultSets(it.measure, it.sets); it.rest = A.ed.def.rest; }));
    if (skip) toast('Los ejercicios que ya tienen resultados no se han cambiado');
  },
  'oa-tab': d => { A.ed.cur = num(d.id); render(); },
  'oa-tab-add': () => {
    const used = A.ed.days.map(x => x.day), day = [1, 2, 3, 4, 5, 6, 7].find(n => !used.includes(n));
    const n = edDay({ day, title: 'Entreno' });
    A.ed.days = [...A.ed.days, n].sort((a, b) => a.day - b.day); A.ed.cur = A.ed.days.indexOf(n); A.ed.dirty = true; render();
  },
  'oa-tab-del': async () => {
    if (!await ask('¿Quitar este día de la plantilla?', { ok: 'Quitar', danger: true })) return;
    A.ed.days.splice(A.ed.cur, 1); A.ed.cur = 0; A.ed.dirty = true; render();
  },
  'oa-save': async d => {
    const e = A.ed, pub = d.v === 'publicar';
    let days;
    try {
      days = e.days.map(x => dayJSON(x, e.kind === 'entreno'));
      if (days.some(x => !x.title)) throw new Error('Ponle un título al entreno');
      if (e.kind === 'plantilla' && !e.name.trim()) throw new Error('Ponle un nombre a la plantilla');
      if (e.kind === 'entreno' && !e.date) throw new Error('Elige el día');
    } catch (err) { return toast(errMsg(err), 'error'); }
    if (e.kind === 'plantilla') {
      if (e.tkind === 'entreno' && days.length > 1 && !await ask('Has elegido «Un entreno», pero hay varios días. Se guardará solo el primero.', { ok: 'Guardar el primero' })) return;
      return act(async () => {
        await rpc('admin_save_workout_template', { p_id: e.id, p_name: e.name, p_kind: e.tkind, p_level: e.level, p_goal: e.goal, p_content: e.tkind === 'entreno' ? days.slice(0, 1) : days });
        A.ed = null; ui.view = 'admin-plantillas';
      }, 'Plantilla guardada');
    }
    if (pub && !await warnPast([e.date])) return;
    return act(async () => {
      const x = days[0], id = await rpc('admin_save_workout', { p_id: e.id, p_user: e.user, p_date: e.date, p_title: x.title, p_intro: x.intro, p_items: x.items });
      if (pub) try { await rpc('admin_publish_workouts', { p_ids: [id] }); } catch (err) {   // guardado, pero no publicado: se sigue editando el mismo
        A.ed = edWorkout(await rpc('admin_workout', { p_id: id }));
        throw new Error(`Guardado en borrador, pero no publicado. ${errMsg(err)}`);
      }
      A.ed = null; ui.view = 'admin-cliente'; A.uid = e.user;
      if (e.date < A.week || e.date > addDays(A.week, WEEKS * 7 - 1)) A.week = mondayOf(e.date);
    }, pub ? 'Entreno publicado. El cliente ya lo ve' : e.status === 'publicado' ? 'Cambios guardados' : 'Borrador guardado');
  },
};
const ONLINE_ADMIN_FORMS = {
  'oa-new'(fd) { return modalSheet(fd.get('user')); },
  async 'oa-sheet'(fd, f) {
    let ok = false;
    await act(async () => {
      await rpc('admin_save_online_client', { p_user: f.dataset.id, p_active: fd.get('active') === 'on', p_mode: fd.get('mode'), p_trainer: fd.get('trainer') || null, p_level: fd.get('level'),
        p_goals: fd.get('goals'), p_observations: fd.get('observations'), p_injuries: fd.has('injuries') ? fd.get('injuries') : null });
      ok = true;
    }, 'Ficha guardada');
    if (ok) closeModal();   // si el servidor no lo permite, la ficha sigue abierta con lo escrito
  },
  'oa-review'(fd, f) { closeModal(); return act(() => rpc('admin_review_workout', { p_id: f.dataset.id, p_reviewed: true, p_reply: fd.get('reply') }), 'Revisado'); },
  'oa-copy'(fd, f) {
    const { kind, d, ids } = f.dataset, to = fd.get('date'), user = fd.get('user');
    closeModal();
    return act(async () => {
      const n = await rpc('admin_copy_workouts', { p_ids: ids.split(','), p_user: user, p_days: kind === 'semana' ? daysBetween(d, mondayOf(to)) : daysBetween(d, to) });
      A.uid = user; ui.view = 'admin-cliente'; if (to < A.week || to > addDays(A.week, WEEKS * 7 - 1)) A.week = mondayOf(to);
      return n;
    }, n => `${plural(n, 'entreno copiado', 'entrenos copiados')} en borrador`);
  },
  'oa-tpl-use'(fd) {
    const user = fd.get('user'), date = fd.get('date'); closeModal();
    return act(async () => { const n = await rpc('admin_apply_template', { p_template: fd.get('tpl'), p_user: user, p_date: date }); A.uid = user; A.week = mondayOf(date); ui.view = 'admin-cliente'; return n; },
      n => `${plural(n, 'entreno copiado', 'entrenos copiados')} en borrador`);
  },
  async 'oa-as-tpl'(fd, f) {
    const { kind, id, d } = f.dataset, list = kind === 'semana' ? A.data.workouts.filter(w => w.date >= d && w.date <= addDays(d, 6)) : [{ id }];
    closeModal();
    return act(async () => {
      const full = await Promise.all(list.map(w => rpc('admin_workout', { p_id: w.id })));
      if (!A.ex) await loadExercises();
      await rpc('admin_save_workout_template', { p_id: null, p_name: fd.get('name'), p_kind: kind, p_level: fd.get('level'), p_goal: fd.get('goal'),
        p_content: full.map(w => dayJSON({ ...edDay(w), day: kind === 'semana' ? weekday(w.date) : 1 }, false)) });
    }, 'Plantilla guardada');
  },
  async 'oa-ex'(fd, f) {
    const id = f.dataset.id, row = { youtube: youtubeId(fd.get('youtube')) };
    for (const k of ['name', 'kind', 'equipment', 'zone', 'measure', 'what', 'how', 'tips', 'mistakes']) row[k] = fd.get(k).trim();
    if (!id || A.okBtn !== '0') row.reviewed = true;
    let ok = false;
    await act(async () => { must(id ? await sb.from('exercises').update(row).eq('id', id) : await sb.from('exercises').insert(row)); A.ex = null; ok = true; }, 'Ejercicio guardado');
    if (ok) closeModal();
  },
};

/* =========================================================================
 * ESCUCHAS
 * ========================================================================= */
// Qué botón ha enviado la ficha de un ejercicio («Guardar» o «Guardar y dar por bueno»).
document.addEventListener('submit', e => { A.okBtn = e.submitter?.name === 'ok' ? e.submitter.value : null; }, true);
document.addEventListener('input', e => {
  const t = e.target, k = t.dataset?.af;
  if (k) {
    A.f[k] = t.value;
    const box = $('#modal').open ? $('#modal #exlist') : $('#exlist');
    if (box) box.innerHTML = exListHTML(!!box.dataset.pick);
    return;
  }
  if (!t.dataset?.ed || !A.ed) return;
  const p = t.dataset.ed.split('.'), v = t.value, e2 = A.ed;
  e2.dirty = true;
  if (p[0] === 'def') e2.def[p[1]] = v;
  else if (p.length === 3) curDay().items[p[0]].sets[p[1]].t[p[2]] = v;
  else if (p.length === 2) curDay().items[p[0]][p[1]] = v;
  else if (p[0] === 'title' || p[0] === 'intro') curDay()[p[0]] = v;
  else if (p[0] === 'day') {
    const d = curDay(), other = e2.days.find(x => x !== d && x.day === num(v));
    if (other) other.day = d.day;   // cambia el sitio con el que ya estaba ese día
    d.day = num(v); e2.days.sort((a, b) => a.day - b.day); e2.cur = e2.days.indexOf(d); render();
  } else { e2[p[0]] = v; if (p[0] === 'tkind') { e2.cur = 0; render(); } }
});
