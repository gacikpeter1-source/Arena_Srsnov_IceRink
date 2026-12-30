import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { db } from './firebase'
import {
  createBooking,
  createBookingSeries,
  cancelBooking,
  fetchSeriesBookings,
  computeSeriesDates,
  SeriesRecurrence,
  SlotUnavailableError
} from './bookings'
import { generateToken } from './utils'
import { Booking, RinkScheduleEntry, SeriesFrequency } from '@/types'

// A staff/trainer schedule of standing team-practice/public-skating
// blocks — see CLAUDE.md's "Rink team schedule" section for the full
// rationale. Every ordinary entry still creates a real Booking via the
// exact same createBooking/createBookingSeries transaction the customer-
// facing booking flow uses (so it still shows on the TV board, exports,
// and utilization reports), but every call in this file passes
// `allowOverlap: true` — per explicit club request, staff can stack
// several standing-schedule entries onto the same rink/zone/time with no
// blocking at all (a club running two teams' practices on the same half
// at once, logged as two separate entries, shouldn't need a workaround).
// The public customer-facing /book flow never sets this flag, so a real
// customer booking is still fully protected against double-booking either
// way. An `isInformational` entry (see its own doc comment on the type)
// goes further still — created with `informational: true` below, it skips
// createBooking entirely, so it never creates a real Booking at all.

// How many real future occurrences a `repeatForever` entry keeps alive at
// once — kept in sync with functions/src/index.ts's own copy of this
// constant (topUpForeverRinkScheduleEntries, which is what actually
// sustains the window week over week; this constant only governs the
// *initial* window created here).
export const RINK_SCHEDULE_FOREVER_WINDOW = 8

export interface CreateRinkScheduleEntryInput {
  clubId: string
  rinkId: string
  zoneId: string
  teamName: string
  room?: string
  awayRoom?: string
  createdBy: string
  createdByName: string
  // Synthesized onto the underlying Booking's required email/phone
  // fields, exactly like a tournament match's blocksIce booking already
  // does (see createTournamentMatch) — there's no customer to actually
  // email here.
  createdByEmail: string
  date: string
  startTime: string
  durationMinutes: number
  timezone: string
  // Set to also create a recurring series instead of a single occurrence
  // — mutually exclusive with repeatForeverFrequency below.
  recurrence?: SeriesRecurrence
  // Set instead of `recurrence` for a daily/weekly repeat with no end at
  // all — see RinkScheduleEntry.repeatForever's own doc comment.
  repeatForeverFrequency?: SeriesFrequency
  // See RinkScheduleEntry.isInformational's own doc comment — when set,
  // this entry is written directly with no createBooking call at all (so
  // no conflict check, no slot lock, nothing for `recurrence`/
  // `repeatForeverFrequency` above to even apply to; the caller is
  // expected not to set either alongside this).
  informational?: boolean
}

