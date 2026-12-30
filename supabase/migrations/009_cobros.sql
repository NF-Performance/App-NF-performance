-- Cobros: cuota mensual de cada cliente, forma de pago (tarjeta o efectivo) y caja del mes.
-- Se cobra en el centro; aquí solo se registra. Esta migración solo añade: la versión anterior de la app sigue funcionando.

-- ---------- tablas ----------
-- Precio mensual de cada plan. Va aparte de "plans" porque los clientes leen "plans" y no deben ver los precios.
create table plan_prices (
  plan_id uuid primary key references plans on delete cascade,
  monthly numeric(10,2) not null check (monthly > 0)
);

-- Una fila por cliente y mes. Guarda el plan y el importe de ese momento: cambiar el precio no altera el historial.
create table monthly_fees (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles on delete cascade,
  month date not null check (extract(day from month) = 1),
  plan_id uuid references plans on delete set null,
  plan_name text not null,
  amount numeric(10,2) not null check (amount >= 0),
  status text not null default 'pendiente' check (status in ('pendiente', 'pagada', 'anulada')),
  method text check (method in ('tarjeta', 'efectivo')),
  paid_at timestamptz,
  reminded_on date,
  created_at timestamptz not null default now(),
  unique (user_id, month),
  check (status = 'pagada' or (method is null and paid_at is null))
);
create index monthly_fees_paid_at on monthly_fees (paid_at) where paid_at is not null;

alter table user_bonos add column pay_method text check (pay_method in ('tarjeta', 'efectivo')), add column paid_at timestamptz;
alter table appointments add column pay_method text check (pay_method in ('tarjeta', 'efectivo')), add column paid_at timestamptz;

-- ---------- seguridad ----------
alter table plan_prices enable row level security;
alter table monthly_fees enable row level security;
create policy "plan_prices: solo admin" on plan_prices for select to authenticated using (is_admin());
create policy "monthly_fees: propio o admin" on monthly_fees for select to authenticated using (user_id = auth.uid() or is_admin());
-- Nadie escribe directamente, tampoco administración: solo mediante las funciones de abajo.
revoke all on plan_prices, monthly_fees from anon, authenticated;
grant select on plan_prices, monthly_fees to authenticated;

-- ---------- utilidades ----------
create function fmt_month(d date) returns text language sql immutable set search_path = public as
$$ select (array['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'])[extract(month from d)::int]
          || ' de ' || extract(year from d)::int $$;

-- La forma puede faltar (la versión anterior de la app no la envía), pero si viene tiene que ser válida.
create function check_method(p_method text) returns void language plpgsql immutable set search_path = public as $$
begin
  if p_method is not null and p_method not in ('tarjeta', 'efectivo') then raise exception 'La forma de pago tiene que ser tarjeta o efectivo'; end if;
end $$;

-- Fecha de cobro de bonos y citas: se pone al cobrar y se borra al deshacer, venga de donde venga el cambio.
create function trg_paid_at() returns trigger language plpgsql set search_path = public as $$
begin
  if not new.paid then new.pay_method := null; new.paid_at := null;
  elsif tg_op = 'INSERT' then new.paid_at := coalesce(new.paid_at, now());
  elsif not old.paid then new.paid_at := coalesce(new.paid_at, now());
  end if;
  return new;
end $$;
create trigger user_bonos_paid_at before insert or update on user_bonos for each row execute function trg_paid_at();
create trigger appointments_paid_at before insert or update on appointments for each row execute function trg_paid_at();

-- ---------- cuotas del mes ----------
-- Crea las que falten del mes en curso. Se puede llamar las veces que haga falta: nunca duplica ni toca las que ya existen.
create function create_monthly_fees() returns void language sql security definer set search_path = public as $$
  insert into monthly_fees (user_id, month, plan_id, plan_name, amount)
  select pr.id, date_trunc('month', local_today())::date, pl.id, pl.name, pp.monthly
  from profiles pr join plans pl on pl.id = pr.plan_id join plan_prices pp on pp.plan_id = pl.id
  where pr.active and pr.role = 'cliente'
  on conflict (user_id, month) do nothing
$$;

