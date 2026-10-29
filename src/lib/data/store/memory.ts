import "server-only"
import { buildDemo, demoClock, SEED_VERSION, type DemoState } from "../seed"
import { dayKey } from "@/lib/time"
import { summarizeAction } from "@/lib/domain/agent-events"
import { AlreadyChargedError, SlotTakenError, type Store } from "./types"

/**
 * La demo en memoria: los datos los genera `seed.ts` y viven en `globalThis`
 * (sobreviven al hot-reload de `next dev`). Se regeneran solos cuando cambia
 * el día del reloj de la demo o `SEED_VERSION`.
 *
 * Imita las reglas de la base para que la demo se comporte igual que
 * producción: el choque de horarios y el doble cobro fallan con los mismos
 * errores que lanza Postgres.
 */

type Holder = { key: string; state: DemoState }
const g = globalThis as unknown as { __virexDemo?: Holder }

function state(): DemoState {
  const key = `${SEED_VERSION}:${dayKey(demoClock().now)}`
  if (!g.__virexDemo || g.__virexDemo.key !== key) g.__virexDemo = { key, state: buildDemo() }
  sweepExpiredHolds(g.__virexDemo.state)
  return g.__virexDemo.state
}

/** Reservas con seña que vencieron sin pagar: se cancelan solas (igual que en Postgres). */
function sweepExpiredHolds(s: DemoState) {
  const now = (s.simulated ? new Date(s.now) : new Date()).getTime()
  for (const a of s.appointments) {
    if (a.status === "pendiente" && a.holdExpiresAt && new Date(a.holdExpiresAt).getTime() < now) {
      a.status = "cancelado"
      a.notes = `${a.notes ? a.notes + " · " : ""}Vencida sin seña`
    }
  }
}

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const BLOCKING = new Set(["pendiente", "confirmado", "en_curso", "completado"])

/** Lo mismo que la restricción EXCLUDE de la base: mismo barbero, rangos [inicio, fin) que se pisan. */
function overlaps(s: DemoState, staffId: string, startsAt: string, endsAt: string, ignoreId?: string) {
  const a0 = new Date(startsAt).getTime()
  const a1 = new Date(endsAt).getTime()
  return s.appointments.some(
    (x) =>
      x.id !== ignoreId &&
      x.staffId === staffId &&
      BLOCKING.has(x.status) &&
      a0 < new Date(x.endsAt).getTime() &&
      a1 > new Date(x.startsAt).getTime()
  )
}