export async function createRinkScheduleEntry(input: CreateRinkScheduleEntryInput): Promise<string> {
  const entryRef = doc(collection(db, 'rinkScheduleEntries'))
  const base = {
    clubId: input.clubId,
    rinkId: input.rinkId,
    zoneId: input.zoneId,
    teamName: input.teamName,
    ...(input.room ? { room: input.room } : {}),
    ...(input.awayRoom ? { awayRoom: input.awayRoom } : {}),
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    date: input.date,
    startTime: input.startTime,
    durationMinutes: input.durationMinutes,
    createdAt: serverTimestamp()
  }

  if (input.informational) {
    await setDoc(entryRef, { ...base, isInformational: true })
    return entryRef.id
  }

  if (input.recurrence) {
    const series = await createBookingSeries({
      clubId: input.clubId,
      rinkId: input.rinkId,
      zoneId: input.zoneId,
      startDate: input.date,
      startTime: input.startTime,
      durationMinutes: input.durationMinutes,
      name: input.teamName,
      email: input.createdByEmail,
      phone: '',
      timezone: input.timezone,
      recurrence: input.recurrence,
      allowOverlap: true
    })
    await setDoc(entryRef, { ...base, seriesId: series.seriesId })
    return entryRef.id
  }

  if (input.repeatForeverFrequency) {
    // No BookingSeries doc — there's no fixed count/end date to describe,
    // and nothing here reads one back (fetchRinkScheduleOccurrences below
    // always re-queries real Booking docs by seriesId directly). Loop the
    // same way createBookingSeries does: one createBooking call per date,
    // skipping (not failing on) a date someone else already has.
    const seriesId = doc(collection(db, 'rinkScheduleEntries')).id
    const dates = computeSeriesDates(input.date, {
      type: 'count',
      frequency: input.repeatForeverFrequency,
      count: RINK_SCHEDULE_FOREVER_WINDOW
    })
    for (const date of dates) {
      try {
        await createBooking({
          clubId: input.clubId,
          rinkId: input.rinkId,
          zoneId: input.zoneId,
          date,
          startTime: input.startTime,
          durationMinutes: input.durationMinutes,
          name: input.teamName,
          email: input.createdByEmail,
          phone: '',
          timezone: input.timezone,
          seriesId,
          allowOverlap: true
        })
      } catch (err) {
        if (!(err instanceof SlotUnavailableError)) throw err
      }
    }
    await setDoc(entryRef, { ...base, seriesId, repeatForever: true, frequency: input.repeatForeverFrequency })
    return entryRef.id
  }

  const booking = await createBooking({
    clubId: input.clubId,
    rinkId: input.rinkId,
    zoneId: input.zoneId,
    date: input.date,
    startTime: input.startTime,
    durationMinutes: input.durationMinutes,
    name: input.teamName,
    email: input.createdByEmail,
    phone: '',
    timezone: input.timezone,
    allowOverlap: true
  })
  await setDoc(entryRef, { ...base, bookingId: booking.id })
  return entryRef.id
}

export interface RinkScheduleOccurrenceFields {
  rinkId: string
  zoneId: string
  date: string
  startTime: string
  durationMinutes: number
  teamName: string
  room?: string
  awayRoom?: string
  timezone: string
}

/**
 * Every real occurrence behind an entry, for display/edit — a single
 * (non-recurring) entry has exactly one, a recurring one as many as
 * fetchSeriesBookings finds. Deliberately reads the live Booking docs
 * (date/startTime/rinkId/zoneId/name), not the entry's own copies of
 * those fields, which only ever describe the series' *original* first
 * slot — rescheduleRinkScheduleOccurrence moves individual occurrences
 * without touching the entry doc at all, so the entry's own fields go
 * stale the moment any occurrence is edited. Cancelled occurrences are
 * left out, same as the schedule board already does.
 */
export async function fetchRinkScheduleOccurrences(
  entry: RinkScheduleEntry & { id: string }
): Promise<(Booking & { id: string })[]> {
  if (entry.seriesId) {
    const bookings = await fetchSeriesBookings(entry.seriesId)
    return bookings.filter((b) => b.status !== 'cancelled')
  }
  if (entry.bookingId) {
    const snap = await getDoc(doc(db, 'bookings', entry.bookingId))
    if (!snap.exists()) return []
    const booking = { id: snap.id, ...snap.data() } as Booking & { id: string }
    return booking.status === 'cancelled' ? [] : [booking]
  }
  return []
}

export interface RescheduleResult {
  // True when the move actually created a replacement booking AND the old
  // one failed to cancel — most commonly because the signed-in account is
  // isTrainer()-only, which firestore.rules only lets cancel a booking
  // starting more than 24h out (the same public self-cancel cutoff a
  // customer gets, see CLAUDE.md's "Cancellation lockdown" section) —
  // isStaffMember() has no such limit. When true, the OLD booking is left
  // behind, still 'confirmed' and still occupying its original slot/
  // showing on the TV board, even though the entry itself now correctly
  // points at the new one — see RinkScheduleEditModal.tsx's own handling,
  // which surfaces this to staff instead of letting it pass silently.
  oldBookingCancelFailed: boolean
}

/**
 * Moves a single (non-recurring) entry's own booking to a new rink/zone/
 * date/time/duration/team/room, or just edits those fields in place when
 * the zone/date/time didn't actually change (see below). Propagates
 * SlotUnavailableError from createBooking untouched — same conflict-
 * detection/replace UX (lib/rinkConflicts.ts) the create form already
 * uses is expected to run before calling this.
 */
