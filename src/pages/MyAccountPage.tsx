import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { QrCode, Ticket, Snowflake, Smartphone, Pencil } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { drawCreditVoucher, payForVoucherByCard, RedemptionChoice } from '@/lib/loyalty'
import { fetchCustomer, updateCustomerProfile } from '@/lib/customers'
import { KioskProduct, KioskVariant } from '@/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import QrCodeDisplay from '@/components/QrCodeDisplay'

interface FlatVariant {
  key: string
  productName: string
  variant: KioskVariant
}

// A plain full-width row tile, matching the "rest of this screen looks
// like the signed-out hub's own service tiles" request — no card/grey
// background of its own, just a border, so it reads as part of the
// page's black background rather than a separate panel.
function HubTile({
  icon,
  label,
  onClick,
  to
}: {
  icon: React.ReactNode
  label: string
  onClick?: () => void
  to?: string
}) {
  const content = (
    <div className="flex-1 flex items-center gap-3 rounded-xl border border-border px-4 py-3.5 hover:border-primary transition-colors">
      <div className="text-primary">{icon}</div>
      <p className="text-white font-semibold text-sm">{label}</p>
    </div>
  )
  if (to) {
    return (
      <Link to={to} className="flex flex-1">
        {content}
      </Link>
    )
  }
  return (
    <button type="button" onClick={onClick} className="flex flex-1 text-left">
      {content}
    </button>
  )
}

