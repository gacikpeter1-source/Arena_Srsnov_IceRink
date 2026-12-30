import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { db, functions, storage } from './firebase'
import { KioskOrder, KioskOrderLine, KioskProduct, KioskVariant } from '@/types'
import { generateConfirmationCode, generateToken } from './utils'

// Plain CRUD for the entrance kiosk's product catalog — see KioskProduct in
// src/types/index.ts. Same shape/conventions as lib/freeIceSlots.ts (a
// small staff-curated collection with no transaction/lock semantics of its
// own), but writes are owner/superadmin-only (firestore.rules), not every
// ice-rink staff role.

export interface KioskVariantInput {
  name: string
  price: number
}

export interface KioskProductFields {
  name: string
  // Set to a fresh upload's URL (see uploadKioskProductImage below), left
  // unset to keep whatever's already there (update) / have none (create),
  // or explicitly `null` to clear an existing one — updateKioskProduct
  // tells these apart (see its own comment).
  imageUrl?: string | null
  // See KioskProduct.grantsEntry's own doc comment — whether this product
  // opens the entrance gate. Always written explicitly (never omitted),
  // unlike imageUrl's three-state semantics, since this is a plain toggle
  // with no "leave untouched" case.
  grantsEntry: boolean
  variants: KioskVariantInput[]
  active: boolean
  sortOrder: number
}

// Storage path is keyed by a fresh random id, deliberately NOT the product
// doc's own id — the product doc doesn't exist yet at create time (see
// AdminKioskPage.tsx's submit handler: the image uploads first, then its
// URL is included in the same createKioskProduct call), so there's no id
// to key off yet. Re-uploading (replacing an existing photo) likewise just
// gets its own fresh path rather than overwriting the old blob in place —
// the old one is left behind as a harmless orphan, same "orphaned data
// left in place" precedent this app already accepts elsewhere (old
// divisionRules docs, stale occurrenceRooms keys, ...).
export async function uploadKioskProductImage(clubId: string, file: File): Promise<string> {
  const path = `kiosk-products/${clubId}/${generateToken(16)}`
  const fileRef = ref(storage, path)
  await uploadBytes(fileRef, file, { contentType: file.type })
  return getDownloadURL(fileRef)
}

// Variant ids only ever need to be stable and unique within their own
// product doc (never queried on, never a Firestore doc id) — a short
// random string is enough, no crypto-strength token needed here.
function generateVariantId(): string {
  return Math.random().toString(36).slice(2, 10)
}

function withVariantIds(variants: KioskVariantInput[]): KioskVariant[] {
  return variants.map((v) => ({ id: generateVariantId(), name: v.name, price: v.price }))
}

export async function fetchKioskProducts(clubId: string): Promise<(KioskProduct & { id: string })[]> {
  const snap = await getDocs(query(collection(db, 'kioskProducts'), where('clubId', '==', clubId)))
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }) as KioskProduct & { id: string })
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

export async function createKioskProduct(
  input: KioskProductFields & { clubId: string; createdBy: string; createdByName: string }
): Promise<string> {
  const docRef = doc(collection(db, 'kioskProducts'))
  await setDoc(docRef, {
    clubId: input.clubId,
    name: input.name,
    ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
    grantsEntry: input.grantsEntry,
    variants: withVariantIds(input.variants),
    active: input.active,
    sortOrder: input.sortOrder,
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    createdAt: serverTimestamp()
  })
  return docRef.id
}

