import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Ticket, ShoppingCart, ChevronLeft, CreditCard, Printer, Mail, QrCode, CheckCircle2, Minus, Plus, X } from 'lucide-react'
import { useClubData } from '@/hooks/useClubData'
import {
  createKioskCheckoutSession,
  createKioskOrder,
  fetchKioskOrder,
  fetchKioskProducts,
  sendKioskOrderEmail
} from '@/lib/kiosk'
import { generateQrDataUrl } from '@/lib/qrcode'
import { KioskOrder, KioskOrderLine, KioskProduct } from '@/types'

type Screen = 'select' | 'detail' | 'order' | 'redirecting' | 'waitingForPhone' | 'confirming' | 'timedOut' | 'phoneCancelled' | 'success'
type Delivery = 'choice' | 'email-form' | 'email-sent' | 'printed' | 'shown' | null

interface CartLine extends KioskOrderLine {
  id: string
}

const POLL_MS = 2500
// Short timeout for the tablet-redirects-itself flow — the customer is
// already mid-Checkout when this starts polling, so a stuck/abandoned
// payment should surface quickly. The phone-QR flow (below) needs much
// longer: the customer still has to pick up their phone, scan, wait for
// Checkout to load, and type/approve a payment, all while the tablet just
// sits there with nothing else to do.
const POLL_TIMEOUT_MS = 30000
const PHONE_POLL_TIMEOUT_MS = 180000
// This is an unattended kiosk tablet that can sit open on the SELECT screen
// for hours — an admin adding/removing a product or swapping its photo
// should show up without someone walking over to reload the tablet.
// Re-polling the catalog (rather than a Firestore onSnapshot listener)
// matches this app's established "no real-time listener anywhere" stance
// (see the Tournament live-scoreboard section of CLAUDE.md) — every other
// "stay fresh" screen already uses setInterval, not onSnapshot.
const PRODUCTS_POLL_MS = 15000

function fmt(n: number): string {
  return n.toFixed(2).replace('.', ',')
}

/**
 * The entrance kiosk ("Riešenie 2" in CLAUDE.md) — a touch tablet at the
 * door: tap a tile, pick a variant (dospelí/dieťa/s voucherom, from
 * KioskProduct.variants — see AdminKioskPage.tsx for where these come
 * from) and a quantity, build an order across several products at once,
 * pay by card, then choose to print or email the ticket. Always a locked,
 * chrome-less full-screen view (see App.tsx's isTvScreen check) — there is
 * deliberately no way to navigate out of this page from the UI itself; a
 * real deployment locks the tablet's own OS to this one URL (Android
 * kiosk-launcher app, or iPad Guided Access).
 *
 * Payment reuses the exact same create-pending-doc-then-redirect shape
 * every other real-money flow in this app uses (see createKioskOrder/
 * createKioskCheckoutSession, src/lib/kiosk.ts): this page never decides
 * whether a payment succeeded on its own — only stripeWebhook
 * (functions/src/payments.ts) flipping the order's `status` to 'paid' is
 * ever trusted, so the success screen polls for that after Stripe redirects
 * back here, same pattern TrainingPaymentStatusPage.tsx already
 * established.
 *
 * Visual design follows the house style established on MyAccountPage.tsx
 * (see CLAUDE.md's "MyAccountPage's look is the new default design
 * language" note), same as AdminKioskPage.tsx/DigitalCashRegisterPage.tsx
 * — the page's own root background moved from `bg-background-dark` to
 * the true-black `bg-background-darkest`, and every tile/panel/icon-box
 * that used to sit on a filled `bg-background-card`/`bg-background-dark`
 * square now just has a plain border instead, so grouping reads from
 * spacing and a border, not a grey box. The one exception is the e-mail
 * `<input>` on the success screen, which keeps `bg-background-dark` —
 * matching every other form field's background in this app, not a
 * "panel" this note is about.
 */
