import { dayKey, monthKey } from "@/lib/time"
import type {
  Appointment,
  AppointmentSource,
  Expense,
  ExpenseCategory,
  Payment,
  PaymentMethod,
  Service,
  Staff,
} from "./types"

/**
 * Números del negocio. Funciones puras sobre listas: la misma cuenta sirve
 * para la caja del día, el cierre y el resumen del mes, y se prueba sin base.
 */

export interface MoneySummary {
  /** Todo lo que entró (servicios + productos + propinas). */
  gross: number
  services: number
  products: number
  tips: number
  discounts: number
  count: number
  /** Ticket promedio de servicios (sin propina ni productos). */
  avgTicket: number
  byMethod: Record<PaymentMethod, number>
}

export function summarizePayments(payments: Payment[]): MoneySummary {
  const byMethod: Record<PaymentMethod, number> = {
    efectivo: 0,
    transferencia: 0,
    mercadopago: 0,
    debito: 0,
    credito: 0,
  }
  let services = 0
  let products = 0
  let tips = 0
  let discounts = 0
  let serviceCount = 0

  for (const p of payments) {
    byMethod[p.method] += p.amount
    tips += p.tip
    discounts += p.discount
    if (p.kind === "producto") products += p.amount - p.tip
    else if (p.kind === "sena") {
      // Plata real que entró (cuenta en la caja del día), pero no es un
      // corte terminado: no suma al ticket promedio.
      services += p.amount - p.tip
    } else {
      services += p.amount - p.tip
      // Una fila del historial importado ya trae la cantidad de cortes del día.
      serviceCount += p.units ?? 1
    }
  }

  const gross = services + products + tips
  return {
    gross,
    services,
    products,
    tips,
    discounts,
    count: payments.length,
    avgTicket: serviceCount ? Math.round(services / serviceCount) : 0,
    byMethod,
  }
}

export function paymentsOnDay(payments: Payment[], day: string) {
  return payments.filter((p) => dayKey(p.paidAt) === day)
}

export function paymentsInMonth(payments: Payment[], month: string) {
  return payments.filter((p) => monthKey(dayKey(p.paidAt)) === month)
}

export function expensesInMonth(expenses: Expense[], month: string) {
  return expenses.filter((e) => monthKey(dayKey(e.paidAt)) === month)
}

export function expensesByCategory(expenses: Expense[]): Record<ExpenseCategory, number> {
  const out: Record<ExpenseCategory, number> = {
    alquiler: 0,
    servicios: 0,
    insumos: 0,
    sueldos: 0,
    marketing: 0,
    otros: 0,
    vale: 0,
  }
  for (const e of expenses) out[e.category] += e.amount
  return out
}

export interface StaffLine {
  staff: Staff
  services: number
  revenue: number
  tips: number
  /** Lo que le corresponde al barbero: comisión sobre servicios + sus propinas. */
  payout: number
}

/**
 * Liquidación por barbero. Las propinas van completas al barbero (práctica
 * habitual en AR; se confirma con Virex). La comisión se calcula sobre lo
 * efectivamente cobrado, o sea DESPUÉS del descuento de fidelidad: el premio
 * lo financia la casa y el barbero por igual.
 *
 * Cuando el turno lleva seña, esa plata la cuenta el barbero también: la
 * comisión sale de sumar la seña (kind "sena") más el resto cobrado en el
 * local (kind "servicio"), aunque hayan entrado en días distintos.
 */
export function staffBreakdown(payments: Payment[], staff: Staff[]): StaffLine[] {
  return staff.map((member) => {
    const mine = payments.filter((p) => p.staffId === member.id && (p.kind === "servicio" || p.kind === "sena"))
    const completed = mine.filter((p) => p.kind === "servicio")
    const revenue = mine.reduce((s, p) => s + p.amount - p.tip, 0)
    const tips = mine.reduce((s, p) => s + p.tip, 0)
    return {
      staff: member,
      services: completed.reduce((n, p) => n + (p.units ?? 1), 0),
      revenue,
      tips,
      payout: Math.round((revenue * member.commissionPct) / 100) + tips,
    }
  })
}

