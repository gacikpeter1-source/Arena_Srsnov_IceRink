import type { SupportedLanguage } from '@/i18n'

export interface Club {
  id: string
  name: string
  logoUrl?: string
  colors?: {
    primary?: string
    background?: string
  }
  contact: {
    email: string
    phone?: string
    address?: string
    website?: string
  }
  timezone: string
  paymentsEnabled: boolean
  // Phone number used by the public "free ice list" page's SMS reservation
  // button (src/pages/FreeIceListPage.tsx) — set by an owner/assistant from
  // Administration → QR kódy (AdminQrPanel.tsx), deliberately separate from
  // contact.phone (that's the general club contact number shown in the
  // header's "Contact us" popup; this one may need to be different, e.g. a
  // dedicated booking line). Unset = the SMS option shows as unavailable
  // rather than falling back to contact.phone.
  freeIceSmsPhone?: string
  // Stripe Connect connected account ID (acct_...) for this club — set by
  // stripeConnectCallback (functions/src/index.ts) once an owner/
  // superadmin completes the "Pripojiť Stripe účet" OAuth flow from
  // AdminClubSettingsPanel.tsx. Unset means the club hasn't connected a
  // Stripe account yet, so any payment-taking feature (ticket purchases)
  // has nowhere to route money and should show as unavailable rather than
  // falling back to the platform's own account.
  stripeAccountId?: string
  // Links to sibling club services shown as cards on the hub home screen.
  // Unset until those apps are actually live — the card then shows as
  // "coming soon" instead of a dead link.
  integrations?: {
    trainingReservationsUrl?: string
    tournamentsUrl?: string
  }
  // Which paid add-on modules this deployment currently has switched on —
  // see lib/entitlements.ts. Unset (or a missing key) reads as inactive.
  // Only the app operator (role 'superadmin') can write this field —
  // enforced in firestore.rules — so a club's own owner/assistant can
  // never self-grant a module. Ice-rink booking itself is the always-on
  // core product and isn't gated here.
  entitlements?: {
    treningy?: ClubEntitlement
    turnaje?: ClubEntitlement
  }
  // Loyalty program, Fáza 2 — one key per domain (`arena` only for now;
  // `cafe` is a planned future key once the café's own MK-soft
  // integration lands, see CLAUDE.md's loyalty-program notes). Written
  // by an owner/superadmin via AdminClubSettingsPanel-style UI; read
  // publicly since the booking/checkout flow needs it with no login.
  loyalty?: {
    arena?: LoyaltyDomainConfig
  }
  createdAt: Date
}

// A time-of-week window where points earn at a multiple of the normal
// rate (e.g. "happy hour"). `daysOfWeek` uses JS `Date.getDay()` indices
// (0 = Sunday); `startTime`/`endTime` are club-local "HH:mm" — resolved
// against the booking/checkout's own wall-clock time, same as every
// other time-of-day field in this app (no UTC conversion needed since
// it's compared to a local clock, not stored as an instant).
export interface HappyHourRule {
  daysOfWeek: number[]
  startTime: string
  endTime: string
  multiplier: number
}

// Fáza 3B — how `loyaltyPoints.arena` can be redeemed at the point of
// buying entrance tickets (either a credit-backed draw or a card
// checkout — see CLAUDE.md's "Fáza 3B" note). Both modes can be
// configured and active at once; which one (if either) applies to a
// given purchase is always the CUSTOMER's choice, never the owner
// picking a single club-wide mode — so unlike `happyHours` below, there
// is no third "which mode is active" switch here. Replaces an earlier,
// never-wired `discountMode: 'wholePurchase' | 'perTicket'` field from
// this type's first draft, superseded once the actual redemption design
// was agreed (nothing ever read or wrote that field).
export interface LoyaltyDomainConfig {
  happyHours?: HappyHourRule[]
  // Flat earning rate for a staff-entered cash-ticket sale at the
  // "Digitálna pokladňa" cash register (DigitalCashRegisterPage.tsx) —
  // the cashier only ever types a ticket COUNT there (no product/price
  // picker), so this is a single club-wide "points per ticket" rate
  // rather than per-KioskVariant earning (that's the separate, still-
  // unbuilt online-kiosk-purchase earning piece, Fáza 3A). Unset/0 means
  // the cash register's "Pripísať body za vstupenky" action is disabled
  // until an owner configures it. Distinct from redemptionFixed below,
  // which prices a point *redemption*, not an *earning* rate — same
  // shape, opposite direction, so kept as its own field rather than
  // reused.
  earnPointsPerTicket?: number
  // "N points = 1 free ticket" — a customer redeeming `pointsPerTicket`
  // points makes exactly one ticket in a multi-ticket purchase free; they
  // choose how many of the tickets they're buying to cover this way (up
  // to how many points they have and how many tickets they're buying).
  redemptionFixed?: { pointsPerTicket: number }
  // A curated list of discount tiers the owner defines directly, e.g.
  // [{percent: 10, points: 10}, {percent: 50, points: 80}] — the customer
  // picks exactly ONE tier per purchase (never combines/multiplies them),
  // getting that tier's `percent` off the whole purchase total for that
  // tier's `points`. Replaces an earlier "fixed block, repeatable N
  // times" design (`pointsPerBlock`/`percentPerBlock`) the owner found
  // confusing to reason about — a club wants to hand-pick its own
  // specific offers (e.g. "10% for 10 points" and "50% for 80 points"
  // need not sit on the same linear scale at all), not have the app
  // compute them from one ratio.
  redemptionPercentTiers?: { percent: number; points: number }[]
  // Independent on/off switches per redemption mode, kept separate from
  // the config values above — an owner can flip one off (e.g. a limited-
  // time promo ended) without clearing pointsPerTicket/percentTiers, then
  // flip it back on later with one tap instead of re-typing everything.
  // Keyed by mode so a future third redemption mode just adds its own key
  // here rather than needing a new field. Missing/unset reads as ON, not
  // off — a club that configured one of these modes before this toggle
  // existed must keep working exactly as before until the owner
  // explicitly turns it off, same "don't silently change already-live
  // behavior" stance `breakMinutes`'s own default already takes.
  redemptionEnabled?: { fixed?: boolean; percent?: boolean }
}

// One module's on/off state. `enabled: false` (or the key missing
// entirely) means inactive regardless of `expiresAt`. `expiresAt` unset
// while enabled means an unlimited/permanent grant; set means a
// time-boxed pay-as-you-go activation that expires at that instant —
// always computed as "today + N days" at the moment it's turned on
// (lib/entitlements.ts's activateEntitlement), never a floating
// countdown that silently drifts.
export interface ClubEntitlement {
  enabled: boolean
  expiresAt?: Date
}

// A club can run more than one physical ice surface (e.g. "Main Hall" +
// "Small Hall"). Each rink has its own zones/hours/schedule — a Zone or
// TimeSlotConfig always belongs to exactly one rink.
export interface Rink {
  id: string
  clubId: string
  name: string // "Main Hall" | "Small Hall" — the default/English display name
  // Optional per-language override — see lib/utils.ts's localizedName. Only
  // `sk` exists today since the app only ever needs one override on top of
  // `name` (the app's two supported languages are 'en'/'sk', and `name`
  // itself already serves as the English value) — add more keys here if a
  // third language is ever supported.
  translations?: { sk?: string }
  sortOrder: number
  active: boolean
}

// 'halfLengthwise' is a second way to cut the rink into two zones, alongside
// 'half' — same two-slot shape, but the boundary runs along the rink's
// length (mantinel-to-mantinel, left/right board side) instead of 'half's
// center-line split (near end/far end). Unlike 'half'/'third', there's no
// painted line on the ice marking this boundary, so RinkDiagram just splits
// it 50/50 by image height rather than reading a measured percentage. Purely
// additive — 'half' keeps its existing center-line meaning for every
// already-configured zone; this is a distinct mode a rink can optionally
// also have zones for.
// 'thirdsCombined' — two adjacent 'third' zones booked as one unit (slotIndex
// 0 = the "third-1"+"third-2" timer-side pair, slotIndex 1 = the
// "third-2"+"third-3" resurfacer-side pair) — deliberately excluded from
// every place that offers a mode to the PUBLIC /book calendar
// (AdminDaySchedulePanel.tsx's ALL_MODES, TournamentDetailPage.tsx's
// FORMATS): these two zones physically overlap each other (and the plain
// 'third' zones they cover) in the shared middle third, which the usual
// same-mode-zones-never-overlap assumption doesn't hold for — see
// findOverlapConflict's own doc comment in lib/rinkConflicts.ts for how
// that overlap is still kept double-booking-safe. Reachable only through
// staff tools that pick a zone directly (RinkSchedulePage.tsx today).
export type DivisionMode = 'full' | 'half' | 'third' | 'halfLengthwise' | 'thirdsCombined'

