import "server-only"
import { db, store } from "@/lib/data/repo"
import { SlotTakenError } from "@/lib/data/store/types"
import { startDepositCheckout } from "@/lib/mercadopago/deposit"
import { freeSlots, freeSlotsAnyStaff, isOpen, worksOn } from "@/lib/domain/slots"
import { loyaltyStatus } from "@/lib/domain/loyalty"
import { fullDepositOn } from "@/lib/domain/hours"
import { formatARS } from "@/lib/money"
import { addDays, at, dayKey, formatDayLong, formatDayShort, hm } from "@/lib/time"
import type { AgentActionKind, Channel, Service, Staff } from "@/lib/domain/types"
import type { ToolSpec, TurnInput } from "./providers/types"
import { clientAgreedTo } from "./consent"
import { isPlainSlotRequest } from "./slot-request"

/**
 * Herramientas del agente: lo ÚNICO con lo que la IA puede tocar datos.
 *
 * Tres reglas:
 *  1. Se definen UNA vez, en JSON Schema; cada proveedor las traduce (Claude
 *     con `strict: true`, Gemini con `parametersJsonSchema`). Igual se
 *     revalida todo acá: no todos los modelos garantizan el schema.
 *  2. Cada herramienta revalida lo importante (permisos, horario libre, que
 *     el turno sea de ESTE cliente). El modelo propone, el código decide.
 *  3. Los resultados son JSON chico y en castellano: el modelo los lee para
 *     redactar la respuesta, así que tienen que decir qué pasó, no un código.
 *
 * Leen con `db()` y escriben con `store()`: en producción es Supabase, y el
 * doble turno lo frena la restricción EXCLUDE aunque el chequeo de acá falle.
 */

export interface ToolContext {
  conversationId: string | null
  clientId: string | null
  participantName: string
  /** Por WhatsApp es el número del cliente: el agente no se lo tiene que pedir. */
  participantHandle?: string | null
  channel: Channel
  now: Date
  /** La conversación hasta el último mensaje del cliente: para saber qué pidió o aceptó. */
  history?: TurnInput[]
  /** Herramientas que ya se llamaron para responder este mismo mensaje. */
  previousTools?: string[]
  /**
   * Ensayo (el chat de prueba de /agente con la base real): todas las
   * validaciones corren igual, pero nada se escribe. Así probar al agente no
   * deja turnos falsos ocupando sillas de verdad.
   */
  dryRun?: boolean
}

export interface ToolOutcome {
  /** Lo que se le devuelve al modelo. */
  result: Record<string, unknown>
  isError?: boolean
  /** Acción visible en la bandeja y en el feed del agente. */
  action?: AgentActionKind
  /** Si la herramienta cambió el cliente de la conversación (se creó uno). */
  clientId?: string
}

const DATE = { type: "string", description: "Fecha en formato AAAA-MM-DD." } as const
const TIME = { type: "string", description: "Hora en formato HH:MM, 24 h." } as const

