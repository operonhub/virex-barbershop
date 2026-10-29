import { describe, expect, it } from "vitest"
import { isMediaPlaceholder, mediaLabel } from "./media"

describe("mensajes sin texto", () => {
  it("le pone una etiqueta según el tipo", () => {
    expect(mediaLabel([{ type: "image", url: "x" }])).toBe("📷 Foto")
    expect(mediaLabel([{ type: "audio" }])).toBe("🎤 Audio")
    expect(mediaLabel([{ type: "image" }, { type: "image" }])).toBe("📷 Foto")
    expect(mediaLabel([{ type: "image" }, { type: "audio" }])).toBe("📷 Foto · 🎤 Audio")
    expect(mediaLabel([{ type: "template" }])).toBe("(mensaje sin texto)")
  })

  it("sin adjuntos no hay nada que guardar", () => {
    expect(mediaLabel([])).toBeNull()
    expect(mediaLabel(null)).toBeNull()
  })

  it("reconoce las etiquetas y no confunde un texto real", () => {
    expect(isMediaPlaceholder("📷 Foto")).toBe(true)
    expect(isMediaPlaceholder("📷 Foto · 🎤 Audio")).toBe(true)
    expect(isMediaPlaceholder("Te mando una foto del corte")).toBe(false)
  })
})
