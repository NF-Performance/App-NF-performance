// Pruebas del cliente online (010_online.sql).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as nuevo } from 'node:crypto';
import { crearBase, aplicar, como } from './base.mjs';

const db = await crearBase({ hasta: '009' });
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => (await q(sql, p))[0];
const alta = async (name, role = 'cliente', notes = '') => {
  const { id } = await uno('insert into auth.users default values returning id');
  await db.query('insert into profiles (id, name, role, notes) values ($1, $2, $3, $4)', [id, name, role, notes]);
  return id;
};
const hoy = d => db.exec(`create or replace function local_today() returns date language sql stable set search_path = public as $$ select '${d}'::date $$`);
const rpc = (uid, name, args = {}) => como(db, uid, async tx => {
  const k = Object.keys(args);
  return (await tx.query(`select ${name}(${k.map((x, i) => `${x} => $${i + 1}`).join(', ')}) r`, Object.values(args))).rows[0]?.r;
});
const falla = (p, re) => assert.rejects(p, re);
const avisos = async u => (await q('select title from notifications where user_id = $1 order by created_at', [u])).map(x => x.title);

await db.exec('delete from bookings; delete from sessions');
const lydia = await alta('Lydia', 'admin'), marta = await alta('Marta', 'admin');
const ana = await alta('Ana', 'cliente', 'Paga su madre'), luis = await alta('Luis'), eva = await alta('Eva');
await aplicar(db, '010_online.sql');
const real = (await uno('select local_today()::text d')).d;               // "hoy" de verdad: las clases del centro usan la hora real
const mas = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

const ej = async (name, measure, reviewed = true) => (await uno(`insert into exercises (name, kind, equipment, zone, measure, reviewed) values ($1, 'fuerza', 'otro', 'pierna', $2, $3) returning id`, [name, measure, reviewed])).id;
const sentadilla = await ej('Sentadilla', 'peso_reps'), plancha = await ej('Plancha', 'tiempo'), dudoso = await ej('Dudoso', 'reps', false);
const item = (exercise_id, sets, x = {}) => ({ exercise_id, circuit: null, rest: 60, notes: '', sets, ...x });
const dos = [item(sentadilla, [{ reps: 10, kilos: 20 }, { reps: 8, kilos: 22.5 }]), item(plancha, [{ seconds: 30 }])];
const guardar = (u, date, items = dos, id = null, title = 'Pierna') => rpc(lydia, 'admin_save_workout', { p_id: id, p_user: u, p_date: date, p_title: title, p_intro: '', p_items: JSON.stringify(items) });
const publicar = (...ids) => rpc(lydia, 'admin_publish_workouts', { p_ids: ids });
const ficha = (u, x = {}) => rpc(lydia, 'admin_save_online_client', { p_user: u, p_active: true, p_mode: 'online', p_trainer: lydia, p_level: 'iniciacion', p_goals: 'Correr', p_observations: '', ...x });
const listo = async (u, date, items) => { const id = await guardar(u, date, items); await publicar(id); return id; };
const ver = (u, id) => rpc(u, 'my_workout', { p_id: id });
const anotar = (u, w, i, s, x = {}) => rpc(u, 'log_set', { p_id: x.id || nuevo(), p_workout: w, p_item: i, p_set: s, p_reps: x.reps ?? 10, p_kilos: x.kilos ?? null, p_at: x.at ?? null });
const editable = w => w.list.map(i => ({ id: i.id, exercise_id: i.exercise_id, circuit: i.circuit, rest: i.rest, notes: i.notes, sets: i.sets.map(({ result, ...s }) => s) }));

test('las notas internas pasan a un sitio que el cliente no puede leer', async () => {
  assert.equal((await uno('select notes from profiles where id = $1', [ana])).notes, '');
  assert.equal((await uno('select body from profile_notes where user_id = $1', [ana])).body, 'Paga su madre');
  assert.equal((await como(db, ana, tx => tx.query('select * from profile_notes'))).rows.length, 0);
  assert.equal((await como(db, lydia, tx => tx.query('select * from profile_notes'))).rows.length, 1);
});

