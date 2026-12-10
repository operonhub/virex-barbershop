-- ─────────────────────────────────────────────────────────────────────────
-- Virex — 0012: fechas especiales
--
-- Días puntuales que pisan al horario semanal (Ajustes → Local → Fechas
-- especiales): abrir un lunes antes de las fiestas, cerrar un feriado, o
-- pedir seña del 100% en los días de mucha demanda. Lista JSON de
-- {day: "AAAA-MM-DD", open: bool, fullDeposit: bool}; la valida la app
-- (`checkSpecialDays` en domain/hours.ts). Arranca vacía: no cambia nada.
-- ─────────────────────────────────────────────────────────────────────────
alter table shop_settings
  add column special_days jsonb not null default '[]'::jsonb
    check (jsonb_typeof(special_days) = 'array');
