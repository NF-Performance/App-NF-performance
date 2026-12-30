-- Cliente online: ficha deportiva, catálogo de ejercicios, plantillas, entrenos previstos y resultados.
-- También: forma de pago «Transferencia/Bizum» y notas internas fuera del alcance del cliente.
-- La versión anterior de la app sigue funcionando. Lo único que se mueve son las notas internas (a "profile_notes").

-- ---------- tablas ----------
create table exercises (
  id uuid primary key default gen_random_uuid(),
  slug text unique,                                    -- solo los del catálogo inicial
  name text not null check (btrim(name) <> ''),
  kind text not null check (kind in ('fuerza', 'funcional', 'core', 'movilidad', 'cardio')),
  equipment text not null check (equipment in ('mancuernas', 'maquina', 'barra', 'polea', 'goma', 'kettlebell', 'sin_material', 'otro')),
  zone text not null check (zone in ('pierna', 'gluteo', 'pecho', 'espalda', 'hombro', 'brazo', 'core', 'cuerpo_entero')),
  measure text not null check (measure in ('peso_reps', 'reps', 'tiempo', 'distancia_tiempo')),
  what text not null default '', how text not null default '', tips text not null default '', mistakes text not null default '',
  youtube text check (youtube ~ '^[A-Za-z0-9_-]{11}$'), -- solo el identificador del vídeo
  reviewed boolean not null default false,             -- sin revisar no se puede publicar
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table online_clients (
  user_id uuid primary key references profiles on delete cascade,
  mode text not null default 'online' check (mode in ('online', 'mixto')),  -- online = solo online; mixto = también viene al centro
  active boolean not null default true,
  trainer_id uuid references profiles on delete set null,
  level text not null default 'iniciacion' check (level in ('iniciacion', 'intermedio', 'avanzado')),
  goals text not null default '', observations text not null default '',
  health_consent_at timestamptz, health_consent_version text,
  created_at timestamptz not null default now()
);
-- Datos de salud: aparte, para poder borrarlos si el cliente retira su permiso.
create table online_health (user_id uuid primary key references online_clients on delete cascade, injuries text not null default '');

create table workouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles on delete cascade,
  date date not null,
  title text not null check (btrim(title) <> ''),
  intro text not null default '',
  status text not null default 'borrador' check (status in ('borrador', 'publicado')),
  published_at timestamptz,
  finished_at timestamptz, done_on date,               -- cuándo se hizo de verdad (puede no ser el día previsto)
  skipped_at timestamptz,
  effort int check (effort between 1 and 10),
  client_comment text not null default '',
  reply text not null default '', reviewed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  check (finished_at is null or skipped_at is null),
  check ((finished_at is null) = (done_on is null))
);
create index workouts_user_date on workouts (user_id, date);

create table workout_items (
  id uuid primary key default gen_random_uuid(),
  workout_id uuid not null references workouts on delete cascade,
  exercise_id uuid not null references exercises,
  exercise_name text not null, measure text not null,  -- copia: cambiar o archivar el ejercicio no altera los entrenos
  position int not null,
  circuit text check (circuit ~ '^[A-Z]$'),
  rest int check (rest between 0 and 1800),
  notes text not null default ''
);
create index workout_items_workout on workout_items (workout_id);
create index workout_items_exercise on workout_items (exercise_id);

create table workout_sets (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references workout_items on delete cascade,
  position int not null,
  reps int check (reps between 0 and 1000), kilos numeric(6,2) check (kilos between 0 and 1000),
  seconds int check (seconds between 0 and 86400), meters int check (meters between 0 and 300000)
);
create index workout_sets_item on workout_sets (item_id);

-- Lo hecho. Sin "on delete cascade" hacia series y ejercicios: así no se puede borrar algo que ya tiene resultados.
create table workout_results (
  id uuid primary key,                                 -- lo pone el móvil: un reintento no duplica
  workout_id uuid not null references workouts on delete cascade,
  item_id uuid not null references workout_items,
  set_id uuid unique references workout_sets,          -- vacío = serie añadida por el cliente
  reps int check (reps between 0 and 1000), kilos numeric(6,2) check (kilos between 0 and 1000),
  seconds int check (seconds between 0 and 86400), meters int check (meters between 0 and 300000),
  done_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  check (num_nonnulls(reps, kilos, seconds, meters) > 0)
);
create index workout_results_workout on workout_results (workout_id);
create index workout_results_item on workout_results (item_id);

create table workout_item_notes (
  item_id uuid primary key references workout_items,
  workout_id uuid not null references workouts on delete cascade,
  body text not null
);
create index workout_item_notes_workout on workout_item_notes (workout_id);
create table workout_discomfort (workout_id uuid primary key references workouts on delete cascade, body text not null);

