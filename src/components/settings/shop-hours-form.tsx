"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { TimeSelect } from "@/components/forms/time-select"
import { saveShopHours } from "@/lib/data/settings-actions"
import type { ShopHours } from "@/lib/domain/hours"
import { Choice } from "./services-editor"

/** Lunes primero, como se piensa la semana en el local. */
const WEEK = [
  { wd: 1, label: "Lun" },
  { wd: 2, label: "Mar" },
  { wd: 3, label: "Mié" },
  { wd: 4, label: "Jue" },
  { wd: 5, label: "Vie" },
  { wd: 6, label: "Sáb" },
  { wd: 0, label: "Dom" },
]

/**
 * Días y horario del local. Es el marco de todo: dentro de él se cargan los horarios de cada barbero
 * (Equipo), y de ahí salen la agenda, lo que ofrece el agente y la reserva web.
 */
export function ShopHoursForm({ value }: { value: ShopHours }) {
  const [days, setDays] = useState(value.days)
  const [open, setOpen] = useState(value.open)
  const [close, setClose] = useState(value.close)
  const [pending, startTransition] = useTransition()
  const changed = open !== value.open || close !== value.close || [...days].sort().join() !== [...value.days].sort().join()

  const toggle = (wd: number) => setDays((d) => (d.includes(wd) ? d.filter((x) => x !== wd) : [...d, wd]))

  function save() {
    startTransition(async () => {
      const res = await saveShopHours({ days, open, close })
      if (!res.ok) return void toast.error(res.error)
      const outside = res.data?.outside ?? 0
      toast.success("Horario del local guardado")
      if (outside) toast.warning(`${outside} turno${outside === 1 ? " queda" : "s quedan"} fuera del horario nuevo: revisalos en la Agenda.`)
    })
  }

  return (
    <div className="space-y-4">
      <fieldset disabled={pending}>
        <legend className="mb-1.5 text-[12.5px] text-ivory-2">Días que abre</legend>
        <div className="grid max-w-[460px] grid-cols-7 gap-1.5">
          {WEEK.map(({ wd, label }) => (
            <Choice key={wd} active={days.includes(wd)} onClick={() => toggle(wd)}>
              {label}
            </Choice>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-ivory-2">
        <span>Abre</span>
        <TimeSelect value={open} onChange={setOpen} label="Abre" from="00:00" to="23:55" className="h-10" />
        <span>y cierra</span>
        <TimeSelect value={close} onChange={setClose} label="Cierra" from="00:05" to="24:00" className="h-10" />
      </div>
      <p className="text-[12.5px] text-ivory-3">
        Si abren más temprano, ajustá también el horario de cada barbero en la pestaña Equipo: el agente sólo ofrece horarios en los que el barbero atiende.
      </p>
      <Button className="h-10 font-semibold" variant="outline" disabled={!changed || pending || !days.length} onClick={save}>
        {pending ? "Guardando…" : "Guardar horario"}
      </Button>
    </div>
  )
}
