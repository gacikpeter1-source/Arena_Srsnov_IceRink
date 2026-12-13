// Loyalty program — staff-side point/credit actions (Fáza 2,
// "Odmeňovací systém", AdminLoyaltyPage.tsx), the customer-initiated
// credit → entrance-voucher draw (Fáza 3C, drawCreditVoucher/
// expireCreditVouchers), and point redemption at the point of buying a
// voucher either way — credit or card (Fáza 3B, computeRedemption/
// createVoucherCheckoutSession; see CLAUDE.md's "Fáza 3B" note). Every
// balance change goes through one of these Admin-SDK callables rather
// than a direct client write, so a `loyaltyTransactions` audit row is
// always written and a balance can never be forged by a crafted
// Firestore write — see Customer.loyaltyPoints/credit's own doc comment
// in src/types/index.ts.
//
// transferCredit (below) covers customer-to-customer CREDIT transfers
// ("Previesť kredit", MyAccountPage.tsx's "Digitálne a online služby"
// tile); transferring loyalty POINTS between accounts is still a later
// increment (see CLAUDE.md's loyalty-program notes) — not asked for yet.
import * as path from "path";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { defineSecret } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import * as QRCode from "qrcode";
import * as PDFDocument from "pdfkit";
import Stripe from "stripe";

// Same secret NAME payments.ts's own stripeSecretKey already declares —
// redeclared here so this file stays self-contained, same reasoning its
// existing helpers below already follow.
const stripeSecretKey = defineSecret("STRIPE_SECRET_KEY");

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

// A card-paid voucher's ticket is already fully paid for via Stripe — not
// a reservation of anything, unlike credit, which the 48h window above
// genuinely holds back from the customer's own balance. So rather than
// give it the same short expiry (which would need its own no-op-refund
// special case everywhere `expireCreditVouchers`/the gate scan check
// `expiresAt`), a card-paid voucher simply gets a generous, effectively
// "doesn't expire in practice" date — same net effect as a KioskOrder
// ticket, which has no expiry concept at all.
const CARD_VOUCHER_VALIDITY_DAYS = 365;

interface RedemptionConfig {
  redemptionFixed?: { pointsPerTicket: number };
  // A curated list of discount tiers (percent + the points they cost) —
  // see LoyaltyDomainConfig's own doc comment in src/types/index.ts.
  redemptionPercentTiers?: { percent: number; points: number }[];
  // Per-mode on/off switch, independent of the config above — see
  // LoyaltyDomainConfig.redemptionEnabled's own doc comment. Missing
  // means ON, same backward-compatible default as the client.
  redemptionEnabled?: { fixed?: boolean; percent?: boolean };
}

interface RedemptionResult {
  pointsNeeded: number;
  freeTicketCount: number;
  discountPercent: number;
  totalAmount: number;
}

// Shared by drawCreditVoucher (credit) and createVoucherCheckoutSession
// (card) — see LoyaltyDomainConfig's own doc comment in src/types/
// index.ts for the two modes themselves. Throws (invalid-argument or
// failed-precondition) rather than silently falling back, since a
// misconfigured/unaffordable redemption should never quietly turn into
// "no discount" — the customer explicitly asked for one.
//
// `tierPercent` (percent mode only) identifies WHICH configured tier the
// customer picked — re-looked-up against the club's own stored tiers
// here (never trusting a client-supplied `points`/discount amount
// directly), so a crafted request can't claim a tier that was never
// actually configured.
function computeRedemption(
  config: RedemptionConfig | undefined,
  quantity: number,
  unitPrice: number,
  mode: "fixed" | "percent" | undefined,
  redeemUnits: number | undefined,
  tierPercent: number | undefined,
  pointsAvailable: number
): RedemptionResult {
  const baseTotal = Math.round(unitPrice * quantity * 100) / 100;
  if (!mode) {
    return { pointsNeeded: 0, freeTicketCount: 0, discountPercent: 0, totalAmount: baseTotal };
  }
  if (mode === "fixed") {
    if (!redeemUnits || !Number.isInteger(redeemUnits) || redeemUnits < 1) {
      throw new HttpsError("invalid-argument", "Invalid redeemUnits.");
    }
    const cfg = config?.redemptionFixed;
    if (!cfg || cfg.pointsPerTicket < 1 || config?.redemptionEnabled?.fixed === false) {
      throw new HttpsError("failed-precondition", "Fixed point redemption is not configured for this club.");
    }
    const freeTicketCount = Math.min(redeemUnits, quantity);
    const pointsNeeded = freeTicketCount * cfg.pointsPerTicket;
    if (pointsNeeded > pointsAvailable) {
      throw new HttpsError("failed-precondition", "Not enough points.", { balance: pointsAvailable, needed: pointsNeeded });
    }
    const totalAmount = Math.round(unitPrice * (quantity - freeTicketCount) * 100) / 100;
    return { pointsNeeded, freeTicketCount, discountPercent: 0, totalAmount };
  }
  if (typeof tierPercent !== "number") {
    throw new HttpsError("invalid-argument", "Missing tierPercent.");
  }
  const tier = config?.redemptionEnabled?.percent === false
    ? undefined
    : config?.redemptionPercentTiers?.find((t) => t.percent === tierPercent);
  if (!tier) {
    throw new HttpsError("failed-precondition", "This discount tier is not configured for this club.");
  }
  if (tier.points > pointsAvailable) {
    throw new HttpsError("failed-precondition", "Not enough points.", { balance: pointsAvailable, needed: tier.points });
  }
  const discountPercent = Math.min(100, tier.percent);
  const totalAmount = Math.round(baseTotal * (1 - discountPercent / 100) * 100) / 100;
  return { pointsNeeded: tier.points, freeTicketCount: 0, discountPercent, totalAmount };
}

