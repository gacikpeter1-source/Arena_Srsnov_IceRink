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

interface DrawCreditVoucherResult {
  newBalance: number
  voucherIds: string[]
}

const drawCreditVoucherCallable = httpsCallable<
  { clubId: string; kioskVariantId: string; quantity: number; appOrigin: string },
  DrawCreditVoucherResult
>(functions, 'drawCreditVoucher')

// Customer self-service — the signed-in caller's own credit is what
// changes, so there's no customerNumber to pass (unlike the staff
// actions above). See functions/src/loyalty.ts's own doc comment.
export async function drawCreditVoucher(clubId: string, kioskVariantId: string, quantity: number): Promise<DrawCreditVoucherResult> {
  const result = await drawCreditVoucherCallable({ clubId, kioskVariantId, quantity, appOrigin: window.location.origin })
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