export interface Zone {
  id: string
  clubId: string
  rinkId: string
  name: string // "Full Rink" | "Half A" | "Third 1" ... — the default/English display name
  // See Rink.translations — same optional Slovak override on top of `name`.
  translations?: { sk?: string }
  mode: DivisionMode
  // Position within its mode (0 for full; 0/1 for half or halfLengthwise;
  // 0/1/2 for third). Same-mode zones are physically disjoint slices of the
  // rink, so they never conflict with each other — only one mode is ever
  // offered for a given date/time (see ScheduleOverride's per-slot `mode`),
  // so there's nothing to block across modes either.
  slotIndex: number
  active: boolean
}

export interface DayHours {
  dayOfWeek: number // 0=Sun .. 6=Sat
  openTime: string // "08:00"
  closeTime: string // "22:00"
}

export interface TimeSlotConfig {
  id: string
  clubId: string
  rinkId: string
  slotDurationMinutes: number
  // Cleaning/prep time between the end of one session and the start of the
  // next, e.g. 10 for "9:00-10:00, then 10:10-11:10". Not shown to
  // customers — the schedule only ever displays each session's own
  // start-end, the gap is just implicit. Missing/undefined (a config
  // written before this field existed) falls back to 0 (back-to-back)
  // rather than silently changing an already-live schedule.
  breakMinutes?: number
  hours: DayHours[]
}

// A one-off, per-date replacement for a rink's normally auto-generated
// schedule — lets an owner/assistant hand-adjust a specific day (or a
// range of days, applied one date at a time) without touching the
// recurring TimeSlotConfig default. `slots` is the full explicit list for
// that date, in order; when present for a rinkId+date, computeDaySchedule
// uses it as-is instead of generating from slotDurationMinutes/breakMinutes.
// One doc per rinkId+date (see scheduleOverrideId in lib/scheduleOverrides.ts).
//
// Each slot's own `mode` says whether that session is offered as the whole
// rink or split (half/third/halfLengthwise) — set explicitly by the
// owner/assistant per session, not derived from any recurring day-of-week
// rule. Missing/undefined (a slot written before this field existed, or
// simply never split) means 'full' — the standing default is "book the
// whole rink unless staff specifically opened it up as split for this
// exact session." This replaced an earlier recurring DivisionRule
// (dayOfWeek + time-range → mode) table: that engine could only ever pick
// one mode for a whole recurring window client never actually asked to
// customize per-date, and it computed each date/time's offered zone(s)
// independently of what other zones were already booked at that same
// time — so a zone booked under a different mode (e.g. a "half" booked
// while the window's rule said "third") never showed as unavailable to a
// customer looking at the "wrong" mode's zone. Tying `mode` directly to
// the same per-date slot list staff already hand-edit here removes that
// whole class of bug, at the cost of no longer supporting a recurring
// "every Wednesday" pattern without saving an override for each date (or
// applying one across a date range, same as any other day-schedule edit).
export interface ScheduleOverride {
  id: string
  clubId: string
  rinkId: string
  date: string // "2026-08-15"
  slots: { startTime: string; durationMinutes: number; mode?: DivisionMode }[]
  updatedAt: Date
}

export interface Payment {
  required: boolean
  amount: number
  currency: string
  status: 'unpaid' | 'paid'
  paidAt?: Date
  // Set once createTicketCheckoutSession (functions/src/payments.ts) has
  // created the Stripe Checkout Session this payment will arrive through
  // — written back via the Admin SDK right after creation, purely so the
  // record traces back to something visible in the club's own Stripe
  // Dashboard. Never read by the app itself.
  checkoutSessionId?: string
  // Set by stripeWebhook (functions/src/payments.ts) once payment.status
  // flips to 'paid' — the actual PaymentIntent id Stripe processed the
  // charge under, same "traceable in the Dashboard" reasoning.
  paymentIntentId?: string
}

export interface Booking {
  id: string
  clubId: string
  rinkId: string
  zoneId: string
  date: string // "2026-08-07"
  startTime: string // "18:00"
  durationMinutes: number

  name: string
  email: string
  phone: string

  confirmationCode: string // server-generated, unique per club
  cancellationToken: string
  tokenExpiresAt: Date
  // The booking's actual start instant in UTC (date+startTime converted via
  // the club's timezone at creation time) — lets firestore.rules enforce
  // the customer self-cancel cutoff (see CANCELLATION_CUTOFF_HOURS in
  // lib/bookings.ts) without needing timezone math of its own. Optional
  // because bookings created before this field existed won't have it.
  startAtUtc?: Date

  // 'pending': awaiting the emailed confirm-click (see
  // PENDING_CONFIRMATION_MINUTES in lib/bookings.ts) — only single
  // customer-flow bookings ever start here, everything else (staff, Excel
  // import, recurring series) goes straight to 'confirmed'.
  // 'expired': was 'pending' and the confirmation window lapsed unconfirmed.
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired'
  // Only set while status is 'pending' — when the emailed confirm link
  // stops working and the slot lock becomes reclaimable by someone else.
  pendingExpiresAt?: Date
  // How many people this one booking/QR covers (e.g. a family of 5) —
  // purely informational for ice bookings, since a zone/time slot is
  // reserved as a whole regardless of headcount; unset/1 for a booking
  // made before this field existed. See TrainingRegistration.attendeeCount
  // for the training-domain equivalent, where it DOES affect capacity.
  attendeeCount?: number
  payment?: Payment

  // Set when this occurrence was created as part of a recurring series (see
  // BookingSeries) — unset for a normal one-off booking. Each occurrence is
  // still a fully independent Booking (own confirmationCode/
  // cancellationToken), so it can be looked up or cancelled on its own.
  seriesId?: string

  createdAt: Date
  cancelledAt?: Date
}

export type SeriesFrequency = 'daily' | 'weekly'

// A recurring series of bookings — either daily or weekly (e.g. "every
// Monday 18:00 for 10 weeks", or "every day 07:00 for the next 14 days"),
// creatable by a customer or by staff. This doc doesn't hold the bookings
// themselves — those are normal Booking docs tagged with this series' id
// — it exists only to remember the recurrence and to let someone cancel
// every remaining occurrence with a single link.
export interface BookingSeries {
  id: string
  clubId: string
  rinkId: string
  zoneId: string
  frequency: SeriesFrequency
  dayOfWeek: number // 0=Sun .. 6=Sat, derived from the first occurrence
  startTime: string
  durationMinutes: number

  name: string
  email: string
  phone: string

  cancellationToken: string
  tokenExpiresAt: Date

  createdAt: Date
}