// Writes one CreditVoucher doc per pre-created ref — shared by
// drawCreditVoucher (inside its own credit-deduction transaction) and
// the Stripe webhook's voucherPurchase branch (inside its own
// order-status transaction), so both payment paths produce identical
// voucher docs. `refs`/`tokens` are generated by the caller (not in
// here) specifically so the caller can build each voucher's QR/PDF
// *after* the transaction commits, from the exact same ids/tokens.
export function createVoucherDocsInTx(
  tx: FirebaseFirestore.Transaction,
  refs: FirebaseFirestore.DocumentReference[],
  tokens: string[],
  params: {
    clubId: string;
    uid: string;
    kioskVariantId: string;
    productName: string;
    variantName: string;
    unitPrice: number;
    freeTicketCount: number;
    paymentMethod: "credit" | "card";
    expiresAt: FirebaseFirestore.Timestamp;
    // See KioskProduct.grantsEntry's own doc comment — snapshotted here
    // (not re-derived by gateScanCheckIn later) same as every other
    // purchase-time field on this doc already is.
    grantsEntry: boolean;
    // Only ever set for the card path (fulfillVoucherOrder, below) — see
    // CreditVoucher.voucherOrderId's own doc comment for why.
    voucherOrderId?: string;
  }
): void {
  refs.forEach((ref, i) => {
    tx.create(ref, {
      clubId: params.clubId,
      uid: params.uid,
      amount: params.unitPrice,
      kioskVariantId: params.kioskVariantId,
      productName: params.productName,
      variantName: params.variantName,
      grantsEntry: params.grantsEntry,
      token: tokens[i],
      status: "active",
      paymentMethod: params.paymentMethod,
      paidWithPoints: i < params.freeTicketCount,
      expiresAt: params.expiresAt,
      createdAt: Timestamp.now(),
      ...(params.voucherOrderId ? { voucherOrderId: params.voucherOrderId } : {})
    });
  });
}

// Builds the ticket PDF and queues the email — shared tail of
// drawCreditVoucher and the webhook's voucherPurchase branch, which only
// differ in the summary line describing how the purchase was paid for
// (`paymentSummaryHtml`, caller-supplied).
export async function emailVouchers(
  db: FirebaseFirestore.Firestore,
  params: {
    appOrigin: string;
    clubName: string;
    customerEmail: string;
    customerName: string;
    expiresAt: Date;
    productName: string;
    variantName: string;
    unitPrice: number;
    voucherRefsAndTokens: { id: string; token: string }[];
    paymentSummaryHtml: string;
  }
): Promise<void> {
  const ticketsForPdf = await Promise.all(
    params.voucherRefsAndTokens.map(async (v) => {
      const url = `${params.appOrigin}${voucherCheckInPath(v.id, v.token)}`;
      return {
        productName: params.productName,
        variantName: params.variantName,
        amount: params.unitPrice,
        qrPngBuffer: await QRCode.toBuffer(url, { width: 320, margin: 2 })
      };
    })
  );

  const pdfBase64 = await buildVouchersPdfBase64({
    clubName: params.clubName,
    customerName: params.customerName,
    expiresAt: params.expiresAt,
    vouchers: ticketsForPdf
  });

  await db.collection("mail").add({
    to: params.customerEmail,
    message: {
      subject: `Vstupenky – ${params.clubName}`,
      html: `<div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #111;">
        <h2 style="margin: 0 0 16px;">${params.clubName}</h2>
        ${params.paymentSummaryHtml}
        <p>Vstupenky s QR kódmi nájdete v prílohe ako PDF. Platia do <strong>${params.expiresAt.toLocaleString("sk-SK", {
          dateStyle: "short",
          timeStyle: "short"
        })}</strong>.</p>
      </div>`
    },
    attachments: [{ filename: "vstupenky.pdf", content: pdfBase64, contentType: "application/pdf", encoding: "base64" }]
  });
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
): Promise<{ productName: string; variantName: string; price: number; loyaltyPointsEarned?: number; grantsEntry: boolean }> {
  const snap = await db.collection("kioskProducts").where("clubId", "==", clubId).get();
  for (const doc of snap.docs) {
    const product = doc.data() as {
      name?: string;
      grantsEntry?: boolean;
      variants?: { id: string; name: string; price: number; loyaltyPointsEarned?: number }[];
    };
    const variant = product.variants?.find((v) => v.id === kioskVariantId);
    if (variant) {
      return {
        productName: product.name ?? "",
        variantName: variant.name,
        price: variant.price,
        // See KioskProduct.grantsEntry's own doc comment (src/types/
        // index.ts) — read here, server-side, straight from the live
        // catalog, so every CreditVoucher this produces carries an
        // authoritative (not client-asserted) answer to "does this
        // ticket open the gate".
        grantsEntry: product.grantsEntry === true,
        ...(variant.loyaltyPointsEarned ? { loyaltyPointsEarned: variant.loyaltyPointsEarned } : {})
      };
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

// Exported so payments.ts's stripeWebhook can reuse it for the
// creditTopUp branch's own confirmation email, same "this file owns the
// idempotency check, loyalty.ts's own email helper sends it" split the
// voucherPurchase branch already follows with emailVouchers.
export function queueBalanceEmail(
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
      throw new HttpsError("failed-precondition", "Customer does not have enough points.", { balance: current, needed: amount });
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

interface TransferCreditInput {
  clubId: string;
  recipientEmail: string;
  amount: number;
}

// A sanity bound, not a real limit — the actual limit is always "how
// much credit the sender currently has," re-checked inside the
// transaction below. Just stops a crafted request from claiming some
// absurd number.
const MAX_CREDIT_TRANSFER_AMOUNT = 1000;

/**
 * Customer self-service: sends some of the signed-in customer's own
 * `credit` to another customer of the same club — "Previesť kredit"
 * under "Digitálne a online služby" (MyAccountPage.tsx). Unlike the
 * staff actions above, the caller IS the sender (re-derived from
 * request.auth.uid, never trusted from the client); the recipient is
 * identified by e-mail rather than a scanned QR/customerNumber, since
 * there's no camera or staff member involved in this flow at all.
 *
 * Email matching is case-sensitive, exactly as Customer.email is stored
 * (never normalized to lowercase at signup) — a documented, accepted
 * gap rather than a guess, same spirit as Customer.customerNumber's own
 * "no uniqueness check" note; revisit if this turns out to actually trip
 * people up in practice.
 */
export const transferCredit = onCall(async (request) => {
  const db = getFirestore();
  const senderSnap = await requireCustomerCaller(db, request.auth?.uid);
  const sender = senderSnap.data() as { clubId?: string; email?: string; name?: string };
  const senderRef = senderSnap.ref;

  const { clubId, recipientEmail, amount } = (request.data ?? {}) as Partial<TransferCreditInput>;
  const trimmedEmail = recipientEmail?.trim();
  if (!clubId || !trimmedEmail || typeof amount !== "number" || amount <= 0 || amount > MAX_CREDIT_TRANSFER_AMOUNT) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/recipientEmail/amount.");
  }
  if (sender.clubId !== clubId) {
    throw new HttpsError("permission-denied", "Club mismatch.");
  }
  if (trimmedEmail === sender.email) {
    throw new HttpsError("invalid-argument", "Cannot transfer credit to yourself.");
  }

  const recipientSnap = await db
    .collection("customers")
    .where("clubId", "==", clubId)
    .where("email", "==", trimmedEmail)
    .limit(1)
    .get();
  if (recipientSnap.empty) {
    throw new HttpsError("not-found", "No customer account found for this e-mail.");
  }
  const recipientDoc = recipientSnap.docs[0];
  const recipientRef = recipientDoc.ref;
  if (recipientRef.id === senderRef.id) {
    throw new HttpsError("invalid-argument", "Cannot transfer credit to yourself.");
  }

  const { senderBalance, recipientBalance } = await db.runTransaction(async (tx) => {
    const [senderTxSnap, recipientTxSnap] = await Promise.all([tx.get(senderRef), tx.get(recipientRef)]);
    const senderCredit = (senderTxSnap.data()?.credit as number | undefined) ?? 0;
    if (senderCredit < amount) {
      throw new HttpsError("failed-precondition", "Not enough credit for this transfer.", { balance: senderCredit, needed: amount });
    }
    const recipientCredit = (recipientTxSnap.data()?.credit as number | undefined) ?? 0;
    const updatedSenderCredit = senderCredit - amount;
    const updatedRecipientCredit = recipientCredit + amount;
    tx.update(senderRef, { credit: updatedSenderCredit });
    tx.update(recipientRef, { credit: updatedRecipientCredit });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: senderRef.id,
      domain: "arena",
      type: "transferOut",
      amount,
      counterpartyUid: recipientRef.id,
      createdAt: Timestamp.now()
    });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: recipientRef.id,
      domain: "arena",
      type: "transferIn",
      amount,
      counterpartyUid: senderRef.id,
      createdAt: Timestamp.now()
    });
    return { senderBalance: updatedSenderCredit, recipientBalance: updatedRecipientCredit };
  });

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";
  const recipient = recipientDoc.data() as { email?: string; name?: string };
  const amountLabel = amount.toFixed(2).replace(".", ",");
  const recipientLabel = recipient.name || recipient.email || "";
  const senderLabel = sender.name || sender.email || "";

  if (sender.email) {
    await queueBalanceEmail(
      db,
      sender.email,
      clubName,
      "Odoslaný kredit",
      `<p>Previedli ste <strong>${amountLabel} €</strong> kreditu užívateľovi <strong>${recipientLabel}</strong>. Aktuálny stav: <strong>${senderBalance.toFixed(2).replace(".", ",")} €</strong>.</p>`
    );
  }
  if (recipient.email) {
    await queueBalanceEmail(
      db,
      recipient.email,
      clubName,
      "Prijatý kredit",
      `<p>Dostali ste <strong>${amountLabel} €</strong> kreditu od užívateľa <strong>${senderLabel}</strong>. Aktuálny stav: <strong>${recipientBalance.toFixed(2).replace(".", ",")} €</strong>.</p>`
    );
  }

  return { newBalance: senderBalance };
});

