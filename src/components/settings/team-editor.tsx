"use client"

import { shopHours, specialDays } from "@/lib/domain/hours"
import { useState, useTransition } from "react"
import { CalendarOff, Pencil, Plus, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { addTimeOff, removeTimeOff, saveSchedule, saveStaff } from "@/lib/data/settings-actions"
import { dayKey, formatDayShort, hm, hmToMinutes, minutesToHm, weekday, WEEKDAY_SHORT } from "@/lib/time"
import { breakBetween, normalizeShifts, withAnotherRange } from "@/lib/domain/schedule"
import { TimeSelect } from "@/components/forms/time-select"
import { cn } from "@/lib/utils"
import type { Staff, TimeOffEntry, WorkShift } from "@/lib/domain/types"
import { Choice, Toggle } from "./services-editor"

/**
 * Días que abre el local, empezando por el lunes (no por el domingo). Suma el día de la semana de cada
 * fecha especial que abre y todavía no pasó: para abrir el lunes 21/12, cada barbero necesita su
 * horario de los lunes (que sólo vale los lunes en que el local abre).
 */
const OPEN_DAYS = () => {
  const today = dayKey()
  const extra = specialDays().filter((s) => s.open && s.day >= today).map((s) => weekday(s.day))
  return [...new Set([...shopHours().days, ...extra])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
}
const DEFAULT_SHIFT = () => ({ start: shopHours().open, end: shopHours().close })

/**
 * El equipo: datos, horario semanal y francos de cada uno. Todo lo que se
 * guarda acá lo respeta el cálculo de horarios libres (`freeSlots`), así que
 * el agente, la reserva web y el panel dejan de ofrecer a quien no está.
 */
export function TeamEditor({ staff, timeOff, today }: { staff: Staff[]; timeOff: TimeOffEntry[]; today: string }) {
  const [editing, setEditing] = useState<Partial<Staff> | null>(null)
  const [offFor, setOffFor] = useState<string | null>(null)

  return (
    <div className="space-y-5">
      {staff.map((m) => (
        <section key={m.id} className={cn("panel", !m.active && "opacity-60")}>
          <header className="flex items-center gap-3 px-5 pt-4 pb-3">
            <span className="grid size-9 place-items-center rounded-full bg-surface-3 text-[13px] font-semibold text-ivory">{m.name[0]}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-medium text-ivory">
                {m.name}
                {!m.active && <span className="ml-2 text-[11.5px] font-normal text-ivory-3">(dado de baja)</span>}
              </span>
              <span className="block text-[12px] text-ivory-3">
                {m.role === "dueno" ? "Dueño" : `Barbero · ${m.commissionPct}% de comisión + propinas`}
              </span>
            </span>
            <Button variant="ghost" size="icon" aria-label={`Editar ${m.name}`} onClick={() => setEditing(m)}>
              <Pencil />
            </Button>
          </header>
          <div className="space-y-4 px-5 pb-5">
            {/* La key resetea el borrador cuando llega el horario guardado desde el servidor. */}
            <ScheduleEditor key={JSON.stringify(m.schedule ?? null)} member={m} />
            <TimeOffList entries={timeOff.filter((t) => t.staffId === m.id)} onAdd={() => setOffFor(m.id)} />
          </div>
        </section>
      ))}
      <Button variant="outline" className="h-10 w-full" onClick={() => setEditing({ name: "", commissionPct: 50, active: true })}>
        <Plus /> Sumar a alguien al equipo
      </Button>
      {editing && <StaffDialog member={editing} onClose={() => setEditing(null)} />}
      {offFor && <TimeOffDialog member={staff.find((m) => m.id === offFor)!} today={today} onClose={() => setOffFor(null)} />}
    </div>
  )
}

/* ── Horario semanal ── */

type Range = { start: string; end: string }
type Row = { works: boolean; ranges: Range[] }

const SHOP_CLOSE = () => hmToMinutes(shopHours().close)

function toRows(member: Staff): Record<number, Row> {
  return Object.fromEntries(
    OPEN_DAYS().map((wd) => {
      // Sin horario propio (demo): trabaja todo el horario del local.
      if (!member.schedule) return [wd, { works: true, ranges: [{ ...DEFAULT_SHIFT() }] }]
      const ranges = member.schedule
        .filter((s) => s.weekday === wd)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((s) => ({ start: s.start, end: s.end }))
      return [wd, ranges.length ? { works: true, ranges } : { works: false, ranges: [{ ...DEFAULT_SHIFT() }] }]
    })
  )
}

/**
 * Horario de la semana. Cada día puede tener varias franjas (un corte al
 * mediodía: 11 a 14 y 15 a 20) y las horas van de 5 en 5 minutos. El agente, la
 * reserva web y "Nuevo turno" no ofrecen nada en el corte.
 */
function ScheduleEditor({ member }: { member: Staff }) {
  const initial = JSON.stringify(toRows(member))
  const [rows, setRows] = useState(() => toRows(member))
  const [pending, startTransition] = useTransition()
  const dirty = JSON.stringify(rows) !== initial
  const setRow = (wd: number, patch: Partial<Row>) => setRows((cur) => ({ ...cur, [wd]: { ...cur[wd], ...patch } }))
  const setRange = (wd: number, i: number, patch: Partial<Range>) =>
    setRows((cur) => ({ ...cur, [wd]: { ...cur[wd], ranges: cur[wd].ranges.map((r, k) => (k === i ? { ...r, ...patch } : r)) } }))

  function save() {
    const shifts: WorkShift[] = OPEN_DAYS().filter((wd) => rows[wd].works).flatMap((wd) => rows[wd].ranges.map((r) => ({ weekday: wd, start: r.start, end: r.end })))
    const checked = normalizeShifts(shifts)
    if (!checked.ok) return void toast.error(checked.error)
    startTransition(async () => {
      const res = await saveSchedule(member.id, shifts)
      if (!res.ok) return void toast.error(res.error)
      toast.success(`Horario de ${member.name} guardado`)
    })
  }

  return (
    <div>
      <p className="eyebrow mb-2 text-[10px]">Horario de la semana</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {OPEN_DAYS().map((wd) => {
          const r = rows[wd]
          const more = withAnotherRange(r.ranges)
          return (
            <li key={wd} className="flex min-h-11 items-start gap-3 px-3 py-2">
              <span className="w-9 pt-1.5 text-[13px] font-medium text-ivory">{WEEKDAY_SHORT[wd]}</span>
              <span className="pt-1">
                <Switch className="data-checked:bg-ivory-2" checked={r.works} onCheckedChange={(v) => setRow(wd, { works: v })} aria-label={`${member.name} trabaja el ${WEEKDAY_SHORT[wd]}`} />
              </span>
              {r.works ? (
                <div className="min-w-0 flex-1 space-y-1.5">
                  {r.ranges.map((range, i) => {
                    const prev = r.ranges[i - 1]
                    const gap = prev ? breakBetween(prev, range) : null
                    const bad = hmToMinutes(range.end) <= hmToMinutes(range.start)
                    return (
                      <div key={i}>
                        {gap && <p className="mb-1 text-[11.5px] text-ivory-3">Corte de {gap.from} a {gap.to}: no atiende</p>}
                        <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-ivory-3">
                          <TimeSelect value={range.start} onChange={(v) => setRange(wd, i, { start: v })} label="Entra" to={minutesToHm(SHOP_CLOSE() - 5)} />
                          a
                          <TimeSelect value={range.end} onChange={(v) => setRange(wd, i, { end: v })} label="Sale" from={minutesToHm(hmToMinutes(shopHours().open) + 5)} />
                          {r.ranges.length > 1 && (
                            <Button variant="ghost" size="icon" aria-label="Quitar esta franja" onClick={() => setRow(wd, { ranges: r.ranges.filter((_, k) => k !== i) })}>
                              <X />
                            </Button>
                          )}
                          {bad && <span className="text-[11.5px] text-danger">La salida tiene que ser después de la entrada</span>}
                        </div>
                      </div>
                    )
                  })}
                  {more && (
                    <Button variant="ghost" size="sm" className="-ml-2 h-8" onClick={() => setRow(wd, { ranges: more })}>
                      <Plus /> Agregar franja (corte al mediodía)
                    </Button>
                  )}
                </div>
              ) : (
                <span className="pt-1.5 text-[13px] text-ivory-3">No trabaja</span>
              )}
            </li>
          )
        })}
      </ul>
      {dirty && (
        <div className="mt-2 flex justify-end">
          <Button size="sm" disabled={pending} onClick={save}>
            {pending ? "Guardando…" : "Guardar horario"}
          </Button>
        </div>
      )}
    </div>
  )
}

/* ── Francos ── */

function describeOff(t: TimeOffEntry) {
  const from = new Date(t.startsAt)
  const to = new Date(t.endsAt)
  const fullDays = hm(from) === "00:00" && hm(to) === "00:00"
  if (fullDays) {
    const last = dayKey(new Date(to.getTime() - 60_000))
    const first = dayKey(from)
    return first === last ? formatDayShort(first) : `${formatDayShort(first)} al ${formatDayShort(last)}`
  }
  return `${formatDayShort(dayKey(from))}, ${hm(from)} a ${hm(to)}`
}

function TimeOffList({ entries, onAdd }: { entries: TimeOffEntry[]; onAdd: () => void }) {
  const [pending, startTransition] = useTransition()
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="eyebrow text-[10px]">Francos y vacaciones</p>
        <Button variant="ghost" size="sm" onClick={onAdd}>
          <CalendarOff /> Agregar
        </Button>
      </div>
      {entries.length === 0 ? (
        <p className="text-[12.5px] text-ivory-3">Ninguno cargado.</p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((t) => (
            <li key={t.id} className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2">
              <span className="min-w-0 flex-1 text-[13px] text-ivory">
                {describeOff(t)}
                {t.reason && <span className="text-ivory-3"> · {t.reason}</span>}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Quitar franco"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const res = await removeTimeOff(t.id)
                    if (res.ok) toast.success("Franco quitado")
                    else toast.error(res.error)
                  })
                }
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const REASONS = ["Franco", "Vacaciones", "Médico", "Trámite"]

function TimeOffDialog({ member, today, onClose }: { member: Staff; today: string; onClose: () => void }) {
  const [fullDay, setFullDay] = useState(true)
  const [fromDay, setFromDay] = useState(today)
  const [toDay, setToDay] = useState(today)
  const [fromTime, setFromTime] = useState("11:00")
  const [toTime, setToTime] = useState("14:00")
  const [reason, setReason] = useState("Franco")
  const [pending, startTransition] = useTransition()

  function submit() {
    startTransition(async () => {
      const res = await addTimeOff({
        staffId: member.id,
        fromDay,
        toDay: fullDay ? toDay : fromDay,
        ...(fullDay ? {} : { fromTime, toTime }),
        reason,
      })
      if (!res.ok) return void toast.error(res.error)
      if (res.overlapping) {
        toast.warning(`Guardado. Ojo: ${member.name} ya tiene ${res.overlapping} turno${res.overlapping === 1 ? "" : "s"} en ese lapso. Movelos desde la agenda.`)
      } else toast.success("Franco guardado")
      onClose()
    })
  }

  const dateClass =
    "num h-10 w-full rounded-lg border border-line-strong bg-surface-2 px-3 text-[14px] text-ivory [color-scheme:dark] focus:border-gold/50 focus:outline-none"

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="font-display text-[20px]">Franco de {member.name}</DialogTitle>
          <DialogDescription className="text-ivory-3">En esos días el agente y la reserva web no lo ofrecen.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1.5">
            <Choice active={fullDay} onClick={() => setFullDay(true)}>
              Días completos
            </Choice>
            <Choice active={!fullDay} onClick={() => setFullDay(false)}>
              Unas horas
            </Choice>
          </div>
          {fullDay ? (
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1.5 block text-[12.5px] text-ivory-2">Desde</span>
                <input type="date" value={fromDay} min={today} onChange={(e) => { setFromDay(e.target.value); if (e.target.value > toDay) setToDay(e.target.value) }} className={dateClass} />
              </label>
              <label>
                <span className="mb-1.5 block text-[12.5px] text-ivory-2">Hasta (inclusive)</span>
                <input type="date" value={toDay} min={fromDay} onChange={(e) => setToDay(e.target.value)} className={dateClass} />
              </label>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block">
                <span className="mb-1.5 block text-[12.5px] text-ivory-2">Día</span>
                <input type="date" value={fromDay} min={today} onChange={(e) => setFromDay(e.target.value)} className={dateClass} />
              </label>
              <div className="flex items-center gap-2 text-[13px] text-ivory-3">
                De <TimeSelect value={fromTime} onChange={setFromTime} label="Desde" /> a <TimeSelect value={toTime} onChange={setToTime} label="Hasta" />
              </div>
            </div>
          )}
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] text-ivory-2">Motivo (sólo lo ve el equipo)</legend>
            <div className="grid grid-cols-4 gap-1.5">
              {REASONS.map((r) => (
                <Choice key={r} active={reason === r} onClick={() => setReason(r)}>
                  {r}
                </Choice>
              ))}
            </div>
          </fieldset>
          <Button size="lg" className="h-10 w-full font-semibold" disabled={pending} onClick={submit}>
            {pending ? "Guardando…" : "Guardar franco"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/* ── Datos del barbero ── */

function StaffDialog({ member, onClose }: { member: Partial<Staff>; onClose: () => void }) {
  const [name, setName] = useState(member.name ?? "")
  // Si deja de ser dueño, arranca en 50 % (su comisión de dueño es 0) y la ajustan ahí mismo.
  const [commission, setCommission] = useState(String(member.role === "dueno" ? 50 : (member.commissionPct ?? 50)))
  const [active, setActive] = useState(member.active ?? true)
  const [owner, setOwner] = useState(member.role === "dueno")
  const [pending, startTransition] = useTransition()

  function submit() {
    startTransition(async () => {
      const res = await saveStaff({ id: member.id, name, commissionPct: owner ? 0 : Number(commission), active, owner })
      if (!res.ok) return void toast.error(res.error)
      toast.success(member.id ? "Datos guardados" : `${name.trim()} ya está en el equipo`)
      onClose()
    })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle className="font-display text-[20px]">{member.id ? `Editar a ${member.name}` : "Sumar al equipo"}</DialogTitle>
          <DialogDescription className="text-ivory-3">
            {member.id ? "La comisión se usa en la liquidación de la caja." : "Arranca con el horario del local; después lo ajustás."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] text-ivory-2">Nombre</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10 w-full rounded-lg border border-line-strong bg-surface-2 px-3 text-[14px] text-ivory focus:border-gold/50 focus:outline-none"
            />
          </label>
          {!owner && (
            <label className="block">
              <span className="mb-1.5 block text-[12.5px] text-ivory-2">Comisión sobre cada servicio</span>
              <span className="relative block">
                <input
                  value={commission}
                  onChange={(e) => setCommission(e.target.value.replace(/\D/g, "").slice(0, 3))}
                  inputMode="numeric"
                  className="num h-10 w-full rounded-lg border border-line-strong bg-surface-2 pr-8 pl-3 text-[14px] text-ivory focus:border-gold/50 focus:outline-none"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[14px] text-ivory-3">%</span>
              </span>
            </label>
          )}
          <Toggle label="Es dueño (no cobra comisión: lo que factura va al resultado del local)" checked={owner} onChange={setOwner} />
          {member.id && !owner && <Toggle label="Atiende (si lo apagás, deja de aparecer para agendar)" checked={active} onChange={setActive} />}
          <Button size="lg" className="h-10 w-full font-semibold" disabled={pending} onClick={submit}>
            {pending ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