// A staff/trainer-curated "who has the ice when" schedule for a standing
// team practice, course, or public-skating block — distinct from a
// customer's own self-service Booking (see CLAUDE.md's "Rink team
// schedule" section). Every entry always creates a REAL Booking (single)
// or BookingSeries (recurring) underneath via the exact same atomic
// createBooking/createBookingSeries transaction ice bookings already use
// — this doc is a thin, richer wrapper around that real reservation (team
// name, optional room), never a second source of truth for whether the
// ice is actually free. `teamName` is deliberately free text with no
// club-wide team registry behind it (see the CLAUDE.md rationale) —
// autocompleted client-side from previously-used names, not validated
// against anything.
export interface RinkScheduleEntry {
  id: string
  clubId: string
  rinkId: string
  zoneId: string
  teamName: string
  // Locker/changing room — optional, can be filled in later by editing
  // this same entry rather than needing the whole schedule re-entered.
  // When the entry is a match between two teams, `room` is the home
  // side's room and `awayRoom` the visiting side's — set both to show
  // them separately everywhere a room is displayed; leave `awayRoom`
  // unset for a normal single-team entry (training, public skating, ...).
  room?: string
  awayRoom?: string
  createdBy: string
  createdByName: string
  // The entry's first (or only) occurrence.
  date: string
  startTime: string
  durationMinutes: number
  // Exactly one of these is set, matching whether this entry is
  // recurring (points at the BookingSeries — see fetchSeriesBookings in
  // lib/bookings.ts for finding every real occurrence) or a single
  // occurrence (points at its one real Booking).
  seriesId?: string
  bookingId?: string
  // Per-occurrence room override for a recurring entry, keyed by that
  // occurrence's *current* Booking id — e.g. one Tuesday practice moves to
  // a different changing room while the rest of the series keeps using
  // `room`. Only ever needed for a `seriesId` entry: a single-occurrence
  // entry just edits `room` directly since there's only one booking to
  // begin with. See `rescheduleRinkScheduleOccurrence` (lib/rinkSchedule.ts)
  // — rescheduling an occurrence to a new date/time/rink/zone cancels its
  // old Booking and creates a new one, so this map is keyed by whichever
  // Booking id is current, not the occurrence's original one.
  occurrenceRooms?: Record<string, string>
  // Same per-occurrence override, for `awayRoom` — kept as its own map
  // rather than folding into occurrenceRooms since a given occurrence can
  // override just one side's room without touching the other.
  occurrenceAwayRooms?: Record<string, string>
  // Set (true) for a daily/weekly repeat with no end at all — "repeat
  // forever" — a genuinely different shape from the usual `seriesId`
  // (which always points at a bounded BookingSeries doc with a fixed
  // count/end date computed up front). A repeatForever entry has NO
  // BookingSeries doc — there's no fixed recurrence to describe — and
  // keeps only RINK_SCHEDULE_FOREVER_WINDOW (lib/rinkSchedule.ts) real
  // future occurrences alive at a time; `topUpForeverRinkScheduleEntries`
  // (functions/src/index.ts) creates more as old ones age past, so the
  // window never runs dry. `seriesId` is still set (occurrences share it,
  // same as a bounded series) and `frequency` records daily/weekly so
  // that job knows the interval between occurrences.
  repeatForever?: boolean
  frequency?: SeriesFrequency
  // A one-off entry created deliberately WITHOUT a real Booking behind it
  // — staff explicitly chose to write it into the schedule at its exact
  // day/time even though the ice is already occupied (another entry, or
  // every zone on that rink already taken), per an explicit "informatívna
  // udalosť" request. Neither `bookingId` nor `seriesId` is ever set on
  // an entry like this — fetchRinkScheduleOccurrences then has nothing to
  // fetch, so `date`/`startTime`/`durationMinutes`/`rinkId`/`zoneId` above
  // (normally just "how the entry was first set up," stale the moment a
  // real occurrence is edited — see fetchRinkScheduleOccurrences' own doc
  // comment) are the entry's ONLY source of truth here, and stay that way
  // forever since there's no occurrence to edit independently of them.
  // Deliberately NOT supported as a recurring series in this first pass —
  // a genuinely informational series would need its own, parallel way to
  // compute/edit individual occurrences (no Booking docs to derive them
  // from at all), a bigger piece of design left for later if asked for.
  isInformational?: boolean
  createdAt: Date
}

// A staff-curated "free ice available to rent" listing — the club
// previously tracked this by hand in an external spreadsheet (date, time
// range, rink, an occasional price/zone-restriction note like "len krajná
// tretina — 80 €"). Shown on the alternating TV board
// (RinkScheduleAlternatingBoardPage.tsx) AND, since this became the sole
// source of what the public `/book` page offers (see CLAUDE.md's "Free
// ice import becomes the public booking source" note), a FreeIceSlot IS
// now a real bookable slot — `zoneId` names exactly which zone a customer
// reserves, resolved by staff (the manual form's zone `<select>`) or by
// the Excel/CSV/TXT importer (`lib/excel.ts`'s `parseFreeIceWorkbook`,
// resolving a "Zona" cell like "krajná tretina"/"stredná tretina" against
// a real Zone the same way RinkScheduleImportPanel's "Ihrisko" column
// already does). Still NOT a reservation itself — it never touches
// bookings/slotLocks directly; a customer books it through the exact same
// public `createBooking` transaction every other `/book` reservation
// uses, so double-booking protection is unchanged. `note` stays a single
// free-text field for price/extra info (e.g. "80 €", "jednorazová akcia
// – 150 €") since there's still no structured price field anywhere in
// this app's data model (see the payment-scaffold note in CLAUDE.md).
export interface FreeIceSlot {
  id: string
  clubId: string
  rinkId: string
  zoneId: string
  date: string
  startTime: string
  endTime: string
  note?: string
  createdBy: string
  createdByName: string
  createdAt: Date
  // Weekly-repeating listing (see "Opakovať"/startFreeIceSlotRepeat in
  // lib/freeIceSlots.ts) — when set, this doc is one of exactly
  // FREE_ICE_REPEAT_OCCURRENCES live occurrences sharing `seriesId`, kept
  // rolling forward in time by the scheduled Cloud Function
  // rollFreeIceSlotSeries (functions/src/index.ts) rather than generated
  // as a long list up front: once an occurrence's date passes, the
  // function moves that same doc to a new date one interval past the
  // series' latest occurrence, so the series never runs out and never
  // accumulates stale rows either. A customer booking one occurrence
  // doesn't touch this doc at all — the real Booking is a separate doc,
  // see the FreeIceSlot doc comment above — so the repeat continues
  // regardless of whether any given week ends up rented.
  repeatWeekly?: boolean
  seriesId?: string
}

// A staff-created QR code that opens the phone's own dialer with a number
// prefilled (a `tel:` URI, see lib/qrcode.ts) rather than any app URL —
// AdminQrPanel.tsx's "QR kód na telefonické číslo" section. A club can
// create more than one (e.g. a different number per purpose — ice
// rentals, reception) and independently mark any subset of them to also
// appear on the striedačka TV board's footer (`showOnStriedacka`);
// RinkScheduleAlternatingBoardPage.tsx renders one small QR block per
// entry currently marked true, reading straight off this collection
// rather than a copy, same "no second source of truth" principle this
// app's other staff-curated listings (e.g. FreeIceSlot above) follow.
export interface PhoneQrCode {
  id: string
  clubId: string
  label: string
  phone: string
  showOnStriedacka: boolean
  createdBy: string
  createdByName: string
  createdAt: Date
}

// A short-lived QR an owner/superadmin can generate (AdminQrPanel.tsx)
// purely to exercise the physical ESP32 turnstile gate end to end
// (gateScanCheckIn, functions/src/gate.ts) without a real purchase or
// registration first. Unlike every real ticket/voucher/order type this
// app's gate already recognizes, scanning one of these NEVER marks it
// "used" — gateScanCheckIn's own branch for this collection is a plain
// read-and-compare, not a transaction that flips a status field — so the
// same code can be rescanned over and over while testing wiring/hardware.
// `expiresAt` keeps an old one from lingering as a permanent backdoor
// once testing is done; the owner can also just delete it outright.
export interface GateTestCode {
  id: string
  clubId: string
  token: string
  label?: string
  createdBy: string
  createdByName: string
  createdAt: Date
  expiresAt: Date
}

// A priced variant of a KioskProduct below (e.g. "Dospelí"/"Dieťa"/"S
// voucherom" for "Verejné korčuľovanie") — `id` is a stable per-variant key
// (not a Firestore doc id of its own; variants live inline on their
// product doc) so a KioskOrderLine can reference exactly which variant was
// bought even after the product's other variants are edited/reordered.
export interface KioskVariant {
  id: string
  name: string
  price: number
  // Loyalty program, Fáza 2 — both optional, unset reads as 0/"no
  // redemption rule" so an existing variant stays inert until an owner
  // explicitly sets these. `loyaltyPointsEarned` is awarded once per
  // purchase of this variant (not per euro spent — matches the explicit
  // "kávu = +1 bod" flat-rate model this was designed around, see
  // CLAUDE.md), scaled by the active happy-hour multiplier if any.
  // `loyaltyPointsPer10Percent` is how many points a customer spends for
  // each 10% off this variant's price — a 100%-off case ("free entry for
  // N points") is just this rule's own ×10 multiple, no separate field.
  loyaltyPointsEarned?: number
  loyaltyPointsPer10Percent?: number
}

