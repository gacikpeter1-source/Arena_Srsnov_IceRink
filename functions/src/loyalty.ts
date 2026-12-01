// Loyalty program — staff-side point/credit actions (Fáza 2,
// "Odmeňovací systém", AdminLoyaltyPage.tsx) plus the customer-initiated
// credit → entrance-voucher draw (Fáza 3C, drawCreditVoucher/
// expireCreditVouchers below). Every balance change goes through one of
// these Admin-SDK callables rather than a direct client write, so a
// `loyaltyTransactions` audit row is always written and a balance can
// never be forged by a crafted Firestore write — see
// Customer.loyaltyPoints/credit's own doc comment in src/types/index.ts.
//
// Transferring points/credit between accounts is still a later increment
// (see CLAUDE.md's loyalty-program notes).
import * as path from "path";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";
import * as QRCode from "qrcode";
import * as PDFDocument from "pdfkit";

// Same DejaVu Sans embed payments.ts already uses — see that file's own
// doc comment on why pdfkit's standard fonts can't render Slovak
// diacritics. Redeclared here rather than imported since this file stays
// self-contained (same reasoning its existing helpers below already
// follow, e.g. findCustomerByNumber/queueBalanceEmail living here instead
// of in payments.ts).
const FONT_REGULAR = path.join(__dirname, "../assets/fonts/DejaVuSans.ttf");
const FONT_BOLD = path.join(__dirname, "../assets/fonts/DejaVuSans-Bold.ttf");

// How long a drawn-but-unscanned voucher reserves its credit before
// expireCreditVouchers (below) refunds it — see CLAUDE.md's "Kredit →
// vstupenky" note for why this mirrors the training/ice-booking domains'
// own "reserve now, refund on timeout" pattern rather than a live
// capacity check.
const CREDIT_VOUCHER_EXPIRY_HOURS = 48;

// Exact port of src/lib/utils.ts's own generateToken — real Web Crypto
// (available globally in the Node 20 runtime), not Math.random(), same
// reasoning functions/src/index.ts's own copy already documents.
function generateToken(length = 32): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  let token = "";
  for (let i = 0; i < length; i++) {
    token += chars[bytes[i] % chars.length];
  }
  return token;
}

function voucherCheckInPath(voucherId: string, token: string): string {
  return `/kredit/vstupenka/${voucherId}/${token}`;
}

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

async function requireCustomerCaller(
  db: FirebaseFirestore.Firestore,
  callerUid: string | undefined
): Promise<FirebaseFirestore.DocumentSnapshot> {
  if (!callerUid) {
    throw new HttpsError("unauthenticated", "Must be signed in.");
  }
  const snap = await db.doc(`customers/${callerUid}`).get();
  if (!snap.exists) {
    throw new HttpsError("permission-denied", "No customer account for this user.");
  }
  return snap;
}

// Reuses the exact same priced ticket catalog the entrance kiosk already
// has (KioskProduct.variants, src/types/index.ts) — see CreditVoucher's
// own doc comment for why: one place a ticket's price is ever set, shared
// by the kiosk purchase flow and this credit-draw flow alike.
async function findKioskVariant(
  db: FirebaseFirestore.Firestore,
  clubId: string,
  kioskVariantId: string
): Promise<{ productName: string; variantName: string; price: number }> {
  const snap = await db.collection("kioskProducts").where("clubId", "==", clubId).get();
  for (const doc of snap.docs) {
    const product = doc.data() as { name?: string; variants?: { id: string; name: string; price: number }[] };
    const variant = product.variants?.find((v) => v.id === kioskVariantId);
    if (variant) {
      return { productName: product.name ?? "", variantName: variant.name, price: variant.price };
    }
  }
  throw new HttpsError("not-found", "Ticket type not found.");
}

/**
 * One page per voucher/QR — mirrors payments.ts's own
 * buildTicketsPdfBase64 almost exactly (same reason: a multi-ticket draw
 * must give each ticket its own page+code so they can be torn apart and
 * scanned independently), just with this feature's own fields
 * (product/variant name, amount, expiry) instead of a training
 * registration's attendee label.
 */
