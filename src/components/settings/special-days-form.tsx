"use client"

import { useState, useTransition } from "react"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { saveSpecialDays } from "@/lib/data/settings-actions"
import type { SpecialDay } from "@/lib/domain/hours"
import { dayKey, formatDayLong } from "@/lib/time"
import { Choice, Toggle } from "./services-editor"

const dateClass =
  "num h-10 rounded-lg border border-line-strong bg-surface-2 px-3 text-[14px] text-ivory [color-scheme:dark] focus:border-gold/50 focus:outline-none"

/**
 * Fechas puntuales que pisan al horario semanal: abrir el lunes antes de Navidad, cerrar el 25/12,
 * o pedir seña del 100% en los días de mucha demanda (el agente agenda y le pasa la charla a una
 * persona para la transferencia). Las que ya pasaron no se muestran ni se guardan.
 */
export function SpecialDaysForm({ value }: { value: SpecialDay[] }) {
  const today = dayKey()
  const initial = value.filter((d) => d.day >= today)
  const [list, setList] = useState(initial)
  const [newDay, setNewDay] = useState("")
  const [pending, startTransition] = useTransition()
  const changed = JSON.stringify(list) !== JSON.stringify(initial)

  const update = (day: string, patch: Partial<SpecialDay>) =>
    setList((l) => l.map((d) => (d.day === day ? { ...d, ...patch, fullDeposit: (patch.open ?? d.open) ? (patch.fullDeposit ?? d.fullDeposit) : false } : d)))

  function add() {
    if (!newDay || newDay < today) return void toast.error("Elegí una fecha que no haya pasado.")
    if (list.some((d) => d.day === newDay)) return void toast.error("Esa fecha ya está en la lista.")
    setList((l) => [...l, { day: newDay, open: true, fullDeposit: false }].sort((a, b) => a.day.localeCompare(b.day)))
    setNewDay("")
  }

  function save() {
    startTransition(async () => {
      const res = await saveSpecialDays(list)
      if (!res.ok) return void toast.error(res.error)
      toast.success("Fechas especiales guardadas")
      const outside = res.data?.outside ?? 0
      if (outside) toast.warning(`${outside} turno${outside === 1 ? " cae" : "s caen"} en un día cerrado: revisalos en la Agenda.`)
    })
  }

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-ivory-3">
        Para un día puntual: abrir aunque ese día de la semana cierren, cerrar un feriado, o pedir <span className="text-ivory-2">seña del 100%</span>. Con seña del 100%, el agente
        agenda el turno y les pasa la charla a ustedes para que le manden los datos de la transferencia; la reserva web no ofrece ese día.
      </p>

      {list.length > 0 && (
        <ul className="space-y-2">
          {list.map((d) => (
            <li key={d.day} className="space-y-2 rounded-lg border border-line bg-surface-2/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-medium text-ivory first-letter:uppercase">{formatDayLong(d.day)}</span>
                <button
                  type="button"
                  onClick={() => setList((l) => l.filter((x) => x.day !== d.day))}
                  className="grid size-8 place-items-center rounded-md text-ivory-3 hover:bg-surface-2 hover:text-ivory"
                  aria-label={`Quitar ${formatDayLong(d.day)}`}
                  disabled={pending}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              <div className="grid max-w-[300px] grid-cols-2 gap-1.5">
                <Choice active={d.open} onClick={() => update(d.day, { open: true })}>
                  Abre
                </Choice>
                <Choice active={!d.open} onClick={() => update(d.day, { open: false })}>
                  Cerrado
                </Choice>
              </div>
              {d.open && <Toggle label="Seña del 100% (por transferencia)" checked={d.fullDeposit} onChange={(v) => update(d.day, { fullDeposit: v })} />}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input type="date" value={newDay} min={today} onChange={(e) => setNewDay(e.target.value)} className={dateClass} aria-label="Fecha especial" />
        <Button type="button" variant="outline" className="h-10" onClick={add} disabled={!newDay || pending}>
          <Plus className="size-4" /> Agregar fecha
        </Button>
      </div>

      <p className="text-[12.5px] text-ivory-3">
        Si abren un día que normalmente cierran (un lunes), cargale a cada barbero su horario de ese día en la pestaña Equipo: sólo vale en las fechas en que el local abre.
      </p>

      <Button className="h-10 font-semibold" variant="outline" disabled={!changed || pending} onClick={save}>
        {pending ? "Guardando…" : "Guardar fechas"}
      </Button>
    </div>
  )
}
