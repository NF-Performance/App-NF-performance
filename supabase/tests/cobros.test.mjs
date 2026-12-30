// Pruebas de los cobros (009_cobros.sql).
import test from 'node:test';
import assert from 'node:assert/strict';
import { crearBase, aplicar, como } from './base.mjs';

const db = await crearBase({ hasta: '008' });
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => (await q(sql, p))[0];
const alta = async (name, plan = null, role = 'cliente') => {
  const { id } = await uno('insert into auth.users default values returning id');
  await db.query('insert into profiles (id, name, role, plan_id) values ($1, $2, $3, $4)', [id, name, role, plan]);
  return id;
};
const hoy = d => db.exec(`create or replace function local_today() returns date language sql stable set search_path = public as $$ select '${d}'::date $$`);
const rpc = (uid, name, args = {}) => como(db, uid, async tx => {
  const k = Object.keys(args);
  return (await tx.query(`select * from ${name}(${k.map((x, i) => `${x} => $${i + 1}`).join(', ')})`, Object.values(args))).rows;
});
const cuotas = u => q(`select to_char(month, 'YYYY-MM') mes, plan_name, amount::float, status, method from monthly_fees where user_id = $1 order by month`, [u]);
const cuota = async (u, mes) => (await uno(`select id from monthly_fees where user_id = $1 and to_char(month, 'YYYY-MM') = $2`, [u, mes])).id;

// Datos anteriores a la actualización
await hoy('2027-01-10');
const [oro, plata, bronce] = await Promise.all(['Oro', 'Plata', 'Bronce'].map(async n => (await uno('select id from plans where name = $1', [n])).id));
const masaje = (await uno('select id from services order by name desc limit 1')).id;
const admin = await alta('Admin', null, 'admin');
const ana = await alta('Ana', oro), luis = await alta('Luis', plata), eva = await alta('Eva');
const tipoBono = (await uno(`insert into bono_types (name, scope, uses, price) values ('Bono 5', $1, 5, 150) returning id`, [masaje])).id;
const bonoViejo = (await uno(`insert into user_bonos (user_id, name, scope, total, remaining, price, paid) values ($1, 'Viejo', 'entreno', 5, 5, 40, true) returning id`, [ana])).id;
await aplicar(db, '009_cobros.sql');
await aplicar(db, '010_online.sql'); // las reglas de cobro no cambian con el servicio online
await hoy('2027-01-10');

test('lo cobrado antes queda como pagado, sin inventar forma ni fecha', async () => {
  assert.deepEqual(await uno('select paid, pay_method, paid_at from user_bonos where id = $1', [bonoViejo]), { paid: true, pay_method: null, paid_at: null });
  assert.equal((await q('select 1 from monthly_fees')).length, 0);
});

test('una sola versión de cada función: la app anterior puede seguir llamándolas', async () => {
  const r = await q(`select proname, count(*)::int n from pg_proc where proname in ('book_appointment', 'admin_sell_bono') group by 1 order by 1`);
  assert.deepEqual(r, [{ proname: 'admin_sell_bono', n: 1 }, { proname: 'book_appointment', n: 1 }]);
});

test('el primer precio crea la cuota del mes en curso; repetir no duplica; sin plan, sin cuota', async () => {
  await rpc(admin, 'admin_set_plan_price', { p_plan: oro, p_price: 60 });
  await rpc(admin, 'admin_set_plan_price', { p_plan: plata, p_price: 45 });
  await db.exec('select create_monthly_fees(); select cron_tick()');
  assert.deepEqual(await cuotas(ana), [{ mes: '2027-01', plan_name: 'Oro', amount: 60, status: 'pendiente', method: null }]);
  assert.equal((await cuotas(eva)).length, 0);
  assert.equal((await cuotas(admin)).length, 0);
});