-- Alta, reactivación o cambio de plan. La cuota de este mes sin cobrar pasa al plan nuevo; la cobrada o anulada no se toca.
-- Si se queda sin plan (o con uno sin precio), la deuda se mantiene: administración puede anularla.
create function trg_profile_fee() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not new.active or new.role <> 'cliente' or new.plan_id is null then return null; end if;
  if tg_op = 'UPDATE' and new.plan_id is not distinct from old.plan_id and old.active and old.role = 'cliente' then return null; end if;
  insert into monthly_fees as f (user_id, month, plan_id, plan_name, amount)
  select new.id, date_trunc('month', local_today())::date, pl.id, pl.name, pp.monthly
  from plans pl join plan_prices pp on pp.plan_id = pl.id where pl.id = new.plan_id
  on conflict (user_id, month) do update set plan_id = excluded.plan_id, plan_name = excluded.plan_name, amount = excluded.amount
  where f.status = 'pendiente' and f.plan_id is distinct from excluded.plan_id;
  return null;
end $$;
create trigger profile_fee after insert or update of plan_id, active, role on profiles for each row execute function trg_profile_fee();

-- ---------- administración ----------
-- Vacío o 0 = plan sin cuota. Un precio nuevo se aplica a las cuotas que se creen a partir de ahora.
create function admin_set_plan_price(p_plan uuid, p_price numeric) returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_price < 0 then raise exception 'El importe no puede ser negativo'; end if;
  if not exists (select 1 from plans where id = p_plan) then raise exception 'Plan no encontrado'; end if;
  if coalesce(p_price, 0) = 0 then delete from plan_prices where plan_id = p_plan; return; end if;
  insert into plan_prices values (p_plan, p_price) on conflict (plan_id) do update set monthly = excluded.monthly;
  perform create_monthly_fees();
end $$;

