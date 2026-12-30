import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Ticket, Minus, Plus, CreditCard } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { payForVoucherAsGuest } from '@/lib/loyalty'
import { KioskProduct } from '@/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_QUANTITY = 20

function fmt(n: number): string {
  return n.toFixed(2).replace('.', ',')
}

/**
 * "Kúpiť vstupenku" — the no-login landing page a per-product QR code
 * (AdminKioskPage.tsx's own QR button, printed and stuck next to the real
 * item) opens: buy exactly this product by card, no tablet, no browsing
 * the whole kiosk catalog. A plain ordinary page (normal header/back
 * button), not the locked kiosk-tablet chrome `/kiosk` itself uses — this
 * is meant to be scanned on a customer's OWN phone from wherever the
 * poster is, not necessarily at the venue at all.
 *
 * Two paths, matching whether a loyalty account happens to be signed in
 * on this device:
 * - Signed in → a link straight into `/moj-ucet`'s own already-built
 *   "Kúpiť lístok" flow (credit/points/card), pre-scoped to this product
 *   (see MyAccountPage.tsx's own `?kupitProdukt=` handling) — reuses that
 *   flow's full redemption logic rather than re-implementing it here.
 * - Always available regardless of login state: a plain guest checkout
 *   (variant + quantity + e-mail, straight to Stripe via
 *   createGuestVoucherCheckoutSession) — no account, no points, full
 *   catalog price, delivered by the e-mail typed here. See
 *   KioskGuestTicketsPage.tsx for what happens after payment.
 */
export default function KioskItemBuyPage() {
  const { t } = useTranslation()
  const { productId } = useParams<{ productId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const { customer } = useAuth()
  const { club, loading: clubLoading } = useClubData()

  const [products, setProducts] = useState<(KioskProduct & { id: string })[] | null>(null)
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cancelled, setCancelled] = useState(false)

  useEffect(() => {
    if (!club) return
    fetchKioskProducts(club.id).then(setProducts)
  }, [club])

  useEffect(() => {
    if (searchParams.get('guestOrder') === 'cancelled') {
      setCancelled(true)
      searchParams.delete('guestOrder')
      setSearchParams(searchParams, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const product = products?.find((p) => p.id === productId && p.active) ?? null

  useEffect(() => {
    if (product && !variantId) setVariantId(product.variants[0]?.id ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product])

  const variant = product?.variants.find((v) => v.id === variantId) ?? null
  const total = variant ? variant.price * quantity : 0
  const emailValid = EMAIL_PATTERN.test(email.trim())
  const canPay = Boolean(product && variant) && quantity >= 1 && emailValid && !!club?.paymentsEnabled && !submitting

  const handlePay = async () => {
    if (!club || !product || !variant || !canPay) return
    setSubmitting(true)
    setError(null)
    try {
      await payForVoucherAsGuest(club.id, product.id, variant.id, quantity, email.trim())
    } catch (err) {
      setError(err instanceof Error ? err.message : t('kioskBuy.payError'))
      setSubmitting(false)
    }
  }

  if (clubLoading || products === null) {
    return (
      <div className="content-container py-12 max-w-md mx-auto text-center">
        <BackButton fallback="/" />
        <p className="text-text-muted mt-6">{t('common.loading')}</p>
      </div>
    )
  }

  if (!product) {
    return (
      <div className="content-container py-12 max-w-md mx-auto text-center space-y-4">
        <BackButton fallback="/" />
        <h1 className="text-white text-xl font-bold">{t('kioskBuy.notFoundTitle')}</h1>
        <p className="text-text-secondary">{t('kioskBuy.notFoundNotice')}</p>
      </div>
    )
  }

  return (
    <div className="content-container py-10 max-w-md mx-auto space-y-6">
      <BackButton fallback="/" />

      <div className="flex items-center gap-3">
        {product.imageUrl ? (
          <img src={product.imageUrl} alt="" className="h-12 w-12 rounded-xl border border-border object-cover shrink-0" />
        ) : (
          <div className="h-12 w-12 rounded-xl border border-border flex items-center justify-center text-primary shrink-0">
            <Ticket className="h-6 w-6" />
          </div>
        )}
        <h1 className="text-white text-xl font-bold">{product.name}</h1>
      </div>

      {customer && (
        <Link
          to={`/moj-ucet?kupitProdukt=${product.id}`}
          className="flex items-center justify-between gap-3 rounded-xl border border-border px-4 py-3.5 hover:border-primary transition-colors"
        >
          <span className="text-white font-semibold text-sm">{t('kioskBuy.useAccount', { name: customer.name })}</span>
          <span className="text-primary text-sm font-semibold shrink-0">{t('kioskBuy.useAccountCta')}</span>
        </Link>
      )}

      {cancelled && <p className="text-status-danger text-sm">{t('kioskBuy.cancelled')}</p>}
      {error && <p className="text-status-danger text-sm">{error}</p>}

      <div className="space-y-2">
        <Label className="text-white">{t('kioskBuy.selectVariant')}</Label>
        {product.variants.map((v) => {
          const active = v.id === variantId
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => setVariantId(v.id)}
              className={`w-full flex items-center gap-3 text-left rounded-xl border px-3.5 py-3 transition-colors ${
                active ? 'border-primary bg-primary/10' : 'border-border hover:border-primary'
              }`}
            >
              <span className={`h-5 w-5 min-w-[20px] rounded-full border-2 ${active ? 'border-primary bg-primary' : 'border-border'}`} />
              <span className="flex-1 text-white font-semibold text-sm">{v.name}</span>
              <span className="text-primary font-bold text-sm tabular-nums">{fmt(v.price)} €</span>
            </button>
          )
        })}
      </div>

      <div className="flex items-center justify-between">
        <span className="text-text-secondary text-sm">{t('kioskBuy.quantity')}</span>
        <div className="flex items-center gap-4">
          <button
            type="button"
            aria-label={t('cashRegister.decreaseQuantity')}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            className="h-10 w-10 rounded-full border-2 border-border flex items-center justify-center text-white hover:border-primary transition-colors"
          >
            <Minus className="h-4 w-4" />
          </button>
          <span className="text-xl font-extrabold text-white tabular-nums min-w-[24px] text-center">{quantity}</span>
          <button
            type="button"
            aria-label={t('cashRegister.increaseQuantity')}
            onClick={() => setQuantity((q) => Math.min(MAX_QUANTITY, q + 1))}
            className="h-10 w-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div>
        <Label htmlFor="guestEmail" className="text-white">
          {t('kioskBuy.emailLabel')}
        </Label>
        <Input
          id="guestEmail"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="vas@email.sk"
          className="bg-background-dark border-border text-white"
        />
        <p className="text-text-muted text-xs mt-1">{t('kioskBuy.emailHint')}</p>
      </div>

      <div className="flex items-center justify-between rounded-lg border border-border px-3.5 py-2.5">
        <span className="text-text-secondary text-sm">{t('kioskBuy.totalLabel')}</span>
        <span className="text-primary font-extrabold text-lg tabular-nums">{fmt(total)} €</span>
      </div>

      {!club?.paymentsEnabled ? (
        <p className="text-status-danger text-sm text-center">{t('kioskBuy.paymentsDisabled')}</p>
      ) : (
        <Button
          type="button"
          disabled={!canPay}
          onClick={handlePay}
          className="w-full flex items-center justify-center gap-2 bg-primary hover:bg-primary-gold text-primary-foreground"
        >
          <CreditCard className="h-4 w-4" />
          {submitting ? t('kioskBuy.redirecting') : t('kioskBuy.payButton')}
        </Button>
      )}
    </div>
  )
}
