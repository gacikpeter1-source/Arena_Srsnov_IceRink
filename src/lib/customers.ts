import { doc, getDoc, updateDoc } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from './firebase'
import { Customer } from '@/types'

// See functions/src/loyalty.ts's deleteCustomerAccount for exactly what
// this erases (the real customer doc + its loyaltyTransactions audit
// trail + the Firebase Auth account) and what it deliberately leaves
// alone (already-issued creditVouchers, which are real tickets, not
// account data).
const deleteCustomerAccountCallable = httpsCallable<void, void>(functions, 'deleteCustomerAccount')

/** Self-service "zrušiť účet" — always deletes the signed-in caller's own account; takes no target uid. */
export async function deleteMyAccount(): Promise<void> {
  await deleteCustomerAccountCallable()
}

/** Plain 8-digit random string — see Customer.customerNumber's own doc comment for why this has no uniqueness check. */
export function generateCustomerNumber(): string {
  const bytes = new Uint32Array(1)
  crypto.getRandomValues(bytes)
  return (bytes[0] % 100000000).toString().padStart(8, '0')
}

export async function fetchCustomer(uid: string): Promise<Customer | null> {
  const snap = await getDoc(doc(db, 'customers', uid))
  return snap.exists() ? (snap.data() as Customer) : null
}

/** Profile-only edit — matches firestore.rules' update rule, which only allows these two fields. */
export async function updateCustomerProfile(uid: string, data: { name: string; phone: string }): Promise<void> {
  await updateDoc(doc(db, 'customers', uid), data)
}