interface DrawCreditVoucherInput {
  clubId: string;
  kioskVariantId: string;
  quantity: number;
  appOrigin: string;
  // Fáza 3B — see LoyaltyDomainConfig's own doc comment for the two
  // modes. Both unset = no redemption, pay the full amount in credit.
  // `redeemUnits` (fixed mode: how many tickets to make free) and
  // `tierPercent` (percent mode: which configured tier) are each only
  // meaningful for their own mode.
  redemptionMode?: "fixed" | "percent";
  redeemUnits?: number;
  tierPercent?: number;
}

// A family drawing 5 tickets at once still gets 5 separate vouchers, each
// its own QR — see CreditVoucher's own doc comment. This just bounds a
// single draw to a sane size; it's not a capacity limit of any kind.
const MAX_VOUCHER_DRAW_QUANTITY = 20;

async function fetchArenaLoyaltyConfig(db: FirebaseFirestore.Firestore, clubId: string): Promise<RedemptionConfig | undefined> {
  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  return (clubSnap.data() as { loyalty?: { arena?: RedemptionConfig } } | undefined)?.loyalty?.arena;
}

/**
 * Shared core of a credit→voucher draw — everything after the caller has
 * been authorized and the target customer resolved. Used by both
 * drawCreditVoucher (customer self-service, below) and
 * drawCreditVoucherAsStaff (the "Digitálna pokladňa" cash register's
 * "Použiť kredit" action) — they only differ in WHO the customer is and
 * how that's determined, never in how the draw itself works.
 */
