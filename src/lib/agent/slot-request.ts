import type { TurnInput } from "./providers/types"

/**
 * ¿Lo último que escribió el cliente es un pedido de turno común y corriente? Lo decide el código, no el modelo.
 *
 * Caso real que lo motivó (22/12): "Consulta" / "Santiago tiene turno para mañana" → el agente contestó "no
 * puedo revisar la agenda de Santiago" y derivó, sin haberla consultado. `derivar_a_humano` usa esto para
 * frenar UNA vez esa derivación; si el modelo insiste, pasa: ante la duda, siempre gana la persona.
 */
export function isPlainSlotRequest(history: TurnInput[]): boolean {
  // Todo lo que escribió el cliente desde la última respuesta: suele partir la consulta en varios mensajes.
  const lastReply = history.findLastIndex((m) => m.role === "assistant")
  const text = normalize(history.slice(lastReply + 1).map((m) => m.text).join(" "))
  // Un mensaje largo casi nunca es sólo un pedido de turno (propuestas comerciales, explicaciones).
  if (!text || text.length > MAX_LENGTH) return false
  return SLOT.test(text) && !NEEDS_PERSON.test(text)
}

const MAX_LENGTH = 200

/** Minúsculas y sin acentos, para que "mañana", "Mañana" y "manana" sean lo mismo. */
const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()

const SLOT = /\b(turnos?|turnito|lugar|huecos?|horarios?|disponib\w*|libres?)\b/

/** Temas que sí van a una persona, o que hablan de un turno que ya existe. */
const NEEDS_PERSON = new RegExp(
  [
    // servicios que no se agendan solos y otros temas
    "claritos?|color\\w*|global\\w*|mechas?|tint\\w*|decolor\\w*|disenos?|cursos?|trabajo|curriculum|cv",
    // plata
    "senas?|comprobante|transfer\\w*|pague|pago|cobra\\w*|devol\\w*",
    // quejas y pedidos de hablar con alguien
    "quej\\w*|reclam\\w*|desparej\\w*|mal|demora\\w*|encargad[oa]|duen[oa]|persona|alguien|humano|hablar|llam\\w*",
    // un turno que ya tiene o tenía
    "tenia|tengo|teniamos|mi turno|cancel\\w*|cambi\\w*|reprogram\\w*|pasar\\w*|olvid\\w*",
  ]
    .map((group) => `\\b(${group})\\b`)
    .join("|")
)