// Self-service ticket catalog for the entrance kiosk tablet (see CLAUDE.md
// — a touch kiosk, one square tile per product, tap-to-pick-a-variant then
// quantity, card payment via a connected Stripe reader). Plain CRUD, no
// translations field (unlike Zone/Rink) — the kiosk is a fixed physical
// device at the venue, not something a visitor picks a language for, same
// "fixed kiosk copy" reasoning the TV boards' own Slovak-only strings
// already use elsewhere in this app.
export interface KioskProduct {
  id: string
  clubId: string
  name: string
  // Product photo shown on the kiosk tile in place of the generic ticket
  // icon (KioskPage.tsx/KioskItemBuyPage.tsx) — a Firebase Storage download
  // URL, set via AdminKioskPage.tsx's image upload. Unset means "no photo
  // yet", not a broken link — every display site falls back to the icon.
  imageUrl?: string
  // Whether buying ANY variant of this product entitles the customer to
  // physical entry through the ESP32 turnstile gate (gateScanCheckIn,
  // functions/src/gate.ts) — e.g. "Verejné korčuľovanie"/"Kurz
  // korčuľovania" should be true, while merchandise/concessions ("Čaj",
  // "Šiltovka", "Puk") must stay false. Missing/false is the safe default
  // (a product predating this field, or one an owner hasn't explicitly
  // marked, never opens the gate) — found necessary when a real test scan
  // of a plain kiosk purchase (a cup of tea) opened the gate exactly like
  // a real admission ticket would, since nothing anywhere previously
  // distinguished "this purchase includes entry" from "this purchase is
  // just a product". Snapshotted onto both KioskOrderLine (at cart-build
  // time, client-side, same trust level as every other order-line field
  // already is — see createKioskOrder) and CreditVoucher (server-side, at
  // voucher-creation time — see findKioskVariant/createVoucherDocsInTx in
  // functions/src/loyalty.ts) so the gate never has to re-derive it from
  // a possibly-since-changed catalog.
  grantsEntry?: boolean
  variants: KioskVariant[]
  active: boolean
  sortOrder: number
  createdBy: string
  createdByName: string
  createdAt: Date
}

export interface KioskOrderLine {
  productId: string
  productName: string
  variantId: string
  variantName: string
  unitPrice: number
  qty: number
  // Snapshotted from KioskProduct.grantsEntry when the line is added to
  // the cart (KioskPage.tsx) — see that field's own doc comment. Missing
  // (an order predating this field) reads as false, same safe default.
  grantsEntry?: boolean
}

// One kiosk purchase, possibly covering several different products/
// variants at once (the "Zobraziť objednávku" cart) — created `pending`
// by the kiosk itself before redirecting to Stripe Checkout, same
// create-then-pay shape as a TrainingRegistration's own `payment` object;
// only the Stripe webhook (functions/src/payments.ts) is ever allowed to
// flip `status` to 'paid' (see firestore.rules — no client-writable path
// for that field at all).
export interface KioskOrder {
  id: string
  clubId: string
  lines: KioskOrderLine[]
  totalAmount: number
  currency: 'EUR'
  status: 'pending' | 'paid'
  confirmationCode: string
  cancellationToken: string
  checkoutSessionId?: string
  // The Checkout Session's own hosted-page URL, stored so a short redirect
  // page (/kiosk/pay/:orderId, see KioskPayRedirectPage.tsx) can send a
  // customer's phone there without the QR itself having to encode the full
  // (very long, 200+ character) Stripe URL — a QR that dense turned out to
  // be unreliable to scan at a normal on-screen kiosk size, same lesson
  // already learned for the "striedačka" board's own QR (see CLAUDE.md).
  checkoutUrl?: string
  createdAt: Date
  paidAt?: Date
  checkedInAt?: Date
  checkedInBy?: string
  deliveryEmail?: string
}

// Role hierarchy (ice-rink admin duties only — see isTrainer below for the
// separate, orthogonal training-reservations track):
// - superadmin: full control, and the only role that can grant/revoke 'owner'
// - owner ("Club owner"): manages bookings/schedules, and can grant/revoke
//   'assistant' for their own club, plus grant/revoke isTrainer on anyone
//   but an owner/superadmin — but cannot touch owner/superadmin roles
// - assistant: manages bookings/schedules, cannot manage other staff
// - pending: a self-registered account with no ice-rink permissions yet,
//   awaiting an owner or superadmin to grant it a role
export type StaffRole = 'superadmin' | 'owner' | 'assistant' | 'pending'

export interface StaffUser {
  uid: string
  clubId: string
  email: string
  name: string
  role: StaffRole
  // Independent of `role` — an account can be e.g. role:'assistant' AND
  // isTrainer:true at once (one person doing both jobs). Manages only
  // their own training sessions/series/bundles and the attendance/
  // registrations on them; grants no ice-rink/club-settings/staff access
  // by itself. Distinct from isStaffMember() entirely (see firestore.rules)
  // rather than a variant of role.
  isTrainer?: boolean
  // Trainer-only profile shown on the public trainer directory
  // (/treningy/treneri) — meaningless when isTrainer isn't set.
  bio?: string
  photoUrl?: string
  // Distinguishes this trainer's sessions on the public calendar, where
  // several trainers can each have an independent entry at the same
  // date/time. Auto-assigned from a fixed palette at approval time;
  // editable later.
  calendarColor?: string
  // Set only while isTrainer isn't true yet AND the signup came through
  // the invite-code-gated trainer flow (see lib/trainerInvites.ts) — lets
  // the staff approval panel show "wants to become a trainer" instead of a
  // bare generic pending row, and lets the approve action set isTrainer
  // straight to true instead of the owner having to know to do that.
  // The generic self-signup (AdminSignupPage) never sets this field.
  pendingRole?: 'trainer'
  createdAt: Date
}

// ---------------------------------------------------------------------
// Loyalty program, Fáza 1: customer accounts. A regular customer (never
// the `staff` collection — a real login, but a fully separate identity
// from staff/trainers; one Firebase Auth uid can hold a `staff` doc, a
// `customers` doc, both, or neither) gets a real password-based account
// so the app can recognize "this is the same person" across visits — see
// CLAUDE.md's loyalty-program design notes. Deliberately opt-in: the
// existing anonymous booking flow is unchanged for anyone who doesn't
// register. `loyaltyPoints`/`credit` land in Fáza 2 — this phase only
// builds the identity (account + QR) they'll attach to.
export interface Customer {
  uid: string
  clubId: string
  email: string
  name: string
  phone: string
  // A short random number shown next to the QR as a manual-entry
  // fallback (e.g. if a QR won't scan) — generated client-side with no
  // uniqueness check against other customers, since `firestore.rules`
  // only lets a customer read their OWN doc, so a collision-check query
  // would always come back empty regardless of what already exists.
  // Random-8-digit collision risk is negligible at this club's scale; if
  // a real uniqueness guarantee is ever needed (e.g. a staff "find by
  // number" tool), generate it server-side instead.
  customerNumber: string
  // Loyalty program, Fáza 2. Both unset until the customer's first
  // transaction — not written at signup, so a Fáza 1 account (created
  // before these fields existed) reads the same as a brand-new one.
  // `loyaltyPoints` is a map (one key per domain — `arena` only for now,
  // `cafe` planned later, see Club.loyalty's own doc comment) since a
  // café balance and an Arena Sršňov balance are independent pools, never
  // combined. `credit` stays a flat number — unlike points, credit is
  // Arena-only by design (the café has no pre-paid wallet concept), so it
  // never needed the same per-domain split.
  //
  // Neither field is ever writable directly by the owning client — see
  // firestore.rules' `customers/{uid}` update rule, scoped to
  // `['name', 'phone']` only. Every change goes through an Admin-SDK
  // Cloud Function (functions/src/loyalty.ts) so a transaction is always
  // logged (`loyaltyTransactions`) and a balance can never be forged by a
  // crafted client write.
  loyaltyPoints?: { arena?: number }
  credit?: number
  createdAt: Date
  // ISO timestamp of when this account confirmed the registration-time
  // consent notice (CustomerSignupPage.tsx — see PrivacyConsentField.tsx)
  // — kept as proof the notice was actually shown and confirmed, not
  // read back anywhere in the UI. Unset on an account created before
  // this notice existed; nothing in this app currently re-prompts such
  // an account to catch up.
  termsAcceptedAt?: string
}