test('la app anterior guarda la ficha sin borrar las notas, y añade las que escriba', async () => {
  const a = { p_user: ana, p_name: 'Ana', p_phone: '', p_role: 'cliente', p_plan: null, p_active: true, p_fixed: '[]' };
  const nota = async () => (await uno('select body from profile_notes where user_id = $1', [ana]))?.body;
  await rpc(lydia, 'admin_set_user', { ...a, p_notes: '' });
  assert.equal(await nota(), 'Paga su madre');
  await rpc(lydia, 'admin_set_user', { ...a, p_notes: 'Rodilla' });
  await rpc(lydia, 'admin_set_user', { ...a, p_notes: 'Rodilla' });
  assert.equal(await nota(), 'Paga su madre\nRodilla');
  await rpc(lydia, 'admin_set_notes', { p_user: ana, p_notes: '' });
  assert.equal(await nota(), undefined);
  await falla(rpc(ana, 'admin_set_notes', { p_user: ana, p_notes: 'x' }), /administra|permiso|acceso/i);
});

test('sin ficha activa no hay servicio online', async () => {
  assert.equal(await rpc(ana, 'my_online'), null);
  assert.deepEqual(await rpc(ana, 'my_workouts', { p_from: '2027-01-01', p_to: '2027-12-31' }), []);
  await falla(guardar(ana, '2027-01-04'), /no tiene activado/);
  await falla(ficha(lydia), /Cliente no encontrado/);
  await falla(ficha(ana, { p_trainer: luis }), /cuenta de administración/);
  await ficha(ana); await ficha(luis, { p_mode: 'mixto', p_trainer: null });
  assert.equal((await rpc(ana, 'my_online')).trainer, 'Lydia');
});

test('un borrador no se ve; publicar avisa una sola vez y es todo o nada', async () => {
  await hoy('2027-01-04');
  const a = await guardar(ana, '2027-01-04'), b = await guardar(ana, '2027-01-06', [item(dudoso, [{ reps: 5 }])]);
  assert.equal(await ver(ana, a), null);
  await falla(publicar(a, b), /por revisar.*Dudoso/);
  assert.equal(await ver(ana, a), null);
  await falla(publicar(await guardar(ana, '2027-01-07', [])), /no tiene ejercicios/);
  await falla(publicar(await guardar(ana, '2027-01-07', [item(plancha, [{ reps: 5 }])])), /Faltan series/);
  await falla(publicar(await guardar(ana, '2027-01-07', [item(plancha, [])])), /Faltan series/);
  await db.query('update exercises set reviewed = true where id = $1', [dudoso]);
  assert.equal(await publicar(a, b), 2);
  await db.query('update exercises set reviewed = false where id = $1', [dudoso]);
  assert.deepEqual(await avisos(ana), ['Tienes entrenos nuevos']);
  const w = await ver(ana, a);
  assert.deepEqual([w.state, w.list.length, w.list[0].sets.length, w.list[1].sets[0].seconds], ['pendiente', 2, 2, 30]);
  await falla(guardar(ana, '2027-01-04', [...editable(w), item(dudoso, [{ reps: 5 }])], a), /por revisar/);
  assert.equal((await ver(ana, a)).list.length, 2);
  await falla(publicar(await guardar(ana, '2027-01-08'), await guardar(luis, '2027-01-08')), /un cliente cada vez/);
});

