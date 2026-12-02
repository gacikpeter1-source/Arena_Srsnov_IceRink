import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import {
  rescheduleRinkScheduleEntry,
  rescheduleRinkScheduleOccurrence,
  renameRinkScheduleEntrySeries,
  rescheduleRinkScheduleEntrySeriesTime,
  updateRinkScheduleEntryDefaultRoom,
  RinkScheduleOccurrenceFields
} from '@/lib/rinkSchedule'
import { localizedName, withRoomPrefix, stripRoomPrefix } from '@/lib/utils'
import { Booking, Rink, RinkScheduleEntry, Zone } from '@/types'
import RoomPrefixInput from './RoomPrefixInput'

interface RinkScheduleEditModalProps {
  timezone: string
  rinks: Rink[]
  zones: Zone[]
  entry: RinkScheduleEntry & { id: string }
  // The specific occurrence being edited — the entry's own single booking
  // for a non-recurring entry, or one booking out of the series for a
  // recurring one. Either way, this is what the form's date/time/rink/
  // zone/team fields are seeded from.
  occurrence: Booking & { id: string }
  currentRoom?: string
  currentAwayRoom?: string
  isOpen: boolean
  onClose: () => void
  onSaved: () => void
}

/**
 * Edits (or moves) a single scheduled occurrence — see CLAUDE.md's "Rink
 * team schedule" section. Moving an occurrence never blocks on whatever
 * else already occupies that rink/zone/time either — the underlying
 * rescheduleRinkScheduleEntry/rescheduleRinkScheduleOccurrence calls
 * (lib/rinkSchedule.ts) always pass allowOverlap: true, same as every
 * other write in that file, per explicit club request.
 */
