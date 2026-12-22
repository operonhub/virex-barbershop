// El único horario que puede ver el agente es el de Ajustes → Local.
import { describe, expect, it } from "vitest"
import { buildDemo } from "@/lib/data/seed"
import type { ShopHours } from "@/lib/domain/hours"
import { buildSystemPrompt } from "./prompt"

const demo = buildDemo()
const promptWith = (hours: ShopHours) =>
  buildSystemPrompt(demo.agentSettings, demo.services, demo.staff, { ...demo.shopSettings, hours })

describe("horario en el prompt del agente", () => {
  it("usa el de Ajustes, también en la aclaración de fuera de hora", () => {
    const prompt = promptWith({ days: [1, 2, 3, 4, 5, 6], open: "09:00", close: "20:00" })
    expect(prompt).toContain("- Horario: lunes a sábado, de 09:00 a 20:00.")
    expect(prompt).toContain("el horario del local es lunes a sábado, de 09:00 a 20:00.")
  })

  it("no nombra ningún otro horario", () => {
    const prompt = promptWith({ days: [1, 2, 3, 4, 5, 6], open: "09:00", close: "20:00" })
    expect(prompt).not.toMatch(/martes a sábado/i)
    expect(prompt).not.toMatch(/de 11(:00)? a 20/i)
  })

  it("si cambia Ajustes, cambia el prompt", () => {
    const prompt = promptWith({ days: [3, 4, 5], open: "10:00", close: "18:00" })
    expect(prompt.match(/miércoles a viernes, de 10:00 a 18:00/g)).toHaveLength(2)
    expect(prompt).not.toContain("lunes a sábado")
  })
})
