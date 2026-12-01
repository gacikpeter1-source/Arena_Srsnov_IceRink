import { httpsCallable } from 'firebase/functions'
import { functions } from './firebase'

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