// Audit log entry for every loyalty balance change — written only by the
// Admin-SDK functions in functions/src/loyalty.ts, never directly by a
// client (see Customer.loyaltyPoints/credit's own doc comment). Also
// what a "pripísať/uplatniť body" admin action and a "poslať body/kredit"
// customer transfer both email a copy of to whoever's balance changed.
export interface LoyaltyTransaction {
  id: string
  clubId: string
  uid: string
  domain: 'arena' | 'cafe'
  type: 'earn' | 'redeem' | 'creditTopUp' | 'creditDraw' | 'transferIn' | 'transferOut'
  // Points for 'earn'/'redeem'/'transferIn'/'transferOut' when the
  // transfer moved points; EUR for 'creditTopUp'/'creditDraw' or a
  // credit transfer. Always positive — `type` alone says the direction.
  amount: number
  // uid of the staff member who performed a staff-side action (earn,
  // redeem, creditTopUp) — unset for a customer-initiated action
  // (creditDraw, a transfer either direction).
  staffUid?: string
  // For a transfer, the uid on the other side of it — unset otherwise.
  counterpartyUid?: string
  createdAt: Date
}

// A real, scannable entrance ticket — either drawn from a customer's
// pre-paid `credit` balance (see Customer.credit's own doc comment, Fáza
// 3C) or bought by card (Fáza 3B, via createVoucherCheckoutSession/the
// Stripe webhook) — either way the thing that actually expires and
// either gets used or refunds whatever it cost (credit only; a card
// charge is never auto-refunded on expiry, same as this app never
// refunds any other unused paid ticket). Created only by
// drawCreditVoucher or the Stripe webhook (both functions/src/loyalty.ts/
// payments.ts) — one doc per ticket (a purchase of several tickets
// creates several vouchers, each with its own QR), same "every ticket
// its own code, no group QR" rule the training/kiosk entrance scanners
// already enforce. `token` is
// the QR's real secret (same shape/strength as every other emailed
// cancel-link token in this app — see generateToken) — the doc id alone
// is not enough to act on it. `kioskVariantId`/`productName`/
// `variantName` tie a voucher back to the same priced ticket catalog the
// entrance kiosk already uses (KioskVariant) so there's exactly one place
// a ticket's price is ever set; the name fields are denormalized at draw
// time purely for display, since a KioskProduct can be renamed/deleted
// later without invalidating an already-drawn voucher's own record of
// what it was for.
export interface CreditVoucher {
  id: string
  clubId: string
  // 'guest' for a ticket bought with no loyalty account at all (see
  // VoucherOrder.guestEmail and createGuestVoucherCheckoutSession,
  // functions/src/loyalty.ts) — a plain placeholder, never a real
  // `customers/{uid}` doc, since there's no account to point at. Every
  // place that derefs `uid` into a customer lookup (expireCreditVouchers'
  // refund, point-earning) already tolerates a missing doc gracefully, so
  // this needed no changes there.
  uid: string
  // The ticket's real catalog price, always — even one made free via
  // `paidWithPoints` still records what it was actually worth, same
  // "amount is the value, not what changed hands" convention a loyalty
  // transaction's own `amount` already follows.
  amount: number
  kioskVariantId: string
  productName: string
  variantName: string
  // Snapshotted server-side from KioskProduct.grantsEntry at the moment
  // this voucher is created (findKioskVariant, functions/src/loyalty.ts)
  // — see that field's own doc comment. Missing (a voucher predating this
  // field) reads as false, same safe default.
  grantsEntry?: boolean
  token: string
  status: 'active' | 'used' | 'expired'
  // How this specific ticket was actually paid for — Fáza 3C only ever
  // produced 'credit' vouchers (missing reads as 'credit' for one drawn
  // before this field existed); Fáza 3B added 'card' (via
  // createVoucherCheckoutSession/the Stripe webhook) and the points-only
  // `paidWithPoints` case below, which can layer on top of EITHER.
  paymentMethod?: 'credit' | 'card'
  // True when this one ticket's `amount` was covered by a "fixed"
  // points redemption (see LoyaltyDomainConfig.redemptionFixed) instead
  // of credit/card — the credit/card charge for a draw with some free
  // tickets only ever covers the non-free ones. A "percent" redemption
  // instead discounts the whole purchase's total and never sets this.
  paidWithPoints?: boolean
  // Set once, by whichever path (staff QrScanPage.tsx, or the ESP32 gate
  // via gateScanCheckIn) scans it first — see firestore.rules' own
  // narrow staff-write rule for this pair, mirroring KioskOrder's
  // identical checkedInAt/checkedInBy shape.
  checkedInAt?: Date
  checkedInBy?: string
  expiresAt: Date
  createdAt: Date
  // Set only for a card-paid voucher (fulfillVoucherOrder, functions/src/
  // loyalty.ts) — points back at the VoucherOrder that produced it, so
  // KioskGuestTicketsPage.tsx (and, for a signed-in purchase, any future
  // "show my tickets right after paying" screen) can find every voucher a
  // single Stripe purchase produced via a plain public query
  // (creditVouchers is already fully publicly readable — see
  // firestore.rules), without needing to read the Admin-SDK-only
  // VoucherOrder doc itself. Unset for a credit-drawn voucher, which
  // already returns its own voucherIds synchronously to the caller with
  // no polling needed.
  voucherOrderId?: string
}

// A pending/paid card purchase of entrance vouchers — createVoucherCheckoutSession's
// own doc (functions/src/loyalty.ts), the card-payment sibling of
// drawCreditVoucher's direct credit path. Exists only because a Stripe
// Checkout Session can't itself hold this much structured state (and a
// webhook, the only thing allowed to ever mark it 'paid', needs a real
// doc to re-read rather than trusting its own event payload) — compare
// KioskOrder, which plays the exact same role for the kiosk's own
// anonymous card purchases. Never read by the customer directly; purely
// an internal handoff between the checkout-session creator and the
// webhook that finishes the purchase.
export interface VoucherOrder {
  id: string
  clubId: string
  // 'guest' for a no-account purchase (createGuestVoucherCheckoutSession)
  // — `guestEmail` below is the real delivery address in that case, since
  // there's no `customers/{uid}` doc to read one back from.
  uid: string
  guestEmail?: string
  kioskVariantId: string
  productName: string
  variantName: string
  quantity: number
  // The catalog price of ONE ticket — each resulting CreditVoucher's own
  // `amount` (its real value) is always this, regardless of how the
  // purchase as a whole was discounted.
  unitPrice: number
  // How many of `quantity` tickets a 'fixed' redemption makes free, or
  // the discount 'percent' redemption knocks off `totalAmount` — mutually
  // exclusive, see LoyaltyDomainConfig's own doc comment. Both unset
  // means no redemption was applied to this purchase.
  redemptionMode?: 'fixed' | 'percent'
  pointsRedeemed?: number
  freeTicketCount?: number
  discountPercent?: number
  // What's actually charged via Stripe — `quantity * price`, reduced by
  // whichever redemption (if any) applied.
  totalAmount: number
  status: 'pending' | 'paid'
  checkoutSessionId?: string
  paymentIntentId?: string
  createdAt: Date
  paidAt?: Date
}

// The card-payment way to top up one's own `credit` balance directly (no
// voucher/ticket involved at all) — "Kúpiť kredit kartou" under
// "Digitálne a online služby" on MyAccountPage.tsx. Admin-SDK only, same
// as VoucherOrder above: createCreditTopUpCheckoutSession
// (functions/src/loyalty.ts) writes it, the Stripe webhook's matching
// branch (functions/src/payments.ts) reads it back once payment
// succeeds and calls fulfillCreditTopUpOrder to actually credit the
// balance — never read by the client at all.
export interface CreditTopUpOrder {
  id: string
  clubId: string
  uid: string
  amount: number
  status: 'pending' | 'paid'
  checkoutSessionId?: string
  paymentIntentId?: string
  createdAt: Date
  paidAt?: Date
}

