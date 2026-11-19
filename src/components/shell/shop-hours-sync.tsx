"use client"

import { setShopHours, type ShopHours } from "@/lib/domain/hours"

/**
 * Pasa el horario del local (de la base) al navegador ANTES de pintar lo que hay adentro: la agenda,
 * los selectores de hora y la reserva web lo leen con `shopHours()`. En el servidor ya lo cargó `db()`.
 */
export function ShopHoursSync({ hours, children }: { hours: ShopHours; children: React.ReactNode }) {
  setShopHours(hours)
  return children
}