-- content: [{ "day": 1-7, "title", "intro", "items": [{ "exercise_id", "circuit", "rest", "notes", "sets": [{ "reps", "kilos", "seconds", "meters" }] }] }]
create table workout_templates (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  name text not null check (btrim(name) <> ''),
  kind text not null check (kind in ('entreno', 'semana')),
  level text not null check (level in ('iniciacion', 'intermedio', 'avanzado')),
  goal text not null default '',
  content jsonb not null check (jsonb_typeof(content) = 'array'),
  reviewed boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

alter table settings add column default_trainer uuid references profiles on delete set null;

-- Notas internas: estaban en "profiles", que cada cliente puede leer de sí mismo.
create table profile_notes (user_id uuid primary key references profiles on delete cascade, body text not null);
insert into profile_notes select id, notes from profiles where btrim(notes) <> '';
update profiles set notes = '' where notes <> '';

-- ---------- seguridad ----------
-- El cliente nunca lee estas tablas: recibe lo suyo, y solo lo publicado, mediante las funciones my_*.
do $$
declare t text;
begin
  foreach t in array array['exercises', 'online_clients', 'online_health', 'workouts', 'workout_items', 'workout_sets', 'workout_results',
                           'workout_item_notes', 'workout_discomfort', 'workout_templates', 'profile_notes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "%1$s: solo admin" on %1$I for select to authenticated using (is_admin())', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;
create policy "exercises: admin inserta" on exercises for insert to authenticated with check (is_admin());
create policy "exercises: admin modifica" on exercises for update to authenticated using (is_admin()) with check (is_admin());
grant insert, update on exercises to authenticated;
create policy "workout_templates: admin modifica" on workout_templates for update to authenticated using (is_admin()) with check (is_admin());
grant update (reviewed, archived) on workout_templates to authenticated;

-- ---------- utilidades ----------
create function only_online(p_user uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from online_clients where user_id = p_user and active and mode = 'online') $$;

create function require_online(p_user uuid) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from online_clients where user_id = p_user and active) then raise exception 'Esta persona no tiene activado el servicio online'; end if;
end $$;

-- Aviso a la entrenadora asignada; si no hay o está de baja, a la de por defecto; y si tampoco, a toda la administración.
create function notify_trainer(p_user uuid, p_title text, p_body text) returns void language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  select p.id into v from profiles p where p.role = 'admin' and p.active
    and p.id in ((select trainer_id from online_clients where user_id = p_user), (select default_trainer from settings where id = 1))
  order by p.id = (select trainer_id from online_clients where user_id = p_user) desc nulls last limit 1;
  if v is not null then perform notify(v, p_title, p_body); return; end if;
  perform notify(id, p_title, p_body) from profiles where role = 'admin' and active;
end $$;

create function workout_state(w workouts) returns text language sql stable set search_path = public as $$
  select case when w.finished_at is not null then 'hecho' when w.skipped_at is not null then 'saltado'
              when w.date < local_today() then 'atrasado' else 'pendiente' end
$$;

create function workout_head(w workouts) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', w.id, 'user_id', w.user_id, 'date', w.date, 'title', w.title, 'intro', w.intro, 'status', w.status,
    'state', workout_state(w), 'started', exists (select 1 from workout_results r where r.workout_id = w.id),
    'done_on', w.done_on, 'effort', w.effort, 'comment', w.client_comment, 'reply', w.reply, 'reviewed', w.reviewed_at is not null,
    'has_notes', w.client_comment <> '' or exists (select 1 from workout_item_notes n where n.workout_id = w.id)
                 or exists (select 1 from workout_discomfort d where d.workout_id = w.id),
    'items', (select count(*) from workout_items i where i.workout_id = w.id),
    'unreviewed', (select count(*) from workout_items i join exercises e on e.id = i.exercise_id where i.workout_id = w.id and not e.reviewed),
    'minutes', (select ceil(sum(coalesce(s.seconds, 40) + coalesce(i.rest, 0)) / 300.0) * 5 from workout_items i join workout_sets s on s.item_id = i.id where i.workout_id = w.id))
$$;

create function result_json(r workout_results) returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object('id', r.id, 'reps', r.reps, 'kilos', r.kilos, 'seconds', r.seconds, 'meters', r.meters) $$;

-- Entreno completo: previsto, hecho, ficha de cada ejercicio y «última vez» (la anterior del mismo cliente con ese ejercicio).
create function workout_full(w workouts) returns jsonb language sql stable security definer set search_path = public as $$
  select workout_head(w) || jsonb_build_object(
    'discomfort', (select body from workout_discomfort where workout_id = w.id),
    'list', coalesce((select jsonb_agg(jsonb_build_object(
      'id', i.id, 'exercise_id', i.exercise_id, 'name', i.exercise_name, 'measure', i.measure, 'circuit', i.circuit, 'rest', i.rest, 'notes', i.notes,
      'client_note', (select body from workout_item_notes n where n.item_id = i.id),
      'reviewed', e.reviewed,
      'exercise', jsonb_build_object('name', e.name, 'what', e.what, 'how', e.how, 'tips', e.tips, 'mistakes', e.mistakes, 'youtube', e.youtube,
                                     'equipment', e.equipment, 'zone', e.zone, 'kind', e.kind),
      'sets', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'reps', s.reps, 'kilos', s.kilos, 'seconds', s.seconds, 'meters', s.meters,
                 'result', (select result_json(r) from workout_results r where r.set_id = s.id)) order by s.position)
               from workout_sets s where s.item_id = i.id), '[]'),
      'extras', coalesce((select jsonb_agg(result_json(r) order by r.created_at) from workout_results r where r.item_id = i.id and r.set_id is null), '[]'),
      'last', (select jsonb_build_object('date', max((r.done_at at time zone app_tz())::date),
                 'sets', jsonb_agg(result_json(r) order by s.position nulls last, r.created_at))
               from workout_results r left join workout_sets s on s.id = r.set_id
               where r.item_id = (select r2.item_id from workout_results r2 join workout_items i2 on i2.id = r2.item_id join workouts w2 on w2.id = r2.workout_id
                                  where w2.user_id = w.user_id and i2.exercise_id = i.exercise_id and w2.id <> w.id
                                    and r2.done_at < coalesce((select min(done_at) from workout_results where workout_id = w.id), 'infinity')
                                  order by r2.done_at desc limit 1)
               having count(*) > 0)
      ) order by i.position) from workout_items i join exercises e on e.id = i.exercise_id where i.workout_id = w.id), '[]'))
$$;

-- ---------- quien es solo online no ocupa plazas del centro ----------
-- Un único control en las tablas cubre todos los caminos: clase, entreno personal, cita, lista de espera y hora fija.
create function trg_only_online() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.status is not distinct from old.status then return new; end if;
  end if;
  if tg_table_name in ('bookings', 'appointments') then
    if new.status <> 'confirmada' then return new; end if;
  end if;
  if only_online(new.user_id) then
    raise exception 'Es un cliente solo online. Para venir al centro hay que pasarlo a «Online y centro» en su ficha';
  end if;
  return new;