test('cada cliente solo ve y anota lo suyo', async () => {
  const id = await listo(ana, '2027-01-05'), w = await ver(ana, id), i = w.list[0];
  assert.equal(await ver(luis, id), null);
  await falla(anotar(luis, id, i.id, i.sets[0].id), /ya no está disponible/);
  for (const t of ['exercises', 'online_clients', 'online_health', 'workouts', 'workout_items', 'workout_sets', 'workout_results', 'workout_item_notes', 'workout_discomfort', 'workout_templates', 'profile_notes']) {
    assert.equal((await como(db, ana, tx => tx.query(`select * from ${t}`))).rows.length, 0, t);
    await falla(como(db, null, tx => tx.query(`select * from ${t}`)), /permission denied/);
    await falla(como(db, ana, tx => tx.query(`delete from ${t}`)), /permission denied/);
  }
  for (const [f, a] of [['admin_online_clients', {}], ['admin_workout', { p_id: id }], ['admin_delete_workout', { p_id: id }]]) await falla(rpc(ana, f, a), /administra|permiso|acceso/i);
  assert.equal((await uno('select count(*)::int n from workouts where id = $1', [id])).n, 1);
});

test('nadie sin sesión puede ejecutar funciones nuevas, y las internas no están abiertas', async () => {
  const r = await q(`select proname, has_function_privilege('anon', oid, 'execute') an, has_function_privilege('authenticated', oid, 'execute') au from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('my_online','my_workouts','my_workout','log_set','unlog_set','note_item','finish_workout','skip_workout','unskip_workout','save_my_health','admin_save_online_client','admin_online_clients',
    'admin_client_workouts','admin_workout','admin_save_workout','admin_publish_workouts','admin_unpublish_workout','admin_delete_workout','admin_copy_workouts','admin_save_workout_template','admin_apply_template',
    'admin_review_workout','admin_set_notes','only_online','require_online','notify_trainer','workout_state','workout_head','result_json','workout_full','trg_only_online','my_open_workout','clamp_at','check_publishable','workout_touched','draft_from')`);
  assert.equal(r.length, 36);
  assert.deepEqual(r.filter(x => x.an), []);
  assert.equal(r.filter(x => x.au).length, 23);
});

test('anotar: reintento, dos móviles, corrección tardía, quitar y serie añadida', async () => {
  const id = await listo(ana, '2027-01-11'), i = (await ver(ana, id)).list[0], s = i.sets[0].id, r1 = nuevo();
  await db.query(`update workouts set published_at = '2026-01-01' where id = $1`, [id]);
  await anotar(ana, id, i.id, s, { id: r1, reps: 10, kilos: 20, at: '2026-06-01T10:00Z' });
  await anotar(ana, id, i.id, s, { id: r1, reps: 10, kilos: 20, at: '2026-06-01T10:00Z' });
  await anotar(ana, id, i.id, s, { reps: 12, kilos: 20, at: '2026-06-01T10:05Z' });   // otro móvil
  await anotar(ana, id, i.id, s, { id: r1, reps: 1, at: '2026-06-01T09:00Z' });         // más antiguo: no pisa
  let w = await ver(ana, id);
  assert.deepEqual([w.list[0].sets[0].result.reps, w.list[0].sets[0].result.kilos, w.started], [12, 20, true]);
  const x = nuevo();
  await anotar(ana, id, i.id, null, { id: x, reps: 5 }); await anotar(ana, id, i.id, null, { id: x, reps: 5 });
  assert.equal((await ver(ana, id)).list[0].extras.length, 1);
  await rpc(ana, 'unlog_set', { p_id: x, p_workout: id });
  await rpc(ana, 'unlog_set', { p_id: nuevo(), p_workout: id, p_set: s });
  w = await ver(ana, id);
  assert.deepEqual([w.list[0].extras.length, w.list[0].sets[0].result, w.started], [0, null, false]);
  await falla(anotar(ana, id, i.id, w.list[1].sets[0].id), /ya no está en el entreno/);
  await falla(rpc(ana, 'log_set', { p_id: nuevo(), p_workout: id, p_item: i.id, p_set: s }), /Escribe lo que has hecho/);
  await falla(anotar(ana, id, i.id, s, { reps: -1 }), /check/);
});

