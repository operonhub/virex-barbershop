// Seña del 100% en fechas especiales: el agente agenda, deja el turno pendiente y pasa la charla a una persona.
import { expect, it, vi } from "vitest"

// `db()` pide `connection()` de Next (fuera de un request tira error) y `refresh` usa revalidatePath.
vi.mock("next/server", () => ({ connection: async () => {} }))
import { db, store } from "@/lib/data/repo"
import { executeTool } from "./tools"

it("en un día con seña del 100% agenda pendiente y deriva; en uno común, no", async () => {
  delete process.env.DATABASE_URL
  const s = await db()
  const svc = s.services.find((x) => x.active)!
  const conv = s.conversations[0]
  // Un día lejano y vacío (miércoles), con el barbero del demo atendiendo.
  const day = "2027-01-13"
  const other = "2027-01-14"
  await store().updateShopSettings({ specialDays: [{ day, open: true, fullDeposit: true }] })
  const ctx = { conversationId: conv.id, clientId: null, participantName: "Prueba", participantHandle: "+5491100000000", channel: "whatsapp" as const, now: new Date("2027-01-10T10:00:00-03:00") }
  const free = await executeTool("consultar_disponibilidad", { servicio_id: svc.id, fecha: day, barbero_id: "cualquiera" }, ctx)
  const first = (free.result.horarios as { hora: string; barbero_id: string }[])[0]
  expect(first).toBeTruthy()

  const out = await executeTool("crear_turno", { servicio_id: svc.id, fecha: day, hora: first.hora, barbero_id: first.barbero_id }, { ...ctx, history: [{ role: "user", text: `dale a las ${first.hora}` }] })
  expect(out.result.ok).toBe(true)
  expect(out.result.sena_total).toBe(true)
  expect(out.result.monto_sena).toBe(svc.price)
  expect(out.result.link_de_pago).toBeUndefined()
  const after = await db()
  expect(after.appointments.find((a) => a.id === out.result.turno_id)?.status).toBe("pendiente")
  const c = after.conversations.find((x) => x.id === conv.id)!
  expect(c.mode).toBe("humano")
  expect(c.handoffReason).toMatch(/Seña 100%/)

  await store().updateConversation(conv.id, { mode: "ia", needsHuman: false, handoffReason: null })
  const free2 = await executeTool("consultar_disponibilidad", { servicio_id: svc.id, fecha: other, barbero_id: "cualquiera" }, ctx)
  const slot2 = (free2.result.horarios as { hora: string; barbero_id: string }[])[0]
  const normal = await executeTool("crear_turno", { servicio_id: svc.id, fecha: other, hora: slot2.hora, barbero_id: slot2.barbero_id }, { ...ctx, history: [{ role: "user", text: `dale a las ${slot2.hora}` }] })
  expect(normal.result.sena_total).toBeUndefined()
  expect((await db()).conversations.find((x) => x.id === conv.id)!.mode).toBe("ia")
})