async function performCreditVoucherDraw(
  db: FirebaseFirestore.Firestore,
  customerRef: FirebaseFirestore.DocumentReference,
  customer: { clubId?: string; email?: string; name?: string; loyaltyPoints?: { arena?: number } },
  clubId: string,
  kioskVariantId: string,
  quantity: number,
  appOrigin: string,
  redemptionMode: "fixed" | "percent" | undefined,
  redeemUnits: number | undefined,
  tierPercent: number | undefined
): Promise<{ newBalance: number; voucherIds: string[] }> {
  if (customer.clubId !== clubId) {
    throw new HttpsError("permission-denied", "Club mismatch.");
  }

  const { productName, variantName, price, loyaltyPointsEarned, grantsEntry } = await findKioskVariant(db, clubId, kioskVariantId);
  const loyaltyConfig = await fetchArenaLoyaltyConfig(db, clubId);
  const pointsAvailable = customer.loyaltyPoints?.arena ?? 0;
  const redemption = computeRedemption(loyaltyConfig, quantity, price, redemptionMode, redeemUnits, tierPercent, pointsAvailable);
  const expiresAt = Timestamp.fromMillis(Date.now() + CREDIT_VOUCHER_EXPIRY_HOURS * 60 * 60 * 1000);
  // Per-ticket flat rate set on the variant itself (AdminKioskPage.tsx) —
  // see KioskVariant.loyaltyPointsEarned's own doc comment. Earning and
  // redemption net into one balance write below rather than two,
  // since both can apply to the very same purchase (e.g. redeem points
  // for a free ticket while still earning points on the paid ones).
  const pointsEarned = Math.max(0, Math.round((loyaltyPointsEarned ?? 0) * quantity));

  const voucherRefs = Array.from({ length: quantity }, () => db.collection("creditVouchers").doc());
  const tokens = voucherRefs.map(() => generateToken());

  const newBalance = await db.runTransaction(async (tx) => {
    const snap = await tx.get(customerRef);
    const currentCredit = (snap.data()?.credit as number | undefined) ?? 0;
    const currentPoints = (snap.data()?.loyaltyPoints?.arena as number | undefined) ?? 0;
    if (currentCredit < redemption.totalAmount) {
      throw new HttpsError("failed-precondition", "Not enough credit for this many tickets.", {
        balance: currentCredit,
        needed: redemption.totalAmount
      });
    }
    if (redemption.pointsNeeded > currentPoints) {
      throw new HttpsError("failed-precondition", "Not enough points.", { balance: currentPoints, needed: redemption.pointsNeeded });
    }
    const updatedCredit = currentCredit - redemption.totalAmount;
    const pointsDelta = pointsEarned - redemption.pointsNeeded;
    tx.update(customerRef, {
      credit: updatedCredit,
      ...(pointsDelta !== 0 ? { "loyaltyPoints.arena": currentPoints + pointsDelta } : {})
    });
    createVoucherDocsInTx(tx, voucherRefs, tokens, {
      clubId,
      uid: customerRef.id,
      kioskVariantId,
      productName,
      variantName,
      unitPrice: price,
      freeTicketCount: redemption.freeTicketCount,
      paymentMethod: "credit",
      expiresAt,
      grantsEntry
    });
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId,
      uid: customerRef.id,
      domain: "arena",
      type: "creditDraw",
      amount: redemption.totalAmount,
      createdAt: Timestamp.now()
    });
    if (redemption.pointsNeeded > 0) {
      tx.create(db.collection("loyaltyTransactions").doc(), {
        clubId,
        uid: customerRef.id,
        domain: "arena",
        type: "redeem",
        amount: redemption.pointsNeeded,
        createdAt: Timestamp.now()
      });
    }
    if (pointsEarned > 0) {
      tx.create(db.collection("loyaltyTransactions").doc(), {
        clubId,
        uid: customerRef.id,
        domain: "arena",
        type: "earn",
        amount: pointsEarned,
        createdAt: Timestamp.now()
      });
    }
    return updatedCredit;
  });

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const clubName = (clubSnap.data()?.name as string | undefined) ?? "";

  if (customer.email) {
    const quantityWord = quantity === 1 ? "vstupenku" : quantity < 5 ? "vstupenky" : "vstupeniek";
    const redemptionLine =
      redemption.pointsNeeded > 0
        ? redemption.freeTicketCount > 0
          ? `<p>Uplatnili ste <strong>${redemption.pointsNeeded} bodov</strong> — <strong>${redemption.freeTicketCount}</strong> z nich bolo zadarmo.</p>`
          : `<p>Uplatnili ste <strong>${redemption.pointsNeeded} bodov</strong> za zľavu <strong>${redemption.discountPercent}%</strong>.</p>`
        : "";
    const earnedLine = pointsEarned > 0 ? `<p>Získali ste <strong>${pointsEarned} bodov</strong> za tento nákup.</p>` : "";
    await emailVouchers(db, {
      appOrigin,
      clubName,
      customerEmail: customer.email,
      customerName: customer.name ?? "",
      expiresAt: expiresAt.toDate(),
      productName,
      variantName,
      unitPrice: price,
      voucherRefsAndTokens: voucherRefs.map((ref, i) => ({ id: ref.id, token: tokens[i] })),
      paymentSummaryHtml: `
          <p>Vymenili ste <strong>${redemption.totalAmount.toFixed(2).replace(".", ",")} €</strong> kreditu za <strong>${quantity} ${quantityWord}</strong> (${productName} — ${variantName}).</p>
          ${redemptionLine}
          ${earnedLine}
          <p>Nevyužitá vstupenka sa po uplynutí platnosti vráti späť na váš kredit.</p>
          <p>Aktuálny kredit: <strong>${newBalance.toFixed(2).replace(".", ",")} €</strong></p>`
    });
  }

  return { newBalance, voucherIds: voucherRefs.map((r) => r.id) };
}

/**
 * Customer self-service: converts pre-paid `credit` (optionally topped up
 * by redeeming loyalty points, Fáza 3B) into real, scannable entrance
 * vouchers — see CLAUDE.md's "Kredit → vstupenky"/"Fáza 3B" notes. Unlike
 * the staff actions above, the caller here IS the customer whose balance
 * changes (no customerNumber lookup — it's always the signed-in caller's
 * own account), so this re-derives that from `request.auth.uid` directly
 * rather than trusting anything the client passes.
 */