// A customer signup whose e-mail hasn't been verified yet — holds
// everything `customerSignup` collected (name/phone/customerNumber) so
// nothing is lost between "account created, verification e-mail sent"
// and "link clicked". Deliberately NOT a `customers` doc: the real
// customer record only comes into existence once verified (see
// AuthContext's onAuthStateChanged, which finalizes this into a real
// `Customer` doc — and deletes this one — the next time a verified
// user signs in with no `customers/{uid}` doc yet). Auto-deleted, Auth
// account included, after PENDING_CUSTOMER_SIGNUP_RETENTION_DAYS (7,
// functions/src/index.ts) if still unverified by then — but left alone
// if verified and just not yet finalized, since that's a real
// soon-to-be customer, not an abandoned signup.
export interface PendingCustomerSignup {
  uid: string
  clubId: string
  email: string
  name: string
  phone: string
  customerNumber: string
  createdAt: Date
  // Carried straight through to the real Customer doc once finalized —
  // see Customer.termsAcceptedAt's own doc comment.
  termsAcceptedAt: string
}

// ---------------------------------------------------------------------
// Training reservations (korčuľovanie) — a second, independent booking
// domain living in the same app/Firebase project/Auth as ice-rink
// bookings above, so staff share one login. See CLAUDE.md's "Training
// reservations" section for the full design rationale and the decisions
// this data model reflects.
// ---------------------------------------------------------------------

// Gates trainer self-registration (see AuthContext.signupTrainer) so
// accounts can't be created uncontrolled — an owner/superadmin generates
// one, hands it to a specific person, and it's consumed exactly once.
export interface TrainerInviteCode {
  id: string // the code itself, e.g. a generateToken() string
  clubId: string
  createdBy: string // uid of the owner/superadmin who generated it
  used: boolean
  usedBy?: string // uid of the staff doc created with this code
  usedAt?: Date
  createdAt: Date
}

export type TrainingFrequency = 'daily' | 'weekly'

// Metadata for a recurring series of independently-joinable training
// sessions (e.g. "every Tuesday 17:00") — each occurrence is still its
// own TrainingSession document with its own registrations/capacity;
// customers register per session, not once for the whole series. This is
// the "opakované tréningy" model, distinct from TrainingBundle below.
export interface TrainingSeries {
  id: string
  clubId: string
  trainerId: string
  trainerName: string
  title: string
  frequency: TrainingFrequency
  dayOfWeek?: number // 0=Sun..6=Sat, for weekly
  startTime: string
  durationMinutes: number
  capacity: number | null // null = unlimited
  cancellationCutoffHours: number
  createdAt: Date
}

// A "kurz"/"kemp" — a fixed bundle of pre-scheduled sessions where a
// participant registers ONCE and that single registration covers every
// session in the bundle (as opposed to TrainingSeries, where each
// occurrence needs its own registration). Capacity/waitlist is tracked
// once, on the bundle itself, not per session.
export interface TrainingBundle {
  id: string
  clubId: string
  trainerId: string
  trainerName: string
  title: string // e.g. "Krasokorčuliarsky kurz jeseň 2026" / "Letný kemp"
  capacity: number | null
  confirmedCount: number // maintained atomically in a transaction
  cancellationCutoffHours: number
  // Per-adult price for one registration, set by the trainer at creation —
  // see the "Subscription / paid add-on modules"-adjacent payment scaffold
  // note in CLAUDE.md. Unset = free. Only actually charged (payment written
  // onto the registration) once Club.paymentsEnabled is true — today that
  // flag stays off, so this is data ready for later, not an active price.
  price?: number
  // Per-child price — unset means a child is charged the same as `price`
  // (no distinction at all), additive to the plain single-price scaffold
  // above rather than replacing it. See TrainingRegistration.childCount.
  childPrice?: number
  // A one-off promotional discount (0-100), e.g. a club running "50% off"
  // for one specific course — applied to both `price` and `childPrice`
  // alike at charge time (registerForBundle). Unset/0 = no discount.
  discountPercent?: number
  createdAt: Date
}

// One real, physical training hour on the calendar — whether standalone,
// part of a TrainingSeries, or part of a TrainingBundle. Never reserves
// ice/zone time itself — the trainer is assumed to already have the ice
// booked separately (see CLAUDE.md).
export interface TrainingSession {
  id: string
  clubId: string
  // Unset while status is 'unassigned' — created without a trainer name
  // via Excel import, waiting for any approved trainer to claim it. Public
  // registration is only possible once a trainer has claimed it.
  trainerId?: string
  trainerName?: string
  date: string // "2026-08-15"
  startTime: string
  durationMinutes: number
  // null = unlimited (no waitlist ever triggers). Denormalized from the
  // owning TrainingBundle when bundleId is set, since capacity there is
  // shared across every session in the bundle.
  capacity: number | null
  confirmedCount: number // maintained atomically in a transaction
  // Per-session self-cancel cutoff, set by the trainer — not a single
  // club-wide constant like ice bookings' CANCELLATION_CUTOFF_HOURS.
  cancellationCutoffHours: number
  // Mutually exclusive: a session belongs to at most one of these.
  seriesId?: string
  bundleId?: string
  status: 'unassigned' | 'active' | 'cancelled'
  // Confirmed by an assistant/owner/superadmin on the ice-attendance
  // checklist page — marks that the assigned trainer was physically
  // present for this scheduled session, independent of customer
  // attendance (see TrainingRegistration.attendance). Purely a
  // payroll-support record for the owner; unset = not yet confirmed
  // either way, not "trainer was absent".
  trainerPresentConfirmed?: boolean
  // Per-adult price for a standalone/series session, set by the trainer at
  // creation — see TrainingBundle.price for the full rationale (same
  // "ready but not active until Club.paymentsEnabled" scaffold).
  price?: number
  // See TrainingBundle.childPrice.
  childPrice?: number
  // See TrainingBundle.discountPercent.
  discountPercent?: number
  createdAt: Date
}

// One per attendeeCount on a registration — its own QR code, scannable and
// checkable-in independently of the others in the same registration (e.g.
// an adult's ticket and a child's ticket on the same family registration).
// `label` reflects the adultCount/childCount split captured at registration
// time (see TrainingRegistration.adultCount/childCount) — 'person' when no
// split was collected (a free event, or a registration made before this
// field existed). `id` is just an index unique within the registration
// (stringified), not a secret — the cancellationToken already embedded in
// the ticket's QR URL is what proves legitimate possession.
export interface RegistrationTicket {
  id: string
  label: 'adult' | 'child' | 'person'
}

// A customer's (no-login) registration for one specific TrainingSession —
// used for standalone sessions and for each occurrence of a TrainingSeries.
// Same shape/lifecycle as Booking above by design (atomic capacity check,
// pending-confirm-by-email anti-typo window, soft cancel, secure tokens).
export interface TrainingRegistration {
  id: string
  clubId: string
  sessionId: string
  trainerId: string // denormalized for display/queries
  date: string
  startTime: string
  durationMinutes: number

  name: string
  email: string
  phone: string

  confirmationCode: string
  cancellationToken: string
  tokenExpiresAt: Date
  startAtUtc?: Date

  status: 'pending' | 'confirmed' | 'waitlist' | 'cancelled' | 'expired'
  pendingExpiresAt?: Date
  waitlistPosition?: number
  // Set by the trainer/assistant on the session's own check-in screen —
  // the trainer sees this participant's name and confirmationCode
  // together (not anonymized).
  attendance?: { checkedIn: boolean; checkedInAt?: Date; checkedInBy?: string }
  // One ticket per attendeeCount, generated at registration time — see
  // RegistrationTicket. Unset on a registration made before this feature
  // existed; callers fall back to the whole-registration `attendance`
  // field above in that case (see QrScanPage.tsx).
  tickets?: RegistrationTicket[]
  // Per-ticket check-in, keyed by RegistrationTicket.id — additive to
  // `attendance` above, not a replacement: scanning one person's own QR
  // marks just that entry here AND (if not already set) flips the
  // whole-registration `attendance.checkedIn` too, so the existing
  // roster/report views ("did this family show up") keep working
  // unchanged while QR scanning becomes per-person. See
  // markSessionTicketCheckIn in lib/training.ts.
  ticketCheckIns?: Record<string, { checkedIn: boolean; checkedInAt?: Date; checkedInBy?: string }>
  // Captured from the registrant's browser at signup so a later automatic
  // waitlist promotion (no browser session to read from) still emails
  // them in their own language. Unset on registrations from before this
  // field existed — callers fall back to 'sk'.
  language?: SupportedLanguage
  // How many people this one registration/QR covers (e.g. a family of 5
  // registering together for a skating session) — defaults to 1 when
  // unset (a registration from before this field existed). Unlike
  // Booking.attendeeCount, this DOES affect capacity: registerForSession
  // reserves/releases this many spots on the session's confirmedCount, not
  // always exactly 1 — see lib/training.ts.
  attendeeCount?: number
  // The adult/child breakdown behind attendeeCount, only ever collected
  // when the session has a price (see TrainingSession.price/childPrice) —
  // a free event still just asks for a plain headcount, with no reason to
  // tell adults and children apart. Unset on a registration made before
  // this field existed, or on a free event: callers that need a number
  // should treat the whole attendeeCount as "adult" in that case, since
  // there's nothing to split. adultCount + childCount === attendeeCount
  // whenever both are set.
  adultCount?: number
  childCount?: number
  // Set only when Club.paymentsEnabled is true and the session/bundle has
  // a price — amount is (price * adultCount + childPrice * childCount),
  // discounted by discountPercent if set, falling back to the simpler
  // price * attendeeCount when adultCount/childCount aren't tracked (see
  // registerForSession). See TrainingBundle.price.
  payment?: Payment