export const memoryStore: Store = {
  kind: "memory",

  async snapshot() {
    return state()
  },

  async now() {
    const s = state()
    return s.simulated ? new Date(s.now) : new Date()
  },

  async createAppointment({ appointment, newClient, linkConversationId }) {
    const s = state()
    if (overlaps(s, appointment.staffId, appointment.startsAt, appointment.endsAt)) throw new SlotTakenError()
    let clientId = appointment.clientId
    if (!clientId) {
      if (!newClient) throw new Error("Falta el cliente del turno.")
      clientId = newId("cl")
      s.clients.push({ id: clientId, instagram: null, cutNotes: null, createdAt: new Date().toISOString(), ...newClient })
      const conv = linkConversationId ? s.conversations.find((c) => c.id === linkConversationId) : undefined
      if (conv) conv.clientId = clientId
    }
    const id = newId("tu")
    s.appointments.push({ ...appointment, id, clientId, createdAt: appointment.createdAt ?? new Date().toISOString() })
    return { appointmentId: id, clientId }
  },

  async updateAppointment(id, patch) {
    const s = state()
    const appt = s.appointments.find((a) => a.id === id)
    if (!appt) return
    const next = { ...appt, ...patch }
    if ((patch.startsAt || patch.endsAt || patch.status) && BLOCKING.has(next.status) && overlaps(s, next.staffId, next.startsAt, next.endsAt, id)) {
      throw new SlotTakenError()
    }
    Object.assign(appt, patch)
  },

  async reassignAppointment(id, staffId) {
    const s = state()
    const appt = s.appointments.find((a) => a.id === id)
    const n = s.simulated ? new Date(s.now) : new Date()
    if (!appt || !["pendiente", "confirmado"].includes(appt.status) || new Date(appt.startsAt) <= n ||
      s.payments.some((p) => p.appointmentId === id && p.kind === "servicio")) return false
    if (overlaps(s, staffId, appt.startsAt, appt.endsAt, id)) throw new SlotTakenError()
    appt.staffId = staffId
    for (const payment of s.payments) {
      if (payment.appointmentId === id && payment.kind === "sena") payment.staffId = staffId
    }
    return true
  },

  async chargeAppointment(appointmentId, payment) {
    const s = state()
    if (s.payments.some((p) => p.appointmentId === appointmentId && p.kind === "servicio")) throw new AlreadyChargedError()
    const appt = s.appointments.find((a) => a.id === appointmentId)
    s.payments.push({ ...payment, staffId: appt?.staffId ?? payment.staffId, id: newId("co") })
    if (appt) appt.status = "completado"
  },

  async confirmDeposit(appointmentId, payment) {
    const s = state()
    const dup = s.payments.some(
      (p) => (p.appointmentId === appointmentId && p.kind === "sena") || (payment.externalRef && p.externalRef === payment.externalRef)
    )
    if (dup) return { inserted: false }
    const appt = s.appointments.find((a) => a.id === appointmentId)
    s.payments.push({ ...payment, staffId: appt?.staffId ?? payment.staffId, id: newId("co"), kind: "sena" })
    if (appt?.status === "pendiente") appt.status = "confirmado"
    return { inserted: true }
  },

  async addExpense(expense) {
    state().expenses.push({ ...expense, id: newId("ga") })
  },

  async addPayment(payment) {
    state().payments.push({ ...payment, id: newId("co") })
  },

  async addLoyaltyStamp({ clientId, serviceId, concept, paidAt }) {
    state().payments.push({
      id: newId("co"), appointmentId: null, clientId, staffId: null, serviceId, concept, kind: "servicio",
      listPrice: 0, discount: 0, discountReason: null, tip: 0, amount: 0, method: "efectivo", paidAt, imported: true, units: 0,
    })
  },

  async removeLoyaltyStamp(paymentId) {
    const s = state()
    const i = s.payments.findIndex((p) => p.id === paymentId && p.imported && p.amount === 0 && p.kind === "servicio")
    if (i === -1) return false
    s.payments.splice(i, 1)
    return true
  },

  async updateAgentSettings(patch) {
    const s = state()
    s.agentSettings = { ...s.agentSettings, ...patch }
  },

  async upsertConversation(incoming) {
    const s = state()
    const found = s.conversations.find((c) => c.externalId === incoming.externalId && c.accountExternalId === incoming.accountExternalId)
    if (found) return found
    const digits = incoming.participantHandle?.replace(/\D/g, "") ?? ""
    const byPhone = digits ? s.clients.find((cl) => cl.phone?.replace(/\D/g, "").endsWith(digits.slice(-10))) : undefined
    const conv = {
      id: newId("cv"),
      externalId: incoming.externalId,
      accountExternalId: incoming.accountExternalId,
      channel: incoming.channel,
      clientId: byPhone?.id ?? null,
      participantName: incoming.participantName,
      participantHandle: incoming.participantHandle,
      mode: "ia" as const,
      unread: 0,
      lastMessageAt: new Date().toISOString(),
      lastInboundAt: null,
      needsHuman: false,
      handoffReason: null,
    }
    s.conversations.unshift(conv)
    return conv
  },

  async updateConversation(id, patch) {
    const conv = state().conversations.find((c) => c.id === id)
    if (conv) Object.assign(conv, patch)
  },

  async addMessage({ externalId, ...message }) {
    const s = state()
    const id = externalId ? `${encodeURIComponent(message.conversationId)}:${encodeURIComponent(externalId)}` : newId("ms")
    if (externalId && s.messages.some((m) => m.id === id || (m.id === externalId && m.conversationId === message.conversationId))) return null
    s.messages.push({ ...message, id })
    // En Postgres el feed del agente se deriva de los mensajes; acá se guarda aparte.
    if (message.author === "ia" && message.action) {
      const conv = s.conversations.find((c) => c.id === message.conversationId)
      if (conv) {
        s.agentEvents.unshift({
          id: newId("ev"),
          at: message.sentAt,
          kind: message.action,
          channel: conv.channel,
          conversationId: conv.id,
          summary: summarizeAction(message.action, conv.participantName),
        })
      }
    }
    return { id }
  },

  async markMessageFailed(externalIds) {
    // La demo no guarda el estado de entrega: sólo dice de qué conversación era.
    return state().messages.find((m) => externalIds.includes(m.id))?.conversationId ?? null
  },

  async setMessageExternalId() {
    // La demo no manda por Zernio: no hay ecos que reconocer.
  },

  async recordAgentRun() {
    // La demo no audita corridas: el costo se ve en el playground de /agente.
  },

  async saveService({ id, ...data }) {
    const s = state()
    const found = id ? s.services.find((x) => x.id === id) : undefined
    if (found) {
      Object.assign(found, data)
      return found.id
    }
    const newIdValue = newId("sv")
    s.services.push({ id: newIdValue, ...data })
    return newIdValue
  },

  async saveStaff({ id, ...data }) {
    const s = state()
    const found = id ? s.staff.find((x) => x.id === id) : undefined
    if (found) {
      Object.assign(found, data)
      return found.id
    }
    const newIdValue = newId("st")
    s.staff.push({ id: newIdValue, skipsServiceIds: [], ...data })
    return newIdValue
  },

  async setStaffSchedule(staffId, shifts) {
    const m = state().staff.find((x) => x.id === staffId)
    if (m) m.schedule = shifts
  },

  async addTimeOff(entry) {
    const s = state()
    s.timeOff.push({ id: newId("fr"), ...entry })
    const m = s.staff.find((x) => x.id === entry.staffId)
    if (m) m.timeOff = [...(m.timeOff ?? []), { startsAt: entry.startsAt, endsAt: entry.endsAt }]
  },

  async removeTimeOff(id) {
    const s = state()
    const entry = s.timeOff.find((t) => t.id === id)
    if (!entry) return
    s.timeOff = s.timeOff.filter((t) => t.id !== id)
    const m = s.staff.find((x) => x.id === entry.staffId)
    if (m) m.timeOff = (m.timeOff ?? []).filter((t) => !(t.startsAt === entry.startsAt && t.endsAt === entry.endsAt))
  },

  async saveFixedSlot(slot) {
    const s = state()
    const existing = slot.id ? s.fixedSlots.find((f) => f.id === slot.id) : undefined
    if (existing) {
      Object.assign(existing, slot)
      return existing.id
    }
    const id = newId("fj")
    s.fixedSlots.push({ ...slot, id })
    return id
  },

  async removeFixedSlot(id) {
    const s = state()
    s.fixedSlots = s.fixedSlots.filter((f) => f.id !== id)
  },

  async updateShopSettings(patch) {
    const s = state()
    s.shopSettings = { ...s.shopSettings, ...patch }
  },

  async closeCashDay(closure) {
    const s = state()
    s.cashClosures = [...s.cashClosures.filter((c) => c.day !== closure.day), closure]
  },
}