end $$;
create trigger only_online before insert or update of status on bookings for each row execute function trg_only_online();
create trigger only_online before insert or update of status on appointments for each row execute function trg_only_online();
create trigger only_online before insert on waitlist for each row execute function trg_only_online();
create trigger only_online before insert on fixed_slots for each row execute function trg_only_online();

-- Igual que antes, pero saltándose a los solo online: un error aquí dejaría sin clases o sin plaza a los demás.
create or replace function sync_fixed() returns void language sql security definer set search_path = public as $$
  insert into bookings (session_id, user_id, source, status)
  select session_id, user_id, 'fijo', 'confirmada' from (
    select s.id session_id, f.user_id, s.capacity, s.taken,
           row_number() over (partition by s.id order by p.created_at) rn
    from fixed_slots f
    join profiles p on p.id = f.user_id and p.active and not only_online(p.id)
    join sessions s on s.kind = 'grupo' and s.status <> 'cerrada' and s.date >= local_today()
                   and extract(isodow from s.date) = f.weekday and s.time = f.time
    where starts_at(s.date, s.time) > now()
      and not exists (select 1 from bookings b where b.session_id = s.id and b.user_id = f.user_id)
  ) x where x.taken + x.rn <= x.capacity
  on conflict do nothing
$$;

create or replace function promote_waitlist(p_session uuid) returns void language plpgsql security definer set search_path = public as $$
declare s sessions; w record; q text;
begin
  select * into s from sessions where id = p_session for update;
  if not found or s.status = 'cerrada' or s.kind <> 'grupo' or starts_at(s.date, s.time) <= now() then return; end if;
  for w in select * from waitlist where session_id = s.id order by created_at loop
    exit when (select taken from sessions where id = s.id) >= s.capacity;
    delete from waitlist where session_id = s.id and user_id = w.user_id;
    if not exists (select 1 from profiles where id = w.user_id and active) or only_online(w.user_id) then continue; end if;
    q := case when s.status = 'gratuita' then 'ok' else quota_check(w.user_id, s.date) end;
    if q = 'ok' then
      insert into bookings (session_id, user_id, source, status) values (s.id, w.user_id, 'manual', 'confirmada')
      on conflict (session_id, user_id) do update set status = 'confirmada', user_bono_id = null;
      perform notify(w.user_id, '¡Tienes plaza!', format('Se ha liberado una plaza en %s el %s y ya estás apuntado/a. Si no puedes venir, cancélala para dejar sitio a otra persona.', s.title, fmt_when(s.date, s.time)));
    else
      perform notify(w.user_id, 'Se ha liberado una plaza', format('Hay plaza en %s el %s, pero ya has usado las sesiones de tu plan esa semana. Puedes reservarla con un bono si queda sitio.', s.title, fmt_when(s.date, s.time)));
    end if;
  end loop;
end $$;

-- ---------- cliente ----------
create function my_online() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('mode', o.mode, 'level', o.level, 'goals', o.goals, 'observations', o.observations,
    'trainer', (select name from profiles where id = o.trainer_id and role = 'admin' and active),
    'consent_at', o.health_consent_at, 'injuries', (select injuries from online_health h where h.user_id = o.user_id), 'today', local_today())
  from online_clients o where o.user_id = auth.uid() and o.active and is_member()
$$;

create function my_workouts(p_from date, p_to date) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(workout_head(w) - 'unreviewed' - 'reviewed' order by w.date, w.created_at), '[]') from workouts w
  where w.user_id = auth.uid() and w.status = 'publicado' and w.date between p_from and p_to and my_online() is not null
$$;

create function my_workout(p_id uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select workout_full(w) from workouts w where w.id = p_id and w.user_id = auth.uid() and w.status = 'publicado' and my_online() is not null
$$;

-- Bloquea y devuelve un entreno propio y publicado. Todo lo que escribe el cliente pasa por aquí.
create function my_open_workout(p_id uuid) returns workouts language plpgsql security definer set search_path = public as $$
declare w workouts;
begin
  if my_online() is null then raise exception 'Ahora mismo no tienes activado el servicio online'; end if;
  select * into w from workouts where id = p_id and user_id = auth.uid() and status = 'publicado' for update;
  if not found then raise exception 'Este entreno ya no está disponible'; end if;
  return w;
end $$;

-- Hora en que se hizo de verdad: la del móvil, pero nunca futura ni anterior a la publicación.
create function clamp_at(p_at timestamptz, w workouts) returns timestamptz language sql stable set search_path = public as
$$ select greatest(least(coalesce(p_at, now()), now()), least(w.published_at, now())) $$;

-- Anotar o corregir una serie. p_set vacío = serie añadida. Repetir la llamada, o hacerla desde otro móvil, no duplica.
create function log_set(p_id uuid, p_workout uuid, p_item uuid, p_set uuid default null, p_reps int default null, p_kilos numeric default null,
                        p_seconds int default null, p_meters int default null, p_at timestamptz default null) returns void
language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout); r workout_results; v_at timestamptz := clamp_at(p_at, w);
begin
  if num_nonnulls(p_reps, p_kilos, p_seconds, p_meters) = 0 then raise exception 'Escribe lo que has hecho en la serie'; end if;
  if not exists (select 1 from workout_items where id = p_item and workout_id = w.id) then raise exception 'Este ejercicio ya no está en el entreno'; end if;
  if p_set is not null and not exists (select 1 from workout_sets where id = p_set and item_id = p_item) then raise exception 'Esta serie ya no está en el entreno'; end if;
  select * into r from workout_results where id = p_id;
  if found then
    if r.item_id <> p_item or r.set_id is distinct from p_set then raise exception 'No se ha podido guardar la serie'; end if;
  elsif p_set is not null then select * into r from workout_results where set_id = p_set;
  end if;
  if r.id is null then
    insert into workout_results (id, workout_id, item_id, set_id, reps, kilos, seconds, meters, done_at)
    values (p_id, w.id, p_item, p_set, p_reps, p_kilos, p_seconds, p_meters, v_at);
  else -- si llega tarde algo más antiguo que lo guardado, gana lo más nuevo
    update workout_results set reps = p_reps, kilos = p_kilos, seconds = p_seconds, meters = p_meters, done_at = v_at where id = r.id and done_at <= v_at;
  end if;
  if w.skipped_at is not null then update workouts set skipped_at = null where id = w.id; end if;
