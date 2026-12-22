import "server-only"
import { estimateCostUsd, readAgentConfig, readFallbacks } from "./config"
import { providerFor } from "./providers"
import type { AgentEffort, ToolResult, TurnInput, Usage } from "./providers/types"
import { executeTool, toolDefinitions, type ToolContext } from "./tools"
import { traceTool } from "./trace"
import type { AgentActionKind, AgentSettings, Service, Staff } from "@/lib/domain/types"

/**
 * El loop del agente: modelo + herramientas propias.
 *
 * No sabe qué proveedor hay abajo (Gemini o Claude, según `AGENT_PROVIDER`):
 * pide pasos a una sesión neutral (`providers/types.ts`), ejecuta las
 * herramientas y devuelve la respuesta. Loop manual porque cada paso se
 * limita y registra: máximo de vueltas, permisos por herramienta, y la acción
 * que ejecutó queda en la bandeja.
 */

export type { TurnInput } from "./providers/types"

export interface AgentRunResult {
  ok: true
  reply: string
  /** `detail`: con qué datos se llamó y qué devolvió (`trace.ts`), para entender una respuesta rara. */
  actions: { tool: string; action?: AgentActionKind; isError?: boolean; detail?: string }[]
  clientId: string | null
  usage: Usage
  provider: string
  model: string
  /** Estimación para comparar modelos; null si el modelo no está en la tabla de precios. */
  costUsd: number | null
}

export type AgentRunFailure = { ok: false; reason: string }

export async function runAgent(args: {
  settings: AgentSettings
  services: Service[]
  staff: Staff[]
  history: TurnInput[]
  contextNote: string
  systemPrompt: string
  toolContext: ToolContext
}): Promise<AgentRunResult | AgentRunFailure> {
  const config = readAgentConfig()
  if (!config.configured) return { ok: false, reason: config.reason }

  // El webhook tiene 60 s para todo: no se prueba un respaldo si ya se gastó más de la mitad.
  const startedAt = Date.now()
  const candidates = [{ provider: config.provider, model: config.model }, ...readFallbacks(config)]
  let firstFailure = ""

  for (const [n, candidate] of candidates.entries()) {
    if (n > 0 && Date.now() - startedAt > 30_000) break
    const effort = candidate.provider === config.provider ? config.effort : null
    const outcome = await runWith(candidate, effort, config.maxIterations, args)
    if (outcome.ok) return outcome
    if (!firstFailure) firstFailure = outcome.reason
    // Sólo se cambia de modelo si falló por servicio y todavía no se ejecutó ninguna herramienta
    // (repetir una reserva ya hecha sería peor que derivar a una persona).
    // Si ya falló el principal, el motivo que se muestra es el suyo: el error de un respaldo es ruido.
    if (!outcome.retryable) return { ok: false, reason: firstFailure || outcome.reason }
    console.warn(`[agente] ${candidate.model} falló (${outcome.reason}); se prueba el respaldo.`)
  }
  return { ok: false, reason: firstFailure }
}

async function runWith(
  candidate: { provider: "gemini" | "anthropic"; model: string },
  effort: AgentEffort | null,
  maxIterations: number,
  args: Parameters<typeof runAgent>[0]
): Promise<AgentRunResult | { ok: false; reason: string; retryable: boolean }> {
  const session = providerFor(candidate.provider).start({
    model: candidate.model,
    effort,
    system: args.systemPrompt,
    contextNote: args.contextNote,
    history: args.history,
    tools: toolDefinitions(args.services, args.staff),
  })

  const actions: AgentRunResult["actions"] = []
  const names = {
    services: Object.fromEntries(args.services.map((s) => [s.id, s.name])),
    staff: Object.fromEntries(args.staff.map((s) => [s.id, s.name])),
  }
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  let clientId = args.toolContext.clientId
  let results: ToolResult[] | undefined

  for (let i = 0; i < maxIterations; i++) {
    const step = await session.next(results)
    usage.input += step.usage.input
    usage.output += step.usage.output
    usage.cacheRead += step.usage.cacheRead
    usage.cacheWrite += step.usage.cacheWrite

    if (step.kind === "stop") return { ok: false, reason: step.reason, retryable: !!step.transient && actions.length === 0 }
    if (step.kind === "reply") {
      return {
        ok: true,
        reply: step.text,
        actions,
        clientId,
        usage,
        provider: candidate.provider,
        model: step.model,
        costUsd: estimateCostUsd(candidate.model, usage),
      }
    }

    results = []
    for (const call of step.calls) {
      const outcome = await executeTool(call.name, call.input, { ...args.toolContext, clientId, history: args.history, previousTools: actions.map((a) => a.tool) })
      if (outcome.clientId) clientId = outcome.clientId
      actions.push({ tool: call.name, action: outcome.action, isError: outcome.isError, detail: traceTool(call.name, call.input, outcome.result, names) })
      results.push({ callId: call.id, name: call.name, content: outcome.result, isError: outcome.isError })
    }
  }

  return { ok: false, reason: "El agente dio demasiadas vueltas sin responder. Queda para una persona.", retryable: false }
}
