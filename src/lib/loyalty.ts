import { collection, doc, getDocs, query, serverTimestamp, updateDoc, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from './firebase'

// Thin wrappers around the Admin-SDK callables in functions/src/loyalty.ts
// — see Customer.loyaltyPoints/credit's own doc comment in src/types/
// index.ts for why these can't just be direct Firestore writes.

type Domain = 'arena' | 'cafe'

interface BalanceResult {
  newBalance: number
}

const addLoyaltyPointsCallable = httpsCallable<
  { clubId: string; customerNumber: string; amount: number; domain: Domain },
  BalanceResult
>(functions, 'addLoyaltyPoints')

export async function addLoyaltyPoints(clubId: string, customerNumber: string, amount: number, domain: Domain): Promise<number> {
  const result = await addLoyaltyPointsCallable({ clubId, customerNumber, amount, domain })
  return result.data.newBalance
}

const redeemLoyaltyPointsCallable = httpsCallable<
  { clubId: string; customerNumber: string; amount: number; domain: Domain },
  BalanceResult
>(functions, 'redeemLoyaltyPoints')

export async function redeemLoyaltyPoints(clubId: string, customerNumber: string, amount: number, domain: Domain): Promise<number> {
  const result = await redeemLoyaltyPointsCallable({ clubId, customerNumber, amount, domain })
  return result.data.newBalance
}

const topUpCreditCallable = httpsCallable<{ clubId: string; customerNumber: string; amount: number }, BalanceResult>(
  functions,
  'topUpCredit'
)

export async function topUpCredit(clubId: string, customerNumber: string, amount: number): Promise<number> {
  const result = await topUpCreditCallable({ clubId, customerNumber, amount })
  return result.data.newBalance
}

const transferCreditCallable = httpsCallable<{ clubId: string; recipientEmail: string; amount: number }, BalanceResult>(
  functions,
  'transferCredit'
)

// "Previesť kredit" under "Digitálne a online služby" (MyAccountPage.tsx)
// — sends some of the signed-in customer's own credit to another
// customer of the same club, identified by e-mail. Returns the SENDER's
// own new balance; the recipient's balance isn't this caller's business.
export async function transferCredit(clubId: string, recipientEmail: string, amount: number): Promise<number> {
  const result = await transferCreditCallable({ clubId, recipientEmail, amount })
  return result.data.newBalance
}

const createCreditTopUpCheckoutSessionCallable = httpsCallable<{ clubId: string; amount: number; appOrigin: string }, { url: string }>(
  functions,
  'createCreditTopUpCheckoutSession'
)

// "Kúpiť kredit kartou" — redirects to Stripe Checkout for a flat euro
// amount, credited directly to `credit` once paid (no voucher/ticket
// involved at all, unlike payForVoucherByCard above).
export async function payForCreditTopUpByCard(clubId: string, amount: number): Promise<void> {
  const result = await createCreditTopUpCheckoutSessionCallable({ clubId, amount, appOrigin: window.location.origin })
  window.location.href = result.data.url
}

// Fáza 3B — how a draw/purchase redeems points, see LoyaltyDomainConfig's
// own doc comment in src/types/index.ts for what the two modes mean.
// `redeemUnits` (fixed mode: how many tickets to make free) and
// `tierPercent` (percent mode: which configured tier, by its percent
// value) are each only meaningful for their own mode.
export interface RedemptionChoice {
  redemptionMode?: 'fixed' | 'percent'
  redeemUnits?: number
  tierPercent?: number
}

interface DrawCreditVoucherResult {
  newBalance: number
  voucherIds: string[]
}

const drawCreditVoucherCallable = httpsCallable<
  {
    clubId: string
    kioskVariantId: string
    quantity: number
    appOrigin: string
    redemptionMode?: 'fixed' | 'percent'
    redeemUnits?: number
    tierPercent?: number
  },
  DrawCreditVoucherResult
>(functions, 'drawCreditVoucher')

// Customer self-service — the signed-in caller's own credit is what
// changes, so there's no customerNumber to pass (unlike the staff
// actions above). See functions/src/loyalty.ts's own doc comment.
export async function drawCreditVoucher(
  clubId: string,
  kioskVariantId: string,
  quantity: number,
  redemption?: RedemptionChoice
): Promise<DrawCreditVoucherResult> {
  const result = await drawCreditVoucherCallable({
    clubId,
    kioskVariantId,
    quantity,
    appOrigin: window.location.origin,
    ...redemption
  })
  return result.data
}

const createVoucherCheckoutSessionCallable = httpsCallable<
  {
    clubId: string
    kioskVariantId: string
    quantity: number
    appOrigin: string
    redemptionMode?: 'fixed' | 'percent'
    redeemUnits?: number
    tierPercent?: number
  },
  { url: string }
>(functions, 'createVoucherCheckoutSession')

// The card-payment sibling of drawCreditVoucher — redirects the browser
// to Stripe Checkout itself (same pattern every other checkout-session
// wrapper in this app follows, e.g. lib/kiosk.ts's own checkout call).
export async function payForVoucherByCard(
  clubId: string,
  kioskVariantId: string,
  quantity: number,
  redemption?: RedemptionChoice
): Promise<void> {
  const result = await createVoucherCheckoutSessionCallable({
    clubId,
    kioskVariantId,
    quantity,
    appOrigin: window.location.origin,
    ...redemption
  })
  window.location.href = result.data.url
}

const drawCreditVoucherAsStaffCallable = httpsCallable<
  { clubId: string; customerNumber: string; kioskVariantId: string; quantity: number; appOrigin: string },
  DrawCreditVoucherResult
>(functions, 'drawCreditVoucherAsStaff')

// The "Digitálna pokladňa" cash register's "Použiť kredit" action — same
// draw as drawCreditVoucher above, just on behalf of a customer the
// cashier identified by QR/customerNumber rather than the signed-in
// caller themselves. No redemption params: the cash register treats
// "Uplatniť body pre zľavu" as a separate action.
export async function drawCreditVoucherAsStaff(
  clubId: string,
  customerNumber: string,
  kioskVariantId: string,
  quantity: number,
  appOrigin: string
): Promise<DrawCreditVoucherResult> {
  const result = await drawCreditVoucherAsStaffCallable({ clubId, customerNumber, kioskVariantId, quantity, appOrigin })
  return result.data
}

const createGuestVoucherCheckoutSessionCallable = httpsCallable<
  { clubId: string; productId: string; kioskVariantId: string; quantity: number; email: string; appOrigin: string },
  { url: string }
>(functions, 'createGuestVoucherCheckoutSession')

// The no-account sibling of payForVoucherByCard — "buy this exact item"
// via a per-product QR printed on a poster (AdminKioskPage.tsx's QR
// button, KioskItemBuyPage.tsx), scanned by someone with no loyalty
// account at all. No redemption/points: always the full catalog price,
// identified only by the typed e-mail.
export async function payForVoucherAsGuest(
  clubId: string,
  productId: string,
  kioskVariantId: string,
  quantity: number,
  email: string
): Promise<void> {
  const result = await createGuestVoucherCheckoutSessionCallable({
    clubId,
    productId,
    kioskVariantId,
    quantity,
    email,
    appOrigin: window.location.origin
  })
  window.location.href = result.data.url
}

export interface PurchasedVoucher {
  id: string
  token: string
  productName: string
  variantName: string
  amount: number
}

// KioskGuestTicketsPage.tsx polls this after a guest returns from Stripe —
// creditVouchers is fully publicly readable (firestore.rules) specifically
// so a scan-to-check-in flow never needs the purchaser signed in; this
// reuses that same openness to let the purchaser's own browser find the
// tickets a single Stripe payment produced, via the voucherOrderId
// fulfillVoucherOrder stamps on each one (see CreditVoucher's own doc
// comment in src/types/index.ts) — no read of the Admin-SDK-only
// voucherOrders doc itself is ever needed.
export async function fetchVouchersByOrderId(clubId: string, orderId: string): Promise<PurchasedVoucher[]> {
  const snap = await getDocs(
    query(collection(db, 'creditVouchers'), where('clubId', '==', clubId), where('voucherOrderId', '==', orderId))
  )
  return snap.docs.map((d) => {
    const data = d.data() as { token: string; productName: string; variantName: string; amount: number }
    return { id: d.id, token: data.token, productName: data.productName, variantName: data.variantName, amount: data.amount }
  })
}

// The entrance scanner's (QrScanPage.tsx) manual staff fallback — a plain
// client write, same pattern lib/kiosk.ts's markKioskOrderCheckIn already
// uses, allowed by firestore.rules' own narrow one-time check-in rule for
// this collection. The ESP32 turnstile's own path (functions/src/gate.ts)
// does the equivalent Admin-SDK-side for its own primary flow.
export async function markCreditVoucherUsed(voucherId: string, checkedInBy: string): Promise<void> {
  await updateDoc(doc(db, 'creditVouchers', voucherId), { status: 'used', checkedInAt: serverTimestamp(), checkedInBy })
}