test('cambiar el precio se aplica desde el mes siguiente', async () => {
  await rpc(admin, 'admin_set_plan_price', { p_plan: oro, p_price: 65 });
  assert.equal((await cuotas(ana))[0].amount, 60);
  await hoy('2027-02-01'); await db.exec('select cron_tick()');
  assert.deepEqual((await cuotas(ana)).map(c => [c.mes, c.amount]), [['2027-01', 60], ['2027-02', 65]]);
});

test('alta a mitad de mes: cuota entera, con importe ajustable', async () => {
  const u = await alta('Marta', plata);
  assert.equal((await cuotas(u))[0].amount, 45);
  await rpc(admin, 'admin_set_fee_amount', { p_fee: await cuota(u, '2027-02'), p_amount: 20 });
  // guardar la ficha sin cambiar el plan no toca el descuento
  await rpc(admin, 'admin_set_user', { p_user: u, p_name: 'Marta G', p_phone: '', p_role: 'cliente', p_plan: plata, p_active: true, p_notes: '', p_fixed: '[]' });
  assert.equal((await cuotas(u))[0].amount, 20);
});

test('cambio de plan: la cuota sin cobrar pasa al nuevo; la cobrada no', async () => {
  const u = await alta('Cambia', plata);
  const plan = p => rpc(admin, 'admin_set_user', { p_user: u, p_name: 'Cambia', p_phone: '', p_role: 'cliente', p_plan: p, p_active: true, p_notes: '', p_fixed: '[]' });
  await plan(oro);
  assert.deepEqual((await cuotas(u)).map(c => [c.plan_name, c.amount]), [['Oro', 65]]);
  await rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: await cuota(u, '2027-02'), p_method: 'efectivo' });
  await plan(plata);
  assert.deepEqual((await cuotas(u)).map(c => [c.plan_name, c.amount, c.status]), [['Oro', 65, 'pagada']]);
  const v = await alta('Se queda sin plan', plata);
  await db.query('update profiles set plan_id = null where id = $1', [v]);
  assert.equal((await cuotas(v))[0].status, 'pendiente');
});

test('baja quitando el plan a la vez: mantiene la deuda y no genera más', async () => {
  const u = await alta('Baja', plata);
  await rpc(admin, 'admin_set_user', { p_user: u, p_name: 'Baja', p_phone: '', p_role: 'cliente', p_plan: null, p_active: false, p_notes: '', p_fixed: '[]' });
  await hoy('2027-03-01'); await db.exec('select cron_tick()');
  assert.deepEqual((await cuotas(u)).map(c => [c.mes, c.status]), [['2027-02', 'pendiente']]);
});

test('anular: queda sin deuda, no renace y se puede recuperar', async () => {
  const f = await cuota(luis, '2027-03');
  await rpc(admin, 'admin_void_fee', { p_fee: f, p_void: true });
  await db.exec('select cron_tick()');
  await db.query('update profiles set active = false where id = $1', [luis]);
  await db.query('update profiles set active = true where id = $1', [luis]);
  assert.equal((await cuotas(luis)).at(-1).status, 'anulada');
  await assert.rejects(rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'tarjeta' }), /anulada/);
  await rpc(admin, 'admin_void_fee', { p_fee: f, p_void: false });
  assert.equal((await cuotas(luis)).at(-1).status, 'pendiente');
});

test('cobrar, corregir conservando la fecha y deshacer', async () => {
  const f = await cuota(ana, '2027-01');
  await rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'tarjeta', p_amount: 50 });
  await db.query(`update monthly_fees set paid_at = '2027-01-12 10:00+01' where id = $1`, [f]);
  await rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'efectivo' });
  const r = await uno('select amount::float, method, paid_at from monthly_fees where id = $1', [f]);
  assert.deepEqual([r.amount, r.method, r.paid_at.toISOString()], [50, 'efectivo', '2027-01-12T09:00:00.000Z']);
  await assert.rejects(rpc(admin, 'admin_void_fee', { p_fee: f, p_void: true }), /cobrada/);
  await assert.rejects(rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'bizum' }), /forma de pago tiene que ser/);
  await assert.rejects(rpc(admin, 'admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'tarjeta', p_amount: -1 }), /importe/);
  await rpc(admin, 'admin_undo_payment', { p_kind: 'cuota', p_id: f });
  assert.deepEqual((await uno('select status, method, paid_at from monthly_fees where id = $1', [f])), { status: 'pendiente', method: null, paid_at: null });
});