end $$;

create function unlog_set(p_id uuid, p_workout uuid, p_set uuid default null) returns void language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout);
begin
  delete from workout_results where workout_id = w.id and (id = p_id or set_id = p_set);
end $$;

create function note_item(p_workout uuid, p_item uuid, p_text text) returns void language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout); v_text text := left(btrim(coalesce(p_text, '')), 1000);
begin
  if not exists (select 1 from workout_items where id = p_item and workout_id = w.id) then raise exception 'Este ejercicio ya no está en el entreno'; end if;
  if v_text = '' then delete from workout_item_notes where item_id = p_item; return; end if;
  insert into workout_item_notes values (p_item, w.id, v_text) on conflict (item_id) do update set body = excluded.body;
  update workouts set reviewed_at = null where id = w.id and reviewed_at is not null;
end $$;

-- Terminar, o corregir después el esfuerzo y los comentarios. Las molestias solo se guardan si hay permiso para datos de salud.
create function finish_workout(p_workout uuid, p_effort int default null, p_comment text default '', p_discomfort text default null, p_at timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout); v_at timestamptz := clamp_at(p_at, w); v_comment text := left(btrim(coalesce(p_comment, '')), 2000);
  v_dis text := left(btrim(coalesce(p_discomfort, '')), 1000); v_old text; v_changed boolean;
begin
  if p_effort is not null and p_effort not between 1 and 10 then raise exception 'El esfuerzo va del 1 al 10'; end if;
  if not exists (select 1 from workout_results where workout_id = w.id) then raise exception 'Anota al menos una serie, o pulsa «Todo hecho»'; end if;
  if not exists (select 1 from online_clients where user_id = w.user_id and health_consent_at is not null) then v_dis := ''; end if;
  select body into v_old from workout_discomfort where workout_id = w.id;
  v_changed := v_comment <> w.client_comment or v_dis <> coalesce(v_old, '');
  if v_dis = '' then delete from workout_discomfort where workout_id = w.id;
  else insert into workout_discomfort values (w.id, v_dis) on conflict (workout_id) do update set body = excluded.body;
  end if;
  update workouts set finished_at = coalesce(finished_at, v_at), done_on = coalesce(done_on, (v_at at time zone app_tz())::date), skipped_at = null,
    effort = p_effort, client_comment = v_comment, reviewed_at = case when v_changed then null else reviewed_at end where id = w.id;
  if w.finished_at is null then
    perform notify_trainer(w.user_id, 'Entreno terminado', format('%s ha terminado «%s»%s.', (select name from profiles where id = w.user_id), w.title,
      case when v_comment <> '' or v_dis <> '' or exists (select 1 from workout_item_notes where workout_id = w.id) then ' y ha dejado un comentario' else '' end));
  end if;
end $$;

create function skip_workout(p_workout uuid) returns void language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout);
begin
  if w.finished_at is not null then raise exception 'Este entreno ya está terminado'; end if;
  if w.skipped_at is not null then return; end if;
  if exists (select 1 from workout_results where workout_id = w.id) then raise exception 'Ya has anotado series: termina el entreno, o bórralas antes de saltarlo'; end if;
  update workouts set skipped_at = now() where id = w.id;
  perform notify_trainer(w.user_id, 'Entreno saltado', format('%s ha saltado «%s» del %s.', (select name from profiles where id = w.user_id), w.title, to_char(w.date, 'DD/MM')));
end $$;

create function unskip_workout(p_workout uuid) returns void language plpgsql security definer set search_path = public as $$
declare w workouts := my_open_workout(p_workout);
begin update workouts set skipped_at = null where id = w.id; end $$;

-- Permiso para datos de salud. Al retirarlo se borran lesiones y molestias.
create function save_my_health(p_accept boolean, p_injuries text default null, p_version text default null) returns void language plpgsql security definer set search_path = public as $$
begin
  if my_online() is null then raise exception 'Ahora mismo no tienes activado el servicio online'; end if;
  if not coalesce(p_accept, false) then
    update online_clients set health_consent_at = null, health_consent_version = null where user_id = auth.uid();
    delete from online_health where user_id = auth.uid();
    delete from workout_discomfort d using workouts w where w.id = d.workout_id and w.user_id = auth.uid();
    return;
  end if;
  update online_clients set health_consent_at = coalesce(health_consent_at, now()), health_consent_version = coalesce(health_consent_version, p_version) where user_id = auth.uid();
  insert into online_health values (auth.uid(), left(btrim(coalesce(p_injuries, '')), 2000)) on conflict (user_id) do update set injuries = excluded.injuries;
end $$;