export const drawCreditVoucher = onCall(async (request) => {
  const db = getFirestore();
  const customerSnap = await requireCustomerCaller(db, request.auth?.uid);
  const customer = customerSnap.data() as { clubId?: string; email?: string; name?: string; loyaltyPoints?: { arena?: number } };

  const { clubId, kioskVariantId, quantity, appOrigin, redemptionMode, redeemUnits, tierPercent } = (request.data ?? {}) as Partial<DrawCreditVoucherInput>;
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

  return performCreditVoucherDraw(db, customerSnap.ref, customer, clubId, kioskVariantId, quantity, appOrigin, redemptionMode, redeemUnits, tierPercent);
});

interface DrawCreditVoucherAsStaffInput {
  clubId: string;
  customerNumber: string;
  kioskVariantId: string;
  quantity: number;
  appOrigin: string;
}

/**
 * Staff-operated sibling of drawCreditVoucher, for the "Digitálna
 * pokladňa" cash register's "Použiť kredit" action: a cashier identifies
 * the customer by their QR/customerNumber (same lookup
 * addLoyaltyPoints/redeemLoyaltyPoints/topUpCredit above already use)
 * rather than the customer being signed in themselves, and draws a real
 * voucher from THEIR credit — same mechanics as the self-service draw
 * (performCreditVoucherDraw), identical voucher/PDF/e-mail. Deliberately
 * takes no redemption params — the cash register exposes "Uplatniť body
 * pre zľavu" as its own separate action rather than combining the two in
 * one step, so a staff-initiated draw always pays the full price from
 * credit.
 */
export const drawCreditVoucherAsStaff = onCall(async (request) => {
  const db = getFirestore();
  await requireStaffCaller(db, request.auth?.uid);

  const { clubId, customerNumber, kioskVariantId, quantity, appOrigin } = (request.data ?? {}) as Partial<DrawCreditVoucherAsStaffInput>;
  if (
    !clubId ||
    !customerNumber ||
    !kioskVariantId ||
    !appOrigin ||
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_VOUCHER_DRAW_QUANTITY
  ) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/customerNumber/kioskVariantId/quantity/appOrigin.");
  }

  const customerDoc = await findCustomerByNumber(db, clubId, customerNumber);
  const customer = customerDoc.data() as { clubId?: string; email?: string; name?: string; loyaltyPoints?: { arena?: number } };

  return performCreditVoucherDraw(db, customerDoc.ref, customer, clubId, kioskVariantId, quantity, appOrigin, undefined, undefined, undefined);
});

interface CreateVoucherCheckoutSessionInput {
  clubId: string;
  kioskVariantId: string;
  quantity: number;
  appOrigin: string;
  redemptionMode?: "fixed" | "percent";
  redeemUnits?: number;
  tierPercent?: number;
}

/**
 * The card-payment sibling of drawCreditVoucher — same catalog, same
 * redemption rules, but the customer pays the (possibly discounted)
 * remainder by card instead of credit. Creates a `voucherOrders` doc
 * (Admin SDK only, never client-readable/writable — see VoucherOrder's
 * own doc comment) to hand the real work to the Stripe webhook once
 * payment actually succeeds; this callable only ever decides the amount
 * and starts Checkout, same trust boundary every other checkout-session
 * creator in this app already follows.
 */
export const createVoucherCheckoutSession = onCall({ secrets: [stripeSecretKey] }, async (request) => {
  const db = getFirestore();
  const customerSnap = await requireCustomerCaller(db, request.auth?.uid);
  const customerRef = customerSnap.ref;
  const customer = customerSnap.data() as { clubId?: string; email?: string; loyaltyPoints?: { arena?: number } };

  const { clubId, kioskVariantId, quantity, appOrigin, redemptionMode, redeemUnits, tierPercent } = (request.data ?? {}) as Partial<CreateVoucherCheckoutSessionInput>;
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
  if (!customer.email) {
    throw new HttpsError("failed-precondition", "No e-mail on file for this account.");
  }

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const club = clubSnap.data() as
    | { stripeAccountId?: string; paymentsEnabled?: boolean; name?: string; loyalty?: { arena?: RedemptionConfig } }
    | undefined;
  if (!club?.stripeAccountId) {
    throw new HttpsError("failed-precondition", "This club has no connected Stripe account.");
  }
  if (!club.paymentsEnabled) {
    throw new HttpsError("failed-precondition", "Payments are not enabled for this club.");
  }

  const { productName, variantName, price, loyaltyPointsEarned, grantsEntry } = await findKioskVariant(db, clubId, kioskVariantId);
  const pointsAvailable = customer.loyaltyPoints?.arena ?? 0;
  const redemption = computeRedemption(club.loyalty?.arena, quantity, price, redemptionMode, redeemUnits, tierPercent, pointsAvailable);
  if (redemption.totalAmount <= 0) {
    throw new HttpsError(
      "failed-precondition",
      "Nothing left to pay by card for this purchase — draw it from credit or redeem points directly instead."
    );
  }

  const orderRef = db.collection("voucherOrders").doc();
  await orderRef.create({
    clubId,
    uid: customerRef.id,
    kioskVariantId,
    productName,
    variantName,
    quantity,
    unitPrice: price,
    ...(redemptionMode ? { redemptionMode } : {}),
    ...(redemption.pointsNeeded > 0 ? { pointsRedeemed: redemption.pointsNeeded } : {}),
    ...(redemption.freeTicketCount > 0 ? { freeTicketCount: redemption.freeTicketCount } : {}),
    ...(redemption.discountPercent > 0 ? { discountPercent: redemption.discountPercent } : {}),
    // Snapshotted at checkout-creation time, same reasoning every other
    // purchase-time field on this doc already follows (productName,
    // unitPrice, ...) — fulfillVoucherOrder reads it back from here
    // rather than re-querying the kiosk catalog once payment succeeds.
    ...(loyaltyPointsEarned ? { loyaltyPointsEarned } : {}),
    grantsEntry,
    totalAmount: redemption.totalAmount,
    status: "pending",
    createdAt: Timestamp.now()
  });

  const stripe = new Stripe(stripeSecretKey.value());
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "eur",
            product_data: { name: `${productName} — ${variantName} ×${quantity}` },
            unit_amount: Math.round(redemption.totalAmount * 100)
          },
          quantity: 1
        }
      ],
      success_url: `${appOrigin}/moj-ucet?voucherOrder=success`,
      cancel_url: `${appOrigin}/moj-ucet?voucherOrder=cancelled`,
      metadata: { clubId, kind: "voucherPurchase", orderId: orderRef.id },
      payment_intent_data: { metadata: { clubId, kind: "voucherPurchase", orderId: orderRef.id } }
    },
    { stripeAccount: club.stripeAccountId }
  );

  if (!session.url) {
    throw new HttpsError("internal", "Stripe did not return a Checkout Session URL.");
  }

  await orderRef.update({ checkoutSessionId: session.id });
  return { url: session.url };
});

