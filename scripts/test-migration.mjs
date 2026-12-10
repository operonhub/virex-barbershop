// Corre la migración contra un Postgres real (PGlite) y prueba la regla más
// importante: la base rechaza dos turnos superpuestos del mismo barbero.
import { readFileSync } from "node:fs"
import { PGlite } from "@electric-sql/pglite"
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist"
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto"

const db = new PGlite({ extensions: { btree_gist, pgcrypto } })
// Lo mínimo de Supabase que la migración referencia.
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
  create role anon; create role authenticated;
`)
for (const f of ["0001_core.sql", "0002_operacion.sql", "0003_endurecer.sql", "0004_cierre_de_caja.sql", "0005_turnos_fijos.sql", "0006_historial.sql", "0007_intervalo_de_horarios.sql", "0008_vales_y_semana.sql", "0009_scope_inbox_ids.sql", "0010_remove_global_inbox_uniques.sql", "0011_horario_del_local.sql", "0012_fechas_especiales.sql"]) {
  await db.exec(readFileSync(`supabase/migrations/${f}`, "utf8"))
  console.log(`✓ ${f} aplicada`)
}

const [{ id: staff }] = (await db.query(`insert into staff (name, role) values ('Leo','dueno') returning id`)).rows
const [{ id: svc }] = (await db.query(`insert into services (name, category, duration_min, price) values ('Corte','corte',40,14000) returning id`)).rows
const [{ id: cl }] = (await db.query(`insert into clients (name, phone) values ('Matías','+5491100000000') returning id`)).rows
const ins = (from, to, status = "confirmado") =>
  db.query(`insert into appointments (client_id, staff_id, service_id, starts_at, ends_at, source, price, status)
            values ($1,$2,$3,$4,$5,'agente',14000,$6)`, [cl, staff, svc, from, to, status])

await ins("2026-09-18T18:00:00-03", "2026-09-18T18:40:00-03")
console.log("✓ primer turno 18:00–18:40")
try {
  await ins("2026-09-18T18:20:00-03", "2026-09-18T19:00:00-03")
  console.log("✗ ERROR: aceptó un turno superpuesto"); process.exit(1)
} catch (e) { console.log("✓ rechazó el superpuesto:", e.message.split("\n")[0]) }
await ins("2026-09-18T18:40:00-03", "2026-09-18T19:20:00-03")
console.log("✓ aceptó el turno pegado (18:40), los rangos son [inicio, fin)")
await ins("2026-09-18T18:10:00-03", "2026-09-18T18:30:00-03", "cancelado")
console.log("✓ un cancelado no bloquea la silla")
try {
  await db.query(`insert into payments (concept, kind, list_price, discount, tip, amount, method) values ('Corte','servicio',14000,7000,0,9000,'efectivo')`)
  console.log("✗ ERROR: aceptó un total mal calculado"); process.exit(1)
} catch { console.log("✓ rechazó un cobro con total que no cierra") }

// 0002: seña + cobro final del mismo turno; nunca dos cobros de servicio.
const [{ id: turno }] = (await db.query(
  `insert into appointments (client_id, staff_id, service_id, starts_at, ends_at, source, price, status, hold_expires_at)
   values ($1,$2,$3,'2026-09-19T11:00:00-03','2026-09-19T12:00:00-03','web',15000,'pendiente', now() + interval '15 minutes') returning id`,
  [cl, staff, svc])).rows
const pay = (kind, amount, ref = null) =>
  db.query(`insert into payments (appointment_id, concept, kind, list_price, amount, method, external_ref)
            values ($1,'Corte',$2,$3,$3,'mercadopago',$4)`, [turno, kind, amount, ref])
await pay("sena", 5000, "mp-123")
console.log("✓ seña registrada")
try { await pay("sena", 5000, "mp-123"); console.log("✗ ERROR: aceptó la misma seña dos veces"); process.exit(1) }
catch { console.log("✓ rechazó el reintento del mismo pago de Mercado Pago") }
await pay("servicio", 10000)
console.log("✓ cobro final del mismo turno (seña + resto)")
try { await pay("servicio", 10000); console.log("✗ ERROR: cobró el turno dos veces"); process.exit(1) }
catch { console.log("✓ rechazó un segundo cobro del mismo turno") }
const settings = (await db.query(`select opening_cash, deposit_enabled from shop_settings`)).rows
console.log("✓ configuración del local creada:", JSON.stringify(settings[0]))

// 0004: un cierre de caja por día; corregir = actualizar el mismo.
const close = (counted) => db.query(
  `insert into cash_sessions (business_day, opening_cash, expected_cash, counted_cash, closed_at, closed_by_name)
   values ('2026-09-19', 20000, 95000, $1, now(), 'Panel')
   on conflict (business_day) do update set counted_cash = excluded.counted_cash, closed_at = excluded.closed_at
   returning difference`, [counted])
console.log("✓ cierre guardado, diferencia:", (await close(94000)).rows[0].difference)
console.log("✓ corrección del mismo día, diferencia:", (await close(95000)).rows[0].difference)
const n = (await db.query(`select count(*)::int as n from cash_sessions where business_day = '2026-09-19'`)).rows[0].n
if (n !== 1) { console.log("✗ ERROR: quedaron", n, "cierres del mismo día"); process.exit(1) }
console.log("✓ sigue habiendo un solo cierre para ese día")

// 0005: un turno fijo es semanal O de un día, nunca los dos ni ninguno.
const fijo = (weekday, onDate, from = "18:00", to = "19:00") =>
  db.query(`insert into fixed_slots (staff_id, weekday, on_date, start_time, end_time) values ($1,$2,$3,$4,$5)`, [staff, weekday, onDate, from, to])
await fijo(2, null)
await fijo(null, "2026-10-03")
console.log("✓ turno fijo semanal y de un día aceptados")
for (const [label, run] of [
  ["semanal y de un día a la vez", () => fijo(2, "2026-10-03")],
  ["sin día ni fecha", () => fijo(null, null)],
  ["con la hora de fin antes de la de inicio", () => fijo(2, null, "19:00", "18:00")],
]) {
  try { await run(); console.log("✗ ERROR: aceptó un turno fijo", label); process.exit(1) }
  catch { console.log("✓ rechazó un turno fijo", label) }
}
// 0007: el intervalo de los horarios sólo admite 30, 45 o 60.
const step=(m)=>db.query(`update shop_settings set slot_step_min = $1`,[m]);
await step(45);
console.log("✓ intervalo de 45 minutos aceptado");
for (const m of [10, 90]) {
  try { await step(m); console.log("✗ ERROR: aceptó un intervalo de", m); process.exit(1) }
  catch { console.log("✓ rechazó un intervalo de", m, "minutos") }
}
// 0008: un vale lleva barbero; una categoría inventada no entra.
await db.query(`insert into expenses (category, description, amount, method, staff_id) values ('vale','Vale',5000,'efectivo',$1)`, [staff]);
console.log("✓ aceptó un vale con barbero");
try { await db.query(`insert into expenses (category, description, amount, method) values ('regalo','x',1000,'efectivo')`); console.log("✗ ERROR: aceptó una categoría inventada"); process.exit(1) }
catch { console.log("✓ rechazó una categoría de gasto inventada") }

// 0009: ids opacos iguales en cuentas distintas nunca comparten conversación ni dedupe.
const [{ id: inboxA }] = (await db.query(
  `insert into conversations (zernio_id, zernio_account_id, channel, participant_name)
   values ('collision-conversation','account-a','whatsapp','Cliente A') returning id`
)).rows
const [{ id: inboxB }] = (await db.query(
  `insert into conversations (zernio_id, zernio_account_id, channel, participant_name)
   values ('collision-conversation','account-b','instagram','Cliente B') returning id`
)).rows
if (inboxA === inboxB) { console.log("✗ ERROR: unió conversaciones de cuentas distintas"); process.exit(1) }
await db.query(`insert into messages (conversation_id, zernio_id, author, body) values ($1,'collision-message','cliente','mensaje A')`, [inboxA])
await db.query(`insert into messages (conversation_id, zernio_id, author, body) values ($1,'collision-message','cliente','mensaje B')`, [inboxB])
try {
  await db.query(`insert into messages (conversation_id, zernio_id, author, body) values ($1,'collision-message','cliente','duplicado A')`, [inboxA])
  console.log("✗ ERROR: aceptó dos veces un mensaje del mismo chat"); process.exit(1)
} catch { console.log("✓ aisló ids repetidos entre cuentas y deduplicó dentro del mismo chat") }

// 0011: el horario del local arranca como siempre y acepta abrir a las 9 o las 24 horas.
const [hours] = (await db.query(`select open_days, open_time, close_time from shop_settings where id = 1`)).rows
if (hours.open_time !== "11:00" || hours.close_time !== "20:00") { console.log("✗ ERROR: el horario no arrancó en 11 a 20"); process.exit(1) }
await db.query(`update shop_settings set open_days = '{0,1,2,3,4,5,6}', open_time = '00:00', close_time = '24:00' where id = 1`)
await db.query(`update shop_settings set open_days = '{2,3,4,5,6}', open_time = '09:00', close_time = '20:00' where id = 1`)
console.log("✓ aceptó abrir a las 9 y las 24 horas")
try { await db.query(`update shop_settings set open_time = '21:00', close_time = '09:00' where id = 1`); console.log("✗ ERROR: aceptó cerrar antes de abrir"); process.exit(1) }
catch { console.log("✓ rechazó cerrar antes de abrir") }
try { await db.query(`update shop_settings set open_days = '{}' where id = 1`); console.log("✗ ERROR: aceptó un local sin días"); process.exit(1) }
catch { console.log("✓ rechazó un local sin días") }
// 0012: fechas especiales, una lista JSON que arranca vacía.
const [sp] = (await db.query(`select special_days from shop_settings where id = 1`)).rows
if (!Array.isArray(sp.special_days) || sp.special_days.length) { console.log("✗ ERROR: special_days no arrancó vacía"); process.exit(1) }
await db.query(`update shop_settings set special_days = $1::jsonb where id = 1`, [JSON.stringify([{ day: "2026-12-21", open: true, fullDeposit: false }, { day: "2026-12-23", open: true, fullDeposit: true }])])
console.log("✓ guardó fechas especiales")
try { await db.query(`update shop_settings set special_days = '{}'::jsonb where id = 1`); console.log("✗ ERROR: aceptó un objeto en vez de una lista"); process.exit(1) }
catch { console.log("✓ rechazó special_days que no es lista") }
await db.close()