// Identity (Fáza 1) + loyalty balances and the credit→voucher draw
// (Fáza 3C — see CLAUDE.md's "Kredit → vstupenky" note). Reuses the
// exact same priced ticket catalog the entrance kiosk already has
// (KioskProduct.variants) rather than a separate list, so a price is
// only ever set in one place.
//
// Redesigned per explicit product direction into the signed-in
// customer's own fixed-height, no-scroll "hub" screen (App.tsx's
// isFixedHeightPage flag sizes <main> to exactly fit under the header
// for the /moj-ucet route) — no BackButton (it used to bounce back to
// /prihlasenie, the page the customer arrived from right after signing
// in, which looked like a bug since they're already logged in), no
// grey card panels (every section sits directly on the app's black
// background), the QR code tucked behind a small icon + popup instead
// of always taking up screen space, and three tiles below matching the
// signed-out hub's own look (buy a ticket / reserve ice / a "Digitálne
// a online služby" placeholder tile — a bigger feature left for later).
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

  const [ticketDialogOpen, setTicketDialogOpen] = useState(false)
  const [qrDialogOpen, setQrDialogOpen] = useState(false)
  const [comingSoonOpen, setComingSoonOpen] = useState(false)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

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
      setTicketDialogOpen(true)
    } else if (voucherOrder === 'cancelled') {
      setDrawError(t('customer.cardPayCancelled'))
      setTicketDialogOpen(true)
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

  const openEditDialog = () => {
    setEditName(customer.name)
    setEditPhone(customer.phone)
    setEditError(null)
    setEditDialogOpen(true)
  }

  const handleSaveProfile = async () => {
    if (!editName.trim() || !editPhone.trim()) {
      setEditError(t('customer.profileInvalid'))
      return
    }
    setEditSaving(true)
    setEditError(null)
    try {
      await updateCustomerProfile(customer.uid, { name: editName.trim(), phone: editPhone.trim() })
      setCustomer((c) => (c ? { ...c, name: editName.trim(), phone: editPhone.trim() } : c))
      setEditDialogOpen(false)
    } catch (err) {
      console.error('Update customer profile failed:', err)
      setEditError(err instanceof Error ? err.message : t('customer.drawError'))
    } finally {
      setEditSaving(false)
    }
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
    <div className="h-full flex flex-col overflow-hidden">
      <div className="content-container max-w-sm mx-auto w-full flex-1 min-h-0 flex flex-col py-4 gap-3">
        <div className="text-center shrink-0">
          <div className="flex items-center justify-center gap-1.5">
            <p className="text-white font-semibold">{customer.name}</p>
            <button type="button" onClick={openEditDialog} aria-label={t('customer.editProfile')} className="text-text-muted hover:text-primary">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex items-center justify-center gap-5 mt-2">
            <p className="text-primary font-bold text-lg leading-none">
              {customer.loyaltyPoints?.arena ?? 0} <span className="text-text-muted text-xs font-normal">{t('customer.pointsLabel')}</span>
            </p>
            <p className="text-primary font-bold text-lg leading-none">
              {(customer.credit ?? 0).toFixed(2)} € <span className="text-text-muted text-xs font-normal">{t('customer.creditLabel')}</span>
            </p>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col justify-center gap-3">
          <HubTile icon={<Ticket className="h-5 w-5" />} label={t('customer.buyTicket')} onClick={() => setTicketDialogOpen(true)} />
          <HubTile icon={<Snowflake className="h-5 w-5" />} label={t('hub.reserveRink')} to="/book" />
          <HubTile icon={<Smartphone className="h-5 w-5" />} label={t('customer.digitalServices')} onClick={() => setComingSoonOpen(true)} />
        </div>

        <div className="shrink-0 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setQrDialogOpen(true)}
            aria-label={t('customer.showQr')}
            className="h-11 w-11 rounded-full border border-border text-primary flex items-center justify-center hover:border-primary transition-colors"
          >
            <QrCode className="h-5 w-5" />
          </button>
          <button type="button" onClick={handleLogout} className="text-text-muted text-xs underline underline-offset-2">
            {t('customer.logout')}
          </button>
        </div>
      </div>

      <Dialog open={qrDialogOpen} onOpenChange={setQrDialogOpen}>
        <DialogContent className="max-w-xs flex flex-col items-center">
          <DialogHeader>
            <DialogTitle className="text-white text-center">{t('customer.yourQr')}</DialogTitle>
          </DialogHeader>
          <QrCodeDisplay
            value={customer.customerNumber}
            filename={`vernostna-karta-${customer.customerNumber}.png`}
            label={t('customer.yourNumber', { number: customer.customerNumber })}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={comingSoonOpen} onOpenChange={setComingSoonOpen}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.digitalServices')}</DialogTitle>
          </DialogHeader>
          <p className="text-text-secondary text-sm">{t('hub.comingSoon')}</p>
        </DialogContent>
      </Dialog>

      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.accountDetailsTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {editError && <p className="text-status-danger text-sm">{editError}</p>}
            <div>
              <Label htmlFor="editName" className="text-white">{t('common.name')}</Label>
              <Input
                id="editName"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="bg-background-dark border-border text-white"
              />
            </div>
            <div>
              <Label className="text-white">{t('common.email')}</Label>
              <p className="text-text-muted text-sm">{customer.email}</p>
            </div>
            <div>
              <Label htmlFor="editPhone" className="text-white">{t('common.phone')}</Label>
              <Input
                id="editPhone"
                type="tel"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="bg-background-dark border-border text-white"
              />
            </div>
            <div>
              <Label className="text-white">{t('customer.customerNumberLabel')}</Label>
              <p className="text-text-muted text-sm">{customer.customerNumber}</p>
            </div>
            <Button
              type="button"
              disabled={editSaving}
              onClick={handleSaveProfile}
              className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
            >
              {editSaving ? t('customer.drawing') : t('common.save')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={ticketDialogOpen} onOpenChange={setTicketDialogOpen}>
        <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.drawVoucherTitle')}</DialogTitle>
          </DialogHeader>
          {variants.length === 0 ? (
            <p className="text-text-secondary text-sm">{t('cashRegister.noProducts')}</p>
          ) : (
            <div className="space-y-3">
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
                    <option key={v.key} value={v.key} className="bg-background-dark text-white">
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
                    <option value="none" className="bg-background-dark text-white">{t('customer.redemptionNone')}</option>
                    {redemptionFixed && (
                      <option value="fixed" className="bg-background-dark text-white">
                        {t('customer.redemptionModeFixed', { points: redemptionFixed.pointsPerTicket })}
                      </option>
                    )}
                    {redemptionPercentTiers.length > 0 && (
                      <option value="percent" className="bg-background-dark text-white">{t('customer.redemptionModePercent')}</option>
                    )}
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
                          <option key={tier.percent} value={tier.percent} className="bg-background-dark text-white">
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
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