// Variants are always replaced wholesale (the edit form re-submits the
// whole list) — a variant kept from before keeps re-using its own id only
// because the caller is expected to pass existing KioskVariant objects
// through unchanged for rows it didn't touch; a brand-new row has no id
// yet (editable: string | undefined on the form state) and gets a fresh
// one here.
export async function updateKioskProduct(
  id: string,
  fields: {
    name: string
    // Omit entirely to leave the existing photo (or lack of one)
    // untouched, a string for a freshly-uploaded replacement, or `null` to
    // clear it (deleteField()) — AdminKioskPage.tsx only ever sends one of
    // the latter two when the image actually changed in this edit.
    imageUrl?: string | null
    grantsEntry: boolean
    variants: (KioskVariant | KioskVariantInput)[]
    active: boolean
    sortOrder: number
  }
): Promise<void> {
  const variants: KioskVariant[] = fields.variants.map((v) =>
    'id' in v && v.id ? v : { id: generateVariantId(), name: v.name, price: v.price }
  )
  await updateDoc(doc(db, 'kioskProducts', id), {
    name: fields.name,
    ...(fields.imageUrl !== undefined ? { imageUrl: fields.imageUrl === null ? deleteField() : fields.imageUrl } : {}),
    grantsEntry: fields.grantsEntry,
    variants,
    active: fields.active,
    sortOrder: fields.sortOrder
  })
}

export async function setKioskProductActive(id: string, active: boolean): Promise<void> {
  await updateDoc(doc(db, 'kioskProducts', id), { active })
}

export async function deleteKioskProduct(id: string): Promise<void> {
  await deleteDoc(doc(db, 'kioskProducts', id))
}

// ---------------------------------------------------------------------
// Kiosk orders (the customer-facing "select tiles -> pay" flow,
// KioskPage.tsx) — see KioskOrder in src/types/index.ts. Real-money
// payment is handled the same way as training registrations: this module
// only ever creates the 'pending' order doc; createKioskCheckoutSession/
// stripeWebhook (functions/src/payments.ts) are the only things that ever
// move it to 'paid'.
// ---------------------------------------------------------------------

export async function createKioskOrder(input: { clubId: string; lines: KioskOrderLine[] }): Promise<string> {
  const docRef = doc(collection(db, 'kioskOrders'))
  await setDoc(docRef, {
    clubId: input.clubId,
    lines: input.lines,
    totalAmount: input.lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0),
    currency: 'EUR',
    status: 'pending',
    confirmationCode: generateConfirmationCode(),
    cancellationToken: generateToken(),
    createdAt: serverTimestamp()
  })
  return docRef.id
}

export async function fetchKioskOrder(id: string): Promise<(KioskOrder & { id: string }) | null> {
  const snap = await getDoc(doc(db, 'kioskOrders', id))
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as KioskOrder & { id: string }) : null
}

// Staff phone-camera fallback check-in (QrScanPage.tsx) for when the ESP32
// turnstile hardware is down — see gateScanCheckIn's own kiosk branch
// (functions/src/gate.ts) for the primary path. A whole order is always
// checked in as one unit, same as that path.
export async function markKioskOrderCheckIn(orderId: string, checkedInBy: string): Promise<void> {
  await updateDoc(doc(db, 'kioskOrders', orderId), { checkedInAt: serverTimestamp(), checkedInBy })
}

interface CreateKioskCheckoutSessionInput {
  clubId: string
  orderId: string
  appOrigin: string
  // Set when the customer will complete Checkout on their OWN phone (a QR
  // scanned off the kiosk tablet) rather than the tablet redirecting
  // itself — tags the session's success/cancel URLs with `&src=phone` so
  // KioskPage.tsx knows not to offer "Vytlačiť" when /kiosk loads again on
  // that phone (no printer next to it).
  viaPhone?: boolean
}

const createKioskCheckoutSessionCallable = httpsCallable<CreateKioskCheckoutSessionInput, { url: string }>(
  functions,
  'createKioskCheckoutSession'
)

export async function createKioskCheckoutSession(input: CreateKioskCheckoutSessionInput): Promise<string> {
  const result = await createKioskCheckoutSessionCallable(input)
  return result.data.url
}

interface SendKioskOrderEmailInput {
  clubId: string
  orderId: string
  email: string
  appOrigin: string
}

const sendKioskOrderEmailCallable = httpsCallable<SendKioskOrderEmailInput, { ok: true }>(functions, 'sendKioskOrderEmail')

export async function sendKioskOrderEmail(input: SendKioskOrderEmailInput): Promise<void> {
  await sendKioskOrderEmailCallable(input)
}