export async function rescheduleRinkScheduleEntry(
  entry: RinkScheduleEntry & { id: string },
  fields: RinkScheduleOccurrenceFields
): Promise<RescheduleResult> {
  if (!entry.bookingId) throw new Error('This entry has no single booking to reschedule')
  const bookingRef = doc(db, 'bookings', entry.bookingId)
  const oldSnap = await getDoc(bookingRef)
  const oldBooking = oldSnap.exists() ? (oldSnap.data() as Booking) : null

  // Same zone/date/time as before means the real slot lock never needs to
  // move — just patch the booking's own display fields in place. Trying
  // to createBooking "into" the exact slot the old booking already holds
  // would otherwise throw SlotUnavailableError against itself, since
  // nothing was cancelled yet.
  const sameSlot =
    oldBooking != null &&
    oldBooking.zoneId === fields.zoneId &&
    oldBooking.date === fields.date &&
    oldBooking.startTime === fields.startTime

  let newBookingId = entry.bookingId
  let oldBookingCancelFailed = false
  if (sameSlot) {
    await updateDoc(bookingRef, { name: fields.teamName, rinkId: fields.rinkId, durationMinutes: fields.durationMinutes })
  } else {
    const created = await createBooking({
      clubId: entry.clubId,
      rinkId: fields.rinkId,
      zoneId: fields.zoneId,
      date: fields.date,
      startTime: fields.startTime,
      durationMinutes: fields.durationMinutes,
      name: fields.teamName,
      email: oldBooking?.email ?? '',
      phone: oldBooking?.phone ?? '',
      timezone: fields.timezone,
      allowOverlap: true
    })
    // Only release the old slot once the new one is confirmed held — if
    // createBooking throws (slot taken), the team keeps its original ice
    // rather than ending up with neither. See RescheduleResult's own doc
    // comment for why this can still fail (and why that's now reported,
    // not swallowed).
    await cancelBooking(entry.bookingId).catch(() => {
      oldBookingCancelFailed = true
    })
    newBookingId = created.id
  }

  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), {
    rinkId: fields.rinkId,
    zoneId: fields.zoneId,
    date: fields.date,
    startTime: fields.startTime,
    durationMinutes: fields.durationMinutes,
    teamName: fields.teamName,
    bookingId: newBookingId,
    room: fields.room ? fields.room : deleteField(),
    awayRoom: fields.awayRoom ? fields.awayRoom : deleteField()
  })
  return { oldBookingCancelFailed }
}

/**
 * Moves one occurrence of a recurring entry's series to a new rink/zone/
 * date/time/duration/team/room, leaving every other occurrence and the
 * entry doc's own (creation-time) fields untouched — the entry doc never
 * describes any single occurrence once a series has more than one, only
 * how it was first set up (see fetchRinkScheduleOccurrences). A same-slot
 * edit (only the team name or room changed) patches the existing booking
 * in place, same reasoning as rescheduleRinkScheduleEntry.
 */
export async function rescheduleRinkScheduleOccurrence(
  entry: RinkScheduleEntry & { id: string },
  oldBookingId: string,
  fields: RinkScheduleOccurrenceFields
): Promise<RescheduleResult> {
  const bookingRef = doc(db, 'bookings', oldBookingId)
  const oldSnap = await getDoc(bookingRef)
  const oldBooking = oldSnap.exists() ? (oldSnap.data() as Booking) : null

  const sameSlot =
    oldBooking != null &&
    oldBooking.zoneId === fields.zoneId &&
    oldBooking.date === fields.date &&
    oldBooking.startTime === fields.startTime

  let newBookingId = oldBookingId
  let oldBookingCancelFailed = false
  if (sameSlot) {
    await updateDoc(bookingRef, { name: fields.teamName, rinkId: fields.rinkId, durationMinutes: fields.durationMinutes })
  } else {
    const created = await createBooking({
      clubId: entry.clubId,
      rinkId: fields.rinkId,
      zoneId: fields.zoneId,
      date: fields.date,
      startTime: fields.startTime,
      durationMinutes: fields.durationMinutes,
      name: fields.teamName,
      email: oldBooking?.email ?? '',
      phone: oldBooking?.phone ?? '',
      timezone: fields.timezone,
      allowOverlap: true,
      ...(entry.seriesId ? { seriesId: entry.seriesId } : {})
    })
    // See RescheduleResult's own doc comment for why this can fail.
    await cancelBooking(oldBookingId).catch(() => {
      oldBookingCancelFailed = true
    })
    newBookingId = created.id
  }

  // Always write both maps, even when a field was cleared (fields.room/
  // awayRoom undefined) — storing '' for this occurrence is what lets the
  // '??' fallback read sites (RinkSchedulePage.tsx, useRinkScheduleBoardData.ts)
  // tell "explicitly no room for this one occurrence" apart from "no
  // override, fall back to the entry's own default", instead of silently
  // leaving a stale override (or the entry-level default) in place forever
  // — previously guarding these writes behind `if (fields.room)`/
  // `if (fields.awayRoom)` meant clearing the field in the edit modal had
  // no way to ever take effect.
  const occurrenceRooms = { ...entry.occurrenceRooms }
  delete occurrenceRooms[oldBookingId]
  occurrenceRooms[newBookingId] = fields.room ?? ''
  const occurrenceAwayRooms = { ...entry.occurrenceAwayRooms }
  delete occurrenceAwayRooms[oldBookingId]
  occurrenceAwayRooms[newBookingId] = fields.awayRoom ?? ''
  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), { occurrenceRooms, occurrenceAwayRooms })
  return { oldBookingCancelFailed }
}

