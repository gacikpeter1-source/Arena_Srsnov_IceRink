// READ-ONLY diagnostic — no writes anywhere. Investigates a report that a
// recurring rink-schedule entry ("Kurz korčuľovania Aréna Sršňov") showed
// its Šatňa (room) on the TV board last week but not for tomorrow
// (3.12.2026, a Thursday) — same recurring entry, different occurrence.
//
// For every rinkScheduleEntries doc whose teamName looks like one of the
// "Kurz korčuľovania ..." courses, prints:
//   - the entry's own `room`/`awayRoom` and its `occurrenceRooms`/
//     `occurrenceAwayRooms` override maps
//   - whether it's recurring (`seriesId`) or single (`bookingId`), and
//     `repeatForever`/`frequency`
//   - every real Booking sharing that seriesId (id/date/startTime/status),
//     and whether each booking's id is a key in `occurrenceRooms` — this is
//     the exact lookup RinkScheduleBoardPage.tsx/RinkSchedulePage.tsx use
//     to decide what room to show for a given occurrence
//
// Usage:
//   GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json node scripts/diagnose-room-missing.mjs
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const CLUB_ID = process.env.VITE_CLUB_ID || 'arena-srsnov'
// Tomorrow per the report (Thursday 3.12.2026) and the same weekday a week
// earlier, for an easy side-by-side.
const DATES_OF_INTEREST = ['2026-11-26', '2026-12-03']

initializeApp({
  credential: process.env.GOOGLE_APPLICATION_CREDENTIALS ? applicationDefault() : cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON))
})
const db = getFirestore()

async function run() {
  const entriesSnap = await db.collection('rinkScheduleEntries').where('clubId', '==', CLUB_ID).get()

  const matches = entriesSnap.docs.filter((doc) => (doc.data().teamName || '').toLowerCase().includes('korčuľovania'))

  if (matches.length === 0) {
    console.log('No rinkScheduleEntries found with "korčuľovania" in teamName for this club.')
    return
  }

  for (const doc of matches) {
    const e = doc.data()
    console.log('='.repeat(80))
    console.log(`Entry ${doc.id} — teamName: "${e.teamName}"`)
    console.log(`  rinkId: ${e.rinkId}  zoneId: ${e.zoneId}`)
    console.log(`  original date/time (as first created): ${e.date} ${e.startTime}, durationMinutes: ${e.durationMinutes}`)
    console.log(`  room: ${JSON.stringify(e.room)}   awayRoom: ${JSON.stringify(e.awayRoom)}`)
    console.log(`  occurrenceRooms: ${JSON.stringify(e.occurrenceRooms ?? {})}`)
    console.log(`  occurrenceAwayRooms: ${JSON.stringify(e.occurrenceAwayRooms ?? {})}`)
    console.log(`  seriesId: ${e.seriesId ?? '(none)'}   bookingId: ${e.bookingId ?? '(none)'}`)
    console.log(`  repeatForever: ${!!e.repeatForever}   frequency: ${e.frequency ?? '(none)'}`)
    console.log(`  isInformational: ${!!e.isInformational}`)

    if (e.seriesId) {
      const bookingsSnap = await db
        .collection('bookings')
        .where('clubId', '==', CLUB_ID)
        .where('seriesId', '==', e.seriesId)
        .get()
      const bookings = bookingsSnap.docs
        .map((b) => ({ id: b.id, ...b.data() }))
        .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime))

      console.log(`  -- ${bookings.length} real Booking(s) sharing this seriesId --`)
      for (const b of bookings) {
        const roomOverride = e.occurrenceRooms?.[b.id]
        const awayRoomOverride = e.occurrenceAwayRooms?.[b.id]
        const flag = DATES_OF_INTEREST.includes(b.date) ? '  <-- DATE OF INTEREST' : ''
        console.log(
          `    booking ${b.id}  date=${b.date} time=${b.startTime} status=${b.status}` +
            `  occurrenceRooms[this id]=${JSON.stringify(roomOverride)}` +
            `  occurrenceAwayRooms[this id]=${JSON.stringify(awayRoomOverride)}` +
            `  => effective room shown = ${JSON.stringify(roomOverride ?? e.room)}` +
            flag
        )
      }
    } else if (e.bookingId) {
      const b = await db.doc(`bookings/${e.bookingId}`).get()
      if (b.exists) {
        const bd = b.data()
        console.log(`  -- single booking ${e.bookingId} -- date=${bd.date} time=${bd.startTime} status=${bd.status}`)
        console.log(`  effective room shown = ${JSON.stringify(e.room)}`)
      } else {
        console.log(`  -- single booking ${e.bookingId} does not exist (orphaned) --`)
      }
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