test('no se puede pisar el resultado de otra persona enviando su identificador', async () => {
  const a = await listo(ana, '2027-01-12'), b = await listo(luis, '2027-01-12'), r = nuevo();
  const ia = (await ver(ana, a)).list[0], ib = (await ver(luis, b)).list[0];
  await anotar(ana, a, ia.id, ia.sets[0].id, { id: r, reps: 9 });
  await falla(anotar(luis, b, ib.id, ib.sets[0].id, { id: r, reps: 1 }), /No se ha podido guardar/);
  await rpc(luis, 'unlog_set', { p_id: r, p_workout: b });
  assert.equal((await ver(ana, a)).list[0].sets[0].result.reps, 9);
});

test('terminar: hace falta una serie, avisa una vez y luego se puede corregir', async () => {
  const id = await listo(ana, '2027-01-13'), i = (await ver(ana, id)).list[0];
  await db.query('delete from notifications');
  await falla(rpc(ana, 'finish_workout', { p_workout: id }), /al menos una serie/);
  await anotar(ana, id, i.id, i.sets[0].id);
  await falla(rpc(ana, 'finish_workout', { p_workout: id, p_effort: 11 }), /1 al 10/);
  await rpc(ana, 'finish_workout', { p_workout: id, p_effort: 7, p_comment: 'Bien', p_discomfort: 'Rodilla' });
  await rpc(ana, 'finish_workout', { p_workout: id, p_effort: 8, p_comment: 'Bien' });
  const w = await ver(ana, id);
  assert.deepEqual([w.state, w.effort, w.comment, w.discomfort], ['hecho', 8, 'Bien', null]); // sin permiso de salud, las molestias no se guardan
  assert.deepEqual(await avisos(lydia), ['Entreno terminado']); assert.deepEqual(await avisos(marta), []);
  await rpc(lydia, 'admin_review_workout', { p_id: id, p_reviewed: true, p_reply: 'Genial' });
  await rpc(lydia, 'admin_review_workout', { p_id: id, p_reviewed: true, p_reply: 'Genial' });
  assert.deepEqual(await avisos(ana), ['Tu entrenadora te ha contestado']);
  await rpc(ana, 'finish_workout', { p_workout: id, p_effort: 9, p_comment: 'Bien' });
  assert.equal((await rpc(lydia, 'admin_workout', { p_id: id })).reviewed, true);  // cambiar solo el esfuerzo no lo devuelve a pendiente
  await rpc(ana, 'note_item', { p_workout: id, p_item: i.id, p_text: 'Me costó' });
  assert.equal((await rpc(lydia, 'admin_workout', { p_id: id })).reviewed, false);
  await falla(guardar(ana, '2027-01-13', dos, id), /ya está terminado/);
});

test('saltar y volver a hacerlo; atrasado', async () => {
  await hoy('2027-01-20');
  const id = await listo(luis, '2027-01-19'), i = (await ver(luis, id)).list[0];
  assert.equal((await ver(luis, id)).state, 'atrasado');
  await db.query('delete from notifications');
  await rpc(luis, 'skip_workout', { p_workout: id }); await rpc(luis, 'skip_workout', { p_workout: id });
  assert.equal((await ver(luis, id)).state, 'saltado');
  assert.deepEqual([await avisos(lydia), await avisos(marta)], [['Entreno saltado'], ['Entreno saltado']]); // sin entrenadora: a toda la administración
  await db.query('update settings set default_trainer = $1', [marta]);
  await rpc(luis, 'unskip_workout', { p_workout: id }); await db.query('delete from notifications');
  await rpc(luis, 'skip_workout', { p_workout: id });
  assert.deepEqual([await avisos(lydia), await avisos(marta)], [[], ['Entreno saltado']]);
  await anotar(luis, id, i.id, i.sets[0].id);                                       // hacer una serie lo recupera
  assert.equal((await ver(luis, id)).state, 'atrasado');
  await falla(rpc(luis, 'skip_workout', { p_workout: id }), /Ya has anotado/);
  await db.query('update settings set default_trainer = null');
});