export function toolDefinitions(services: Service[], staff: Staff[]): ToolSpec[] {
  const serviceIds = services.filter((s) => s.active).map((s) => s.id)
  const staffIds = staff.filter((s) => s.active).map((s) => s.id)

  return [
    {
      name: "consultar_disponibilidad",
      description:
        "Devuelve los horarios libres para un servicio en una fecha, con un barbero puntual o con cualquiera. Usala SIEMPRE antes de ofrecer horarios, y de nuevo cada vez que el cliente pida otra franja: devuelve pocas opciones, así que no afirmes que no hay lugar a una hora sin haberla consultado con desde_hora.",
      parameters: {
        type: "object",
        properties: {
          fecha: DATE,
          servicio_id: { type: "string", enum: serviceIds },
          barbero_id: { type: "string", enum: [...staffIds, "cualquiera"] },
          desde_hora: {
            type: "string",
            description: 'Hora mínima HH:MM si el cliente pide una franja ("a la tarde" = 14:00, "después de las 6" = 18:00, "tipo 17" = 17:00). Cadena vacía si no importa.',
          },
        },
        required: ["fecha", "servicio_id", "barbero_id", "desde_hora"],
        additionalProperties: false,
      },
    },
    {
      name: "crear_turno",
      description:
        "Agenda un turno confirmado. Sólo cuando el cliente ya eligió servicio, fecha y hora. Usá barbero_id 'cualquiera' si no pidió uno por nombre: el sistema reparte entre los libres. Por WhatsApp el teléfono ya lo tiene el sistema: dejá telefono vacío y no se lo pidas.",
      parameters: {
        type: "object",
        properties: {
          fecha: DATE,
          hora: TIME,
          servicio_id: { type: "string", enum: serviceIds },
          barbero_id: { type: "string", enum: [...staffIds, "cualquiera"] },
          nombre_cliente: { type: "string", description: "Nombre y apellido si se conoce." },
          telefono: { type: "string", description: "Sólo si el cliente lo dio por Instagram. Por WhatsApp, cadena vacía." },
        },
        required: ["fecha", "hora", "servicio_id", "barbero_id", "nombre_cliente", "telefono"],
        additionalProperties: false,
      },
    },
    {
      name: "turnos_del_cliente",
      description: "Lista los próximos turnos del cliente de esta conversación, con su id.",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    },
    {
      name: "reprogramar_turno",
      description: "Mueve un turno del cliente a otra fecha y hora (mismo servicio y barbero).",
      parameters: {
        type: "object",
        properties: { turno_id: { type: "string" }, fecha: DATE, hora: TIME },
        required: ["turno_id", "fecha", "hora"],
        additionalProperties: false,
      },
    },
    {
      name: "cancelar_turno",
      description: "Cancela un turno del cliente.",
      parameters: {
        type: "object",
        properties: { turno_id: { type: "string" }, motivo: { type: "string" } },
        required: ["turno_id", "motivo"],
        additionalProperties: false,
      },
    },
    {
      name: "consultar_fidelidad",
      description: "Devuelve cuántos sellos tiene el cliente en la tarjeta de fidelidad y si le toca el descuento.",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    },
    {
      name: "derivar_a_humano",
      description:
        "Pasa la conversación a una persona del equipo. Usala ante quejas, pedidos de hablar con alguien, consultas fuera de lo que sabés o dudas. NO la uses para una consulta de turnos o de horarios de un barbero: eso se responde con consultar_disponibilidad, y si falta un dato se lo preguntás al cliente.",
      parameters: {
        type: "object",
        properties: { motivo: { type: "string", description: "Motivo breve, para el equipo." } },
        required: ["motivo"],
        additionalProperties: false,
      },
    },
  ]
}

/** El próximo día abierto (hasta 10 días) con lugar, con sus primeros horarios. `null` si no hay. */
function nextDayWithRoom<T>(from: string, slotsOn: (day: string) => T[]) {
  let day = from
  for (let i = 0; i < 10; i++) {
    day = addDays(day, 1)
    if (!isOpen(day)) continue
    const found = slotsOn(day)
    if (found.length) return { fecha: day, dia: formatDayLong(day), horarios: found.slice(0, 6) }
  }
  return null
}

/**
 * Días de mucha demanda (Ajustes → Fechas especiales): la seña es el 100% del servicio, por
 * transferencia. El agente agenda igual, pero la conversación pasa a una persona, que le pasa los
 * datos para transferir. Lo decide el código y no el modelo: no depende de que calcule bien la fecha.
 */
function fullDepositNote(price: number) {
  return {
    sena_total: true,
    monto_sena: price,
    instruccion: `Confirmale el turno en una oración y avisale que para esa fecha la seña es del 100% (${formatARS(price)}) y que en un ratito alguien del equipo le pasa los datos para transferir. No pases datos de pago vos ni digas que el turno está pago.`,
  }
}

