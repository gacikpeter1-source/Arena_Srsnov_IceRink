import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { drawCreditVoucher, payForVoucherByCard, RedemptionChoice } from '@/lib/loyalty'
import { fetchCustomer } from '@/lib/customers'
import { KioskProduct, KioskVariant } from '@/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'
import QrCodeDisplay from '@/components/QrCodeDisplay'

interface FlatVariant {
  key: string
  productName: string
  variant: KioskVariant
}

// Identity (Fáza 1) + loyalty balances and the credit→voucher draw
// (Fáza 3C — see CLAUDE.md's "Kredit → vstupenky" note). Reuses the
// exact same priced ticket catalog the entrance kiosk already has
// (KioskProduct.variants) rather than a separate list, so a price is
// only ever set in one place.
export default function MyAccountPage() {
  const { t } = useTranslation()
  const { customer: authCustomer, logout } = useAuth()
  const { club } = useClubData()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const [customer, setCustomer] = useState(authCustomer)
  const [variants, setVariants] = useState<FlatVariant[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [redemptionMode, setRedemptionMode] = useState<'none' | 'fixed' | 'percent'>('none')
  // Fixed mode: how many tickets to make free. Percent mode: which
  // configured tier (by its `percent` value, as a string for the
  // <select>) the customer picked — not a count, since tiers are a
  // curated list, not a repeatable block.
  const [redeemUnits, setRedeemUnits] = useState('1')
  const [selectedTierPercent, setSelectedTierPercent] = useState('')
  const [drawing, setDrawing] = useState(false)
  const [payingByCard, setPayingByCard] = useState(false)
  const [drawError, setDrawError] = useState<string | null>(null)
  const [drawSuccess, setDrawSuccess] = useState<string | null>(null)

  useEffect(() => setCustomer(authCustomer), [authCustomer])

  // Stripe's own return from createVoucherCheckoutSession — see
  // lib/loyalty.ts's payForVoucherByCard. The webhook (not this page)
  // does the actual voucher creation/email, so this is just a plain
  // acknowledgement; clearing the param keeps a page refresh from
  // re-showing it.
  useEffect(() => {
    const voucherOrder = searchParams.get('voucherOrder')
    if (voucherOrder === 'success') {
      setDrawSuccess(t('customer.cardPaySuccess'))
    } else if (voucherOrder === 'cancelled') {
      setDrawError(t('customer.cardPayCancelled'))
    }
    if (voucherOrder) {
      searchParams.delete('voucherOrder')
      setSearchParams(searchParams, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!club) return
    fetchKioskProducts(club.id).then((products: (KioskProduct & { id: string })[]) => {
      const flat = products
        .filter((p) => p.active)
        .flatMap((p) => p.variants.map((v) => ({ key: v.id, productName: p.name, variant: v })))
      setVariants(flat)
      if (flat.length > 0) setSelectedKey(flat[0].key)
    })
  }, [club])

  const selectedVariant = variants.find((v) => v.key === selectedKey)?.variant
  const parsedQuantity = Number(quantity)
  const parsedRedeemUnits = Number(redeemUnits)
  const pointsAvailable = customer?.loyaltyPoints?.arena ?? 0

  const redemptionFixed = club?.loyalty?.arena?.redemptionFixed
  const redemptionPercentTiers = club?.loyalty?.arena?.redemptionPercentTiers ?? []
  const selectedTier = redemptionPercentTiers.find((t) => t.percent.toString() === selectedTierPercent)

  // Mirrors functions/src/loyalty.ts's own computeRedemption — purely for
  // a live preview; the server always re-validates and is the only thing
  // that actually moves a balance.
  const redemption = useMemo(() => {
    const baseTotal = selectedVariant && Number.isFinite(parsedQuantity) && parsedQuantity > 0 ? selectedVariant.price * parsedQuantity : 0
    if (!selectedVariant || redemptionMode === 'none') {
      return { pointsNeeded: 0, freeTicketCount: 0, discountPercent: 0, totalAmount: baseTotal }
    }
    if (redemptionMode === 'fixed' && redemptionFixed && Number.isInteger(parsedRedeemUnits) && parsedRedeemUnits >= 1) {
      const freeTicketCount = Math.min(parsedRedeemUnits, parsedQuantity)
      const pointsNeeded = freeTicketCount * redemptionFixed.pointsPerTicket
      return {
        pointsNeeded,
        freeTicketCount,
        discountPercent: 0,
        totalAmount: selectedVariant.price * (parsedQuantity - freeTicketCount)
      }
    }
    if (redemptionMode === 'percent' && selectedTier) {
      const discountPercent = Math.min(100, selectedTier.percent)
      return { pointsNeeded: selectedTier.points, freeTicketCount: 0, discountPercent, totalAmount: baseTotal * (1 - discountPercent / 100) }
    }
    return { pointsNeeded: 0, freeTicketCount: 0, discountPercent: 0, totalAmount: baseTotal }
  }, [selectedVariant, parsedQuantity, redemptionMode, parsedRedeemUnits, redemptionFixed, selectedTier])

  const totalPrice = redemption.totalAmount
  const redemptionAffordable = redemption.pointsNeeded <= pointsAvailable

  if (!customer) return null

  const handleLogout = async () => {
    await logout()
    navigate('/')
  }

  const redemptionChoice = (): RedemptionChoice => {
    if (redemptionMode === 'none') return {}
    if (redemptionMode === 'fixed') return { redemptionMode, redeemUnits: parsedRedeemUnits }
    return { redemptionMode, tierPercent: selectedTier?.percent }
  }

  const handleDraw = async () => {
    if (!club || !selectedVariant || !Number.isInteger(parsedQuantity) || parsedQuantity < 1) {
      setDrawError(t('customer.drawInvalid'))
      return
    }
    setDrawError(null)
    setDrawSuccess(null)
    setDrawing(true)
    try {
      const { newBalance } = await drawCreditVoucher(club.id, selectedVariant.id, parsedQuantity, redemptionChoice())
      setCustomer((c) => (c ? { ...c, credit: newBalance } : c))
      const fresh = await fetchCustomer(customer.uid)
      if (fresh) setCustomer(fresh)
      setDrawSuccess(t('customer.drawSuccess', { count: parsedQuantity, email: customer.email }))
      setQuantity('1')
      setRedemptionMode('none')
    } catch (err) {
      console.error('Draw credit voucher failed:', err)
      setDrawError(err instanceof Error ? err.message : t('customer.drawError'))
    } finally {
      setDrawing(false)
    }
  }

  const handlePayByCard = async () => {
    if (!club || !selectedVariant || !Number.isInteger(parsedQuantity) || parsedQuantity < 1) {
      setDrawError(t('customer.drawInvalid'))
      return
    }
    setDrawError(null)
    setDrawSuccess(null)
    setPayingByCard(true)
    try {
      // Redirects the browser to Stripe — nothing more happens here;
      // control never returns to this component on the success path.
      await payForVoucherByCard(club.id, selectedVariant.id, parsedQuantity, redemptionChoice())
    } catch (err) {
      console.error('Create voucher checkout session failed:', err)
      setDrawError(err instanceof Error ? err.message : t('customer.drawError'))
      setPayingByCard(false)
    }
  }

  return (
    <div className="content-container py-12 max-w-sm mx-auto space-y-4">
      <BackButton fallback="/" />

      <Card className="arena-card">
        <CardHeader>
          <CardTitle className="text-white">{t('customer.accountTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-1 text-sm">
            <p className="text-white font-medium">{customer.name}</p>
            <p className="text-text-secondary">{customer.email}</p>
            <p className="text-text-secondary">{customer.phone}</p>
          </div>

          <div className="flex flex-col items-center gap-2">
            <QrCodeDisplay
              value={customer.customerNumber}
              filename={`vernostna-karta-${customer.customerNumber}.png`}
              label={t('customer.yourQr')}
            />
            <p className="text-text-muted text-xs">
              {t('customer.yourNumber', { number: customer.customerNumber })}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="arena-card">
        <CardContent className="py-5">
          <div className="grid grid-cols-2 gap-3 text-center">
            <div className="rounded-md bg-background-dark border border-border py-3">
              <p className="text-2xl font-bold text-primary">{customer.loyaltyPoints?.arena ?? 0}</p>
              <p className="text-text-muted text-xs">{t('customer.pointsLabel')}</p>
            </div>
            <div className="rounded-md bg-background-dark border border-border py-3">
              <p className="text-2xl font-bold text-primary">{(customer.credit ?? 0).toFixed(2)} €</p>
              <p className="text-text-muted text-xs">{t('customer.creditLabel')}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {variants.length > 0 && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-3">
              <h2 className="text-white font-medium text-sm">{t('customer.drawVoucherTitle')}</h2>
              {drawError && <p className="text-status-danger text-sm">{drawError}</p>}
              {drawSuccess && <p className="text-status-success text-sm">{drawSuccess}</p>}
              <div>
                <Label htmlFor="voucherVariant" className="text-white">{t('customer.selectTicket')}</Label>
                <select
                  id="voucherVariant"
                  value={selectedKey}
                  onChange={(e) => setSelectedKey(e.target.value)}
                  className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
                >
                  {variants.map((v) => (
                    <option key={v.key} value={v.key}>
                      {v.productName} — {v.variant.name} ({v.variant.price.toFixed(2)} €)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="voucherQuantity" className="text-white">{t('customer.quantity')}</Label>
                <Input
                  id="voucherQuantity"
                  type="number"
                  min="1"
                  max="20"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="bg-background-dark border-border text-white"
                />
              </div>

              {(redemptionFixed || redemptionPercentTiers.length > 0) && pointsAvailable > 0 && (
                <div className="space-y-2">
                  <Label htmlFor="redemptionMode" className="text-white">{t('customer.redemptionMode')}</Label>
                  <select
                    id="redemptionMode"
                    value={redemptionMode}
                    onChange={(e) => {
                      const mode = e.target.value as 'none' | 'fixed' | 'percent'
                      setRedemptionMode(mode)
                      if (mode === 'percent' && redemptionPercentTiers.length > 0) {
                        setSelectedTierPercent(redemptionPercentTiers[0].percent.toString())
                      }
                    }}
                    className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
                  >
                    <option value="none">{t('customer.redemptionNone')}</option>
                    {redemptionFixed && (
                      <option value="fixed">{t('customer.redemptionModeFixed', { points: redemptionFixed.pointsPerTicket })}</option>
                    )}
                    {redemptionPercentTiers.length > 0 && <option value="percent">{t('customer.redemptionModePercent')}</option>}
                  </select>
                  {redemptionMode === 'fixed' && (
                    <>
                      <Label htmlFor="redeemUnits" className="text-white">{t('customer.redeemUnitsFixed')}</Label>
                      <Input
                        id="redeemUnits"
                        type="number"
                        min="1"
                        value={redeemUnits}
                        onChange={(e) => setRedeemUnits(e.target.value)}
                        className="bg-background-dark border-border text-white"
                      />
                    </>
                  )}
                  {redemptionMode === 'percent' && (
                    <>
                      <Label htmlFor="tierPercent" className="text-white">{t('customer.selectTier')}</Label>
                      <select
                        id="tierPercent"
                        value={selectedTierPercent}
                        onChange={(e) => setSelectedTierPercent(e.target.value)}
                        className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
                      >
                        {redemptionPercentTiers.map((tier) => (
                          <option key={tier.percent} value={tier.percent}>
                            {t('customer.tierOption', { percent: tier.percent, points: tier.points })}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  {redemptionMode !== 'none' && (
                    <>
                      <p className="text-text-secondary text-xs">
                        {t('customer.pointsNeeded', { points: redemption.pointsNeeded, available: pointsAvailable })}
                      </p>
                      {!redemptionAffordable && <p className="text-status-danger text-xs">{t('customer.notEnoughPoints')}</p>}
                    </>
                  )}
                </div>
              )}

              <p className="text-text-secondary text-sm">{t('customer.totalPrice', { amount: totalPrice.toFixed(2) })}</p>
              <div className="grid grid-cols-1 gap-2">
                <Button
                  type="button"
                  disabled={drawing || payingByCard || !selectedVariant || !redemptionAffordable}
                  onClick={handleDraw}
                  className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
                >
                  {drawing ? t('customer.drawing') : t('customer.drawButton')}
                </Button>
                {club?.paymentsEnabled && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={drawing || payingByCard || !selectedVariant || !redemptionAffordable || totalPrice <= 0}
                    onClick={handlePayByCard}
                    className="w-full"
                  >
                    {payingByCard ? t('customer.drawing') : t('customer.payByCard')}
                  </Button>
                )}
              </div>
          </CardContent>
        </Card>
      )}

      <Button type="button" variant="outline" className="w-full" onClick={handleLogout}>
        {t('customer.logout')}
      </Button>
    </div>
  )
}
