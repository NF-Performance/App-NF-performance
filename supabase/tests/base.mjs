// Base de datos de pruebas: un Postgres dentro de Node (PGlite) con lo mínimo que aporta Supabase.
// Nunca se conecta a la base real. PGlite se instala fuera del repositorio (ver README, «Pruebas»).
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

export async function crearBase({ hasta = '999' } = {}) {
  if (!process.env.PGLITE) throw new Error('Falta la variable PGLITE con la ruta a @electric-sql/pglite/dist/index.js');
  const { PGlite } = await import(pathToFileURL(process.env.PGLITE).href);
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema cron;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function cron.schedule(text, text, text) returns int language sql as $$ select 1 $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
  const files = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql') && f.slice(0, 3) <= hasta).sort();
  for (const f of files) await aplicar(db, f);
  return db;
}
export async function aplicar(db, file) {
  await db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8').replace(/create extension[^;]*;/g, ''));
}

/** Ejecuta `work(tx)` como lo haría la app: con el rol y la identidad de ese usuario (RLS incluida). */
export const como = (db, uid, work) => db.transaction(async tx => {
  await tx.query(`select set_config('test.uid', $1, true)`, [uid || '']);
  await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`);
  return work(tx);
});