  createdAt: Date
  cancelledAt?: Date
}

// A customer's (no-login) registration for an entire TrainingBundle at
// once — covers every session the bundle contains. Attendance is still
// tracked per real session (see attendanceBySession), since someone
// enrolled in a 10-session course can still miss individual sessions.
export interface TrainingBundleRegistration {
  id: string
  clubId: string
  bundleId: string
  trainerId: string

  name: string
  email: string
  phone: string

  confirmationCode: string
  cancellationToken: string
  tokenExpiresAt: Date

  status: 'pending' | 'confirmed' | 'waitlist' | 'cancelled' | 'expired'
  pendingExpiresAt?: Date
  waitlistPosition?: number
  attendanceBySession?: Record<string, { checkedIn: boolean; checkedInAt?: Date; checkedInBy?: string }>
  // See TrainingRegistration.tickets — same ticket identities (adult/child/
  // person) are shared across every session in the bundle, since it's the
  // same enrolled people throughout; only the check-in STATE is per
  // session (below), matching attendanceBySession's own per-session shape.
  tickets?: RegistrationTicket[]
  // Per-ticket check-in, keyed by sessionId then RegistrationTicket.id —
  // bundle sibling of TrainingRegistration.ticketCheckIns, additive to
  // attendanceBySession the same way.
  ticketCheckInsBySession?: Record<string, Record<string, { checkedIn: boolean; checkedInAt?: Date; checkedInBy?: string }>>
  // See TrainingRegistration.language.
  language?: SupportedLanguage
  // See TrainingRegistration.attendeeCount — same meaning, scoped to the bundle's own confirmedCount.
  attendeeCount?: number
  // See TrainingRegistration.adultCount/childCount.
  adultCount?: number
  childCount?: number
  // See TrainingRegistration.payment.
  payment?: Payment

  createdAt: Date
  cancelledAt?: Date
}

// A participant who shows up to a specific session without having
// registered beforehand — an informal log, deliberately kept available
// for people who don't use the app. No email is sent; never touches
// TrainingRegistration or a session's confirmedCount.
export interface TrainingWalkIn {
  id: string
  clubId: string
  sessionId: string
  name: string
  notes?: string
  checkedInAt: Date
  addedBy: string // uid of the assistant/trainer who logged it
}

// A trainer showing up to use the ice without any booked
// session/reservation in the system — a club-oversight tool (catching
// unauthorized private lessons on club ice), logged by an assistant.
// Deliberately NOT visible to the trainer themselves, only to
// owner/superadmin — see firestore.rules.
export interface TrainerIceLogEntry {
  id: string
  clubId: string
  // Unset when the assistant typed a name that doesn't match any
  // registered trainer account (e.g. a guest/private coach) — logging by
  // name alone shouldn't require the trainer to have signed up first.
  trainerId?: string
  trainerName: string
  date: string
  // Defaults to the current local time when the logging form is opened —
  // the assistant is logging ice use they're witnessing right now, not a
  // past event.
  time?: string
  notes?: string
  loggedBy: string // uid of the assistant who logged it
  loggedAt: Date
}

// Audit log of generated attendance/booking exports, so a past report can
// be re-downloaded without regenerating it — owner/superadmin only.
export interface TrainingReportHistory {
  id: string
  clubId: string
  generatedBy: string
  generatedAt: Date
  dateFrom: string
  dateTo: string
  trainerIds?: string[] // unset = all trainers
  format: 'xlsx' | 'csv'
  filename: string
}

// A quickly-planned tournament (see CLAUDE.md's "Tournaments" section) —
// just a name; the real content is its TournamentMatch docs. Kept
// separate so several matches sharing a name/date range can be managed
// or deleted together.
export interface Tournament {
  id: string
  clubId: string
  name: string
  createdBy: string // uid of the trainer/assistant/owner/superadmin who created it
  createdByName: string
  // Points awarded for a group-stage win, set once at creation
  // (TournamentCreatePage.tsx) — draw/loss stay the standard 1/0, only the
  // win value is configurable since a club may run a different scale.
  // Unset (a tournament created before this field existed) falls back to
  // 3 wherever it's read, the common "3 points for a win" convention.
  pointsForWin?: number
  // Which schedule-generation system this tournament uses — chosen once
  // at creation time (TournamentCreatePage.tsx) so the trainer only ever
  // sees the one relevant generator on the tournament's own page, instead
  // of all three at once. Unset means the tournament predates this field
  // (created before the dropdown existed) — TournamentDetailPage.tsx
  // falls back to showing all three generators for those, same as
  // before this feature shipped.
  format?: 'roundRobin' | 'knockout' | 'groups'
  // A short numeric code (e.g. "2016") resolving to this tournament's TV
  // screen via the public /tv/:code redirect — see lib/tournaments.ts's
  // ensureTournamentTvCode/fetchTournamentByTvCode. Typing a long Firestore
  // id on a TV remote is impractical, so this is the thing actually shown
  // to staff to key in on the TV's browser instead of the full URL/QR.
  // Lazily generated on first visit to TournamentDetailPage.tsx rather
  // than at creation time, so a tournament from before this field existed
  // still gets one the next time its detail page loads.
  tvCode?: string
  createdAt: Date
}

// A team entered into a tournament — added manually or via Excel import
// (see lib/excel.ts's parseTeamsWorkbook). Names must be unique within a
// tournament (case-insensitive, enforced in lib/tournaments.ts's
// createTournamentTeam) since later phases reference teams by identity
// to auto-generate schedules/brackets — a silent duplicate would make
// that ambiguous.
export interface TournamentTeam {
  id: string
  tournamentId: string
  clubId: string
  name: string
  // Manual seeding order (1-based) for bracket/group draw — unset until
  // a later phase's seeding UI sets it; random draw doesn't need it.
  seed?: number
  // Fáza D group-stage label (e.g. "A", "B") — set by setTeamGroups when a
  // trainer generates a "groups + play-off" schedule; unset for a
  // tournament using round-robin or knockout alone.
  groupId?: string
  createdAt: Date
}

// A not-yet-known opponent on an imported placement/play-off match — see
// TournamentMatch.teamAPlaceholder/teamBPlaceholder and
// lib/tournaments.ts's resolveMatchPlaceholder.
export type MatchTeamPlaceholder =
  | { kind: 'groupRank'; groupId: string; rank: number }
  | { kind: 'winnerOf'; label: string }
  | { kind: 'loserOf'; label: string }