export function serviceBreakdown(payments: Payment[], services: Service[]) {
  return services
    .map((service) => {
      // La seña es un adelanto del mismo corte, no un corte aparte: contarla
      // duplicaría la venta cuando llega el cobro final.
      // Tampoco cuentan los sellos cargados de las tarjetas de cartón: son cobros de $0 que sólo existen para la fidelidad.
      const mine = payments.filter((p) => p.serviceId === service.id && p.kind !== "sena" && !p.imported)
      return {
        service,
        count: mine.length,
        revenue: mine.reduce((s, p) => s + p.amount - p.tip, 0),
      }
    })
    .filter((row) => row.count > 0)
    .sort((a, b) => b.revenue - a.revenue)
}

/**
 * De dónde vino la plata: cuánto facturaron los turnos que tomó el agente
 * vs. los del panel, la web o los que entraron caminando. Es el número que
 * justifica el agente frente al dueño.
 */
export function sourceBreakdown(payments: Payment[], appointments: Appointment[]) {
  const byId = new Map(appointments.map((a) => [a.id, a]))
  const out: Record<AppointmentSource, { count: number; revenue: number }> = {
    agente: { count: 0, revenue: 0 },
    panel: { count: 0, revenue: 0 },
    web: { count: 0, revenue: 0 },
    walk_in: { count: 0, revenue: 0 },
  }
  for (const p of payments) {
    if (p.kind === "sena") continue // adelanto del mismo turno: no es un corte aparte.
    const appt = p.appointmentId ? byId.get(p.appointmentId) : undefined
    if (!appt) continue
    out[appt.source].count++
    out[appt.source].revenue += p.amount - p.tip
  }
  return out
}

export function noShowRate(appointments: Appointment[]): number {
  const closed = appointments.filter((a) =>
    ["completado", "no_show"].includes(a.status)
  )
  if (!closed.length) return 0
  return Math.round((closed.filter((a) => a.status === "no_show").length / closed.length) * 100)
}

/** Serie diaria de ingresos para los gráficos del mes. */
export function dailySeries(payments: Payment[], days: string[]) {
  const totals = new Map<string, number>()
  for (const p of payments) {
    const d = dayKey(p.paidAt)
    totals.set(d, (totals.get(d) ?? 0) + p.amount)
  }
  return days.map((day) => ({ day, total: totals.get(day) ?? 0 }))
}

/* ── Lo que le queda a la casa ── */

export interface HouseResult {
  /** Comisiones y propinas de los empleados (lo devengado, haya o no cobrado). */
  payroll: number
  /** Gastos del local, con los vales y pagos a dueños adentro. Sin lo que se le dio a un empleado. */
  operatingExpenses: number
  /** Cuánto de `operatingExpenses` son vales y pagos a dueños. */
  ownerAdvances: number
  /** Ingresos − sueldos devengados − gastos del local: lo que le queda a la casa. */
  result: number
}

/**
 * Lo que le queda a la casa en un período. La MISMA cuenta para la semana y el mes: recibe los
 * cobros y gastos ya filtrados.
 *
 * Es gasto del local todo lo que sale, incluidos los vales de los dueños (decisión del cliente,
 * 22/12). La única excepción es el vale o el pago a un empleado con comisión: es plata a cuenta de
 * esa comisión, que ya se resta entera en `payroll`; sumarlo también acá lo contaría dos veces.
 *
 * El historial del Excel no lleva comisión calculada: lo que se le pagó a cada uno ya está
 * importado como gasto ("sueldos", sin nombre).
 */