function buildVouchersPdfBase64(params: {
  clubName: string;
  customerName: string;
  expiresAt: Date;
  vouchers: { productName: string; variantName: string; amount: number; qrPngBuffer: Buffer }[];
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A5", margin: 40 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks).toString("base64")));
    doc.on("error", reject);

    doc.registerFont("Regular", FONT_REGULAR);
    doc.registerFont("Bold", FONT_BOLD);

    const total = params.vouchers.length;
    const expiresLabel = params.expiresAt.toLocaleString("sk-SK", { dateStyle: "short", timeStyle: "short" });
    params.vouchers.forEach((voucher, index) => {
      if (index > 0) doc.addPage();

      doc.fontSize(18).font("Bold").text(params.clubName, { align: "center" });
      doc.moveDown(0.5);
      doc.fontSize(14).font("Bold").text("Vstupenka", { align: "center" });
      doc.fontSize(11).font("Regular").fillColor("#666666").text(`${index + 1} / ${total}`, { align: "center" });
      doc.fillColor("#000000");
      doc.moveDown(1);

      doc.fontSize(13).font("Bold").text(`${voucher.productName} — ${voucher.variantName}`, { align: "center" });
      doc.moveDown(0.5);

      doc.fontSize(11).font("Regular").text(params.customerName);
      doc.moveDown(0.3);
      doc.text(`Hodnota: ${voucher.amount.toFixed(2).replace(".", ",")} €`);
      doc.moveDown(0.3);
      doc.text(`Platí do: ${expiresLabel}`);
      doc.moveDown(1.5);

      const qrSize = 220;
      const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const qrX = doc.page.margins.left + (contentWidth - qrSize) / 2;
      doc.image(voucher.qrPngBuffer, qrX, doc.y, { width: qrSize, height: qrSize });
      doc.y += qrSize + 12;

      doc.fontSize(10).fillColor("#666666").text("Naskenujte tento QR kód pri vstupe.", { align: "center" });
      doc.fillColor("#000000");
    });

    doc.end();
  });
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

interface DrawCreditVoucherInput {
  clubId: string;
  kioskVariantId: string;
  quantity: number;
  appOrigin: string;
}

// A family drawing 5 tickets at once still gets 5 separate vouchers, each
// its own QR — see CreditVoucher's own doc comment. This just bounds a
// single draw to a sane size; it's not a capacity limit of any kind.
const MAX_VOUCHER_DRAW_QUANTITY = 20;

/**
 * Customer self-service: converts pre-paid `credit` into real, scannable
 * entrance vouchers — see CLAUDE.md's "Kredit → vstupenky" note. Unlike
 * the staff actions above, the caller here IS the customer whose balance
 * changes (no customerNumber lookup — it's always the signed-in caller's
 * own account), so this re-derives that from `request.auth.uid` directly
 * rather than trusting anything the client passes.
 */
