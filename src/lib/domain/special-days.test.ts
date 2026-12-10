// Fechas especiales: abrir un lunes puntual, cerrar un feriado y la seña del 100%.
import { afterEach, expect, it } from "vitest"
import { checkSpecialDays, DEFAULT_SHOP_HOURS, fullDepositOn, setShopHours, setSpecialDays } from "./hours"
import { freeSlots, isOpen } from "./slots"
import type { Service, Staff } from "./types"

afterEach(() => {
  setShopHours(DEFAULT_SHOP_HOURS)
  setSpecialDays([])
})
const corte = { id: "c", name: "Corte", category: "corte", durationMin: 60, price: 15000, countsForLoyalty: true, active: true } as Service
// Barbero con horario de lunes (1) y martes (2).
const barbero = { id: "s", name: "S", role: "barbero", commissionPct: 50, active: true, skipsServiceIds: [], schedule: [{ weekday: 1, start: "11:00", end: "20:00" }, { weekday: 2, start: "11:00", end: "20:00" }], timeOff: [] } as unknown as Staff
const now = new Date("2026-12-10T10:00:00-03:00")

it("un lunes especial abre sólo esa fecha; los demás lunes siguen cerrados", () => {
  setSpecialDays([{ day: "2026-12-21", open: true, fullDeposit: false }])
  expect(isOpen("2026-12-21")).toBe(true)
  expect(isOpen("2026-12-14")).toBe(false)
  expect(freeSlots({ day: "2026-12-21", service: corte, staff: barbero, appointments: [], now, stepMin: 60 })[0]).toBe("11:00")
  expect(freeSlots({ day: "2026-12-14", service: corte, staff: barbero, appointments: [], now, stepMin: 60 })).toEqual([])
})
it("un feriado cierra aunque ese día de la semana abra", () => {
  setSpecialDays([{ day: "2026-12-22", open: false, fullDeposit: true }])
  expect(isOpen("2026-12-22")).toBe(false)
  expect(fullDepositOn("2026-12-22")).toBe(false)
})
it("seña del 100% sólo en las fechas marcadas", () => {
  setSpecialDays([{ day: "2026-12-23", open: true, fullDeposit: true }])
  expect(fullDepositOn("2026-12-23")).toBe(true)
  expect(fullDepositOn("2026-12-22")).toBe(false)
  expect(isOpen("2026-12-23")).toBe(true)
})
it("rechaza fechas repetidas o inválidas", () => {
  expect(checkSpecialDays([{ day: "2026-12-23", open: true, fullDeposit: true }, { day: "2026-12-23", open: false, fullDeposit: false }]).ok).toBe(false)
  expect(checkSpecialDays([{ day: "23/12", open: true, fullDeposit: false }]).ok).toBe(false)
})
