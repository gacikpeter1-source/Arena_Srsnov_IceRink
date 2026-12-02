import { doc, serverTimestamp, updateDoc } from 'firebase/firestore'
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

// The entrance scanner's (QrScanPage.tsx) manual staff fallback — a plain
// client write, same pattern lib/kiosk.ts's markKioskOrderCheckIn already
// uses, allowed by firestore.rules' own narrow one-time check-in rule for
// this collection. The ESP32 turnstile's own path (functions/src/gate.ts)
// does the equivalent Admin-SDK-side for its own primary flow.
export async function markCreditVoucherUsed(voucherId: string, checkedInBy: string): Promise<void> {
  await updateDoc(doc(db, 'creditVouchers', voucherId), { status: 'used', checkedInAt: serverTimestamp(), checkedInBy })
}