// One scheduled match. Reuses DivisionMode (full/half/third) for
// `format` — a trainer picks how the rink is divided for this time slot
// exactly like the ice-booking zone system, so a "third" format lets up
// to 3 matches run in parallel, one per third-zone.
export interface TournamentMatch {
  id: string
  tournamentId: string
  clubId: string
  date: string
  startTime: string
  durationMinutes: number
  teamA: string
  teamB: string
  // Set when this match was auto-generated from the tournament's
  // TournamentTeam roster (round-robin/knockout/groups) — unset for a
  // manually-added free-text match, which only ever had names typed in.
  teamAId?: string
  teamBId?: string
  // Which generated time-slot this belongs to (0-based) — round-robin
  // and later knockout/groups phases use this purely for display
  // grouping, not for any advancement logic.
  round?: number
  // Which generation algorithm produced this match — lets a tournament
  // that combines schemas (Fáza D's groups + playoff) tell its group-stage
  // matches ('groups') apart from its playoff bracket ('groupsPlayoff'),
  // and both apart from a standalone 'roundRobin'/'knockout' tournament.
  // Unset for a manually-added free-text match.
  schema?: 'roundRobin' | 'knockout' | 'groups' | 'groupsPlayoff'
  // Fáza D only — which group ("A", "B", ...) this match's pair belongs
  // to. Set only when schema === 'groups'; a 'groupsPlayoff' match has no
  // group of its own since it mixes teams that advanced from different
  // groups.
  groupId?: string
  // Stable 1-based identifier within the bracket, assigned at generation
  // time in bracket-position order — used for "Winner of Match #N"
  // placeholder labels on a later round's not-yet-decided slot. Knockout
  // only; round-robin matches don't need it.
  matchNumber?: number
  // True for an auto-resolved "bye" pairing (one real team, one empty
  // bracket slot) — decided immediately at generation time with no real
  // match played, no ice blocked.
  isBye?: boolean
  // Live match-day state — unset means "not started" (every match created
  // before this field existed, or one whose result was recorded the old
  // one-shot way, without ever going through the live-control panel).
  // 'live' is written by setMatchStatus when staff start it; the score is
  // then updated in place via updateLiveMatchScore with no validation, no
  // draw check and no auto-advance, since a game in progress can be tied.
  // 'finished' is only ever written together with a real score, by
  // setTournamentMatchResult/setPlainMatchResult — see lib/tournaments.ts's
  // deriveMatchState for how a UI should read this alongside scoreA/
  // scoreB/winnerTeamId to cover matches finished the old way too.
  status?: 'scheduled' | 'live' | 'finished'
  // Set once a knockout match is decided (played, or a bye) — the
  // winning team's id, used to auto-advance them into nextMatchId.
  winnerTeamId?: string
  scoreA?: number
  scoreB?: number
  // Which match this one's winner advances into, and which of its two
  // slots — set at bracket-generation time for every non-final knockout
  // match (see createKnockoutBracket in lib/tournaments.ts).
  nextMatchId?: string
  nextMatchSlot?: 'A' | 'B'
  // Set for a placement/play-off row imported before the referenced
  // result is known (see lib/excel.ts's parseTournamentMatchesWorkbook
  // and CLAUDE.md's "Bulk match-schedule import" section) — e.g. an
  // away-tournament poster's "o 9.-10. miesto, A5-B5" row, whose real
  // opponents only exist once the group stage (or another match) is
  // decided. `teamA`/`teamB` always hold a literal fallback string (e.g.
  // "A5") shown until lib/tournaments.ts's resolveMatchPlaceholder can
  // substitute the real, current name — this never happens for a normal
  // match with already-known teams, so both are unset there.
  teamAPlaceholder?: MatchTeamPlaceholder
  teamBPlaceholder?: MatchTeamPlaceholder
  // A short reference code (e.g. "SF1") another match's `winnerOf`/
  // `loserOf` placeholder can point to. Only meaningful alongside one of
  // the placeholder fields above or another match referencing this one.
  label?: string
  format: DivisionMode
  // 'rink' = played on this club's own ice (rinkId/zoneId set); 'other' =
  // a different venue entirely (e.g. a hokejbal/football pitch this club
  // doesn't manage a calendar for) — venueName set instead, no
  // rink/zone/blocking concept applies.
  location: 'rink' | 'other'
  rinkId?: string
  zoneId?: string
  venueName?: string
  // Only meaningful when location === 'rink' — whether this match's
  // rink/zone/time was atomically reserved via the same booking
  // mechanism customers use (see lib/tournaments.ts), so it can't be
  // double-booked from the public /book page. A trainer can leave this
  // off to keep the slot open to the public, e.g. when ice is already
  // secured outside the app for this tournament.
  blocksIce: boolean
  bookingId?: string // set when blocksIce created a real Booking doc
  createdBy: string
  createdAt: Date
}

// ---------------------------------------------------------------------
// Cognitive training ("Kognitívny tréning") — players solve tasks shown
// on a TV during physical exercise; the trainer sees the correct answer
// on their phone and records results. Players never have an account
// anywhere in this app — same as TrainingWalkIn, they're identified by a
// plain free-text name the trainer types in, not a login.
//
// A "game" is a self-contained plugin, not a built-in concept: adding one
// means registering a generator (functions/src/cognitiveGames/registry.ts
// — pure, dependency-free TS, since it must run inside the
// startCognitiveSession Cloud Function) and a matching frontend module
// (src/cognitiveTraining/gameRegistry.ts — config form + TV/trainer
// renderers) under the same gameId. Neither registry, nor this file, nor
// the session/sync engine below ever needs to change to add a new game.
// ---------------------------------------------------------------------

// One phase of a generated exercise plan — either a task to solve or a
// rest/pause between tasks. `content` is whatever a game's TV/trainer
// renderer needs to display the task itself (shape is entirely up to the
// game — e.g. the demo game's content is `{ number: 14 }`); deliberately
// NEVER includes the correct answer — see CognitiveSessionAnswers below
// for why that has to live in a separate, privately-readable document
// rather than just another field here (Firestore security rules can't
// restrict which FIELDS of a public document are readable, only whether
// the whole document is readable at all).
export interface CognitivePhase {
  index: number
  type: 'task' | 'pause'
  durationMs: number
  content: unknown // unused/omitted for a 'pause' phase
}

// A single run of one game, created by a trainer. Publicly readable (the
// TV has no login) but — critically — never carries a correct answer
// anywhere on it; see CognitiveSessionAnswers.
//
// `pairingCode` only identifies the CURRENTLY ACTIVE session, not a
// standing pairing — re-paired per exercise (fetchCognitiveSessionByCode
// only ever matches a 'draft'/'started' session), per explicit product
// direction: simpler than a persistent TV-to-trainer pairing that outlives
// a single exercise, and "all devices get the start signal at once" (the
// shared startAt below) doesn't actually need one.
export interface CognitiveSession {
  id: string
  clubId: string
  trainerId: string
  gameId: string
  // Whatever shape that gameId's generator config form produces —
  // intentionally untyped here since it's entirely game-specific.
  config: Record<string, unknown>
  pairingCode: string
  // 'draft': created (game+config chosen), not started yet, no plan.
  // 'started': startCognitiveSession ran — phases/startAt are set and
  // every device now runs purely off its own clock, no further writes
  // needed for the exercise to play out correctly (resilient to a
  // mid-exercise connectivity drop, per the stadium-wifi requirement).
  // 'finished': totalDurationMs has elapsed since startAt.
  // 'cancelled': the trainer stopped it early (endedAt set).
  status: 'draft' | 'started' | 'finished' | 'cancelled'
  // Set together, only once, when the trainer presses Start.
  phases?: CognitivePhase[]
  // The server-chosen instant (now + COGNITIVE_COUNTDOWN_MS) every
  // connected device counts down to and then starts phase 0 from — not
  // each device's own "now", precisely so a weak/dropped connection after
  // this point can't desync the countdown or the exercise itself.
  startAt?: Date
  totalDurationMs?: number
  // Set if the trainer ends the exercise before totalDurationMs elapses.
  endedAt?: Date
  createdAt: Date
}

// The correct answer for each phase of a CognitiveSession's plan — a
// SEPARATE document (same id as its session) specifically so firestore.rules
// can make it readable only by the owning trainer/staff while the session
// doc itself stays public for the TV. `answers[i].index` lines up with
// `CognitiveSession.phases[i].index`.
export interface CognitiveSessionAnswers {
  id: string
  trainerId: string // denormalized for the ownership check in firestore.rules
  answers: { index: number; correctAnswer: unknown }[]
}

// A trainer's recorded result for one player in one session — deliberately
// minimal for this pass (per-task correct/incorrect only). `playerName` is
// plain free text (no club-wide player registry, same reasoning
// RinkScheduleEntry.teamName and TrainerIceLogEntry.trainerName already
// use), autocompleted client-side from previously-used names.
export interface CognitiveResult {
  id: string
  clubId: string
  sessionId: string
  playerName: string
  perTask: { index: number; correct: boolean }[]
  createdAt: Date
}
