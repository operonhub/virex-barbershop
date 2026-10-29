/**
 * Mensajes sin texto (foto, audio, sticker, archivo).
 *
 * Antes se descartaban al entrar: el cliente los veía mandados en WhatsApp, pero en el panel no
 * aparecía nada y el agente no se enteraba (pasó el 28/10: siete fotos seguidas de un cliente). Ahora
 * se guardan con una etiqueta y el agente le pide que lo escriba. Módulo puro, con tests.
 */
const LABELS: Record<string, string> = {
  image: "📷 Foto",
  audio: "🎤 Audio",
  voice: "🎤 Audio",
  video: "🎥 Video",
  sticker: "Sticker",
  file: "📎 Archivo",
  document: "📎 Archivo",
}
const FALLBACK = "(mensaje sin texto)"

/** La etiqueta para guardar un mensaje sin texto, o `null` si no trae adjuntos (no hay nada que mostrar). */
export function mediaLabel(attachments: unknown[] | null | undefined): string | null {
  if (!attachments?.length) return null
  const types = attachments.map((a) => String((a as { type?: unknown })?.type ?? "").toLowerCase())
  const labels = [...new Set(types.map((t) => LABELS[t] ?? FALLBACK))]
  return labels.join(" · ")
}

/** ¿Es un mensaje que guardamos con etiqueta porque no traía texto? */
export function isMediaPlaceholder(body: string): boolean {
  const parts = body.split(" · ")
  const known = new Set([...Object.values(LABELS), FALLBACK])
  return parts.length > 0 && parts.every((p) => known.has(p.trim()))
}