-- Cobrar una cuota, un bono o una cita. Si ya estaba cobrado, corrige forma e importe sin mover la fecha del cobro.
create function admin_set_payment(p_kind text, p_id uuid, p_method text, p_amount numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare f monthly_fees; a appointments;
begin
  perform require_admin();
  if p_method is null then raise exception 'Elige tarjeta o efectivo'; end if;
  perform check_method(p_method);
  if p_amount < 0 then raise exception 'El importe no puede ser negativo'; end if;
  if p_kind = 'cuota' then
    select * into f from monthly_fees where id = p_id for update;
    if not found then raise exception 'Cuota no encontrada'; end if;
    if f.status = 'anulada' then raise exception 'La cuota está anulada: recupérala antes de cobrarla'; end if;
    update monthly_fees set status = 'pagada', method = p_method, amount = coalesce(p_amount, amount), paid_at = coalesce(paid_at, now()) where id = p_id;
  elsif p_kind = 'bono' then
    update user_bonos set paid = true, pay_method = p_method, price = coalesce(p_amount, price) where id = p_id;
    if not found then raise exception 'Bono no encontrado'; end if;
  elsif p_kind = 'cita' then
    select * into a from appointments where id = p_id for update;
    if not found then raise exception 'Cita no encontrada'; end if;
    if a.user_bono_id is not null then raise exception 'Esta cita se paga con un bono'; end if;
    if a.status = 'cancelada' and not a.paid then raise exception 'La cita está cancelada'; end if;
    update appointments set paid = true, pay_method = p_method, price = coalesce(p_amount, price) where id = p_id;
  else raise exception 'Tipo de cobro desconocido';
  end if;
end $$;

create function admin_undo_payment(p_kind text, p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_kind = 'cuota' then
    update monthly_fees set status = 'pendiente', method = null, paid_at = null where id = p_id and status = 'pagada';
  elsif p_kind = 'bono' then update user_bonos set paid = false where id = p_id and paid;
  elsif p_kind = 'cita' then update appointments set paid = false where id = p_id and paid;
  else raise exception 'Tipo de cobro desconocido';
  end if;
  if not found then raise exception 'No estaba cobrado'; end if;
end $$;

create function admin_set_fee_amount(p_fee uuid, p_amount numeric) returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_amount is null or p_amount < 0 then raise exception 'El importe no es válido'; end if;
  update monthly_fees set amount = p_amount where id = p_fee and status = 'pendiente';
  if not found then raise exception 'Solo se puede cambiar una cuota sin cobrar'; end if;
end $$;

-- Anular (el cliente no debe ese mes) o recuperar una cuota anulada.
create function admin_void_fee(p_fee uuid, p_void boolean) returns void language plpgsql security definer set search_path = public as $$
declare f monthly_fees;
begin
  perform require_admin();
  select * into f from monthly_fees where id = p_fee for update;
  if not found then raise exception 'Cuota no encontrada'; end if;
  if f.status = 'pagada' then raise exception 'La cuota está cobrada: deshaz antes el cobro'; end if;
  update monthly_fees set status = case when p_void then 'anulada' else 'pendiente' end where id = p_fee;
end $$;

-- Aviso dentro de la app con todo lo que debe de cuotas. Como mucho uno al día, y solo si lo pulsa administración.
create function admin_remind_fee(p_user uuid) returns void language plpgsql security definer set search_path = public as $$
declare v_months text; v_total numeric; v_last date;
begin
  perform require_admin();
  perform 1 from profiles where id = p_user and active for update;
  if not found then raise exception 'Esta persona está de baja y no vería el aviso'; end if;
  select string_agg(fmt_month(month), ', ' order by month), sum(amount), max(reminded_on) into v_months, v_total, v_last
  from monthly_fees where user_id = p_user and status = 'pendiente';
  if v_months is null then raise exception 'No tiene ninguna cuota pendiente'; end if;
  if v_last = local_today() then raise exception 'Ya se le ha enviado un recordatorio hoy'; end if;
  perform notify(p_user, 'Cuota pendiente', format('Tienes pendiente la cuota de %s: %s €. Puedes pagarla en el centro, con tarjeta o en efectivo. Si ya la has pagado, avísanos.',
    v_months, replace(to_char(v_total, 'FM999990.00'), '.', ',')));
  update monthly_fees set reminded_on = local_today() where user_id = p_user and status = 'pendiente';
end $$;

-- Caja: todo lo cobrado en un mes, según la fecha del cobro (hora de Madrid). Vacío para quien no sea administración.
create function admin_cash(p_month date) returns table (paid_at timestamptz, user_name text, concept text, amount numeric, method text)
language sql stable security definer set search_path = public as $$
  select x.paid_at, coalesce(p.name, ''), x.concept, x.amount, x.method from (
    select f.paid_at, f.user_id, 'Cuota de ' || fmt_month(f.month) || ' (' || f.plan_name || ')' concept, f.amount, f.method from monthly_fees f where f.status = 'pagada'
    union all select b.paid_at, b.user_id, 'Bono: ' || b.name, b.price, b.pay_method from user_bonos b where b.paid
    union all select a.paid_at, a.user_id, 'Cita: ' || a.service_name || ' (' || to_char(a.date, 'DD/MM/YYYY') || ')', a.price, a.pay_method
      from appointments a where a.paid and a.user_bono_id is null
  ) x left join profiles p on p.id = x.user_id
  where is_admin()
    and x.paid_at >= (date_trunc('month', p_month)::date)::timestamp at time zone app_tz()
    and x.paid_at < ((date_trunc('month', p_month) + interval '1 month')::date)::timestamp at time zone app_tz()
  order by x.paid_at desc
$$;

-- ---------- funciones que ya existían ----------
-- Se borran y se crean de nuevo (no basta con añadir otra) para que solo haya una con cada nombre:
-- con dos, el servidor no sabría a cuál llama la versión anterior de la app.
drop function book_appointment(uuid, date, text, boolean, uuid, boolean);
create function book_appointment(p_service uuid, p_date date, p_time text, p_use_bono boolean default false,
                                 p_user uuid default null, p_paid boolean default false, p_method text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_user uuid := actor(p_user); v_admin boolean := is_admin(); sv services; st settings; v_bono uuid; v_id uuid; m int := hhmm_to_min(p_time);
  v_paid boolean := v_admin and coalesce(p_paid, false) and not coalesce(p_use_bono, false); -- con bono no entra dinero
begin
  if v_paid then perform check_method(p_method); end if;
  select * into sv from services where id = p_service;
  if not found then raise exception 'Servicio no encontrado'; end if;
  if not exists (select 1 from profiles where id = v_user and active) then raise exception 'Usuario dado de baja'; end if;
  select * into st from settings where id = 1;
  if not v_admin then
    if not (extract(isodow from p_date)::int = any (st.open_days)) then raise exception 'El centro está cerrado ese día'; end if;
    if m < st.open_hour * 60 or m + sv.duration > st.close_hour * 60 then raise exception 'Hora fuera del horario'; end if;
    if starts_at(p_date, p_time) <= now() then raise exception 'Esa hora ya ha pasado'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtext(p_service::text || p_date));
  if exists (select 1 from appointments where service_id = p_service and date = p_date and status = 'confirmada'
             and m < hhmm_to_min(time) + duration and hhmm_to_min(time) < m + sv.duration) then
    raise exception 'Ese hueco ya no está libre';
  end if;
  if p_use_bono then
    v_bono := active_bono(v_user, p_service::text, p_date);
    if v_bono is null then raise exception 'No tienes bono disponible para %', sv.name; end if;
    update user_bonos set remaining = remaining - 1 where id = v_bono;
  end if;
  insert into appointments (service_id, service_name, user_id, date, time, duration, price, paid, pay_method, user_bono_id)
  values (sv.id, sv.name, v_user, p_date, p_time, sv.duration, sv.price, v_paid, case when v_paid then p_method end, v_bono) returning id into v_id;
  return v_id;
end $$;

drop function admin_sell_bono(uuid, uuid, boolean);
create function admin_sell_bono(p_user uuid, p_type uuid, p_paid boolean, p_method text default null) returns uuid language plpgsql security definer set search_path = public as $$
declare t bono_types; v_id uuid;
begin
  perform require_admin();
  if p_paid then perform check_method(p_method); end if;
  select * into t from bono_types where id = p_type;
  if not found then raise exception 'Tipo de bono no encontrado'; end if;
  insert into user_bonos (user_id, bono_type_id, name, scope, total, remaining, price, paid, pay_method, purchased_at, expires_at)
  values (p_user, t.id, t.name, t.scope, t.uses, t.uses, t.price, p_paid, case when p_paid then p_method end, local_today(),
          case when t.validity_days is null then null else local_today() + t.validity_days end)
  returning id into v_id;
  perform notify(p_user, 'Nuevo bono', format('Tienes un nuevo bono: %s (%s usos).', t.name, t.uses));
  return v_id;
end $$;

-- Lo pagado con Stripe queda como tarjeta.
create or replace function apply_payment(p_payment uuid, p_amount_cents int) returns text
language plpgsql security definer set search_path = public as $$
declare p payments; t bono_types;
begin
  select * into p from payments where id = p_payment for update;
  if not found then return 'no_encontrado'; end if;
  if p.status = 'pagado' then return 'ya_pagado'; end if;
  if round(p.amount * 100) <> p_amount_cents then
    update payments set status = 'fallido' where id = p.id;
    return 'importe_distinto';
  end if;
  update payments set status = 'pagado', paid_at = now() where id = p.id;
  if p.kind = 'appointment' then
    update appointments set paid = true, pay_method = 'tarjeta' where id = p.ref_id;
    perform notify(p.user_id, 'Pago recibido', format('Hemos recibido %s € de tu cita. ¡Gracias!', p.amount));
  elsif p.kind = 'user_bono' then
    update user_bonos set paid = true, pay_method = 'tarjeta' where id = p.ref_id;
    perform notify(p.user_id, 'Pago recibido', format('Hemos recibido %s € de tu bono. ¡Gracias!', p.amount));
  else
    select * into t from bono_types where id = p.ref_id;
    if not found then raise exception 'El tipo de bono ya no existe'; end if;
    insert into user_bonos (user_id, bono_type_id, name, scope, total, remaining, price, paid, pay_method, purchased_at, expires_at)
    values (p.user_id, t.id, t.name, t.scope, t.uses, t.uses, p.amount, true, 'tarjeta', local_today(),
            case when t.validity_days is null then null else local_today() + t.validity_days end);
    perform notify(p.user_id, 'Bono comprado', format('Ya tienes tu %s (%s usos).', t.name, t.uses));
  end if;
  return 'ok';
end $$;

-- Las cuotas van al final y aparte: si fallaran, no deben impedir que se generen las clases ni los recordatorios.
create or replace function cron_tick() returns void language plpgsql security definer set search_path = public as $$
begin
  perform _ensure_week(local_today());
  perform _ensure_week(local_today() + 7);
  perform _ensure_week(local_today() + 14);
  perform create_reminders();
  begin
    perform create_monthly_fees();
  exception when others then raise warning 'No se han podido crear las cuotas del mes: %', sqlerrm;
  end;
end $$;

-- ---------- permisos de ejecución ----------
revoke execute on function
  fmt_month(date), check_method(text), trg_paid_at(), create_monthly_fees(), trg_profile_fee(),
  admin_set_plan_price(uuid, numeric), admin_set_payment(text, uuid, text, numeric), admin_undo_payment(text, uuid),
  admin_set_fee_amount(uuid, numeric), admin_void_fee(uuid, boolean), admin_remind_fee(uuid), admin_cash(date),
  book_appointment(uuid, date, text, boolean, uuid, boolean, text), admin_sell_bono(uuid, uuid, boolean, text)
from public, anon, authenticated;
grant execute on function
  admin_set_plan_price(uuid, numeric), admin_set_payment(text, uuid, text, numeric), admin_undo_payment(text, uuid),
  admin_set_fee_amount(uuid, numeric), admin_void_fee(uuid, boolean), admin_remind_fee(uuid), admin_cash(date),
  book_appointment(uuid, date, text, boolean, uuid, boolean, text), admin_sell_bono(uuid, uuid, boolean, text)
to authenticated;