export function houseResult(payments: Payment[], expenses: Expense[], staff: Staff[]): HouseResult {
  const employees = staff.filter((s) => s.commissionPct > 0)
  const employeeIds = new Set(employees.map((s) => s.id))
  const ownerIds = new Set(staff.filter((s) => s.commissionPct === 0).map((s) => s.id))
  const sum = (list: Expense[]) => list.reduce((s, e) => s + e.amount, 0)

  const payroll = staffBreakdown(payments.filter((p) => !p.imported), employees).reduce((s, l) => s + l.payout, 0)
  const operatingExpenses = sum(expenses.filter((e) => !(e.staffId && employeeIds.has(e.staffId))))
  return {
    payroll,
    operatingExpenses,
    ownerAdvances: sum(expenses.filter((e) => e.staffId && ownerIds.has(e.staffId))),
    result: summarizePayments(payments).gross - payroll - operatingExpenses,
  }
}

/* ── Cierre de la semana ── */

export interface WeekStaffLine {
  staff: Staff
  /** Cortes (unidades) cobrados en la semana. */
  services: number
  /** Lo facturado por sus servicios, sin propinas. */
  revenue: number
  tips: number
  /** Comisión sobre lo facturado (0 en un dueño: lo que factura es de la casa). */
  commission: number
  /** Vales o adelantos que ya se llevó. */
  advances: number
  /** Pagos de sueldo ya hechos en la semana. */
  paid: number
  /** Lo que falta pagarle: comisión + propinas − vales − pagos. Negativo = se adelantó de más. */
  balance: number
}

export interface WeekClosing extends HouseResult {
  days: { day: string; income: number; expenses: number }[]
  income: number
  /** Servicios + productos (sin propinas). */
  sales: number
  tips: number
  /** Bebidas, productos y lo demás que no es un corte. */
  products: number
  staffLines: WeekStaffLine[]
}

/**
 * Cierre de una semana: lo que hay que pagarle a cada uno y lo que le queda
 * a la casa. Mismo criterio que la hoja del Excel (cortes, comisión, vales,
 * "semanal neto"), pero calculado con los cobros del panel.
 *
 * Los dueños (comisión 0) no cobran comisión: lo que facturan es de la casa.
 * Sus vales cuentan como gasto del local (ver `houseResult`).
 */
export function weekClosing(payments: Payment[], expenses: Expense[], staff: Staff[], days: string[]): WeekClosing {
  const inWeek = payments.filter((p) => days.includes(dayKey(p.paidAt)))
  const expWeek = expenses.filter((e) => days.includes(dayKey(e.paidAt)))
  const money = summarizePayments(inWeek)
  const lines = staffBreakdown(inWeek, staff)

  const staffLines: WeekStaffLine[] = lines.map((l) => {
    const mine = expWeek.filter((e) => e.staffId === l.staff.id)
    const advances = mine.filter((e) => e.category === "vale").reduce((s, e) => s + e.amount, 0)
    const paid = mine.filter((e) => e.category === "sueldos").reduce((s, e) => s + e.amount, 0)
    const commission = Math.round((l.revenue * l.staff.commissionPct) / 100)
    const owner = l.staff.commissionPct === 0
    return {
      staff: l.staff,
      services: l.services,
      revenue: l.revenue,
      tips: l.tips,
      commission,
      advances,
      paid,
      // Un dueño no tiene saldo: se lleva lo que sobra de la casa.
      balance: owner ? 0 : commission + l.tips - advances - paid,
    }
  })

  return {
    days: days.map((day) => ({
      day,
      income: inWeek.filter((p) => dayKey(p.paidAt) === day).reduce((s, p) => s + p.amount, 0),
      expenses: expWeek.filter((e) => dayKey(e.paidAt) === day).reduce((s, e) => s + e.amount, 0),
    })),
    income: money.gross,
    sales: money.services + money.products,
    tips: money.tips,
    products: money.products,
    staffLines,
    ...houseResult(inWeek, expWeek, staff),
  }
}