export default function KioskPage() {
  const { club } = useClubData()
  const [searchParams, setSearchParams] = useSearchParams()

  const [products, setProducts] = useState<(KioskProduct & { id: string })[]>([])
  const [loadingProducts, setLoadingProducts] = useState(true)
  const [cart, setCart] = useState<CartLine[]>([])
  const [screen, setScreen] = useState<Screen>('select')

  const [detailProductId, setDetailProductId] = useState<string | null>(null)
  const [detailVariantId, setDetailVariantId] = useState<string | null>(null)
  const [detailQty, setDetailQty] = useState(1)

  const [payBusy, setPayBusy] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)

  const [order, setOrder] = useState<(KioskOrder & { id: string }) | null>(null)
  const [delivery, setDelivery] = useState<Delivery>(null)
  const [email, setEmail] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [printQr, setPrintQr] = useState<string | null>(null)
  const [payQr, setPayQr] = useState<string | null>(null)
  const isPhoneDevice = searchParams.get('src') === 'phone'

  const startedReturnFlowRef = useRef(false)
  const pollCancelledRef = useRef(false)

  // Shared by both ways this page ever learns a KioskOrder got paid: the
  // tablet redirecting itself to Checkout and coming back (short timeout —
  // the customer is already mid-payment when this starts), and the
  // phone-QR flow below (long timeout — the tablet is just waiting idle
  // while the customer does everything on their own phone). Only
  // stripeWebhook ever actually flips `status` to 'paid' (see this file's
  // own top comment) — this never decides payment success on its own.
  const pollForPayment = (orderId: string, timeoutMs: number, onFound?: () => void) => {
    pollCancelledRef.current = false
    const startedAt = Date.now()
    const poll = async () => {
      if (pollCancelledRef.current) return
      const found = await fetchKioskOrder(orderId)
      if (pollCancelledRef.current) return
      if (found?.status === 'paid') {
        setOrder(found)
        setDelivery('choice')
        setScreen('success')
        onFound?.()
        return
      }
      if (Date.now() - startedAt > timeoutMs) {
        setScreen('timedOut')
        return
      }
      setTimeout(poll, POLL_MS)
    }
    poll()
  }

  useEffect(() => {
    if (!club) return
    let cancelled = false
    const refresh = () => {
      fetchKioskProducts(club.id).then((all) => {
        if (cancelled) return
        setProducts(all.filter((p) => p.active))
        setLoadingProducts(false)
      })
    }
    refresh()
    const interval = setInterval(refresh, PRODUCTS_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [club])

  // Stripe redirects back here with ?status=success|cancelled&orderId=...
  // after Checkout — a 'success' redirect doesn't mean the payment is
  // actually recorded yet, only the webhook flipping `status` to 'paid'
  // does, so this polls for a short while rather than trusting the
  // redirect itself (see this file's own doc comment).
  useEffect(() => {
    const status = searchParams.get('status')
    const orderId = searchParams.get('orderId')
    if (!status || !orderId || startedReturnFlowRef.current) return
    startedReturnFlowRef.current = true

    if (status === 'cancelled') {
      // On the customer's own phone (the QR-scan flow below), the tablet
      // is the one still waiting/polling — this tab just needs a short,
      // self-contained "you can close this" message, not the full tile
      // picker a cancel on the tablet itself resets to.
      setScreen(isPhoneDevice ? 'phoneCancelled' : 'select')
      setSearchParams({}, { replace: true })
      return
    }
    if (status !== 'success') return

    setScreen('confirming')
    pollForPayment(orderId, POLL_TIMEOUT_MS, () => setSearchParams({}, { replace: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const openDetail = (product: KioskProduct & { id: string }) => {
    setDetailProductId(product.id)
    setDetailVariantId(product.variants[0]?.id ?? null)
    setDetailQty(1)
    setScreen('detail')
  }

  const detailProduct = products.find((p) => p.id === detailProductId) ?? null
  const detailVariant = detailProduct?.variants.find((v) => v.id === detailVariantId) ?? null

  const addToCart = () => {
    if (!detailProduct || !detailVariant) return
    const id = `${detailProduct.id}:${detailVariant.id}`
    setCart((prev) => {
      const existing = prev.find((l) => l.id === id)
      if (existing) {
        return prev.map((l) => (l.id === id ? { ...l, qty: l.qty + detailQty } : l))
      }
      return [
        ...prev,
        {
          id,
          productId: detailProduct.id,
          productName: detailProduct.name,
          variantId: detailVariant.id,
          variantName: detailVariant.name,
          unitPrice: detailVariant.price,
          qty: detailQty,
          grantsEntry: detailProduct.grantsEntry ?? false
        }
      ]
    })
    setScreen('select')
  }

  const removeCartLine = (id: string) => setCart((prev) => prev.filter((l) => l.id !== id))

  // Abandons the whole order (not just one line) from the review screen —
  // no KioskOrder doc exists yet at this point (only created once a pay
  // button is tapped), so there's nothing to clean up server-side, just
  // the in-memory cart.
  const handleCancelOrder = () => {
    setCart([])
    setPayError(null)
    setScreen('select')
  }

  const countByProduct = (productId: string) => cart.filter((l) => l.productId === productId).reduce((s, l) => s + l.qty, 0)

  const totalCount = cart.reduce((s, l) => s + l.qty, 0)
  const totalPrice = cart.reduce((s, l) => s + l.qty * l.unitPrice, 0)


  const createOrderFromCart = (clubId: string) =>
    createKioskOrder({
      clubId,
      lines: cart.map((line) => ({
        productId: line.productId,
        productName: line.productName,
        variantId: line.variantId,
        variantName: line.variantName,
        unitPrice: line.unitPrice,
        qty: line.qty,
        grantsEntry: line.grantsEntry ?? false
      }))
    })

  const handlePay = async () => {
    if (!club || cart.length === 0) return
    setPayBusy(true)
    setPayError(null)
    try {
      const orderId = await createOrderFromCart(club.id)
      setScreen('redirecting')
      const url = await createKioskCheckoutSession({ clubId: club.id, orderId, appOrigin: window.location.origin })
      window.location.href = url
    } catch {
      setPayError('Platbu sa nepodarilo spustiť. Skúste to prosím znova.')
      setScreen('order')
    } finally {
      setPayBusy(false)
    }
  }

  // Alternative to handlePay above: instead of redirecting the shared wall
  // tablet itself to Stripe (typing a card number on a public screen), show
  // a QR of the same Checkout URL and let the customer complete payment on
  // their OWN phone — saved card / Apple Pay / Google Pay, and nobody else
  // reads their card details over their shoulder. The tablet never
  // navigates away; it just polls the order (pollForPayment, long timeout)
  // until the phone's own payment completes, then shows the same success
  // screen the direct-entry flow would have. `viaPhone: true` tags the
  // Checkout Session's success/cancel URLs with `&src=phone` so that when
  // THIS SAME /kiosk route loads again on the customer's phone, it knows
  // not to offer the "Vytlačiť" option there (no printer next to a phone).
  const handlePayViaPhone = async () => {
    if (!club || cart.length === 0) return
    setPayBusy(true)
    setPayError(null)
    try {
      const orderId = await createOrderFromCart(club.id)
      await createKioskCheckoutSession({ clubId: club.id, orderId, appOrigin: window.location.origin, viaPhone: true })
      // The QR encodes OUR OWN short redirect link, not the real (200+
      // character) Stripe Checkout URL directly — that URL is long enough
      // to need a QR too dense to reliably scan at a normal on-screen
      // kiosk size (the same lesson already learned for the "striedačka"
      // board's own QR, see CLAUDE.md). KioskPayRedirectPage.tsx reads the
      // real URL (checkoutUrl, stored on the order by the call above) and
      // bounces the phone there.
      const qr = await generateQrDataUrl(`${window.location.origin}/kiosk/pay/${orderId}`, { errorCorrectionLevel: 'L' })
      setPayQr(qr)
      setScreen('waitingForPhone')
      pollForPayment(orderId, PHONE_POLL_TIMEOUT_MS)
    } catch {
      setPayError('Platbu sa nepodarilo spustiť. Skúste to prosím znova.')
      setScreen('order')
    } finally {
      setPayBusy(false)
    }
  }

  const handleCancelWaitingForPhone = () => {
    pollCancelledRef.current = true
    setPayQr(null)
    setScreen('order')
  }

  const handlePrint = async () => {
    if (!order) return
    const url = `${window.location.origin}/kiosk/vstup/${order.id}/${order.cancellationToken}`
    const qr = await generateQrDataUrl(url)
    setPrintQr(qr)
    requestAnimationFrame(() => {
      window.print()
      setDelivery('printed')
    })
  }

  // No printer/e-mail needed at all — just show the QR large enough on the
  // kiosk's own screen for the customer to photograph with their phone
  // before walking to the entrance.
  const handleShowQr = async () => {
    if (!order) return
    const url = `${window.location.origin}/kiosk/vstup/${order.id}/${order.cancellationToken}`
    const qr = await generateQrDataUrl(url)
    setPrintQr(qr)
    setDelivery('shown')
  }

  const handleSendEmail = async () => {
    if (!club || !order || !email.trim() || !email.includes('@')) {
      setEmailError('Zadajte platnú e-mailovú adresu.')
      return
    }
    setEmailBusy(true)
    setEmailError(null)
    try {
      await sendKioskOrderEmail({ clubId: club.id, orderId: order.id, email: email.trim(), appOrigin: window.location.origin })
      setDelivery('email-sent')
    } catch {
      setEmailError('E-mail sa nepodarilo odoslať. Skúste to prosím znova.')
    } finally {
      setEmailBusy(false)
    }
  }

  const handleNewOrder = () => {
    pollCancelledRef.current = true
    setCart([])
    setOrder(null)
    setDelivery(null)
    setEmail('')
    setEmailError(null)
    setPrintQr(null)
    setPayQr(null)
    startedReturnFlowRef.current = false
    setScreen('select')
  }

  return (
    <div className="h-dvh w-full overflow-hidden bg-background-darkest text-white flex flex-col print:hidden">
      {/* Top bar — no nav, no back, no menu: nothing to tap your way out with. */}
      <div className="shrink-0 h-14 flex items-center justify-between gap-3 px-4 sm:px-5 border-b border-border">
        <div className="flex items-center gap-2.5 min-w-0">
          <img src="/icon-192.png" alt="" className="h-7 w-7 rounded-md shrink-0" />
          <span className="font-bold text-sm sm:text-base truncate">{club?.name ?? 'Pokladňa'}</span>
        </div>
        <span className="shrink-0 text-xs text-text-muted mono">kiosk režim</span>
      </div>

      {/* SELECT — tiles render at a fixed, generous natural size (240px);
          the COLUMN COUNT is left to CSS grid's own `auto-fit` rather than
          computed in JS from product count — auto-fit works out how many
          240px columns actually fit the real, live container width (and
          collapses any left over beyond what's needed), so a narrow
          portrait tablet automatically gets fewer, never-overflowing
          columns and a wider one gets more, reacting live to rotation/
          resize with no extra code. Anchored to the TOP of the area (not
          vertically centered) with any leftover space simply left blank
          below — a kiosk tablet is often tall (portrait), and centering a
          handful of tiles mid-screen read as "stuck in the middle" rather
          than a filled, top-anchored layout. The icon box inside each tile
          is deliberately large (not a small badge) since it's the
          placeholder for a future real product photo (scarf, hat, ...) —
          sized now so a photo dropped in later still reads clearly without
          another resize pass. The whole area is still capped at max-w-5xl
          so tiles don't stretch indefinitely on a very wide screen, and
          scrolls if a future, much larger catalog overflows the visible
          height. */}
      {screen === 'select' && (
        <div className="flex-1 min-h-0 flex flex-col items-center">
          <div className="w-full max-w-5xl flex-1 min-h-0 px-4 sm:px-6 pt-4 overflow-y-auto">
            {loadingProducts ? (
              <p className="text-text-muted">Načítava sa...</p>
            ) : products.length === 0 ? (
              <p className="text-text-muted">Momentálne nie je k dispozícii žiadna ponuka.</p>
            ) : (
              <div className="grid gap-4 justify-center grid-cols-[repeat(auto-fit,240px)]">
                {products.map((product) => {
                  const count = countByProduct(product.id)
                  const fromPrice = Math.min(...product.variants.map((v) => v.price))
                  return (
                    <button
                      key={product.id}
                      type="button"
                      onClick={() => openDetail(product)}
                      className="relative w-[240px] rounded-2xl border border-border flex flex-col items-center gap-3 p-4 hover:border-primary transition-colors"
                    >
                      {count > 0 && (
                        <span className="absolute -top-2.5 -right-2.5 min-w-[30px] h-8 px-2.5 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-extrabold text-sm shadow">
                          ×{count}
                        </span>
                      )}
                      {product.imageUrl ? (
                        <img src={product.imageUrl} alt="" className="h-40 w-40 rounded-2xl border border-border object-cover" />
                      ) : (
                        <div className="h-40 w-40 rounded-2xl border border-border flex items-center justify-center text-primary">
                          <Ticket className="h-16 w-16" />
                        </div>
                      )}
                      <p className="font-extrabold text-base text-center leading-tight">{product.name}</p>
                      <p className="mono text-text-muted text-sm">od {fmt(fromPrice)} €</p>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="shrink-0 w-full max-w-5xl mx-auto my-3 sm:my-4 rounded-2xl border border-border px-4 sm:px-5 py-3.5 sm:py-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 shrink-0 rounded-xl bg-primary text-primary-foreground flex items-center justify-center">
                <ShoppingCart className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs text-text-muted">
                  {totalCount} {totalCount === 1 ? 'lístok' : 'lístky'}
                </p>
                <p className="mono text-xl font-extrabold">{fmt(totalPrice)} €</p>
              </div>
            </div>
            <button
              type="button"
              disabled={cart.length === 0}
              onClick={() => setScreen('order')}
              className="rounded-xl px-6 py-4 font-extrabold text-base disabled:cursor-not-allowed disabled:bg-border disabled:text-text-muted bg-primary text-primary-foreground hover:bg-primary-gold"
            >
              Zobraziť objednávku
            </button>
          </div>
        </div>
      )}

      {/* DETAIL */}
      {screen === 'detail' && detailProduct && (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col px-4 sm:px-6 py-5 max-w-xl w-full mx-auto">
          <button
            type="button"
            onClick={() => setScreen('select')}
            className="flex items-center gap-1.5 text-text-muted text-sm mb-4 self-start"
          >
            <ChevronLeft className="h-4 w-4" /> Späť na výber
          </button>

          <div className="flex items-center gap-4 mb-6">
            <div className="h-12 w-12 rounded-xl border border-border flex items-center justify-center text-primary">
              <Ticket className="h-6 w-6" />
            </div>
            <p className="font-extrabold text-2xl">{detailProduct.name}</p>
          </div>

          <p className="text-text-muted text-xs uppercase tracking-wide font-bold mb-2">Vyberte variantu</p>
          <div className="flex flex-col gap-2 mb-6">
            {detailProduct.variants.map((v) => {
              const selected = v.id === detailVariantId
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setDetailVariantId(v.id)}
                  className={`flex items-center justify-between rounded-xl border-2 px-4 py-3.5 ${
                    selected ? 'border-primary bg-primary/10' : 'border-border'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <span className={`h-5 w-5 rounded-full border-2 ${selected ? 'border-primary bg-primary' : 'border-border-light'}`} />
                    <span className="font-semibold text-base">{v.name}</span>
                  </span>
                  <span className="mono font-bold text-primary">{fmt(v.price)} €</span>
                </button>
              )
            })}
          </div>

          <div className="flex items-center justify-between mb-6">
            <span className="font-semibold text-text-secondary">Počet</span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                aria-label="Menej"
                onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                className="h-11 w-11 rounded-xl border border-border flex items-center justify-center"
              >
                <Minus className="h-5 w-5" />
              </button>
              <span className="mono font-extrabold text-xl w-8 text-center">{detailQty}</span>
              <button
                type="button"
                aria-label="Viac"
                onClick={() => setDetailQty((q) => q + 1)}
                className="h-11 w-11 rounded-xl bg-primary text-primary-foreground flex items-center justify-center"
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={addToCart}
            className="mt-auto w-full rounded-2xl bg-primary text-primary-foreground font-extrabold text-lg py-4"
          >
            Pridať do objednávky — {fmt((detailVariant?.price ?? 0) * detailQty)} €
          </button>
        </div>
      )}

      {/* ORDER REVIEW */}
      {screen === 'order' && (
        <div className="flex-1 min-h-0 flex flex-col px-4 sm:px-6 py-5 max-w-2xl w-full mx-auto">
          <button
            type="button"
            onClick={() => setScreen('select')}
            className="flex items-center gap-1.5 text-text-muted text-sm mb-3 self-start"
          >
            <ChevronLeft className="h-4 w-4" /> Pridať ďalšie položky
          </button>
          <div className="flex items-center justify-between gap-3 mb-3">
            <h1 className="font-extrabold text-2xl">Vaša objednávka</h1>
            <button type="button" onClick={handleCancelOrder} className="shrink-0 text-status-danger text-sm font-semibold">
              Zrušiť objednávku
            </button>
          </div>

          {payError && <p className="text-status-danger text-sm mb-3">{payError}</p>}

          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2">
            {cart.map((line) => (
              <div key={line.id} className="flex items-center gap-3 border border-border rounded-xl px-4 py-3">
                <span className="mono shrink-0 h-8 w-8 rounded-lg border border-border text-primary flex items-center justify-center font-bold text-sm">
                  {line.qty}×
                </span>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm">{line.productName}</p>
                  <p className="text-text-muted text-xs">{line.variantName}</p>
                </div>
                <span className="mono font-bold">{fmt(line.unitPrice * line.qty)} €</span>
                <button
                  type="button"
                  aria-label={`Odstrániť ${line.productName}`}
                  onClick={() => removeCartLine(line.id)}
                  className="shrink-0 h-9 w-9 rounded-lg border border-border text-status-danger flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="shrink-0 mt-4 rounded-2xl border border-border px-5 py-4 flex flex-col gap-3">
            <div>
              <p className="text-xs text-text-muted">
                Spolu — {totalCount} {totalCount === 1 ? 'lístok' : 'lístky'}
              </p>
              <p className="mono text-2xl font-extrabold">{fmt(totalPrice)} €</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={payBusy || cart.length === 0}
                onClick={handlePay}
                className="flex-1 flex items-center justify-center gap-2.5 rounded-xl bg-primary text-primary-foreground font-extrabold text-base px-5 py-3.5 disabled:opacity-60"
              >
                <CreditCard className="h-5 w-5" />
                Zaplatiť kartou tu
              </button>
              <button
                type="button"
                disabled={payBusy || cart.length === 0}
                onClick={handlePayViaPhone}
                className="flex-1 flex items-center justify-center gap-2.5 rounded-xl border-2 border-primary text-primary font-extrabold text-base px-5 py-3.5 disabled:opacity-60"
              >
                <QrCode className="h-5 w-5" />
                Zaplatiť cez QR v telefóne
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WAITING FOR PHONE — tablet shows the QR, polls in the background */}
      {screen === 'waitingForPhone' && (
        <div className="flex-1 flex flex-col items-center justify-center gap-5 px-6 text-center">
          {payQr && (
            <img
              src={payQr}
              alt="QR kód na platbu"
              className="w-64 h-64 sm:w-72 sm:h-72 rounded-lg bg-white p-2"
              style={{ imageRendering: 'pixelated' }}
            />
          )}
          <div>
            <p className="font-extrabold text-xl">Naskenujte QR kód telefónom</p>
            <p className="text-text-secondary text-sm mt-1">Platbu dokončíte pohodlne vo svojom telefóne — {fmt(totalPrice)} €</p>
          </div>
          <div className="h-8 w-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <button type="button" onClick={handleCancelWaitingForPhone} className="rounded-xl border border-border px-6 py-3 font-semibold text-sm">
            Zrušiť
          </button>
        </div>
      )}

      {/* PHONE-SIDE "payment cancelled" — reached only on the customer's
          own phone (src=phone), which has nothing else to fall back to. */}
      {screen === 'phoneCancelled' && (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="font-bold text-lg">Platba bola zrušená.</p>
          <p className="text-text-muted text-sm">Túto stránku môžete zavrieť.</p>
        </div>
      )}

      {/* REDIRECTING / CONFIRMING (waiting on Stripe) */}
      {(screen === 'redirecting' || screen === 'confirming') && (
        <div className="flex-1 flex flex-col items-center justify-center gap-5 px-6 text-center">
          <div className="h-10 w-10 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="font-bold text-lg">{screen === 'redirecting' ? 'Presmerúva sa na platbu...' : 'Overuje sa platba...'}</p>
        </div>
      )}

      {screen === 'timedOut' && (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 px-6 text-center">
          <p className="font-bold text-lg">Platbu sa nepodarilo včas overiť.</p>
          <p className="text-text-muted text-sm max-w-sm">
            Ak vám bola suma odpočítaná, obráťte sa prosím na personál klubu s potvrdzovacím kódom z e-mailu/účtenky.
          </p>
          <button type="button" onClick={handleNewOrder} className="rounded-xl border border-border px-6 py-3 font-semibold">
            Nový nákup
          </button>
        </div>
      )}

      {/* SUCCESS */}
      {screen === 'success' && order && (
        <div className="flex-1 flex flex-col items-center justify-center gap-5 px-6 text-center">
          <div className="h-16 w-16 rounded-full bg-status-success flex items-center justify-center">
            <CheckCircle2 className="h-9 w-9 text-background-dark" />
          </div>
          <p className="font-extrabold text-xl">Platba úspešná — {fmt(order.totalAmount)} €</p>

          {delivery === 'choice' && (
            <>
              <p className="text-text-muted text-sm">Ako chcete dostať svoj lístok (QR kód)?</p>
              <div className="flex flex-wrap justify-center gap-3 sm:gap-4">
                {!isPhoneDevice && (
                  <button
                    type="button"
                    onClick={handlePrint}
                    className="flex flex-col items-center gap-2 w-28 sm:w-36 rounded-2xl border-2 border-border hover:border-primary transition-colors py-4 sm:py-5 px-3"
                  >
                    <Printer className="h-6 w-6 text-primary" />
                    <span className="font-bold text-sm">Vytlačiť</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDelivery('email-form')}
                  className="flex flex-col items-center gap-2 w-28 sm:w-36 rounded-2xl border-2 border-border hover:border-primary transition-colors py-4 sm:py-5 px-3"
                >
                  <Mail className="h-6 w-6 text-primary" />
                  <span className="font-bold text-sm">Poslať e-mailom</span>
                </button>
                <button
                  type="button"
                  onClick={handleShowQr}
                  className="flex flex-col items-center gap-2 w-28 sm:w-36 rounded-2xl border-2 border-border hover:border-primary transition-colors py-4 sm:py-5 px-3"
                >
                  <QrCode className="h-6 w-6 text-primary" />
                  <span className="font-bold text-sm">Zobraziť QR</span>
                </button>
              </div>
            </>
          )}

          {delivery === 'email-form' && (
            <div className="flex flex-col gap-2.5 w-full max-w-sm">
              <label htmlFor="kioskEmail" className="text-xs text-text-muted text-left">
                Zadajte e-mail, pošleme QR kód lístka
              </label>
              <div className="flex gap-2">
                <input
                  id="kioskEmail"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="vas@email.sk"
                  className="flex-1 bg-background-dark border border-border rounded-xl px-4 py-3 text-white"
                />
                <button
                  type="button"
                  onClick={handleSendEmail}
                  disabled={emailBusy}
                  className="shrink-0 bg-primary text-primary-foreground rounded-xl px-5 font-extrabold disabled:opacity-60"
                >
                  {emailBusy ? '...' : 'Odoslať'}
                </button>
              </div>
              {emailError && <p className="text-status-danger text-xs">{emailError}</p>}
            </div>
          )}

          {delivery === 'printed' && (
            <div className="flex items-center gap-4 border border-border rounded-2xl px-6 py-4 max-w-sm">
              <Printer className="h-10 w-10 text-primary shrink-0" />
              <p className="text-sm text-left">Váš lístok sa tlačí — odtrhnite si ho a naskenujte pri vstupe.</p>
            </div>
          )}

          {delivery === 'shown' && printQr && (
            <div className="flex flex-col items-center gap-3 border border-border rounded-2xl px-6 py-5">
              <img src={printQr} alt="QR kód vstupenky" className="w-56 h-56 sm:w-64 sm:h-64 rounded-lg bg-white p-2" />
              <p className="text-sm text-text-secondary">Odfoťte si tento QR kód a naskenujte ho pri vstupe.</p>
            </div>
          )}

          {delivery === 'email-sent' && (
            <div className="flex items-center gap-3 border border-border rounded-2xl px-6 py-4">
              <CheckCircle2 className="h-6 w-6 text-status-success shrink-0" />
              <p className="font-semibold text-sm">QR kód odoslaný na {email}</p>
            </div>
          )}

          {delivery && delivery !== 'email-form' && (
            <button type="button" onClick={handleNewOrder} className="mt-2 rounded-xl border border-border px-6 py-3 font-semibold text-sm">
              Nový nákup
            </button>
          )}
        </div>
      )}

      {/* Hidden print-only receipt, rendered only in print output. */}
      {order && printQr && (
        <div className="hidden print:flex print:flex-col print:items-center print:gap-3 print:p-6 print:text-black">
          <p className="font-bold text-lg">{club?.name}</p>
          <p className="font-bold">Vstupenka</p>
          <div className="text-sm">
            {order.lines.map((l, i) => (
              <p key={i}>
                {l.qty}× {l.productName} — {l.variantName}
              </p>
            ))}
          </div>
          <p className="font-bold">Spolu: {fmt(order.totalAmount)} €</p>
          <p>Potvrdzovací kód: {order.confirmationCode}</p>
          <img src={printQr} alt="QR kód vstupenky" className="w-48 h-48" />
          <p className="text-xs">Naskenujte tento QR kód pri vstupe.</p>
        </div>
      )}
    </div>
  )
}