interface CreateGuestVoucherCheckoutSessionInput {
  clubId: string;
  // Only used to build the cancel URL (back to the right product's own
  // buy page) — the catalog lookup itself is entirely by kioskVariantId,
  // same as every other voucher path.
  productId: string;
  kioskVariantId: string;
  quantity: number;
  email: string;
  appOrigin: string;
}

// A very permissive check — this only ever gates what gets typed into a
// Stripe receipt and an email `to` field (Stripe itself re-validates
// before sending anything), not a security boundary.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The genuinely-no-account sibling of createVoucherCheckoutSession — "QR
 * on a printed poster next to the item" (see AdminKioskPage.tsx's
 * per-product QR, KioskItemBuyPage.tsx) lets someone with no loyalty
 * account at all buy entrance tickets by card, straight to Stripe,
 * identified only by the e-mail they type at checkout. No `requireCustomerCaller`
 * — deliberately public/unauthenticated, same exposure profile
 * createKioskOrder/createKioskCheckoutSession (lib/kiosk.ts) already
 * accept for the anonymous kiosk-tablet flow.
 *
 * No redemption/points here at all — there's no account to hold or spend
 * them, so this always charges the full catalog price. The resulting
 * `voucherOrders` doc uses the fixed placeholder `uid: 'guest'` (never a
 * real `customers/{uid}`) and carries `guestEmail` instead, which both
 * `fulfillVoucherOrder`'s own no-op point-read guard and the webhook's
 * e-mail step (functions/src/payments.ts) already know to fall back to —
 * see their own doc comments.
 */
export const createGuestVoucherCheckoutSession = onCall({ secrets: [stripeSecretKey] }, async (request) => {
  const db = getFirestore();

  const { clubId, productId, kioskVariantId, quantity, email, appOrigin } = (request.data ?? {}) as Partial<CreateGuestVoucherCheckoutSessionInput>;
  const trimmedEmail = email?.trim();
  if (
    !clubId ||
    !productId ||
    !kioskVariantId ||
    !appOrigin ||
    !trimmedEmail ||
    !EMAIL_PATTERN.test(trimmedEmail) ||
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_VOUCHER_DRAW_QUANTITY
  ) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/productId/kioskVariantId/quantity/email/appOrigin.");
  }

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const club = clubSnap.data() as { stripeAccountId?: string; paymentsEnabled?: boolean } | undefined;
  if (!club?.stripeAccountId) {
    throw new HttpsError("failed-precondition", "This club has no connected Stripe account.");
  }
  if (!club.paymentsEnabled) {
    throw new HttpsError("failed-precondition", "Payments are not enabled for this club.");
  }

  const { productName, variantName, price, grantsEntry } = await findKioskVariant(db, clubId, kioskVariantId);
  const totalAmount = Math.round(price * quantity * 100) / 100;

  const orderRef = db.collection("voucherOrders").doc();
  await orderRef.create({
    clubId,
    uid: "guest",
    guestEmail: trimmedEmail,
    kioskVariantId,
    productName,
    variantName,
    quantity,
    unitPrice: price,
    grantsEntry,
    totalAmount,
    status: "pending",
    createdAt: Timestamp.now()
  });

  const stripe = new Stripe(stripeSecretKey.value());
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      customer_email: trimmedEmail,
      line_items: [
        {
          price_data: {
            currency: "eur",
            product_data: { name: `${productName} — ${variantName} ×${quantity}` },
            unit_amount: Math.round(totalAmount * 100)
          },
          quantity: 1
        }
      ],
      // Same webhook branch as the signed-in path (metadata.kind ===
      // "voucherPurchase") handles this too — fulfillVoucherOrder works
      // identically regardless of who the order's for, see this
      // function's own doc comment.
      success_url: `${appOrigin}/kiosk/vstupenky/${orderRef.id}`,
      cancel_url: `${appOrigin}/kiosk/polozka/${productId}?guestOrder=cancelled`,
      metadata: { clubId, kind: "voucherPurchase", orderId: orderRef.id },
      payment_intent_data: { metadata: { clubId, kind: "voucherPurchase", orderId: orderRef.id } }
    },
    { stripeAccount: club.stripeAccountId }
  );

  if (!session.url) {
    throw new HttpsError("internal", "Stripe did not return a Checkout Session URL.");
  }

  await orderRef.update({ checkoutSessionId: session.id });
  return { url: session.url };
});

/**
 * Finishes a `voucherOrders` purchase once the Stripe webhook
 * (functions/src/payments.ts) confirms payment — creates the vouchers,
 * deducts any redeemed points, and emails the PDF, mirroring
 * drawCreditVoucher's own tail exactly except the money came from Stripe
 * instead of `credit`. Exported so payments.ts (a different module, same
 * project — unlike the real src/functions boundary, these can freely
 * import each other) can call it from the webhook; idempotency (a
 * redelivered Stripe event) is the CALLER's job, same as every other
 * webhook branch in that file already handles its own.
 */
