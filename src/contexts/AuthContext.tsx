import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import { createUserWithEmailAndPassword, onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut, User } from 'firebase/auth'
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore'
import { auth, db } from '@/lib/firebase'
import { redeemTrainerInviteCode } from '@/lib/trainerInvites'
import { generateCustomerNumber } from '@/lib/customers'
import { StaffUser, Customer, PendingCustomerSignup } from '@/types'

const CLUB_ID = import.meta.env.VITE_CLUB_ID

interface AuthContextValue {
  user: User | null
  staff: StaffUser | null
  // Independent of `staff` — see Customer's own doc comment: one
  // Firebase Auth uid can hold a staff doc, a customer doc, both, or
  // neither, so this is resolved alongside `staff`, never instead of it.
  customer: Customer | null
  // True when `user` is signed in, has no `customers` doc yet, but DOES
  // have an unverified `pendingCustomerSignups` one — i.e. "mid email
  // verification", not "never signed up as a customer at all". Lets
  // CustomerProtectedRoute show a real "verify your e-mail" notice
  // instead of just silently bouncing to the login page.
  pendingEmailVerification: boolean
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  signup: (email: string, password: string, name: string) => Promise<void>
  signupTrainer: (email: string, password: string, name: string, inviteCode: string) => Promise<void>
  customerSignup: (email: string, password: string, name: string, phone: string) => Promise<void>
  resendVerificationEmail: () => Promise<void>
  logout: () => Promise<void>
  resetPassword: (email: string) => Promise<void>
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

// Where Firebase's own hosted "your e-mail is verified" page sends the
// customer back to — same hosted-flow reasoning resetPassword below
// already uses, just with a continue URL into this app instead of
// Firebase's generic default landing page.
const EMAIL_VERIFICATION_RETURN_URL = `${window.location.origin}/prihlasenie`

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [staff, setStaff] = useState<StaffUser | null>(null)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [pendingEmailVerification, setPendingEmailVerification] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    return onAuthStateChanged(auth, async (firebaseUser) => {
      // Re-arm loading on every firing, not just the first — a fresh
      // sign-in re-triggers this listener too, and the `staff` doc fetch
      // below is a real async gap where `user` is already set but
      // `staff` isn't yet. Without this, `loading` stays stuck at its
      // initial `false` and ProtectedRoute reads that gap as "signed in,
      // no staff role" and bounces straight back to the login page —
      // the second login attempt only "worked" because it happened to
      // land after this fetch had already finished.
      setLoading(true)
      setUser(firebaseUser)
      if (firebaseUser) {
        const [staffSnap, customerSnap] = await Promise.all([
          getDoc(doc(db, 'staff', firebaseUser.uid)),
          getDoc(doc(db, 'customers', firebaseUser.uid))
        ])
        // The staff/{uid} doc's own data never stores `uid` as a field (it's
        // just the doc's id) — force it from the real authenticated user
        // here rather than trusting the raw Firestore data, which left
        // `staff.uid` silently `undefined` at runtime for every account that
        // signed in normally (only the two signup flows, which build this
        // object by hand right after creating the doc, ever set it).
        setStaff(staffSnap.exists() ? ({ ...(staffSnap.data() as StaffUser), uid: firebaseUser.uid }) : null)

        if (customerSnap.exists()) {
          setCustomer({ ...(customerSnap.data() as Customer), uid: firebaseUser.uid })
          setPendingEmailVerification(false)
        } else {
          // No real customer doc yet — either this account never signed up
          // as a customer at all, or it's mid email-verification. Only
          // pay for the extra read when there's actually a chance of the
          // latter (no customer doc already ruled that in/out above).
          const pendingSnap = await getDoc(doc(db, 'pendingCustomerSignups', firebaseUser.uid))
          if (pendingSnap.exists() && firebaseUser.emailVerified) {
            // Verified since the pending doc was written — finalize now,
            // on this first verified sign-in: create the real customer
            // doc from what signup collected, then drop the pending one.
            const pending = pendingSnap.data() as PendingCustomerSignup
            const newCustomer: Customer = {
              uid: firebaseUser.uid,
              clubId: pending.clubId,
              email: pending.email,
              name: pending.name,
              phone: pending.phone,
              customerNumber: pending.customerNumber,
              createdAt: new Date(),
              termsAcceptedAt: pending.termsAcceptedAt
            }
            await setDoc(doc(db, 'customers', firebaseUser.uid), newCustomer)
            await deleteDoc(doc(db, 'pendingCustomerSignups', firebaseUser.uid))
            setCustomer(newCustomer)
            setPendingEmailVerification(false)
          } else {
            setCustomer(null)
            setPendingEmailVerification(pendingSnap.exists())
          }
        }
      } else {
        setStaff(null)
        setCustomer(null)
        setPendingEmailVerification(false)
      }
      setLoading(false)
    })
  }, [])

  const login = async (email: string, password: string) => {
    await signInWithEmailAndPassword(auth, email, password)
  }

  // Self-registration: anyone can create an account, but it starts as
  // 'pending' with no permissions — an owner or superadmin has to grant a
  // real role before it can do anything (see firestore.rules). Sets the
  // context's staff state directly rather than relying on the
  // onAuthStateChanged listener to re-fetch, since that listener's own
  // getDoc could otherwise race this doc's creation.
  const signup = async (email: string, password: string, name: string) => {
    const cred = await createUserWithEmailAndPassword(auth, email, password)
    const newStaff: StaffUser = {
      uid: cred.user.uid,
      clubId: CLUB_ID,
      email,
      name,
      role: 'pending',
      createdAt: new Date()
    }
    await setDoc(doc(db, 'staff', cred.user.uid), newStaff)
    setStaff(newStaff)
  }

  // Trainer self-registration: gated by a single-use invite code (see
  // lib/trainerInvites.ts) instead of being open to anyone — role still
  // starts as 'pending' with pendingRole:'trainer' (same "no permissions
  // until an owner approves" invariant as the generic signup above), but
  // the invite code proves an owner actually meant for this specific
  // person to sign up, so the pending queue doesn't fill with randoms.
  // Firebase Auth account creation can't be part of the Firestore
  // transaction that redeems the code, so a lost race (code already used
  // by the time the transaction runs) deletes the just-created Auth
  // account rather than leaving an orphaned account with no staff doc.
  const signupTrainer = async (email: string, password: string, name: string, inviteCode: string) => {
    const cred = await createUserWithEmailAndPassword(auth, email, password)
    try {
      await redeemTrainerInviteCode(inviteCode, { uid: cred.user.uid, clubId: CLUB_ID, email, name })
    } catch (err) {
      await cred.user.delete().catch(() => {})
      throw err
    }
    const newStaff: StaffUser = {
      uid: cred.user.uid,
      clubId: CLUB_ID,
      email,
      name,
      role: 'pending',
      pendingRole: 'trainer',
      createdAt: new Date()
    }
    setStaff(newStaff)
  }

  // Customer self-registration — unlike staff signup, there's no
  // approval queue to gate on, but there IS an e-mail-verification gate:
  // the real `customers` doc doesn't get created until the customer
  // clicks the link Firebase's own hosted verification e-mail sends them
  // (see onAuthStateChanged's finalize step above). Until then, what
  // signup collected lives in `pendingCustomerSignups` only — never
  // `customers` — so a typo'd/fake e-mail that's never verified never
  // becomes a real customer record.
  // `termsAcceptedAt` is stamped here, not passed in — CustomerSignupPage.tsx
  // only ever calls this once the consent checkbox (PrivacyConsentField.tsx)
  // is checked, so "this function ran" already implies "consent was given
  // right now". See Customer.termsAcceptedAt's own doc comment for why this
  // is kept at all.
  const customerSignup = async (email: string, password: string, name: string, phone: string) => {
    const cred = await createUserWithEmailAndPassword(auth, email, password)
    await sendEmailVerification(cred.user, { url: EMAIL_VERIFICATION_RETURN_URL })
    const pending: PendingCustomerSignup = {
      uid: cred.user.uid,
      clubId: CLUB_ID,
      email,
      name,
      phone,
      customerNumber: generateCustomerNumber(),
      createdAt: new Date(),
      termsAcceptedAt: new Date().toISOString()
    }
    await setDoc(doc(db, 'pendingCustomerSignups', cred.user.uid), pending)
    setPendingEmailVerification(true)
  }

  const resendVerificationEmail = async () => {
    if (!auth.currentUser) return
    await sendEmailVerification(auth.currentUser, { url: EMAIL_VERIFICATION_RETURN_URL })
  }

  const logout = async () => {
    await signOut(auth)
  }

  // Sends Firebase Auth's own hosted password-reset email (its default
  // template, action page, and link expiry — no custom email queue or
  // Cloud Function needed, unlike the rest of this app's mail which goes
  // through the `mail` collection since that's for content this app
  // controls). AdminLoginPage.tsx shows the same generic confirmation
  // whether or not this throws (e.g. `auth/user-not-found`), so the login
  // form never reveals whether a given email has an account.
  const resetPassword = async (email: string) => {
    await sendPasswordResetEmail(auth, email)
  }

  return (
    <AuthContext.Provider value={{ user, staff, customer, pendingEmailVerification, loading, login, signup, signupTrainer, customerSignup, resendVerificationEmail, logout, resetPassword }}>
      {children}
    </AuthContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