/**
 * Renames every live occurrence of a recurring series at once — e.g. a
 * club wants to correct/clarify a team name ("HT8" -> "Hokejová trieda")
 * across the whole standing series, not retype it one occurrence at a
 * time via rescheduleRinkScheduleOccurrence. Deliberately touches ONLY
 * each occurrence's own `name` field — every occurrence's own date/time/
 * zone/room/duration (including any that have individually diverged via a
 * past per-occurrence edit) are left completely untouched, since renaming
 * is the one thing this is for. Also updates the entry doc's own
 * `teamName` so the zero-live-occurrences fallback (see
 * fetchRinkScheduleOccurrences's own doc comment) shows the new name too,
 * even though a series with live occurrences never actually reads that
 * copy for display.
 */
export async function renameRinkScheduleEntrySeries(entry: RinkScheduleEntry & { id: string }, teamName: string): Promise<void> {
  if (!entry.seriesId) throw new Error('This entry is not part of a recurring series')
  const bookings = await fetchSeriesBookings(entry.seriesId)
  const live = bookings.filter((b) => b.status !== 'cancelled')
  await Promise.all(live.map((b) => updateDoc(doc(db, 'bookings', b.id), { name: teamName })))
  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), { teamName })
}

/**
 * Sets (or clears) the STANDING default room/awayRoom for a recurring
 * entry — the `entry.room`/`entry.awayRoom` fields every occurrence falls
 * back to when it has no own `occurrenceRooms`/`occurrenceAwayRooms`
 * override (see RinkScheduleEntry.room's own doc comment). This is the
 * piece that was genuinely missing: rescheduleRinkScheduleOccurrence
 * (above) only ever writes THAT one occurrence's own override, by design,
 * so a room typed into the per-occurrence edit never became the series'
 * own default — fine for a real one-off exception, but surprising for the
 * much more common case of setting up (or correcting) a standing weekly
 * course's locker room, which staff naturally did through the same "edit
 * this occurrence" form. Every occurrence with no override of its own —
 * including every one a `repeatForever` entry auto-generates going
 * forward (see topUpForeverRinkScheduleEntries, functions/src/index.ts,
 * which has no concept of per-occurrence overrides at all) — picks up the
 * new default immediately, since the `?? entry.room` fallback is read
 * live, not cached anywhere.
 */
export async function updateRinkScheduleEntryDefaultRoom(entryId: string, room: string, awayRoom: string): Promise<void> {
  await updateDoc(doc(db, 'rinkScheduleEntries', entryId), {
    room: room ? room : deleteField(),
    awayRoom: awayRoom ? awayRoom : deleteField()
  })
}