export async function fulfillVoucherOrder(
  db: FirebaseFirestore.Firestore,
  tx: FirebaseFirestore.Transaction,
  order: {
    id: string;
    clubId: string;
    uid: string;
    kioskVariantId: string;
    productName: string;
    variantName: string;
    quantity: number;
    unitPrice: number;
    freeTicketCount?: number;
    pointsRedeemed?: number;
    discountPercent?: number;
    loyaltyPointsEarned?: number;
    // See KioskProduct.grantsEntry's own doc comment — snapshotted onto
    // the voucherOrders doc at checkout-creation time (both
    // createVoucherCheckoutSession and createGuestVoucherCheckoutSession
    // above); missing (an order predating this field) reads as false,
    // same safe default createVoucherDocsInTx's own param already takes.
    grantsEntry?: boolean;
    totalAmount: number;
  },
  paymentIntentId: string | null
): Promise<{ vouchers: { id: string; token: string }[]; expiresAt: Date; pointsEarned: number }> {
  // A guest order (createGuestVoucherCheckoutSession, uid: 'guest') never
  // sets pointsRedeemed/loyaltyPointsEarned — there's no account to credit
  // or deduct — so needsPointsRead below is always false for one and the
  // customers/guest lookup this function would otherwise build is simply
  // never read. Nothing here needs its own guest branch.
  const orderRef = db.doc(`voucherOrders/${order.id}`);

  // Per-ticket flat rate snapshotted on the order at checkout time (see
  // createVoucherCheckoutSession) — same reasoning performCreditVoucherDraw's
  // own pointsEarned already documents.
  const pointsEarned = Math.max(0, Math.round((order.loyaltyPointsEarned ?? 0) * order.quantity));

  // Firestore transactions require every read before any write — the
  // points balance (if either redeeming or earning applies) must be read
  // here, before the writes below, even though it reads slightly out of
  // the order this function otherwise documents its steps in.
  const customerRef = db.doc(`customers/${order.uid}`);
  const needsPointsRead = Boolean(order.pointsRedeemed) || pointsEarned > 0;
  const currentPoints = needsPointsRead ? ((await tx.get(customerRef)).data()?.loyaltyPoints?.arena as number | undefined) ?? 0 : 0;

  tx.update(orderRef, { status: "paid", paidAt: Timestamp.now(), ...(paymentIntentId ? { paymentIntentId } : {}) });

  let deducted = 0;
  if (order.pointsRedeemed) {
    // The customer already paid real money for these tickets via Stripe —
    // a race that spent the same points elsewhere between checkout and
    // this webhook must never cost them the tickets they already bought.
    // Deduct whatever's actually available (floored at 0) and log the
    // shortfall rather than throwing.
    deducted = Math.min(order.pointsRedeemed, currentPoints);
    if (deducted !== order.pointsRedeemed) {
      logger.warn("fulfillVoucherOrder: customer had fewer points than reserved at checkout", {
        orderId: order.id,
        expected: order.pointsRedeemed,
        actual: currentPoints
      });
    }
  }
  const pointsDelta = pointsEarned - deducted;
  if (pointsDelta !== 0) {
    tx.update(customerRef, { "loyaltyPoints.arena": currentPoints + pointsDelta });
  }
  if (deducted > 0) {
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId: order.clubId,
      uid: order.uid,
      domain: "arena",
      type: "redeem",
      amount: deducted,
      createdAt: Timestamp.now()
    });
  }
  if (pointsEarned > 0) {
    tx.create(db.collection("loyaltyTransactions").doc(), {
      clubId: order.clubId,
      uid: order.uid,
      domain: "arena",
      type: "earn",
      amount: pointsEarned,
      createdAt: Timestamp.now()
    });
  }

  const expiresAt = Timestamp.fromMillis(Date.now() + CARD_VOUCHER_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const voucherRefs = Array.from({ length: order.quantity }, () => db.collection("creditVouchers").doc());
  const tokens = voucherRefs.map(() => generateToken());
  createVoucherDocsInTx(tx, voucherRefs, tokens, {
    clubId: order.clubId,
    uid: order.uid,
    kioskVariantId: order.kioskVariantId,
    productName: order.productName,
    variantName: order.variantName,
    unitPrice: order.unitPrice,
    freeTicketCount: order.freeTicketCount ?? 0,
    paymentMethod: "card",
    expiresAt,
    grantsEntry: order.grantsEntry === true,
    voucherOrderId: order.id
  });

  return { vouchers: voucherRefs.map((ref, i) => ({ id: ref.id, token: tokens[i] })), expiresAt: expiresAt.toDate(), pointsEarned };
}

interface CreateCreditTopUpCheckoutSessionInput {
  clubId: string;
  amount: number;
  appOrigin: string;
}

// A sanity bound, not a real limit — same reasoning MAX_CREDIT_TRANSFER_AMOUNT
// documents above.
const MAX_CREDIT_TOPUP_AMOUNT = 1000;

/**
 * Card-payment way to add straight to one's own pre-paid `credit`
 * balance — "Kúpiť kredit kartou" under "Digitálne a online služby"
 * (MyAccountPage.tsx). Unlike createVoucherCheckoutSession there's no
 * ticket catalog/variant here at all, just a flat euro amount the
 * customer picked — so the pending-order doc (`creditTopUpOrders`) only
 * needs to remember who/how much; fulfillCreditTopUpOrder (below) is
 * what actually credits the balance once the Stripe webhook confirms
 * payment.
 */