test('bonos: vender con forma de pago, cobrar después y la app anterior', async () => {
  const [{ admin_sell_bono: a }] = await rpc(admin, 'admin_sell_bono', { p_user: ana, p_type: tipoBono, p_paid: true, p_method: 'efectivo' });
  const [{ admin_sell_bono: b }] = await rpc(admin, 'admin_sell_bono', { p_user: ana, p_type: tipoBono, p_paid: false });
  const ver = id => uno('select paid, pay_method, paid_at is not null fecha from user_bonos where id = $1', [id]);
  assert.deepEqual(await ver(a), { paid: true, pay_method: 'efectivo', fecha: true });
  assert.deepEqual(await ver(b), { paid: false, pay_method: null, fecha: false });
  await como(db, admin, tx => tx.query('update user_bonos set paid = true where id = $1', [b])); // así cobra la app anterior
  assert.deepEqual(await ver(b), { paid: true, pay_method: null, fecha: true });
  await rpc(admin, 'admin_set_payment', { p_kind: 'bono', p_id: b, p_method: 'tarjeta' });
  assert.deepEqual(await ver(b), { paid: true, pay_method: 'tarjeta', fecha: true });
  await rpc(admin, 'admin_undo_payment', { p_kind: 'bono', p_id: b });
  assert.deepEqual(await ver(b), { paid: false, pay_method: null, fecha: false });
});

test('citas: el cliente no puede darse por pagado y con bono no entra dinero', async () => {
  const d = new Date(Date.now() + 40 * 864e5); while (d.getDay() === 0) d.setDate(d.getDate() + 1);
  const date = d.toISOString().slice(0, 10);
  const cita = async (uid, time, x) => (await rpc(uid, 'book_appointment', { p_service: masaje, p_date: date, p_time: time, ...x }))[0].book_appointment;
  const ver = id => uno('select paid, pay_method from appointments where id = $1', [id]);
  assert.deepEqual(await ver(await cita(ana, '10:00', { p_paid: true, p_method: 'efectivo' })), { paid: false, pay_method: null });
  assert.deepEqual(await ver(await cita(admin, '11:00', { p_user: ana, p_paid: true, p_method: 'tarjeta' })), { paid: true, pay_method: 'tarjeta' });
  const conBono = await cita(admin, '12:00', { p_user: ana, p_use_bono: true, p_paid: true, p_method: 'tarjeta' });
  assert.deepEqual(await ver(conBono), { paid: false, pay_method: null });
  await assert.rejects(rpc(admin, 'admin_set_payment', { p_kind: 'cita', p_id: conBono, p_method: 'tarjeta' }), /bono/);
});

test('Stripe queda como tarjeta', async () => {
  const { id } = await uno(`insert into payments (user_id, kind, ref_id, amount) values ($1, 'bono', $2, 150) returning id`, [luis, tipoBono]);
  assert.equal((await uno('select apply_payment($1, 15000) r', [id])).r, 'ok');
  assert.equal((await uno('select pay_method from user_bonos where user_id = $1', [luis])).pay_method, 'tarjeta');
});