-- ---------- administración: ficha ----------
create function admin_save_online_client(p_user uuid, p_active boolean, p_mode text, p_trainer uuid, p_level text, p_goals text, p_observations text, p_injuries text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v text;
begin
  perform require_admin();
  if not exists (select 1 from profiles where id = p_user and role = 'cliente') then raise exception 'Cliente no encontrado'; end if;
  if p_trainer is not null and not exists (select 1 from profiles where id = p_trainer and role = 'admin' and active) then
    raise exception 'La entrenadora tiene que ser una cuenta de administración activa';
  end if;
  insert into online_clients (user_id, active, mode, trainer_id, level, goals, observations)
  values (p_user, p_active, p_mode, p_trainer, p_level, btrim(coalesce(p_goals, '')), btrim(coalesce(p_observations, '')))
  on conflict (user_id) do update set active = excluded.active, mode = excluded.mode, trainer_id = excluded.trainer_id, level = excluded.level,
    goals = excluded.goals, observations = excluded.observations;
  if only_online(p_user) then
    select string_agg(x, ', ') into v from (
      select count(*) || case when count(*) = 1 then ' reserva' else ' reservas' end x from bookings b join sessions s on s.id = b.session_id
        where b.user_id = p_user and b.status = 'confirmada' and starts_at(s.date, s.time) > now() having count(*) > 0
      union all select count(*) || case when count(*) = 1 then ' cita' else ' citas' end from appointments
        where user_id = p_user and status = 'confirmada' and starts_at(date, time) > now() having count(*) > 0
      union all select count(*) || case when count(*) = 1 then ' hora fija' else ' horas fijas' end from fixed_slots where user_id = p_user having count(*) > 0
      union all select count(*) || case when count(*) = 1 then ' clase en lista de espera' else ' clases en lista de espera' end from waitlist w join sessions s on s.id = w.session_id
        where w.user_id = p_user and starts_at(s.date, s.time) > now() having count(*) > 0) q;
    if v is not null then raise exception 'Todavía tiene en el centro: %. Quítalas antes de pasarlo a solo online', v; end if;
  end if;
  if p_injuries is not null and exists (select 1 from online_clients where user_id = p_user and health_consent_at is not null) then
    insert into online_health values (p_user, btrim(p_injuries)) on conflict (user_id) do update set injuries = excluded.injuries;
  end if;
end $$;

create function admin_online_clients() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'name', p.name, 'account_active', p.active, 'active', o.active, 'mode', o.mode, 'level', o.level,
    'goals', o.goals, 'observations', o.observations, 'consent_at', o.health_consent_at, 'injuries', (select injuries from online_health h where h.user_id = o.user_id),
    'trainer_id', t.id, 'trainer', t.name,
    'to_review', (select count(*) from workouts w where w.user_id = o.user_id and w.finished_at is not null and w.reviewed_at is null),
    'comments', (select count(*) from workouts w where w.user_id = o.user_id and w.reviewed_at is null and w.status = 'publicado' and (workout_head(w)->>'has_notes')::boolean),
    'plan_until', (select max(date) from workouts w where w.user_id = o.user_id and w.status = 'publicado'),
    'drafts', (select count(*) from workouts w where w.user_id = o.user_id and w.status = 'borrador')) order by p.name), '[]')
  from online_clients o join profiles p on p.id = o.user_id left join profiles t on t.id = o.trainer_id and t.role = 'admin' and t.active);
end $$;

