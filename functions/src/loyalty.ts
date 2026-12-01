// Loyalty program, Fáza 2 — staff-side point/credit actions
// ("Odmeňovací systém", AdminLoyaltyPage.tsx). Every balance change goes
// through one of these Admin-SDK callables rather than a direct client
// write, so a `loyaltyTransactions` audit row is always written and a
// balance can never be forged by a crafted Firestore write — see
// Customer.loyaltyPoints/credit's own doc comment in src/types/index.ts.
//
// Deliberately scoped to the `arena` domain and staff-initiated actions
// only for this pass — a customer drawing a real ticket from their own
// credit, and transferring points/credit between accounts, are later
// increments (see CLAUDE.md's loyalty-program notes).
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";

type Domain = "arena" | "cafe";

async function requireStaffCaller(db: FirebaseFirestore.Firestore, callerUid: string | undefined): Promise<void> {
  if (!callerUid) {
    throw new HttpsError("unauthenticated", "Must be signed in.");
  }
  const staffSnap = await db.doc(`staff/${callerUid}`).get();
  const role = staffSnap.data()?.role;
  if (role !== "assistant" && role !== "owner" && role !== "superadmin") {
    throw new HttpsError("permission-denied", "Only staff can perform loyalty actions.");
  }
}

async function findCustomerByNumber(
  db: FirebaseFirestore.Firestore,
  clubId: string,
  customerNumber: string
): Promise<FirebaseFirestore.QueryDocumentSnapshot> {
  const snap = await db
    .collection("customers")
    .where("clubId", "==", clubId)
    .where("customerNumber", "==", customerNumber)
    .limit(1)
    .get();
  if (snap.empty) {
    throw new HttpsError("not-found", "No customer found for this QR code.");
  }
  return snap.docs[0];
}

function queueBalanceEmail(
  db: FirebaseFirestore.Firestore,
  email: string,
  clubName: string,
  subject: string,
  bodyHtml: string
): Promise<FirebaseFirestore.DocumentReference> {
  return db.collection("mail").add({
    to: email,
    message: {
      subject: `${subject} – ${clubName}`,
      html: `<div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #111;">
        <h2 style="margin: 0 0 16px;">${clubName}</h2>
        ${bodyHtml}
      </div>`
    }
  });
}

interface AddLoyaltyPointsInput {
  clubId: string;
  customerNumber: string;
  amount: number;
  domain: Domain;
}

export const addLoyaltyPoints = onCall(async (request) => {
  const db = getFirestore();
  await requireStaffCaller(db, request.auth?.uid);

  const { clubId, customerNumber, amount, domain } = (request.data ?? {}) as Partial<AddLoyaltyPointsInput>;
  if (!clubId || !customerNumber || !domain || typeof amount !== "number" || amount <= 0) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/customerNumber/amount/domain.");
  }

  const customerDoc = await findCustomerByNumber(db, clubId, customerNumber);
  const customerRef = customerDoc.ref;

  const newBalance = await db.runTransaction(async (tx) => {
    const snap = await tx.get(customerRef);
    const current = (snap.data()?.loyaltyPoints?.[domain] as number | undefined) ?? 0;
    const updated = current + amount;
    tx.update(customerRef, { [`loyaltyPoints.${domain}`]: updated });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: customerRef.id,
      domain,
      type: "earn",
      amount,
      staffUid: request.auth!.uid,
      createdAt: Timestamp.now()
    });
    return updated;
  });

  const customer = customerDoc.data();
  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";
  if (customer?.email) {
    await queueBalanceEmail(
      db,
      customer.email,
      clubName,
      "Pripísané body",
      `<p>Pripísali sme vám <strong>${amount} bodov</strong>. Aktuálny stav: <strong>${newBalance} bodov</strong>.</p>`
    );
  }

  return { newBalance };
});

interface RedeemLoyaltyPointsInput {
  clubId: string;
  customerNumber: string;
  amount: number;
  domain: Domain;
}

export const redeemLoyaltyPoints = onCall(async (request) => {
  const db = getFirestore();
  await requireStaffCaller(db, request.auth?.uid);

  const { clubId, customerNumber, amount, domain } = (request.data ?? {}) as Partial<RedeemLoyaltyPointsInput>;
  if (!clubId || !customerNumber || !domain || typeof amount !== "number" || amount <= 0) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/customerNumber/amount/domain.");
  }

  const customerDoc = await findCustomerByNumber(db, clubId, customerNumber);
  const customerRef = customerDoc.ref;

  const newBalance = await db.runTransaction(async (tx) => {
    const snap = await tx.get(customerRef);
    const current = (snap.data()?.loyaltyPoints?.[domain] as number | undefined) ?? 0;
    if (current < amount) {
      throw new HttpsError("failed-precondition", "Customer does not have enough points.");
    }
    const updated = current - amount;
    tx.update(customerRef, { [`loyaltyPoints.${domain}`]: updated });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: customerRef.id,
      domain,
      type: "redeem",
      amount,
      staffUid: request.auth!.uid,
      createdAt: Timestamp.now()
    });
    return updated;
  });

  const customer = customerDoc.data();
  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";
  if (customer?.email) {
    await queueBalanceEmail(
      db,
      customer.email,
      clubName,
      "Uplatnené body",
      `<p>Uplatnili ste <strong>${amount} bodov</strong>. Aktuálny stav: <strong>${newBalance} bodov</strong>.</p>`
    );
  }

  return { newBalance };
});

interface TopUpCreditInput {
  clubId: string;
  customerNumber: string;
  amount: number;
}

export const topUpCredit = onCall(async (request) => {
  const db = getFirestore();
  await requireStaffCaller(db, request.auth?.uid);

  const { clubId, customerNumber, amount } = (request.data ?? {}) as Partial<TopUpCreditInput>;
  if (!clubId || !customerNumber || typeof amount !== "number" || amount <= 0) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/customerNumber/amount.");
  }

  const customerDoc = await findCustomerByNumber(db, clubId, customerNumber);
  const customerRef = customerDoc.ref;

  const newBalance = await db.runTransaction(async (tx) => {
    const snap = await tx.get(customerRef);
    const current = (snap.data()?.credit as number | undefined) ?? 0;
    const updated = current + amount;
    tx.update(customerRef, { credit: updated });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: customerRef.id,
      domain: "arena",
      type: "creditTopUp",
      amount,
      staffUid: request.auth!.uid,
      createdAt: Timestamp.now()
    });
    return updated;
  });

  const customer = customerDoc.data();
  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";
  if (customer?.email) {
    await queueBalanceEmail(
      db,
      customer.email,
      clubName,
      "Nahratý kredit",
      `<p>Nahrali sme vám kredit <strong>${amount} €</strong>. Aktuálny stav: <strong>${newBalance} €</strong>.</p>`
    );
  }

  return { newBalance };
});