test('la caja usa la hora de Madrid e incluye citas antiguas cobradas ahora', async () => {
  await db.exec(`update user_bonos set paid = false; update appointments set paid = false; update monthly_fees set status = 'pendiente', method = null, paid_at = null`);
  await db.query(`insert into appointments (service_name, user_id, date, time, duration, price, paid, pay_method, paid_at)
    values ('Quiromasaje', $1, '2027-01-05', '10:00', 60, 35, true, 'efectivo', '2027-05-31 21:30+00')`, [ana]);   // 23:30 en Madrid: mayo
  await db.query(`update monthly_fees set status = 'pagada', method = 'tarjeta', paid_at = '2027-05-31 22:30+00' where id = $1`, [await cuota(ana, '2027-01')]); // 00:30: junio
  const mayo = await rpc(admin, 'admin_cash', { p_month: '2027-05-15' }), junio = await rpc(admin, 'admin_cash', { p_month: '2027-06-01' });
  assert.deepEqual(mayo.map(r => [r.user_name, r.concept, Number(r.amount), r.method]), [['Ana', 'Cita: Quiromasaje (05/01/2027)', 35, 'efectivo']]);
  assert.deepEqual(junio.map(r => [r.concept, Number(r.amount), r.method]), [['Cuota de enero de 2027 (Oro)', 50, 'tarjeta']]);
});

test('recordar: un aviso al día, solo si debe y está activo', async () => {
  await db.exec('delete from notifications');
  await rpc(admin, 'admin_remind_fee', { p_user: luis });
  const n = await q('select title, body from notifications where user_id = $1', [luis]);
  assert.equal(n.length, 1);
  assert.match(n[0].body, /enero de 2027.*marzo de 2027.*135,00 €.*en el centro/s);
  await assert.rejects(rpc(admin, 'admin_remind_fee', { p_user: luis }), /hoy/);
  await assert.rejects(rpc(admin, 'admin_remind_fee', { p_user: eva }), /pendiente/);
});

test('un cliente solo ve sus cuotas, no ve precios y no puede escribir ni llamar a lo de administración', async () => {
  const ve = (uid, sql) => como(db, uid, async tx => (await tx.query(sql)).rows);
  const suyas = await ve(ana, 'select distinct user_id from monthly_fees');
  assert.deepEqual(suyas, [{ user_id: ana }]);
  assert.equal((await ve(ana, 'select * from plan_prices')).length, 0);
  assert.equal((await ve(admin, 'select * from plan_prices')).length, 2);
  assert.equal((await rpc(ana, 'admin_cash', { p_month: '2027-05-01' })).length, 0);
  const f = await cuota(ana, '2027-02');
  for (const uid of [ana, admin]) await assert.rejects(ve(uid, `update monthly_fees set amount = 0`), /permission denied/);
  await assert.rejects(ve(ana, 'insert into plan_prices select id, 1 from plans limit 1'), /permission denied/);
  await assert.rejects(ve(null, 'select * from monthly_fees'), /permission denied/);
  await assert.rejects(ve(ana, 'select create_monthly_fees()'), /permission denied/);
  for (const [n, a] of [
    ['admin_set_payment', { p_kind: 'cuota', p_id: f, p_method: 'efectivo' }], ['admin_undo_payment', { p_kind: 'cuota', p_id: f }],
    ['admin_set_fee_amount', { p_fee: f, p_amount: 0 }], ['admin_void_fee', { p_fee: f, p_void: true }],
    ['admin_set_plan_price', { p_plan: oro, p_price: 1 }], ['admin_remind_fee', { p_user: ana }],
    ['admin_sell_bono', { p_user: ana, p_type: tipoBono, p_paid: true }],
  ]) await assert.rejects(rpc(ana, n, a), /Solo la administración/, n);
});

test('las funciones nuevas no las puede ejecutar nadie sin sesión', async () => {
  const r = await q(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname <> 'has_admin' and proname <> 'local_today'
    and has_function_privilege('anon', oid, 'execute')`);
  assert.deepEqual(r, []);
});

test('si fallan las cuotas, la tarea periódica sigue generando clases', async () => {
  await db.exec(`alter table monthly_fees rename to mf_rota; delete from generated_weeks; select cron_tick();`);
  assert.equal((await q('select 1 from generated_weeks')).length, 3);
  await db.exec('alter table mf_rota rename to monthly_fees');
});