test('cambiar un entreno empezado no altera ni pierde lo anotado', async () => {
  const id = await listo(ana, '2027-01-21'), w = await ver(ana, id), i = w.list[0];
  await anotar(ana, id, i.id, i.sets[0].id, { reps: 10, kilos: 25 });
  const e = editable(w);
  await falla(guardar(ana, '2027-01-21', [e[1]], id), /resultados anotados en: Sentadilla/);
  await falla(guardar(ana, '2027-01-21', [{ ...e[0], sets: [e[0].sets[1]] }, e[1]], id), /series ya anotadas/);
  await falla(guardar(ana, '2027-01-21', [{ ...e[0], exercise_id: plancha }, e[1]], id), /no se puede cambiar por otro/);
  await falla(rpc(lydia, 'admin_delete_workout', { p_id: id }), /no se puede borrar/);
  await falla(rpc(lydia, 'admin_unpublish_workout', { p_id: id }), /no se puede retirar/);
  await guardar(ana, '2027-01-22', [{ ...e[1], sets: [{ ...e[1].sets[0], seconds: 45 }] }, { ...e[0], sets: [{ ...e[0].sets[0], reps: 99 }, { ...e[0].sets[1], reps: 6 }, { reps: 4 }] }], id);
  const v = await ver(ana, id);
  assert.deepEqual([v.date, v.list.map(x => x.name), v.list[0].sets[0].seconds], ['2027-01-22', ['Plancha', 'Sentadilla'], 45]);
  assert.deepEqual(v.list[1].sets.map(s => [s.reps, s.result?.kilos ?? null]), [[10, 25], [6, null], [4, null]]);
  await falla(guardar(ana, '2027-01-22', [{ ...e[0], id: nuevo() }], id), /ha cambiado/);
});

test('«última vez» es la anterior, no la de otro cliente ni la de después', async () => {
  const hacer = async (u, date, kilos, at) => {
    const id = await listo(u, date, [item(plancha, [{ seconds: 1 }]), item(sentadilla, [{ reps: 5 }])]);
    await db.query(`update workouts set published_at = '2025-01-01' where id = $1`, [id]);
    const i = (await ver(u, id)).list[1]; await anotar(u, id, i.id, i.sets[0].id, { reps: 5, kilos, at }); return id;
  };
  const x = await alta('Xavi'); await ficha(x);
  const a = await hacer(x, '2027-02-01', 30, '2025-02-01T10:00Z');
  await hacer(luis, '2027-02-02', 99, '2025-02-02T10:00Z');
  const b = await hacer(x, '2027-02-03', 35, '2025-02-03T10:00Z');
  assert.equal((await ver(x, a)).list[1].last, null);
  assert.deepEqual((await ver(x, b)).list[1].last, { date: '2025-02-01', sets: [(await ver(x, a)).list[1].sets[0].result] });
});

test('duplicar crea borradores limpios, también para otra persona', async () => {
  const id = await listo(ana, '2027-02-08'), i = (await ver(ana, id)).list[0];
  await anotar(ana, id, i.id, i.sets[0].id);
  assert.equal(await rpc(lydia, 'admin_copy_workouts', { p_ids: [id], p_user: luis, p_days: 7 }), 1);
  const [c] = (await rpc(lydia, 'admin_client_workouts', { p_user: luis, p_from: '2027-02-15', p_to: '2027-02-15' })).workouts;
  assert.deepEqual([c.status, c.started, c.items], ['borrador', false, 2]);
  assert.deepEqual((await rpc(lydia, 'admin_workout', { p_id: c.id })).list[0].sets.map(s => [s.reps, s.kilos]), [[10, 20], [8, 22.5]]);
  await falla(rpc(lydia, 'admin_copy_workouts', { p_ids: [id], p_user: eva, p_days: 7 }), /no tiene activado/);
  await rpc(lydia, 'admin_delete_workout', { p_id: c.id });
});