-- Entrenos de unas fechas, y aparte todos los que tiene por revisar, sean de cuando sean.
create function admin_client_workouts(p_user uuid, p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object(
    'workouts', (select coalesce(jsonb_agg(workout_head(w) order by w.date, w.created_at), '[]') from workouts w where w.user_id = p_user and w.date between p_from and p_to),
    'review', (select coalesce(jsonb_agg(workout_head(w) order by w.date, w.created_at), '[]') from workouts w where w.user_id = p_user and w.reviewed_at is null
               and (w.finished_at is not null or exists (select 1 from workout_item_notes n where n.workout_id = w.id))));
end $$;

create function admin_workout(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin perform require_admin(); return (select workout_full(w) from workouts w where w.id = p_id); end $$;

-- ---------- administración: preparar entrenos ----------
create function check_publishable(p_id uuid) returns void language plpgsql stable security definer set search_path = public as $$
declare w workouts; v text;
begin
  select * into w from workouts where id = p_id;
  if not exists (select 1 from workout_items where workout_id = p_id) then raise exception '«%» no tiene ejercicios', w.title; end if;
  select string_agg(distinct i.exercise_name, ', ') into v from workout_items i join exercises e on e.id = i.exercise_id where i.workout_id = p_id and not e.reviewed;
  if v is not null then raise exception 'Faltan ejercicios por revisar en «%»: %', w.title, v; end if;
  select string_agg(distinct i.exercise_name, ', ') into v from workout_items i left join workout_sets s on s.item_id = i.id where i.workout_id = p_id
    and case i.measure when 'tiempo' then s.seconds is null when 'distancia_tiempo' then s.seconds is null and s.meters is null else s.reps is null end;
  if v is not null then raise exception 'Faltan series, repeticiones o tiempo en «%»: %', w.title, v; end if;
end $$;

-- Crear o editar. Compara por identificador: lo que ya tiene resultados no se borra ni se cambia, y lo demás se actualiza.
create function admin_save_workout(p_id uuid, p_user uuid, p_date date, p_title text, p_intro text, p_items jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare w workouts; it workout_items; ex exercises; e jsonb; s jsonb; v_pos int := 0; v_spos int; v_items uuid[] := '{}'; v_sets uuid[]; v_set uuid; v text;
begin
  perform require_admin();
  if p_date is null then raise exception 'Elige el día'; end if;
  if btrim(coalesce(p_title, '')) = '' then raise exception 'Ponle un título al entreno'; end if;
  if p_id is null then
    perform require_online(p_user);
    insert into workouts (user_id, date, title, intro) values (p_user, p_date, btrim(p_title), btrim(coalesce(p_intro, ''))) returning * into w;
  else
    select * into w from workouts where id = p_id for update;
    if not found then raise exception 'Entreno no encontrado'; end if;
    if w.finished_at is not null then raise exception 'Este entreno ya está terminado: duplícalo si quieres cambiarlo'; end if;
    update workouts set date = p_date, title = btrim(p_title), intro = btrim(coalesce(p_intro, '')), skipped_at = case when date = p_date then skipped_at end where id = w.id;
  end if;
  for e in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    v_pos := v_pos + 1;
    select * into ex from exercises where id = (e->>'exercise_id')::uuid;
    if not found then raise exception 'Ejercicio no encontrado'; end if;
    if nullif(e->>'id', '') is null then
      insert into workout_items (workout_id, exercise_id, exercise_name, measure, position, circuit, rest, notes)
      values (w.id, ex.id, ex.name, ex.measure, v_pos, nullif(e->>'circuit', ''), nullif(e->>'rest', '')::int, btrim(coalesce(e->>'notes', ''))) returning * into it;
    else
      select * into it from workout_items where id = (e->>'id')::uuid and workout_id = w.id;
      if not found then raise exception 'Este entreno ha cambiado. Ciérralo y vuelve a abrirlo'; end if;
      if it.exercise_id <> ex.id then
        if exists (select 1 from workout_results where item_id = it.id) or exists (select 1 from workout_item_notes where item_id = it.id) then
          raise exception '«%» ya tiene resultados anotados: no se puede cambiar por otro. Añade uno nuevo', it.exercise_name;
        end if;
        update workout_items set exercise_id = ex.id, exercise_name = ex.name, measure = ex.measure where id = it.id;
      end if;
      update workout_items set position = v_pos, circuit = nullif(e->>'circuit', ''), rest = nullif(e->>'rest', '')::int, notes = btrim(coalesce(e->>'notes', '')) where id = it.id;
    end if;
    v_items := v_items || it.id; v_sets := '{}'; v_spos := 0;
    for s in select * from jsonb_array_elements(coalesce(e->'sets', '[]')) loop
      v_spos := v_spos + 1;
      if nullif(s->>'id', '') is null then
        insert into workout_sets (item_id, position, reps, kilos, seconds, meters)
        values (it.id, v_spos, nullif(s->>'reps', '')::int, nullif(s->>'kilos', '')::numeric, nullif(s->>'seconds', '')::int, nullif(s->>'meters', '')::int) returning id into v_set;
      else
        v_set := (s->>'id')::uuid;
        if exists (select 1 from workout_results where set_id = v_set) then update workout_sets set position = v_spos where id = v_set and item_id = it.id;
        else update workout_sets set position = v_spos, reps = nullif(s->>'reps', '')::int, kilos = nullif(s->>'kilos', '')::numeric,
               seconds = nullif(s->>'seconds', '')::int, meters = nullif(s->>'meters', '')::int where id = v_set and item_id = it.id;
        end if;
        if not found then raise exception 'Este entreno ha cambiado. Ciérralo y vuelve a abrirlo'; end if;
      end if;
      v_sets := v_sets || v_set;
    end loop;
    if exists (select 1 from workout_sets x join workout_results r on r.set_id = x.id where x.item_id = it.id and x.id <> all (v_sets)) then
      raise exception '«%» tiene series ya anotadas: no se pueden quitar', it.exercise_name;
    end if;
    delete from workout_sets where item_id = it.id and id <> all (v_sets);
  end loop;
  select string_agg(i.exercise_name, ', ') into v from workout_items i where i.workout_id = w.id and i.id <> all (v_items)
    and (exists (select 1 from workout_results r where r.item_id = i.id) or exists (select 1 from workout_item_notes n where n.item_id = i.id));
  if v is not null then raise exception 'Ya hay resultados anotados en: %. No se puede quitar', v; end if;
  delete from workout_items where workout_id = w.id and id <> all (v_items);
  if w.status = 'publicado' then perform check_publishable(w.id); end if;
  return w.id;
end $$;

-- Publicar uno o varios de un mismo cliente: todos o ninguno, con un solo aviso.
create function admin_publish_workouts(p_ids uuid[]) returns int language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_user uuid; v_n int; v_from date; v_to date; v_title text; v uuid;
begin
  perform require_admin();
  perform 1 from workouts where id = any (p_ids) for update;
  select array_agg(id order by date, created_at), count(*), min(date), max(date), min(title) into v_ids, v_n, v_from, v_to, v_title from workouts where id = any (p_ids) and status = 'borrador';
  if v_n = 0 then raise exception 'No hay entrenos en borrador para publicar'; end if;
  if (select count(distinct user_id) from workouts where id = any (v_ids)) > 1 then raise exception 'Publica los entrenos de un cliente cada vez'; end if;
  select user_id into v_user from workouts where id = v_ids[1];
  perform require_online(v_user);
  foreach v in array v_ids loop perform check_publishable(v); end loop;
  update workouts set status = 'publicado', published_at = now() where id = any (v_ids);
  perform notify(v_user, case when v_n = 1 then 'Tienes un entreno nuevo' else 'Tienes entrenos nuevos' end,
    case when v_n = 1 then format('«%s», para el %s.', v_title, to_char(v_from, 'DD/MM')) else format('%s entrenos, del %s al %s.', v_n, to_char(v_from, 'DD/MM'), to_char(v_to, 'DD/MM')) end);
  return v_n;
end $$;

create function workout_touched(w workouts) returns boolean language sql stable security definer set search_path = public as $$
  select w.finished_at is not null or w.skipped_at is not null or exists (select 1 from workout_results where workout_id = w.id)
         or exists (select 1 from workout_item_notes where workout_id = w.id)
$$;

create function admin_unpublish_workout(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare w workouts;
begin
  perform require_admin();
  select * into w from workouts where id = p_id for update;
  if not found then raise exception 'Entreno no encontrado'; end if;
  if workout_touched(w) then raise exception 'El cliente ya ha anotado algo en este entreno: no se puede retirar'; end if;
  update workouts set status = 'borrador', published_at = null where id = p_id;
end $$;

create function admin_delete_workout(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare w workouts;
begin
  perform require_admin();
  select * into w from workouts where id = p_id for update;
  if not found then raise exception 'Entreno no encontrado'; end if;
  if workout_touched(w) then raise exception 'El cliente ya ha anotado algo en este entreno: no se puede borrar'; end if;
  delete from workouts where id = p_id;
end $$;

-- Crea un entreno en borrador a partir de un documento con la forma del editor (sin identificadores).
create function draft_from(p_user uuid, p_date date, d jsonb) returns uuid language plpgsql security definer set search_path = public as $$
begin
  return admin_save_workout(null, p_user, p_date, d->>'title', d->>'intro',
    (select coalesce(jsonb_agg((i - 'id') || jsonb_build_object('sets', (select coalesce(jsonb_agg(s - 'id'), '[]') from jsonb_array_elements(coalesce(i->'sets', '[]')) s))), '[]')
     from jsonb_array_elements(coalesce(d->'items', '[]')) i));
end $$;

-- Duplicar entrenos (uno, un día o una semana) moviéndolos p_days días, al mismo u otro cliente. Siempre en borrador y sin pisar nada.
create function admin_copy_workouts(p_ids uuid[], p_user uuid, p_days int) returns int language plpgsql security definer set search_path = public as $$
declare w workouts; v_n int := 0;
begin
  perform require_admin();
  for w in select * from workouts where id = any (p_ids) order by date, created_at loop
    perform draft_from(p_user, w.date + p_days, jsonb_build_object('title', w.title, 'intro', w.intro, 'items', (select coalesce(jsonb_agg(jsonb_build_object(
      'exercise_id', i.exercise_id, 'circuit', i.circuit, 'rest', i.rest, 'notes', i.notes, 'sets', (select coalesce(jsonb_agg(jsonb_build_object(
        'reps', s.reps, 'kilos', s.kilos, 'seconds', s.seconds, 'meters', s.meters) order by s.position), '[]') from workout_sets s where s.item_id = i.id)) order by i.position), '[]')
      from workout_items i where i.workout_id = w.id)));
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'No hay entrenos que duplicar'; end if;
  return v_n;
end $$;

-- ---------- administración: plantillas y seguimiento ----------
create function admin_save_workout_template(p_id uuid, p_name text, p_kind text, p_level text, p_goal text, p_content jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_admin();
  if btrim(coalesce(p_name, '')) = '' then raise exception 'Ponle un nombre a la plantilla'; end if;
  if jsonb_typeof(p_content) is distinct from 'array' or jsonb_array_length(p_content) = 0 or (p_kind = 'entreno' and jsonb_array_length(p_content) <> 1) then raise exception 'La plantilla está vacía'; end if;
  if exists (select 1 from jsonb_array_elements(p_content) d where coalesce((d->>'day')::int, 0) not between 1 and 7 or btrim(coalesce(d->>'title', '')) = '') then
    raise exception 'Cada entreno de la plantilla necesita día y título';
  end if;
  if exists (select 1 from jsonb_array_elements(p_content) d, jsonb_array_elements(coalesce(d->'items', '[]')) i where not exists (select 1 from exercises where id = (i->>'exercise_id')::uuid)) then
    raise exception 'Ejercicio no encontrado';
  end if;
  if p_id is null then
    insert into workout_templates (name, kind, level, goal, content, reviewed) values (btrim(p_name), p_kind, p_level, btrim(coalesce(p_goal, '')), p_content, true) returning id into v_id;
  else
    update workout_templates set name = btrim(p_name), kind = p_kind, level = p_level, goal = btrim(coalesce(p_goal, '')), content = p_content, reviewed = true where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Plantilla no encontrada'; end if;
  end if;
  return v_id;
end $$;

-- Semana: p_date es cualquier día de esa semana. Entreno: p_date es el día.
create function admin_apply_template(p_template uuid, p_user uuid, p_date date) returns int language plpgsql security definer set search_path = public as $$
declare t workout_templates; d jsonb; v_n int := 0;
begin
  perform require_admin();
  select * into t from workout_templates where id = p_template;
  if not found then raise exception 'Plantilla no encontrada'; end if;
  for d in select x from jsonb_array_elements(t.content) x order by (x->>'day')::int loop
    perform draft_from(p_user, case when t.kind = 'semana' then date_trunc('week', p_date)::date + (d->>'day')::int - 1 else p_date end, d);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create function admin_review_workout(p_id uuid, p_reviewed boolean, p_reply text default null) returns void language plpgsql security definer set search_path = public as $$
declare w workouts; v_reply text := left(btrim(p_reply), 2000);
begin
  perform require_admin();
  select * into w from workouts where id = p_id and status = 'publicado' for update;
  if not found then raise exception 'Entreno no encontrado'; end if;
  update workouts set reviewed_at = case when p_reviewed then coalesce(reviewed_at, now()) end, reply = coalesce(v_reply, reply) where id = p_id;
  if v_reply <> '' and v_reply <> w.reply then perform notify(w.user_id, 'Tu entrenadora te ha contestado', format('Tienes una respuesta en «%s».', w.title)); end if;
end $$;

-- ---------- notas internas ----------
create function admin_set_notes(p_user uuid, p_notes text) returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if btrim(coalesce(p_notes, '')) = '' then delete from profile_notes where user_id = p_user; return; end if;
  insert into profile_notes values (p_user, btrim(p_notes)) on conflict (user_id) do update set body = excluded.body;
end $$;

-- Igual que antes, salvo las notas: la app nueva las guarda con admin_set_notes y aquí manda un vacío.
-- La versión anterior ya no las ve, así que vacío no borra nada y un texto distinto se añade al que hubiera.
create or replace function admin_set_user(p_user uuid, p_name text, p_phone text, p_role text, p_plan uuid, p_active boolean,
                               p_notes text, p_fixed jsonb) returns void language plpgsql security definer set search_path = public as $$
declare v_weekly int; v_count int := coalesce(jsonb_array_length(p_fixed), 0);
begin
  perform require_admin();
  if p_user = auth.uid() and (p_role <> 'admin' or not p_active) then raise exception 'No puedes quitarte a ti misma el acceso de administración'; end if;
  select weekly into v_weekly from plans where id = p_plan;
  if p_plan is not null and v_weekly is not null and v_count > v_weekly then
    raise exception 'El plan permite % sesiones por semana y has marcado % horas fijas', v_weekly, v_count;
  end if;
  update profiles set name = p_name, phone = coalesce(p_phone, ''), role = p_role, plan_id = p_plan, active = p_active
  where id = p_user;
  if not found then raise exception 'Usuario no encontrado'; end if;
  if btrim(coalesce(p_notes, '')) <> '' then
    insert into profile_notes as n values (p_user, btrim(p_notes))
    on conflict (user_id) do update set body = n.body || E'\n' || excluded.body where strpos(n.body, excluded.body) = 0;
  end if;
  delete from fixed_slots where user_id = p_user;
  insert into fixed_slots (user_id, weekday, time)
  select p_user, (e->>'weekday')::int, e->>'time' from jsonb_array_elements(coalesce(p_fixed, '[]')) e on conflict do nothing;
  -- quitar reservas fijas futuras que ya no corresponden
  update user_bonos ub set remaining = least(total, remaining + 1) from bookings b, sessions s
  where b.user_bono_id = ub.id and b.user_id = p_user and b.source = 'fijo' and b.status = 'confirmada' and s.id = b.session_id
    and starts_at(s.date, s.time) > now()
    and (not p_active or not exists (select 1 from fixed_slots f where f.user_id = p_user and f.weekday = extract(isodow from s.date) and f.time = s.time));
  delete from bookings b using sessions s
  where s.id = b.session_id and b.user_id = p_user and b.source = 'fijo' and starts_at(s.date, s.time) > now()
    and (not p_active or not exists (select 1 from fixed_slots f where f.user_id = p_user and f.weekday = extract(isodow from s.date) and f.time = s.time));
  perform sync_fixed();
end $$;

-- ---------- forma de pago «Transferencia/Bizum» ----------
alter table monthly_fees drop constraint monthly_fees_method_check, add constraint monthly_fees_method_check check (method in ('tarjeta', 'efectivo', 'transferencia'));
alter table user_bonos drop constraint user_bonos_pay_method_check, add constraint user_bonos_pay_method_check check (pay_method in ('tarjeta', 'efectivo', 'transferencia'));
alter table appointments drop constraint appointments_pay_method_check, add constraint appointments_pay_method_check check (pay_method in ('tarjeta', 'efectivo', 'transferencia'));

create or replace function check_method(p_method text) returns void language plpgsql immutable set search_path = public as $$
begin
  if p_method is not null and p_method not in ('tarjeta', 'efectivo', 'transferencia') then raise exception 'La forma de pago tiene que ser tarjeta, efectivo o transferencia/Bizum'; end if;
end $$;

-- Igual que en 009; solo cambia el mensaje cuando falta la forma de pago.
create or replace function admin_set_payment(p_kind text, p_id uuid, p_method text, p_amount numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare f monthly_fees; a appointments;
begin
  perform require_admin();
  if p_method is null then raise exception 'Elige la forma de pago'; end if;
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

create or replace function admin_remind_fee(p_user uuid) returns void language plpgsql security definer set search_path = public as $$
declare v_months text; v_total numeric; v_last date;
begin
  perform require_admin();
  perform 1 from profiles where id = p_user and active for update;
  if not found then raise exception 'Esta persona está de baja y no vería el aviso'; end if;
  select string_agg(fmt_month(month), ', ' order by month), sum(amount), max(reminded_on) into v_months, v_total, v_last
  from monthly_fees where user_id = p_user and status = 'pendiente';
  if v_months is null then raise exception 'No tiene ninguna cuota pendiente'; end if;
  if v_last = local_today() then raise exception 'Ya se le ha enviado un recordatorio hoy'; end if;
  perform notify(p_user, 'Cuota pendiente', format('Tienes pendiente la cuota de %s: %s €. %s Si ya la has pagado, avísanos.',
    v_months, replace(to_char(v_total, 'FM999990.00'), '.', ','),
    case when only_online(p_user) then 'Puedes pagarla por transferencia o Bizum.' else 'Puedes pagarla en el centro, con tarjeta o en efectivo.' end));
  update monthly_fees set reminded_on = local_today() where user_id = p_user and status = 'pendiente';
end $$;

-- ---------- permisos de ejecución ----------
-- Primero se quitan todos los de las funciones nuevas; después se dan solo los de las que llama la app.
do $$
declare f regprocedure; v_app text[] := array['my_online', 'my_workouts', 'my_workout', 'log_set', 'unlog_set', 'note_item', 'finish_workout', 'skip_workout', 'unskip_workout',
  'save_my_health', 'admin_save_online_client', 'admin_online_clients', 'admin_client_workouts', 'admin_workout', 'admin_save_workout', 'admin_publish_workouts',
  'admin_unpublish_workout', 'admin_delete_workout', 'admin_copy_workouts', 'admin_save_workout_template', 'admin_apply_template', 'admin_review_workout', 'admin_set_notes'];
  v_internal text[] := array['only_online', 'require_online', 'notify_trainer', 'workout_state', 'workout_head', 'result_json', 'workout_full', 'trg_only_online', 'my_open_workout',
  'clamp_at', 'check_publishable', 'workout_touched', 'draft_from'];
begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and proname = any (v_app || v_internal) loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and proname = any (v_app) loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