async function handOffForFullDeposit(ctx: ToolContext, day: string, time: string, serviceName: string, price: number) {
  if (!ctx.conversationId || ctx.dryRun) return
  await store().updateConversation(ctx.conversationId, {
    mode: "humano",
    needsHuman: true,
    handoffReason: `Seña 100% (${formatARS(price)}): ${serviceName} ${formatDayShort(day)} ${time}. Pasale los datos para transferir.`.slice(0, 120),
  })
}

const fail = (message: string): ToolOutcome => ({ result: { ok: false, error: message }, isError: true })

const NOT_AGREED =
  "No agendado: el cliente no pidió ni aceptó ese horario. Ofrecéselo con los horarios libres reales y esperá que responda antes de agendar."

const LOOK_FIRST =
  "No derivado: el cliente está preguntando por un turno y la agenda de todos los barberos la podés ver vos. Si ya sabés servicio, barbero y día, usá consultar_disponibilidad; si falta alguno, preguntáselo en una sola pregunta corta. No le digas que no podés ver la agenda ni que lo derivaste. Sólo si de verdad hace falta una persona (queja, servicio que no se agenda), volvé a llamar a derivar_a_humano."

export async function executeTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const s = await db()
  const perms = s.agentSettings.permissions
  const today = dayKey(ctx.now)
  const service = (id: unknown) => s.services.find((x) => x.id === id)
  const member = (id: unknown) => s.staff.find((x) => x.id === id)
  const validDay = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)

  switch (name) {
    case "consultar_disponibilidad": {
      const svc = service(input.servicio_id)
      if (!svc || !validDay(input.fecha)) return fail("Servicio o fecha inválidos.")
      if (input.fecha < today) return fail("Esa fecha ya pasó.")
      if (input.fecha > addDays(today, 45)) return fail("Sólo se agenda con hasta 45 días de anticipación.")
      const slotsOn = (day: string) => {
        const base = { day, service: svc, appointments: s.appointments, now: ctx.now, stepMin: s.shopSettings.slotStepMin }
        if (input.barbero_id === "cualquiera") {
          return freeSlotsAnyStaff({ ...base, staff: s.staff.filter((x) => x.active) }).map((x) => ({
            hora: x.time,
            barbero: member(x.staffId)!.name,
            barbero_id: x.staffId,
          }))
        }
        const m = member(input.barbero_id)
        return m ? freeSlots({ ...base, staff: m }).map((t) => ({ hora: t, barbero: m.name, barbero_id: m.id })) : []
      }
      // Día cerrado o sin ese barbero: directamente el próximo día abierto con horarios reales, para
      // que el agente ofrezca "el martes a las 11:00" y no "el domingo… ojo que no abrimos".
      if (!isOpen(input.fecha)) {
        return {
          result: { ok: true, cerrado: true, dia: formatDayLong(input.fecha), horarios: [], proximo_dia_con_lugar: nextDayWithRoom(input.fecha, slotsOn) },
          action: "consulta_respondida",
        }
      }
      const asked = input.barbero_id === "cualquiera" ? undefined : member(input.barbero_id)
      if (asked && !worksOn(asked, input.fecha)) {
        return {
          result: {
            ok: true,
            dia: formatDayLong(input.fecha),
            barbero: asked.name,
            barbero_no_atiende_ese_dia: true,
            horarios: [],
            proximo_dia_con_lugar: nextDayWithRoom(input.fecha, slotsOn),
          },
          action: "consulta_respondida",
        }
      }
      const slots = slotsOn(input.fecha)
      // Primero la franja que pidió el cliente; después, pocas opciones y
      // espaciadas (un chat no es una grilla). Sin el filtro, las 8 primeras
      // son todas de la mañana y "a la tarde" nunca encuentra lugar.
      const from = typeof input.desde_hora === "string" && /^\d{2}:\d{2}$/.test(input.desde_hora) ? input.desde_hora : ""
      const inRange = from ? slots.filter((x) => x.hora >= from) : slots
      const spaced = (inRange.length > 8 ? inRange.filter((_, i) => i % 2 === 0) : inRange).slice(0, 8)
      return {
        result: {
          ok: true,
          dia: formatDayLong(input.fecha),
          servicio: svc.name,
          ...(from ? { desde: from } : {}),
          horarios: spaced,
          hay_mas: inRange.length > spaced.length,
          // Si la franja está llena, se le dan los horarios reales más cercanos
          // de antes: con la lista vacía, los modelos chicos inventan uno.
          ...(from && !inRange.length
            ? { sin_lugar_en_esa_franja: true, horarios_antes: slots.filter((x) => x.hora < from).slice(-3) }
            : {}),
          // Día sin ningún lugar: el próximo día ABIERTO con horarios reales. Sin esto, el modelo
          // ofrecía "mañana domingo" (cerrado) o se quedaba sin opciones.
          ...(!slots.length ? { proximo_dia_con_lugar: nextDayWithRoom(input.fecha, slotsOn) } : {}),
        },
        action: "consulta_respondida",
      }
    }

    case "crear_turno": {
      if (!perms.book) return fail("El dueño no habilitó que el agente agende. Derivá a una persona.")
      const svc = service(input.servicio_id)
      const anyStaff = input.barbero_id === "cualquiera"
      const chosen = anyStaff && svc && validDay(input.fecha) && typeof input.hora === "string"
        ? freeSlotsAnyStaff({ day: input.fecha, service: svc, staff: s.staff.filter((x) => x.active), appointments: s.appointments, now: ctx.now, stepMin: s.shopSettings.slotStepMin })
            .find((slot) => slot.time === input.hora)?.staffId
        : null
      const m = member(chosen ?? input.barbero_id)
      if (!svc || !m || !validDay(input.fecha) || typeof input.hora !== "string") return fail("Datos del turno inválidos.")
      if (!clientAgreedTo(input.hora, ctx.history ?? [])) return fail(NOT_AGREED)
      const free = freeSlots({ day: input.fecha, service: svc, staff: m, appointments: s.appointments, now: ctx.now, stepMin: s.shopSettings.slotStepMin })
      if (!free.includes(input.hora)) {
        return fail(`${m.name} ya no tiene libre ${input.hora} el ${formatDayLong(input.fecha)}. Volvé a consultar disponibilidad.`)
      }

      const start = at(input.fecha, input.hora)
      // Con seña del 100% no va el link de Mercado Pago: la transferencia la coordina una persona.
      const full = fullDepositOn(input.fecha)
      const deposit = !full && s.shopSettings.depositEnabled ? { amount: s.shopSettings.depositAmount, holdMin: s.shopSettings.depositHoldMin } : null
      if (ctx.dryRun) {
        return {
          result: {
            ok: true,
            ensayo: true,
            turno_id: "ensayo",
            dia: formatDayLong(input.fecha),
            hora: input.hora,
            barbero: m.name,
            servicio: svc.name,
            precio: svc.price,
            ...(deposit ? { sena_requerida: true, monto_sena: deposit.amount, link_de_pago: "https://ensayo.mercadopago.com/no-se-genera-en-el-ensayo" } : {}),
            ...(full ? fullDepositNote(svc.price) : {}),
          },
          action: "turno_creado",
        }
      }
      let created: { appointmentId: string; clientId: string }
      try {
        created = await store().createAppointment({
          appointment: {
            clientId: ctx.clientId ?? undefined,
            staffId: m.id,
            serviceId: svc.id,
            startsAt: start.toISOString(),
            endsAt: new Date(start.getTime() + svc.durationMin * 60_000).toISOString(),
            // Con seña, el turno queda "pendiente" hasta que Mercado Pago confirme el pago (webhook).
            // Seña del 100%: "pendiente" (sin vencimiento) hasta que el equipo confirme la transferencia.
            status: deposit || full ? "pendiente" : "confirmado",
            source: "agente",
            price: svc.price,
            notes: full ? `Seña 100% (${formatARS(svc.price)}) por transferencia: falta que pague.` : null,
            conversationId: ctx.conversationId,
            createdAt: ctx.now.toISOString(),
            holdExpiresAt: deposit ? new Date(ctx.now.getTime() + deposit.holdMin * 60_000).toISOString() : null,
          },
          newClient: ctx.clientId
            ? undefined
            : {
                name: String(input.nombre_cliente || ctx.participantName).trim().slice(0, 80),
                // Por WhatsApp el número ya lo tenemos: no depende de que el modelo lo pregunte.
                phone:
                  String(input.telefono || "").replace(/[^\d+]/g, "") ||
                  (ctx.channel === "whatsapp" ? ctx.participantHandle?.replace(/[^\d+]/g, "") || null : null),
                channel: ctx.channel,
                notes: "Creado por el agente IA.",
                preferredStaffId: anyStaff ? null : m.id,
              },
          linkConversationId: ctx.conversationId,
        })
      } catch (e) {
        if (e instanceof SlotTakenError) return fail(`Ese horario se acaba de ocupar. Volvé a consultar disponibilidad.`)
        throw e
      }
      const id = created.appointmentId
      const clientId = created.clientId

      if (full) await handOffForFullDeposit(ctx, input.fecha, input.hora, svc.name, svc.price)

      if (!deposit) {
        return {
          result: {
            ok: true,
            turno_id: id,
            dia: formatDayLong(input.fecha),
            hora: input.hora,
            barbero: m.name,
            servicio: svc.name,
            precio: svc.price,
            ...(full ? fullDepositNote(svc.price) : {}),
          },
          action: "turno_creado",
          clientId,
        }
      }

      const checkoutUrl = await startDepositCheckout({ appointmentId: id, serviceName: svc.name, amount: deposit.amount, holdMin: deposit.holdMin })
      if (!checkoutUrl) {
        await store().updateAppointment(id, { status: "cancelado", notes: "No se pudo generar el link de pago." })
        return fail("No se pudo generar el link de pago en este momento. Derivá a una persona para que lo agende a mano.")
      }
      return {
        result: {
          ok: true,
          turno_id: id,
          dia: formatDayLong(input.fecha),
          hora: input.hora,
          barbero: m.name,
          servicio: svc.name,
          precio: svc.price,
          sena_requerida: true,
          monto_sena: deposit.amount,
          minutos_para_pagar: deposit.holdMin,
          link_de_pago: checkoutUrl,
        },
        action: "turno_creado",
        clientId,
      }
    }

    case "turnos_del_cliente": {
      if (!ctx.clientId) return { result: { ok: true, turnos: [], nota: "No es cliente registrado." } }
      const mine = s.appointments
        .filter((a) => a.clientId === ctx.clientId && new Date(a.startsAt) > ctx.now && ["pendiente", "confirmado"].includes(a.status))
        .map((a) => ({
          turno_id: a.id,
          dia: formatDayLong(dayKey(a.startsAt)),
          hora: hm(a.startsAt),
          servicio: service(a.serviceId)?.name,
          barbero: member(a.staffId)?.name,
        }))
      return { result: { ok: true, turnos: mine } }
    }

    case "reprogramar_turno": {
      if (!perms.reschedule) return fail("El dueño no habilitó reprogramar. Derivá a una persona.")
      const appt = s.appointments.find((a) => a.id === input.turno_id)
      // Un turno ajeno se trata igual que uno inexistente: no se filtra que existe.
      if (!appt || appt.clientId !== ctx.clientId) return fail("No encontré ese turno entre los del cliente.")
      if (!validDay(input.fecha) || typeof input.hora !== "string") return fail("Fecha u hora inválidas.")
      if (!clientAgreedTo(input.hora, ctx.history ?? [])) return fail(NOT_AGREED)
      const svc = service(appt.serviceId)!
      const m = member(appt.staffId)!
      const others = s.appointments.filter((a) => a.id !== appt.id)
      if (!freeSlots({ day: input.fecha, service: svc, staff: m, appointments: others, now: ctx.now, stepMin: s.shopSettings.slotStepMin }).includes(input.hora)) {
        return fail(`${m.name} no tiene libre ese horario. Consultá disponibilidad.`)
      }
      const start = at(input.fecha, input.hora)
      // Pasarlo a un día con seña del 100% (desde otro que no la tenía) también pasa por una persona.
      const full = fullDepositOn(input.fecha) && !fullDepositOn(dayKey(appt.startsAt))
      if (ctx.dryRun) {
        return {
          result: { ok: true, ensayo: true, dia: formatDayLong(input.fecha), hora: input.hora, barbero: m.name, servicio: svc.name, ...(full ? fullDepositNote(appt.price) : {}) },
          action: "turno_reprogramado",
        }
      }
      try {
        await store().updateAppointment(appt.id, {
          startsAt: start.toISOString(),
          endsAt: new Date(start.getTime() + svc.durationMin * 60_000).toISOString(),
          notes: full ? `Reprogramado por el agente IA. Seña 100% (${formatARS(appt.price)}) por transferencia: falta que pague.` : "Reprogramado por el agente IA.",
          ...(full ? { status: "pendiente" as const } : {}),
        })
      } catch (e) {
        if (e instanceof SlotTakenError) return fail(`${m.name} ya no tiene libre ese horario. Consultá disponibilidad.`)
        throw e
      }
      if (full) await handOffForFullDeposit(ctx, input.fecha, input.hora, svc.name, appt.price)
      return {
        result: { ok: true, dia: formatDayLong(input.fecha), hora: input.hora, barbero: m.name, servicio: svc.name, ...(full ? fullDepositNote(appt.price) : {}) },
        action: "turno_reprogramado",
      }
    }

    case "cancelar_turno": {
      if (!perms.cancel) return fail("El dueño no habilitó cancelar. Derivá a una persona.")
      const appt = s.appointments.find((a) => a.id === input.turno_id)
      if (!appt || appt.clientId !== ctx.clientId) return fail("No encontré ese turno entre los del cliente.")
      if (!ctx.dryRun) {
        await store().updateAppointment(appt.id, { status: "cancelado", notes: `Cancelado por el agente: ${String(input.motivo).slice(0, 200)}` })
      }
      return { result: { ok: true, cancelado: true }, action: "turno_cancelado" }
    }

    case "consultar_fidelidad": {
      if (!perms.shareLoyalty) return fail("El dueño no habilitó informar la tarjeta.")
      if (!ctx.clientId) return { result: { ok: true, sellos: 0, nota: "Todavía no es cliente: arranca con su primer corte." } }
      const st = loyaltyStatus(ctx.clientId, s.payments, s.services)
      return {
        result: { ok: true, sellos: st.stamps, necesarios: st.required, le_toca_descuento: st.rewardReady },
        action: "sello_consultado",
      }
    }

    case "derivar_a_humano": {
      // Una sola vez y sólo si no miró nada antes: si insiste, pasa. Nunca un cliente atrapado con el bot.
      if (!ctx.previousTools?.length && isPlainSlotRequest(ctx.history ?? [])) return fail(LOOK_FIRST)
      if (ctx.conversationId && !ctx.dryRun) {
        await store().updateConversation(ctx.conversationId, { mode: "humano", needsHuman: true, handoffReason: String(input.motivo).slice(0, 120) })
      }
      return { result: { ok: true, derivado: true }, action: "derivado_humano" }
    }

    default:
      return fail(`Herramienta desconocida: ${name}`)
  }
}