test('plantillas: una semana cae en sus días', async () => {
  const dia = (day, title) => ({ day, title, intro: '', items: dos });
  const t = await rpc(lydia, 'admin_save_workout_template', { p_id: null, p_name: 'Base', p_kind: 'semana', p_level: 'iniciacion', p_goal: '', p_content: JSON.stringify([dia(5, 'B'), dia(1, 'A')]) });
  assert.equal(await rpc(lydia, 'admin_apply_template', { p_template: t, p_user: luis, p_date: '2027-03-03' }), 2);
  const r = (await rpc(lydia, 'admin_client_workouts', { p_user: luis, p_from: '2027-03-01', p_to: '2027-03-07' })).workouts;
  assert.deepEqual(r.map(w => [w.date, w.title, w.status]), [['2027-03-01', 'A', 'borrador'], ['2027-03-05', 'B', 'borrador']]);
  await falla(rpc(lydia, 'admin_save_workout_template', { p_id: null, p_name: 'X', p_kind: 'semana', p_level: 'iniciacion', p_goal: '', p_content: '[]' }), /vacía/);
});

test('salud: solo con permiso; al retirarlo se borra, y lo que llega tarde se descarta', async () => {
  const id = await listo(ana, '2027-01-25'), i = (await ver(ana, id)).list[0];
  await ficha(ana, { p_injuries: 'Hernia' });
  assert.equal((await rpc(ana, 'my_online')).injuries, null);
  await rpc(ana, 'save_my_health', { p_accept: true, p_injuries: 'Rodilla', p_version: '2027-01' });
  await ficha(ana);                                   // guardar la ficha sin tocar lesiones no las borra
  assert.equal((await rpc(ana, 'my_online')).injuries, 'Rodilla');
  await anotar(ana, id, i.id, i.sets[0].id);
  await rpc(ana, 'finish_workout', { p_workout: id, p_effort: 5, p_discomfort: 'Pinchazo' });
  assert.equal((await rpc(lydia, 'admin_workout', { p_id: id })).discomfort, 'Pinchazo');
  await rpc(ana, 'save_my_health', { p_accept: false });
  assert.deepEqual([(await q('select 1 from online_health where user_id = $1', [ana])).length, (await rpc(lydia, 'admin_workout', { p_id: id })).discomfort], [0, null]);
  await rpc(ana, 'finish_workout', { p_workout: id, p_effort: 6, p_discomfort: 'Pinchazo' });
  const w = await ver(ana, id);
  assert.deepEqual([w.effort, w.discomfort, (await rpc(ana, 'my_online')).consent_at], [6, null, null]);
});

test('un cliente solo online no ocupa plazas, y no estropea las de los demás', async () => {
  await hoy(real);
  const d = mas(real, 7), wd = (await uno('select extract(isodow from $1::date)::int n', [d])).n;
  const s = (await uno(`insert into sessions (kind, date, time, duration, title, capacity, status) values ('grupo', $1, '10:00', 60, 'Clase', 1, 'gratuita') returning id`, [d])).id;
  await falla(db.query(`insert into bookings (session_id, user_id, source, status) values ($1, $2, 'manual', 'confirmada')`, [s, ana]), /solo online/);
  await falla(db.query('insert into waitlist (session_id, user_id) values ($1, $2)', [s, ana]), /solo online/);
  await falla(db.query(`insert into fixed_slots (user_id, weekday, time) values ($1, $2, '10:00')`, [ana, wd]), /solo online/);
  // Restos de cuando venía al centro: puestos sin pasar por el control
  await db.exec('alter table waitlist disable trigger only_online; alter table fixed_slots disable trigger only_online');
  await db.query('insert into waitlist (session_id, user_id) values ($1, $2)', [s, ana]);
  await db.query(`insert into fixed_slots (user_id, weekday, time) values ($1, $2, '10:00')`, [ana, wd]);
  await db.exec('alter table waitlist enable trigger only_online; alter table fixed_slots enable trigger only_online');
  await db.query('insert into waitlist (session_id, user_id) values ($1, $2)', [s, eva]);
  await db.query('select sync_fixed()'); await db.query('select promote_waitlist($1)', [s]); await db.query('select cron_tick()');
  assert.deepEqual((await q(`select user_id from bookings where session_id = $1 and status = 'confirmada'`, [s])).map(x => x.user_id), [eva]);
  await falla(ficha(ana), /1 hora fija/);
  await db.query('delete from fixed_slots where user_id = $1', [ana]);
  await falla(ficha(eva), /1 reserva\. Quítalas/);
  await ficha(eva, { p_mode: 'mixto' });
});

