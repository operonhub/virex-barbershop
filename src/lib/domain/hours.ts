import { BRAND } from "@/config/brand"
import { hmToMinutes } from "@/lib/time"

/**
 * Horario del local: qué días abre y de qué hora a qué hora. Lo edita el equipo en Ajustes → Local
 * (cualquier día, de 00:00 a 24:00) y lo usan todos: los horarios de cada barbero, la agenda, el
 * agente y la reserva web. `BRAND.openingHours` es sólo el valor por defecto.
 *
 * Vive en un valor del módulo porque lo leen funciones puras y componentes del navegador: en el
 * servidor lo carga `db()` en cada lectura, y en el navegador `ShopHoursSync` (layout del panel y
 * página de reserva) antes de pintar nada.
 */
export interface ShopHours {
  /** 0 = domingo … 6 = sábado. */
  days: number[]
  /** "HH:MM" */
  open: string
  /** "HH:MM"; "24:00" = hasta la medianoche. */
  close: string
}

export const DEFAULT_SHOP_HOURS: ShopHours = {
  days: [...BRAND.openingHours.days],
  open: BRAND.openingHours.open,
  close: BRAND.openingHours.close,
}

let current: ShopHours = DEFAULT_SHOP_HOURS

export function shopHours(): ShopHours {
  return current
}

export function setShopHours(hours: ShopHours | null | undefined) {
  if (hours && checkShopHours(hours).ok) current = hours
}

const HHMM = /^\d{2}:\d{2}$/

export type ShopHoursCheck = { ok: true; hours: ShopHours } | { ok: false; error: string }

/** Días válidos, sin repetir, y que cierre después de abrir (de 00:00 a 24:00, de 5 en 5). */
export function checkShopHours(input: ShopHours): ShopHoursCheck {
  const days = [...new Set(input?.days ?? [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort()
  if (!days.length) return { ok: false, error: "Elegí al menos un día." }
  if (!HHMM.test(input.open) || !HHMM.test(input.close)) return { ok: false, error: "Revisá las horas." }
  const a = hmToMinutes(input.open)
  const b = hmToMinutes(input.close)
  if (a < 0 || b > 24 * 60 || a % 5 || b % 5)
    return {
      ok: false,
      error: "Las horas van de 00:00 a 24:00, de 5 en 5 minutos.",
    }
  if (b <= a)
    return {
      ok: false,
      error: "El cierre tiene que ser después de la apertura.",
    }
  return { ok: true, hours: { days, open: input.open, close: input.close } }
}

const NAMES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"]

/** "martes a sábado, de 09:00 a 20:00" o "lunes, miércoles y viernes, de 09:00 a 20:00". */
export function describeShopHours(h: ShopHours = current): string {
  const order = [...h.days].sort((x, y) => ((x + 6) % 7) - ((y + 6) % 7))
  const idx = order.map((d) => (d + 6) % 7)
  const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1)
  const days =
    order.length === 7
      ? "todos los días"
      : consecutive && order.length >= 3
        ? `${NAMES[order[0]]} a ${NAMES[order.at(-1)!]}`
        : order.length === 1
          ? NAMES[order[0]]
          : `${order
              .slice(0, -1)
              .map((d) => NAMES[d])
              .join(", ")} y ${NAMES[order.at(-1)!]}`
  return `${days}, de ${h.open} a ${h.close}`
}

/**
 * Fechas especiales (Ajustes → Local): un día puntual que abre aunque ese día de la semana el local
 * cierre (el lunes antes de Navidad), uno que cierra aunque normalmente abre (el 25/12), y los días
 * de mucha demanda en que la seña es del 100%: el agente agenda y deriva a una persona para que le
 * pase los datos de la transferencia. Se guardan aparte del horario semanal y pisan a éste.
 */
export interface SpecialDay {
  /** "YYYY-MM-DD" */
  day: string
  /** `true` abre ese día (con el horario del local), `false` cierra. */
  open: boolean
  /** Seña del 100% del servicio, por transferencia, para los turnos de ese día. */
  fullDeposit: boolean
}

let special: SpecialDay[] = []

export function specialDays(): SpecialDay[] {
  return special
}

export function setSpecialDays(list: SpecialDay[] | null | undefined) {
  const checked = checkSpecialDays(list ?? [])
  if (checked.ok) special = checked.days
}

export function specialDayOf(day: string): SpecialDay | undefined {
  return special.find((s) => s.day === day)
}

/** ¿Los turnos de ese día se pagan con seña del 100%? */
export function fullDepositOn(day: string): boolean {
  const s = specialDayOf(day)
  return !!s && s.open && s.fullDeposit
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export type SpecialDaysCheck = { ok: true; days: SpecialDay[] } | { ok: false; error: string }

/** Fechas válidas y sin repetir. Un día cerrado no puede pedir seña. Ordenadas por fecha. */
export function checkSpecialDays(input: SpecialDay[]): SpecialDaysCheck {
  if (!Array.isArray(input)) return { ok: false, error: "Revisá las fechas." }
  if (input.length > 120) return { ok: false, error: "Son demasiadas fechas: borrá las que ya pasaron." }
  const seen = new Set<string>()
  const days: SpecialDay[] = []
  for (const s of input) {
    if (!s || typeof s.day !== "string" || !DAY.test(s.day) || Number.isNaN(new Date(`${s.day}T12:00:00Z`).getTime()))
      return { ok: false, error: "Revisá las fechas." }
    if (seen.has(s.day)) return { ok: false, error: `La fecha ${s.day.split("-").reverse().join("/")} está repetida.` }
    seen.add(s.day)
    const open = s.open !== false
    days.push({ day: s.day, open, fullDeposit: open && s.fullDeposit === true })
  }
  return { ok: true, days: days.sort((a, b) => a.day.localeCompare(b.day)) }
}
