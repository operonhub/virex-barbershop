// Un pedido de turno común no se deriva sin mirar la agenda; todo lo demás, sí.
import { describe, expect, it, vi } from "vitest"

vi.mock("next/server", () => ({ connection: async () => {} }))
import { db, store } from "@/lib/data/repo"
import { executeTool } from "./tools"
import { isPlainSlotRequest } from "./slot-request"
import type { TurnInput } from "./providers/types"

const user = (text: string): TurnInput => ({ role: "user", text })
const agent = (text: string): TurnInput => ({ role: "assistant", text })

/** La charla real del 22/12. */
const LISANDRO = [user("Buenas"), agent("[Respondió una persona del equipo] Hola buenas Lisandro? Decime."), user("Consulta"), user("Santiago tiene turno para mañana")]

describe("isPlainSlotRequest", () => {
  it.each(["Santiago tiene turno para mañana", "Hay lugar hoy?", "Que horarios tenes el sábado con Seba", "Tenés algo libre a la tarde?", "Hola, quería un turno"])("pedido de turno: %s", (text) => {
    expect(isPlainSlotRequest([user(text)])).toBe(true)
  })

  it.each([
    "Tenés turno para claritos mañana?",
    "Tenía turno para global el sábado",
    "Quiero hablar con alguien por un turno",
    "Me dejaron mal el corte, quiero otro turno",
    "Ya mandé el comprobante del turno",
    "Quiero cancelar el turno",
    "Hola buenas siguen dando cursos?",
    "Me olvidé la gorrita ahí",
  ])("no es un pedido de turno común: %s", (text) => {
    expect(isPlainSlotRequest([user(text)])).toBe(false)
  })

  it("junta los mensajes seguidos y no mira los de antes de la última respuesta", () => {
    expect(isPlainSlotRequest(LISANDRO)).toBe(true)
    expect(isPlainSlotRequest([user("tenés turno mañana?"), agent("¿Corte solo o con barba?"), user("me quedó desparejo el otro")])).toBe(false)
    expect(isPlainSlotRequest([user("tenés turno?"), user("quiero claritos")])).toBe(false)
  })

  it("un mensaje largo no cuenta, aunque nombre turnos", () => {
    expect(isPlainSlotRequest([user(`Hola, hago páginas web para sacar turnos online. ${"Les cuento la propuesta. ".repeat(10)}`)])).toBe(false)
  })
})

it("derivar_a_humano: frena el primer intento sin mirar la agenda y deja pasar el segundo", async () => {
  delete process.env.DATABASE_URL
  const conv = (await db()).conversations[0]
  await store().updateConversation(conv.id, { mode: "ia", needsHuman: false, handoffReason: null })
  const ctx = { conversationId: conv.id, clientId: null, participantName: "Prueba", channel: "whatsapp" as const, now: new Date("2026-12-22T14:56:00-03:00") }
  const mode = async () => (await db()).conversations.find((c) => c.id === conv.id)!.mode
  const handOff = (history: TurnInput[], previousTools: string[] = []) => executeTool("derivar_a_humano", { motivo: "prueba" }, { ...ctx, history, previousTools })

  const first = await handOff(LISANDRO)
  expect(first.isError).toBe(true)
  expect(first.action).toBeUndefined()
  expect(await mode()).toBe("ia")

  const second = await handOff(LISANDRO, ["derivar_a_humano"])
  expect(second.action).toBe("derivado_humano")
  expect(await mode()).toBe("humano")

  // Una queja pasa de una.
  await store().updateConversation(conv.id, { mode: "ia", needsHuman: false, handoffReason: null })
  expect((await handOff([user("me dejaron mal el corte")])).action).toBe("derivado_humano")
  expect(await mode()).toBe("humano")
})