export const createCreditTopUpCheckoutSession = onCall({ secrets: [stripeSecretKey] }, async (request) => {
  const db = getFirestore();
  const customerSnap = await requireCustomerCaller(db, request.auth?.uid);
  const customerRef = customerSnap.ref;
  const customer = customerSnap.data() as { clubId?: string; email?: string };

  const { clubId, amount, appOrigin } = (request.data ?? {}) as Partial<CreateCreditTopUpCheckoutSessionInput>;
  if (!clubId || !appOrigin || typeof amount !== "number" || amount <= 0 || amount > MAX_CREDIT_TOPUP_AMOUNT) {
    throw new HttpsError("invalid-argument", "Missing or invalid clubId/amount/appOrigin.");
  }
  if (customer.clubId !== clubId) {
    throw new HttpsError("permission-denied", "Club mismatch.");
  }
  if (!customer.email) {
    throw new HttpsError("failed-precondition", "No e-mail on file for this account.");
  }

  const clubSnap = await db.doc(`clubs/${clubId}`).get();
  const club = clubSnap.data() as { stripeAccountId?: string; paymentsEnabled?: boolean } | undefined;
  if (!club?.stripeAccountId) {
    throw new HttpsError("failed-precondition", "This club has no connected Stripe account.");
  }
  if (!club.paymentsEnabled) {
    throw new HttpsError("failed-precondition", "Payments are not enabled for this club.");
  }

  const orderRef = db.collection("creditTopUpOrders").doc();
  await orderRef.create({
    clubId,
    uid: customerRef.id,
    amount,
    status: "pending",
    createdAt: Timestamp.now()
  });

  const stripe = new Stripe(stripeSecretKey.value());
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "eur",
            product_data: { name: "Nahratie kreditu" },
            unit_amount: Math.round(amount * 100)
          },
          quantity: 1
        }
      ],
      success_url: `${appOrigin}/moj-ucet?creditTopUp=success`,
      cancel_url: `${appOrigin}/moj-ucet?creditTopUp=cancelled`,
      metadata: { clubId, kind: "creditTopUp", orderId: orderRef.id },
      payment_intent_data: { metadata: { clubId, kind: "creditTopUp", orderId: orderRef.id } }
    },
    { stripeAccount: club.stripeAccountId }
  );

  if (!session.url) {
    throw new HttpsError("internal", "Stripe did not return a Checkout Session URL.");
  }

  await orderRef.update({ checkoutSessionId: session.id });
  return { url: session.url };
});

/**
 * Finishes a `creditTopUpOrders` purchase once the Stripe webhook
 * (functions/src/payments.ts) confirms payment — credits the balance and
 * logs the audit row. The webhook owns idempotency (checking
 * order.status before ever calling this) and the confirmation email,
 * same division fulfillVoucherOrder/its own webhook branch already keep
 * between this file and that one.
 */
export async function fulfillCreditTopUpOrder(
  db: FirebaseFirestore.Firestore,
  tx: FirebaseFirestore.Transaction,
  order: { id: string; clubId: string; uid: string; amount: number }
): Promise<number> {
  const orderRef = db.doc(`creditTopUpOrders/${order.id}`);
  const customerRef = db.doc(`customers/${order.uid}`);
  const customerSnap = await tx.get(customerRef);
  const current = (customerSnap.data()?.credit as number | undefined) ?? 0;
  const updated = current + order.amount;
  tx.update(orderRef, { status: "paid", paidAt: Timestamp.now() });
  tx.update(customerRef, { credit: updated });
  tx.create(db.collection("loyaltyTransactions").doc(), {
    clubId: order.clubId,
    uid: order.uid,
    domain: "arena",
    type: "creditTopUp",
    amount: order.amount,
    createdAt: Timestamp.now()
  });
  return updated;
}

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

/**
 * Self-service "zrušiť účet" — the registration-time consent notice
 * (CustomerSignupPage.tsx) explicitly promises that cancelling the
 * account immediately erases every trace of the customer's data, so
 * this deletes the real `customers/{uid}` doc, every
 * `loyaltyTransactions` row naming this uid (per explicit product
 * direction to delete the audit trail too rather than anonymize-and-
 * keep it — "žiadna stopa" means none), and the Firebase Auth account
 * itself. A stray `pendingCustomerSignups/{uid}` doc is also cleared,
 * though it should never actually exist for an already-finalized
 * account (see that type's own doc comment).
 *
 * Deliberately does NOT touch `creditVouchers` naming this uid — an
 * already-drawn or card-paid voucher is a real, independent entrance
 * ticket (its own QR/token, possibly already scanned at the gate or
 * still physically valid), not personal data that only lives inside the
 * account; deleting an unused one would void a ticket already paid for
 * with real money or drawn from the customer's own credit. This mirrors
 * the existing `uid: 'guest'` case `CreditVoucher`'s own doc comment
 * already documents — a voucher routinely outlives the account that
 * created it.
 *
 * Any remaining `loyaltyPoints`/`credit` balance is simply gone with the
 * deleted doc, never paid out — exactly what the consent notice states
 * (the balance is forfeited for the club's benefit, not refunded).
 */
export const deleteCustomerAccount = onCall(async (request) => {
  const db = getFirestore();
  const customerSnap = await requireCustomerCaller(db, request.auth?.uid);
  const uid = customerSnap.id;

  // A single customer's own transaction history is always small enough
  // to fit one batch (Firestore's 500-write cap) — unlike the club-wide
  // cleanup jobs elsewhere in this file, this never needs chunking.
  const txSnap = await db.collection("loyaltyTransactions").where("uid", "==", uid).get();
  const batch = db.batch();
  txSnap.docs.forEach((d) => batch.delete(d.ref));
  batch.delete(customerSnap.ref);
  batch.delete(db.doc(`pendingCustomerSignups/${uid}`));
  await batch.commit();

  try {
    await getAuth().deleteUser(uid);
  } catch (err) {
    // The Firestore doc (the real account record) is already gone; a
    // missing/already-deleted Auth user at this point isn't fatal — same
    // tolerance deleteStaffAccount's own Auth cleanup already accepts.
    logger.warn("deleteCustomerAccount: Auth user delete failed after Firestore delete", { uid, err: String(err) });
  }
});
