// El horario del local editable de punta a punta: horarios de barberos y turnos que se ofrecen.
import { afterEach, expect, it } from "vitest"
import { at } from "@/lib/time"
import { DEFAULT_SHOP_HOURS, setShopHours } from "./hours"
import { freeSlots, isOpen } from "./slots"
import { normalizeShifts } from "./schedule"
import type { Service, Staff } from "./types"

afterEach(() => setShopHours(DEFAULT_SHOP_HOURS))
const corte = { id: "c", name: "Corte", category: "corte", durationMin: 45, price: 1, countsForLoyalty: true, active: true } as Service
const nehe = (start: string, end: string) => ({ id: "n", name: "N", role: "barbero", commissionPct: 50, active: true, skipsServiceIds: [], schedule: [{ weekday: 2, start, end }], timeOff: [] }) as unknown as Staff

it("24:00 es medianoche", () => {
  expect(at("2026-11-24", "24:00").toISOString()).toBe(at("2026-11-25", "00:00").toISOString())
})
it("con el local de 9 a 20, un barbero de 9 a 20 ofrece desde las 9", () => {
  expect(normalizeShifts([{ weekday: 2, start: "09:00", end: "20:00" }]).ok).toBe(false)
  setShopHours({ days: [1, 2, 3, 4, 5, 6], open: "09:00", close: "20:00" })
  expect(normalizeShifts([{ weekday: 2, start: "09:00", end: "20:00" }]).ok).toBe(true)
  const slots = freeSlots({ day: "2026-11-24", service: corte, staff: nehe("09:00", "20:00"), appointments: [], now: new Date("2026-11-20T10:00:00-03:00"), stepMin: 60 })
  expect(slots[0]).toBe("09:00")
  expect(isOpen("2026-11-23")).toBe(true) // lunes
})
it("abierto las 24 horas", () => {
  setShopHours({ days: [0, 1, 2, 3, 4, 5, 6], open: "00:00", close: "24:00" })
  const slots = freeSlots({ day: "2026-11-24", service: corte, staff: nehe("00:00", "24:00"), appointments: [], now: new Date("2026-11-20T10:00:00-03:00"), stepMin: 60 })
  expect(slots[0]).toBe("00:00")
  expect(slots.at(-1)).toBe("23:00")
})
