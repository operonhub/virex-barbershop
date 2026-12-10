"use client"

import { setShopHours, setSpecialDays, type ShopHours, type SpecialDay } from "@/lib/domain/hours"

/**
 * Pasa el horario del local y las fechas especiales (de la base) al navegador ANTES de pintar lo que
 * hay adentro: la agenda, los selectores de hora y la reserva web lo leen con `shopHours()` e
 * `isOpen()`. En el servidor ya lo cargó `db()`.
 */
export function ShopHoursSync({ hours, special, children }: { hours: ShopHours; special: SpecialDay[]; children: React.ReactNode }) {
  setShopHours(hours)
  setSpecialDays(special)
  return children
}