export interface SeriesTimeShiftResult {
  movedCount: number
  // Each date (yyyy-mm-dd) whose new rink/zone/time was already taken by
  // some other real booking, so that one occurrence was left exactly as
  // it was rather than failing the whole shift — staff can resolve just
  // that date by hand via the normal single-occurrence edit (which does
  // offer the full conflict/replace flow this bulk operation deliberately
  // skips, same reasoning as the batch schedule generators elsewhere in
  // this app).
  skippedDates: string[]
  // Each date whose OLD booking (at the slot being left behind) failed to
  // cancel after the new one was already created — see RescheduleResult's
  // own doc comment for why (most commonly an isTrainer()-only account
  // hitting the 24h public-cancel cutoff). Unlike skippedDates, the move
  // itself DID happen here — this is purely "the old slot is still
  // reserved and needs manual cleanup", already counted in movedCount.
  cancelFailedDates: string[]
}

/**
 * Shifts every live occurrence of a recurring series to a new rink/zone/
 * startTime/durationMinutes at once — e.g. a club moves a standing weekly
 * practice from 18:00 to 19:00. Each occurrence's own DATE (which day it
 * actually falls on) is left untouched; only the time-of-day/rink/zone/
 * duration move uniformly, same as rescheduleRinkScheduleOccurrence's own
 * create-then-cancel mechanism but looped across the whole series instead
 * of one occurrence. createBooking's own atomic transaction protects each
 * date independently, so a date whose new slot collides with an unrelated
 * real booking is skipped (not failed) rather than aborting the whole
 * shift — same "skip, don't fail the series" convention
 * createBookingSeries/startRinkScheduleEntryRepeat already use elsewhere
 * in this file. An occurrence whose rink/zone/time already match the
 * target is left completely alone (just its duration patched in place if
 * that alone differs) — no pointless cancel-and-recreate. Deliberately
 * has no interactive conflict/replace flow of its own (unlike the single-
 * occurrence edit) — looping a confirm() dialog per date for a multi-
 * occurrence series would be unusable UX, so a collision is always just
 * skipped and reported back for the caller to show.
 */
export async function rescheduleRinkScheduleEntrySeriesTime(
  entry: RinkScheduleEntry & { id: string },
  fields: { rinkId: string; zoneId: string; startTime: string; durationMinutes: number; timezone: string }
): Promise<SeriesTimeShiftResult> {
  if (!entry.seriesId) throw new Error('This entry is not part of a recurring series')
  const bookings = await fetchSeriesBookings(entry.seriesId)
  const live = bookings.filter((b) => b.status !== 'cancelled')

  const occurrenceRooms = { ...entry.occurrenceRooms }
  const occurrenceAwayRooms = { ...entry.occurrenceAwayRooms }
  let movedCount = 0
  const skippedDates: string[] = []
  const cancelFailedDates: string[] = []

  for (const booking of live) {
    const sameSlot = booking.rinkId === fields.rinkId && booking.zoneId === fields.zoneId && booking.startTime === fields.startTime
    if (sameSlot) {
      if (booking.durationMinutes !== fields.durationMinutes) {
        await updateDoc(doc(db, 'bookings', booking.id), { durationMinutes: fields.durationMinutes })
      }
      continue
    }
    try {
      const created = await createBooking({
        clubId: entry.clubId,
        rinkId: fields.rinkId,
        zoneId: fields.zoneId,
        date: booking.date,
        startTime: fields.startTime,
        durationMinutes: fields.durationMinutes,
        name: booking.name,
        email: booking.email ?? '',
        phone: booking.phone ?? '',
        timezone: fields.timezone,
        seriesId: entry.seriesId,
        allowOverlap: true
      })
      await cancelBooking(booking.id).catch(() => {
        cancelFailedDates.push(booking.date)
      })
      // Only carry forward a room override that actually existed — unlike
      // the single-occurrence reschedule (which always writes '' from
      // explicit form input), there's no new room value being entered
      // here, so an occurrence with no override must stay without one
      // rather than silently gaining an empty-string override that would
      // mask the entry's own default room.
      if (booking.id in occurrenceRooms) {
        occurrenceRooms[created.id] = occurrenceRooms[booking.id]
        delete occurrenceRooms[booking.id]
      }
      if (booking.id in occurrenceAwayRooms) {
        occurrenceAwayRooms[created.id] = occurrenceAwayRooms[booking.id]
        delete occurrenceAwayRooms[booking.id]
      }
      movedCount++
    } catch (err) {
      if (err instanceof SlotUnavailableError) {
        skippedDates.push(booking.date)
      } else {
        throw err
      }
    }
  }

  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), { occurrenceRooms, occurrenceAwayRooms })
  return { movedCount, skippedDates, cancelFailedDates }
}

