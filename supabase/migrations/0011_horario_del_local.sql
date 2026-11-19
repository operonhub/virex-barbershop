-- ─────────────────────────────────────────────────────────────────────────
-- Virex — 0011: horario del local editable
--
-- Hasta ahora estaba fijo en el código (martes a sábado de 11 a 20) y no se
-- podía abrir antes ni cerrar después. Ahora lo edita el equipo en
-- Ajustes → Local: cualquier día y cualquier hora de 00:00 a 24:00. Arranca
-- con el horario de siempre, así que aplicarla no cambia nada hasta editarlo.
-- ─────────────────────────────────────────────────────────────────────────
alter table shop_settings
  add column open_days  smallint[] not null default '{2,3,4,5,6}'
    check (cardinality(open_days) between 1 and 7 and open_days <@ '{0,1,2,3,4,5,6}'),
  add column open_time  text not null default '11:00' check (open_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column close_time text not null default '20:00' check (close_time ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'),
  add constraint shop_settings_hours_order check (open_time < close_time);
