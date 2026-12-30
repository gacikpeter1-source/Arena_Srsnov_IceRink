import { collection, deleteDoc, doc, getDocs, query, serverTimestamp, setDoc, Timestamp, where } from 'firebase/firestore'
import { db } from './firebase'
import { GateTestCode } from '@/types'
import { generateToken } from './utils'

// Owner/superadmin tool (AdminQrPanel.tsx) for exercising the physical
// turnstile gate end to end — see GateTestCode in src/types/index.ts for
// the full shape/reasoning, and gateScanCheckIn (functions/src/gate.ts)
// for how a scan of one of these is recognized and always approved
// (never marked used) while it hasn't expired. Owner/superadmin only —
// firestore.rules' isOwnerOrAbove() on this collection.

const GATE_TEST_CODE_VALIDITY_HOURS = 24

export async function createGateTestCode(input: {
  clubId: string
  label?: string
  createdBy: string
  createdByName: string
}): Promise<GateTestCode> {
  const ref = doc(collection(db, 'gateTestCodes'))
  const token = generateToken(24)
  const expiresAt = new Date(Date.now() + GATE_TEST_CODE_VALIDITY_HOURS * 60 * 60 * 1000)
  await setDoc(ref, {
    clubId: input.clubId,
    token,
    label: input.label ?? '',
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromDate(expiresAt)
  })
  return {
    id: ref.id,
    clubId: input.clubId,
    token,
    label: input.label,
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    createdAt: new Date(),
    expiresAt
  }
}

export async function fetchGateTestCodes(clubId: string): Promise<GateTestCode[]> {
  const snap = await getDocs(query(collection(db, 'gateTestCodes'), where('clubId', '==', clubId)))
  return snap.docs.map((d) => {
    const data = d.data() as {
      clubId: string
      token: string
      label?: string
      createdBy: string
      createdByName: string
      createdAt?: Timestamp
      expiresAt?: Timestamp
    }
    return {
      id: d.id,
      clubId: data.clubId,
      token: data.token,
      label: data.label,
      createdBy: data.createdBy,
      createdByName: data.createdByName,
      createdAt: data.createdAt?.toDate() ?? new Date(),
      expiresAt: data.expiresAt?.toDate() ?? new Date()
    }
  })
}

export async function deleteGateTestCode(id: string): Promise<void> {
  await deleteDoc(doc(db, 'gateTestCodes', id))
}