// Weekly default used by "Opakovať" on RinkSchedulePage.tsx's entries
// table — a quick, no-extra-input way to turn an already-created single
// entry into a recurring one, mirroring the same frequency/count the
// create form's own "Repeat this booking" checkbox defaults to.
export const RINK_SCHEDULE_QUICK_REPEAT: SeriesRecurrence = { type: 'count', frequency: 'weekly', count: 8 }

/**
 * Converts an existing single (non-recurring) entry into a recurring
 * series, keeping its already-existing booking as occurrence 1 rather than
 * recreating it — calling createBookingSeries directly from this entry's
 * own date would try to create a brand-new booking for that exact slot too
 * and silently skip it as already taken (see computeSeriesDates' own doc
 * comment), losing the original occurrence from the result. Every later
 * date is created the same way createBookingSeries creates its own
 * occurrences: one at a time through the normal createBooking transaction,
 * skipping (not failing on) a date someone else already has. A matching
 * `bookingSeries` doc is written so this series looks identical to one
 * created the normal way to any other code that reads that collection.
 */
export async function startRinkScheduleEntryRepeat(
  entry: RinkScheduleEntry & { id: string },
  timezone: string,
  recurrence: SeriesRecurrence = RINK_SCHEDULE_QUICK_REPEAT
): Promise<void> {
  if (!entry.bookingId) throw new Error('This entry is already recurring')
  const bookingRef = doc(db, 'bookings', entry.bookingId)
  const bookingSnap = await getDoc(bookingRef)
  if (!bookingSnap.exists()) throw new Error('This entry has no booking to repeat')
  const booking = bookingSnap.data() as Booking

  const dates = computeSeriesDates(entry.date, recurrence)
  const seriesRef = doc(collection(db, 'bookingSeries'))

  await updateDoc(bookingRef, { seriesId: seriesRef.id })

  for (const date of dates.slice(1)) {
    try {
      await createBooking({
        clubId: entry.clubId,
        rinkId: entry.rinkId,
        zoneId: entry.zoneId,
        date,
        startTime: entry.startTime,
        durationMinutes: entry.durationMinutes,
        name: entry.teamName,
        email: booking.email,
        phone: booking.phone,
        timezone,
        seriesId: seriesRef.id,
        allowOverlap: true
      })
    } catch (err) {
      if (!(err instanceof SlotUnavailableError)) throw err
    }
  }

  await setDoc(seriesRef, {
    clubId: entry.clubId,
    rinkId: entry.rinkId,
    zoneId: entry.zoneId,
    frequency: recurrence.frequency,
    dayOfWeek: new Date(`${entry.date}T00:00:00`).getDay(),
    startTime: entry.startTime,
    durationMinutes: entry.durationMinutes,
    name: entry.teamName,
    email: booking.email,
    phone: booking.phone,
    cancellationToken: generateToken(),
    tokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    createdAt: serverTimestamp()
  })

  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), {
    bookingId: deleteField(),
    seriesId: seriesRef.id
  })
}

export interface ConvertForeverResult {
  addedCount: number
  cancelledCount: number
}

/**
 * Converts an existing `repeatForever` entry into a normal bounded
 * recurring series with a fixed count/end date — the reverse direction of
 * startRinkScheduleEntryRepeat (single -> bounded) — for when a club
 * decides a standing "donekonečna" block should actually stop after a
 * known number of occurrences. Unlike startRinkScheduleEntryRepeat, every
 * live occurrence here already shares one real seriesId (a repeatForever
 * entry has always had one, just with no BookingSeries doc describing it —
 * see RinkScheduleEntry.repeatForever's own doc comment), so there's no
 * booking to re-tag with a new id — only a BookingSeries doc to write
 * retroactively, using that SAME seriesId as its own Firestore document id
 * (not a fresh one), so every already-existing booking's own `seriesId`
 * field already points at it with nothing else needing to change.
 *
 * The target date list is computed from the EARLIEST currently-live
 * occurrence, not the entry's own `date` field — that field is stale the
 * moment any occurrence is edited/rolled forward (see
 * fetchRinkScheduleOccurrences' own doc comment), and a repeatForever
 * entry's rolling window has typically moved well past its original start
 * date by the time anyone converts it. Any live occurrence beyond the
 * requested count is cancelled (the series is shrinking); any target date
 * not yet covered by an existing occurrence is created the same skip-
 * don't-fail way createBookingSeries/startRinkScheduleEntryRepeat already
 * use elsewhere in this file (the series is growing). Clearing
 * `repeatForever` is what actually stops `topUpForeverRinkScheduleEntries`
 * (functions/src/index.ts, which only ever queries `repeatForever == true`)
 * from keeping re-extending this series after this call.
 */