export default function RinkScheduleEditModal({
  timezone,
  rinks,
  zones,
  entry,
  occurrence,
  currentRoom,
  currentAwayRoom,
  isOpen,
  onClose,
  onSaved
}: RinkScheduleEditModalProps) {
  const { t, i18n } = useTranslation()
  const activeRinks = rinks.filter((r) => r.active).sort((a, b) => a.sortOrder - b.sortOrder)

  const [rinkId, setRinkId] = useState(occurrence.rinkId)
  const [zoneId, setZoneId] = useState(occurrence.zoneId)
  const [teamName, setTeamName] = useState(occurrence.name)
  const [room, setRoom] = useState(stripRoomPrefix(t('rinkSchedule.room'), currentRoom ?? ''))
  const [awayRoom, setAwayRoom] = useState(stripRoomPrefix(t('rinkSchedule.awayRoom'), currentAwayRoom ?? ''))
  const [date, setDate] = useState(occurrence.date)
  const [startTime, setStartTime] = useState(occurrence.startTime)
  const [durationMinutes, setDurationMinutes] = useState(occurrence.durationMinutes)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Only ever offered for a recurring entry (see the checkbox's own JSX) —
  // when checked, the name change is propagated to every live occurrence
  // in the series via renameRinkScheduleEntrySeries, not just this one.
  const [renameWholeSeries, setRenameWholeSeries] = useState(false)
  // Only ever offered when the rink/zone/time-of-day actually changed for
  // THIS occurrence while its own date stayed put (see canShiftSeriesTime
  // below) — when checked, that same rink/zone/startTime/durationMinutes
  // is applied to every other live occurrence too, via
  // rescheduleRinkScheduleEntrySeriesTime.
  const [moveWholeSeriesTime, setMoveWholeSeriesTime] = useState(false)
  // Only ever offered for a recurring entry — when checked, the typed
  // room/awayRoom also becomes the series' own standing default
  // (updateRinkScheduleEntryDefaultRoom), not just this one occurrence's
  // override. Defaults to checked: a staff member editing a recurring
  // course's room is, in the overwhelming common case, setting up/fixing
  // the standing locker room for the whole course, not carving out a
  // genuine one-off exception for this single day — see
  // updateRinkScheduleEntryDefaultRoom's own doc comment for why this was
  // missing before.
  const [applyRoomToWholeSeries, setApplyRoomToWholeSeries] = useState(Boolean(entry.seriesId))

  // Mirrors the exact "sameSlot" check rescheduleRinkScheduleEntry/
  // rescheduleRinkScheduleOccurrence (lib/rinkSchedule.ts) make themselves:
  // when the zone/date/time haven't actually changed, apply() patches the
  // existing booking's other fields (name/rinkId/durationMinutes) in place
  // and never calls createBooking at all. Still needed here purely to
  // gate canShiftSeriesTime below (there's nothing to "shift" if nothing
  // moved) — the overlap-conflict check this used to also gate is gone
  // entirely now, see handleSubmit's own comment.
  const sameSlot = zoneId === occurrence.zoneId && date === occurrence.date && startTime === occurrence.startTime

  // A bulk time shift only makes sense when this occurrence's own DATE
  // stayed the same but its rink/zone/time-of-day moved — moving one
  // occurrence to a different calendar DATE is a one-off thing (e.g. a
  // single rescheduled practice), not "the whole series now runs at a
  // different time", so that case doesn't offer this checkbox at all.
  const canShiftSeriesTime = Boolean(entry.seriesId) && date === occurrence.date && !sameSlot

  useEffect(() => {
    if (!isOpen) return
    setRinkId(occurrence.rinkId)
    setZoneId(occurrence.zoneId)
    setTeamName(occurrence.name)
    setRoom(stripRoomPrefix(t('rinkSchedule.room'), currentRoom ?? ''))
    setAwayRoom(stripRoomPrefix(t('rinkSchedule.awayRoom'), currentAwayRoom ?? ''))
    setDate(occurrence.date)
    setStartTime(occurrence.startTime)
    setDurationMinutes(occurrence.durationMinutes)
    setError(null)
    setRenameWholeSeries(false)
    setMoveWholeSeriesTime(false)
    setApplyRoomToWholeSeries(Boolean(entry.seriesId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, occurrence.id])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!zoneId || !teamName.trim()) return
    setSaving(true)
    setError(null)
    const fields: RinkScheduleOccurrenceFields = {
      rinkId,
      zoneId,
      date,
      startTime,
      durationMinutes,
      teamName: teamName.trim(),
      room: withRoomPrefix(t('rinkSchedule.room'), room),
      awayRoom: withRoomPrefix(t('rinkSchedule.awayRoom'), awayRoom),
      timezone
    }
    const apply = () =>
      entry.seriesId
        ? rescheduleRinkScheduleOccurrence(entry, occurrence.id, fields)
        : rescheduleRinkScheduleEntry(entry, fields)
    try {
      // No overlap/conflict check here any more — moving an occurrence
      // onto the same rink/zone/time as something else is now allowed,
      // same as creating a new entry (see RinkSchedulePage.tsx's own doc
      // comment). rescheduleRinkScheduleEntry/rescheduleRinkScheduleOccurrence
      // always pass allowOverlap: true, so apply() below never throws
      // SlotUnavailableError for this any more.
      const applyResult = await apply()
      // See RescheduleResult's own doc comment (lib/rinkSchedule.ts) — a
      // move that actually happened (new booking created) but couldn't
      // release the old slot leaves a stale 'confirmed' booking behind,
      // which the TV board (reading bookings directly) then shows as a
      // phantom duplicate alongside the real, moved entry. Surfacing this
      // immediately beats letting it pile up silently.
      if (applyResult.oldBookingCancelFailed) {
        alert(t('rinkSchedule.oldSlotCancelFailed'))
      }
      // Propagates the new rink/zone/time to every other live occurrence in
      // the series, after apply() above — so it picks up this occurrence's
      // own (just-recreated) booking already at the new slot and simply
      // leaves it alone on its own pass, rather than moving it twice.
      if (canShiftSeriesTime && moveWholeSeriesTime) {
        const shiftResult = await rescheduleRinkScheduleEntrySeriesTime(entry, { rinkId, zoneId, startTime, durationMinutes, timezone })
        if (shiftResult.skippedDates.length > 0) {
          alert(t('rinkSchedule.seriesTimeShiftPartial', { moved: shiftResult.movedCount, dates: shiftResult.skippedDates.join(', ') }))
        }
        if (shiftResult.cancelFailedDates.length > 0) {
          alert(t('rinkSchedule.seriesTimeShiftCancelFailed', { dates: shiftResult.cancelFailedDates.join(', ') }))
        }
      }
      // Propagates just the new name to every other live occurrence in the
      // series, after any time shift above — so it picks up whichever
      // booking id each occurrence currently has (possibly just-recreated
      // by the shift). This occurrence's own name gets written twice (once
      // by apply(), once here), which is harmless — same value either way.
      if (entry.seriesId && renameWholeSeries) {
        await renameRinkScheduleEntrySeries(entry, fields.teamName)
      }
      // After apply()/the time shift above, so the series' own standing
      // default reflects whatever was actually just typed/saved.
      if (entry.seriesId && applyRoomToWholeSeries) {
        await updateRinkScheduleEntryDefaultRoom(entry.id, fields.room ?? '', fields.awayRoom ?? '')
      }
      onSaved()
      onClose()
    } catch {
      setError(t('common.error'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-background-card max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-white text-xl">{t('rinkSchedule.editEntry')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          {error && <p className="text-status-danger text-sm">{error}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-white">{t('admin.rink')}</Label>
              <select
                value={rinkId}
                onChange={(e) => {
                  const nextRinkId = e.target.value
                  setRinkId(nextRinkId)
                  // Zone picker is hidden (see its own comment below) — when
                  // staff moves an entry to a different rink, default to
                  // that rink's 'full' zone rather than leaving zoneId
                  // pointing at a zone that doesn't even belong to the new
                  // rink. An entry left on its original rink keeps whatever
                  // zone it already had untouched (zoneId's own state is
                  // never otherwise written).
                  const rinkZones = zones.filter((z) => z.rinkId === nextRinkId)
                  const fullZone = rinkZones.find((z) => z.mode === 'full') ?? rinkZones.sort((a, b) => a.slotIndex - b.slotIndex)[0]
                  if (fullZone) setZoneId(fullZone.id)
                }}
                className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
              >
                {activeRinks.map((r) => (
                  <option key={r.id} value={r.id} className="bg-background-dark text-white">{localizedName(r, i18n.language)}</option>
                ))}
              </select>
            </div>
            {/* Zone picker deliberately hidden, not removed — see
                RinkSchedulePage.tsx's own matching comment. Editing an
                entry here now always keeps its existing zone (zoneId's
                state is seeded from the occurrence and never changed
                except by the rink select above), it just can't be
                reassigned to a different zone from this form any more. */}
            <div className="sm:col-span-2">
              <Label className="text-white">{t('rinkSchedule.teamName')}</Label>
              <Input value={teamName} onChange={(e) => setTeamName(e.target.value)} className="bg-background-dark border-border text-white" required />
              {entry.seriesId && (
                <label className="flex items-center gap-2 mt-2 text-sm text-text-secondary">
                  <input type="checkbox" checked={renameWholeSeries} onChange={(e) => setRenameWholeSeries(e.target.checked)} />
                  {t('rinkSchedule.renameWholeSeries')}
                </label>
              )}
            </div>
            <div>
              <Label className="text-white">{t('common.date')}</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="bg-background-dark border-border text-white" required />
            </div>
            <div>
              <Label className="text-white">{t('common.time')}</Label>
              <Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="bg-background-dark border-border text-white" required />
            </div>
            {canShiftSeriesTime && (
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-text-secondary">
                  <input type="checkbox" checked={moveWholeSeriesTime} onChange={(e) => setMoveWholeSeriesTime(e.target.checked)} />
                  {t('rinkSchedule.moveWholeSeriesTime')}
                </label>
              </div>
            )}
            <div>
              <Label className="text-white">{t('trainerDashboard.durationMin')}</Label>
              <Input
                type="number"
                min={1}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(parseInt(e.target.value, 10) || 60)}
                className="bg-background-dark border-border text-white"
                required
              />
            </div>
            <div>
              <Label className="text-white">{t('rinkSchedule.room')}</Label>
              <RoomPrefixInput prefix={t('rinkSchedule.room')} value={room} onChange={setRoom} placeholder={t('rinkSchedule.roomPlaceholder')} />
            </div>
            <div>
              <Label className="text-white">{t('rinkSchedule.awayRoom')}</Label>
              <RoomPrefixInput prefix={t('rinkSchedule.awayRoom')} value={awayRoom} onChange={setAwayRoom} placeholder={t('rinkSchedule.awayRoomPlaceholder')} />
            </div>
            {entry.seriesId && (
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-text-secondary">
                  <input type="checkbox" checked={applyRoomToWholeSeries} onChange={(e) => setApplyRoomToWholeSeries(e.target.checked)} />
                  {t('rinkSchedule.applyRoomToWholeSeries')}
                </label>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving} className="bg-primary hover:bg-primary-gold text-primary-foreground">
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
