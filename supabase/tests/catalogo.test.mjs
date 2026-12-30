// Pruebas del catálogo inicial (011_catalogo.sql).
import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, como } from './base.mjs';

const db = await crearBase();
const q = async (sql, p) => (await db.query(sql, p)).rows;

test('unos 150 ejercicios completos, sin repetidos y todos «Sin revisar»', async () => {
  const e = await q('select * from exercises');
  assert.ok(e.length >= 145, `${e.length}`);
  assert.equal(new Set(e.map(x => x.name.toLowerCase())).size, e.length);
  assert.deepEqual(e.filter(x => x.reviewed || x.archived || x.youtube || [x.what, x.how, x.tips, x.mistakes].some(t => t.length < 12)), []);
  for (const [c, n] of [['equipment', 8], ['zone', 8], ['kind', 5], ['measure', 4]]) assert.equal(new Set(e.map(x => x[c])).size, n, c);
});

test('9 plantillas: tres niveles por tres objetivos; se pueden aplicar pero no publicar sin revisar', async () => {
  const t = await q('select id, level, reviewed, content from workout_templates');
  assert.equal(t.length, 9); assert.ok(t.every(x => !x.reviewed));
  assert.deepEqual(['iniciacion', 'intermedio', 'avanzado'].map(l => t.filter(x => x.level === l).length), [3, 3, 3]);
  const alta = async role => { const [{ id }] = await q('insert into auth.users default values returning id'); await db.query('insert into profiles (id, name, role) values ($1, $2, $3)', [id, id, role]); return id; };
  const admin = await alta('admin'), u = await alta('cliente');
  await db.query(`insert into online_clients (user_id) values ($1)`, [u]);
  for (const x of t) await como(db, admin, tx => tx.query('select admin_apply_template($1, $2, $3)', [x.id, u, '2027-01-04']));
  const w = await q('select id from workouts');
  assert.equal(w.length, t.reduce((n, x) => n + x.content.length, 0));
  await assert.rejects(como(db, admin, tx => tx.query('select admin_publish_workouts($1)', [[w[0].id]])), /por revisar/);
  await db.query('update exercises set reviewed = true');
  assert.equal((await como(db, admin, tx => tx.query('select admin_publish_workouts($1) n', [w.map(x => x.id)]))).rows[0].n, w.length);
});