test('transferencia/Bizum vale para cobrar, y el recordatorio no le manda al centro', async () => {
  const plan = (await uno('select id from plans limit 1')).id;
  await db.query('update profiles set plan_id = $1 where id = any ($2)', [plan, [ana, luis]]);
  await rpc(lydia, 'admin_set_plan_price', { p_plan: plan, p_price: 50 });
  await db.exec('delete from notifications');
  for (const u of [ana, luis]) await rpc(lydia, 'admin_remind_fee', { p_user: u });
  const t = async u => (await uno('select body from notifications where user_id = $1', [u])).body;
  assert.match(await t(ana), /50,00 €\. Puedes pagarla por transferencia o Bizum\. Si ya/);
  assert.match(await t(luis), /en el centro, con tarjeta o en efectivo/);
  const f = await uno('select id from monthly_fees where user_id = $1', [ana]);
  await rpc(lydia, 'admin_set_payment', { p_kind: 'cuota', p_id: f.id, p_method: 'transferencia' });
  assert.deepEqual(await uno('select status, method from monthly_fees where id = $1', [f.id]), { status: 'pagada', method: 'transferencia' });
  await falla(rpc(lydia, 'admin_set_payment', { p_kind: 'cuota', p_id: f.id, p_method: null }), /Elige la forma de pago/);
});

test('citas antiguas de un solo online: se pueden cobrar y cancelar', async () => {
  const srv = (await uno('select id from services limit 1')).id;
  await db.exec('alter table appointments disable trigger only_online');
  const cols = (await q(`select column_name n from information_schema.columns where table_name = 'appointments'`)).map(x => x.n);
  const base = { user_id: ana, service_id: srv, date: mas(real, 3), time: '11:00', status: 'confirmada', price: 30, duration: 60, title: 'Masaje', service_name: 'Masaje' };
  const k = Object.keys(base).filter(x => cols.includes(x));
  const { id } = await uno(`insert into appointments (${k}) values (${k.map((_, i) => '$' + (i + 1))}) returning id`, k.map(x => base[x]));
  await db.exec('alter table appointments enable trigger only_online');
  await rpc(lydia, 'admin_set_payment', { p_kind: 'cita', p_id: id, p_method: 'transferencia' });
  await db.query(`update appointments set status = 'cancelada' where id = $1`, [id]);
  await falla(db.query(`update appointments set status = 'confirmada' where id = $1`, [id]), /solo online/);
});

test('borrar un ejercicio usado no es posible; borrar una cuenta con resultados, sí', async () => {
  await falla(db.query('delete from exercises where id = $1', [sentadilla]), /foreign key/);
  await db.query('delete from auth.users where id = $1', [ana]);
  await db.query('delete from profiles where id = $1', [ana]);
  assert.deepEqual([(await q('select 1 from workouts where user_id = $1', [ana])).length, (await q('select 1 from online_clients where user_id = $1', [ana])).length], [0, 0]);
});

test('listado de la entrenadora', async () => {
  const l = (await rpc(lydia, 'admin_online_clients')).find(x => x.name === 'Luis');
  assert.deepEqual([l.trainer, l.to_review, l.plan_until > '2027', l.drafts >= 2], [null, 0, true, true]);
  await ficha(luis, { p_mode: 'mixto', p_active: false });
  assert.equal(await rpc(luis, 'my_online'), null);
});