export async function convertForeverToBounded(
  entry: RinkScheduleEntry & { id: string },
  timezone: string,
  recurrence: SeriesRecurrence
): Promise<ConvertForeverResult> {
  if (!entry.repeatForever || !entry.seriesId) throw new Error('This entry is not a repeatForever series')
  const bookings = await fetchSeriesBookings(entry.seriesId)
  const live = bookings.filter((b) => b.status !== 'cancelled').sort((a, b) => a.date.localeCompare(b.date))
  if (live.length === 0) throw new Error('This series has no live occurrences left')

  const targetDates = computeSeriesDates(live[0].date, recurrence)
  const targetDateSet = new Set(targetDates)
  const liveDateSet = new Set(live.map((b) => b.date))

  const toCancel = live.filter((b) => !targetDateSet.has(b.date))
  await Promise.all(toCancel.map((b) => cancelBooking(b.id).catch(() => {})))

  const toCreate = targetDates.filter((d) => !liveDateSet.has(d))
  let addedCount = 0
  for (const date of toCreate) {
    try {
      await createBooking({
        clubId: entry.clubId,
        rinkId: entry.rinkId,
        zoneId: entry.zoneId,
        date,
        startTime: entry.startTime,
        durationMinutes: entry.durationMinutes,
        name: entry.teamName,
        email: live[0].email ?? '',
        phone: live[0].phone ?? '',
        timezone,
        seriesId: entry.seriesId,
        allowOverlap: true
      })
      addedCount++
    } catch (err) {
      if (!(err instanceof SlotUnavailableError)) throw err
    }
  }

  await setDoc(doc(db, 'bookingSeries', entry.seriesId), {
    clubId: entry.clubId,
    rinkId: entry.rinkId,
    zoneId: entry.zoneId,
    frequency: recurrence.frequency,
    dayOfWeek: new Date(`${live[0].date}T00:00:00`).getDay(),
    startTime: entry.startTime,
    durationMinutes: entry.durationMinutes,
    name: entry.teamName,
    email: live[0].email ?? '',
    phone: live[0].phone ?? '',
    cancellationToken: generateToken(),
    tokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    createdAt: serverTimestamp()
  })

  await updateDoc(doc(db, 'rinkScheduleEntries', entry.id), {
    repeatForever: deleteField(),
    frequency: recurrence.frequency
  })

  return { addedCount, cancelledCount: toCancel.length }
}

export async function fetchRinkScheduleEntries(clubId: string): Promise<(RinkScheduleEntry & { id: string })[]> {
  const snap = await getDocs(query(collection(db, 'rinkScheduleEntries'), where('clubId', '==', clubId)))
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }) as RinkScheduleEntry & { id: string })
    .sort((a, b) => (a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date)))
}

/**
 * Cancels every real Booking this entry created (bypassing the customer
 * self-cancel cutoff — this is a staff action on staff's own schedule
 * entry, same "staff are exempt" stance CLAUDE.md's Cancellation lockdown
 * section already documents for cancelBooking itself), then removes the
 * entry doc.
 */
export async function deleteRinkScheduleEntry(entry: RinkScheduleEntry & { id: string }): Promise<void> {
  if (entry.seriesId) {
    const bookings = await fetchSeriesBookings(entry.seriesId)
    await Promise.all(bookings.filter((b) => b.status !== 'cancelled').map((b) => cancelBooking(b.id).catch(() => {})))
  } else if (entry.bookingId) {
    await cancelBooking(entry.bookingId).catch(() => {})
  }
  await deleteDoc(doc(db, 'rinkScheduleEntries', entry.id))
}