export const drawCreditVoucher = onCall(async (request) => {
  const db = getFirestore();
  const customerSnap = await requireCustomerCaller(db, request.auth?.uid);
  const customerRef = customerSnap.ref;
  const customer = customerSnap.data() as { clubId?: string; email?: string; name?: string };

  const { clubId, kioskVariantId, quantity, appOrigin } = (request.data ?? {}) as Partial<DrawCreditVoucherInput>;
  if (
    !clubId ||
    !kioskVariantId ||
    !appOrigin ||
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_VOUCHER_DRAW_QUANTITY
  ) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/kioskVariantId/quantity/appOrigin.");
  }
  if (customer.clubId !== clubId) {
    throw new HttpsError("permission-denied", "Club mismatch.");
  }

  const { productName, variantName, price } = await findKioskVariant(db, clubId, kioskVariantId);
  const totalAmount = price * quantity;
  const expiresAt = Timestamp.fromMillis(Date.now() + CREDIT_VOUCHER_EXPIRY_HOURS * 60 * 60 * 1000);

  const voucherRefs = Array.from({ length: quantity }, () => db.collection("creditVouchers").doc());
  const tokens = voucherRefs.map(() => generateToken());

  const newBalance = await db.runTransaction(async (tx) => {
    const snap = await tx.get(customerRef);
    const current = (snap.data()?.credit as number | undefined) ?? 0;
    if (current < totalAmount) {
      throw new HttpsError("failed-precondition", "Not enough credit for this many tickets.");
    }
    const updated = current - totalAmount;
    tx.update(customerRef, { credit: updated });
    voucherRefs.forEach((ref, i) => {
      tx.create(ref, {
        clubId,
        uid: customerRef.id,
        amount: price,
        kioskVariantId,
        productName,
        variantName,
        token: tokens[i],
        status: "active",
        expiresAt,
        createdAt: Timestamp.now()
      });
    });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: customerRef.id,
      domain: "arena",
      type: "creditDraw",
      amount: totalAmount,
      createdAt: Timestamp.now()
    });
    return updated;
  });

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";

  if (customer.email) {
    const ticketsForPdf = await Promise.all(
      voucherRefs.map(async (ref, i) => {
        const url = `${appOrigin}${voucherCheckInPath(ref.id, tokens[i])}`;
        return {
          productName,
          variantName,
          amount: price,
          qrPngBuffer: await QRCode.toBuffer(url, { width: 320, margin: 2 })
        };
      })
    );

    const pdfBase64 = await buildVouchersPdfBase64({
      clubName,
      customerName: customer.name ?? "",
      expiresAt: expiresAt.toDate(),
      vouchers: ticketsForPdf
    });

    const quantityWord = quantity === 1 ? "vstupenku" : quantity < 5 ? "vstupenky" : "vstupeniek";
    await db.collection("mail").add({
      to: customer.email,
      message: {
        subject: `Vstupenky z kreditu – ${clubName}`,
        html: `<div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #111;">
          <h2 style="margin: 0 0 16px;">${clubName}</h2>
          <p>Vymenili ste <strong>${totalAmount.toFixed(2).replace(".", ",")} €</strong> kreditu za <strong>${quantity} ${quantityWord}</strong> (${productName} — ${variantName}).</p>
          <p>Vstupenky s QR kódmi nájdete v prílohe ako PDF. Každá platí do <strong>${expiresAt
            .toDate()
            .toLocaleString("sk-SK", { dateStyle: "short", timeStyle: "short" })}</strong> — nevyužitá vstupenka sa po tomto čase vráti späť na váš kredit.</p>
          <p>Aktuálny kredit: <strong>${newBalance.toFixed(2).replace(".", ",")} €</strong></p>
        </div>`
      },
      attachments: [{ filename: "vstupenky.pdf", content: pdfBase64, contentType: "application/pdf", encoding: "base64" }]
    });
  }

  return { newBalance, voucherIds: voucherRefs.map((r) => r.id) };
});

/**
 * Scheduled, not event-driven — same "no scheduled cleanup needed for
 * correctness, data hygiene only" stance this app already takes for
 * pending bookings/registrations elsewhere, except here a stuck voucher
 * DOES hold real pre-paid money, so this genuinely has to run: any
 * 'active' voucher past its expiresAt gets marked 'expired' and its
 * amount refunded back onto the owning customer's credit. Each voucher is
 * resolved in its own transaction (re-checking `status == 'active'`
 * inside it) so a voucher that gets scanned at the exact moment this job
 * runs can't be both used AND refunded.
 */
export const expireCreditVouchers = onSchedule("every 1 hours", async () => {
  const db = getFirestore();
  const now = Timestamp.now();
  const snap = await db.collection("creditVouchers").where("status", "==", "active").where("expiresAt", "<=", now).get();

  let refundedCount = 0;
  for (const docSnap of snap.docs) {
    const voucherRef = docSnap.ref;
    const voucher = docSnap.data() as { clubId: string; uid: string; amount: number };
    const customerRef = db.doc(`customers/${voucher.uid}`);
    try {
      await db.runTransaction(async (tx) => {
        const [voucherSnap, customerSnap] = await Promise.all([tx.get(voucherRef), tx.get(customerRef)]);
        if (!voucherSnap.exists || voucherSnap.data()?.status !== "active") return;
        const current = (customerSnap.data()?.credit as number | undefined) ?? 0;
        tx.update(voucherRef, { status: "expired" });
        if (customerSnap.exists) {
          tx.update(customerRef, { credit: current + voucher.amount });
        }
        tx.create(db.collection("loyaltyTransactions").doc(), {
          clubId: voucher.clubId,
          uid: voucher.uid,
          domain: "arena",
          type: "creditTopUp",
          amount: voucher.amount,
          createdAt: Timestamp.now()
        });
      });
      refundedCount++;
    } catch (err) {
      logger.warn("expireCreditVouchers: failed to expire/refund voucher", { voucherId: docSnap.id, err: String(err) });
    }
  }

  logger.info("Credit voucher expiry finished", { refundedCount });
});
