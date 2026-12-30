import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { FirebaseError } from 'firebase/app'
import { QrCode, Ticket, Snowflake, Smartphone, Pencil, ChevronLeft, Wallet, CreditCard, ArrowLeftRight } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { drawCreditVoucher, payForVoucherByCard, payForCreditTopUpByCard, transferCredit, RedemptionChoice } from '@/lib/loyalty'
import { fetchCustomer, updateCustomerProfile, deleteMyAccount } from '@/lib/customers'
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

// "Kúpiť kredit v hotovosti/kartou" + "Previesť kredit", under the
// "Digitálne a online služby" tile — see CLAUDE.md's loyalty-program
// notes. 5 € matches the Digitálna pokladňa's own CREDIT_TOP_UP_STEP
// (the club's smallest purchasable credit amount); a transfer moves
// already-owned credit, not a new purchase, so it steps by a plain 1 €
// instead.
const CREDIT_TOP_UP_STEP = 5
const MIN_CREDIT_TOP_UP = 5
const TRANSFER_STEP = 1
const MIN_TRANSFER = 1

type DigitalServicesStep = 'menu' | 'cash' | 'card' | 'transfer'

// Same shape functions/src/loyalty.ts attaches to every "not enough
// points/credit" HttpsError — see DigitalCashRegisterPage.tsx's own
// identical helper, which this mirrors for the same reason (a dedicated
// "you don't have enough" message instead of a generic error dump).
function getInsufficientDetails(err: unknown): { balance: number; needed: number } | null {
  if (!(err instanceof FirebaseError)) return null
  const details = (err as FirebaseError & { details?: unknown }).details
  if (
    details &&
    typeof details === 'object' &&
    typeof (details as { balance?: unknown }).balance === 'number' &&
    typeof (details as { needed?: unknown }).needed === 'number'
  ) {
    return { balance: (details as { balance: number }).balance, needed: (details as { needed: number }).needed }
  }
  return null
}

// A small, reusable −/amount/+ stepper for a euro amount — same visual
// language as the per-ticket-row steppers in the buy-ticket dialog
// below, just bigger (this is the one thing its own screen is for,
// not a secondary row among several).
function AmountStepper({
  value,
  step,
  min,
  onChange,
  suffix
}: {
  value: number
  step: number
  min: number
  onChange: (next: number) => void
  suffix: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center justify-center gap-5 py-2">
      <button
        type="button"
        aria-label={t('customer.decreaseAmount')}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - step))}
        className="h-12 w-12 shrink-0 rounded-full border-2 border-border flex items-center justify-center text-white text-xl font-semibold disabled:opacity-30"
      >
        −
      </button>
      <span className="text-3xl font-extrabold text-primary tabular-nums min-w-[90px] text-center">
        {value} {suffix}
      </span>
      <button
        type="button"
        aria-label={t('customer.increaseAmount')}
        onClick={() => onChange(value + step)}
        className="h-12 w-12 shrink-0 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xl font-semibold"
      >
        +
      </button>
    </div>
  )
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
  // Keyed by FlatVariant.key — one independent counter per ticket row,
  // per the "no dropdown, each ticket is its own row with -/+" redesign.
  // Missing/zero means "not selected".
  const [quantities, setQuantities] = useState<Record<string, number>>({})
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
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  // "Zmazať účet" — a separate confirm dialog, not a bare window.confirm(),
  // since what it describes (irreversible, forfeits any points/credit
  // balance) is exactly what PrivacyConsentField.tsx's registration-time
  // notice already promised; see lib/customers.ts's deleteMyAccount for
  // what actually gets deleted.
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  // "Digitálne a online služby" — kúpiť kredit (hotovosť/karta) alebo
  // previesť kredit inému zákazníkovi.
  const [digitalServicesOpen, setDigitalServicesOpen] = useState(false)
  const [digitalServicesStep, setDigitalServicesStep] = useState<DigitalServicesStep>('menu')
  const [creditTopUpAmount, setCreditTopUpAmount] = useState(MIN_CREDIT_TOP_UP)
  const [creditTopUpSubmitting, setCreditTopUpSubmitting] = useState(false)
  const [creditTopUpError, setCreditTopUpError] = useState<string | null>(null)
  const [creditTopUpSuccess, setCreditTopUpSuccess] = useState<string | null>(null)
  const [transferEmail, setTransferEmail] = useState('')
  const [transferAmount, setTransferAmount] = useState(MIN_TRANSFER)
  const [transferSubmitting, setTransferSubmitting] = useState(false)
  const [transferError, setTransferError] = useState<string | null>(null)
  const [transferSuccess, setTransferSuccess] = useState<string | null>(null)

  useEffect(() => setCustomer(authCustomer), [authCustomer])

  // Stripe's own return from createVoucherCheckoutSession/
  // createCreditTopUpCheckoutSession — see lib/loyalty.ts's
  // payForVoucherByCard/payForCreditTopUpByCard. The webhook (not this
  // page) does the actual voucher/credit crediting, so this is just a
  // plain acknowledgement; clearing the params keeps a page refresh from
  // re-showing them.
  useEffect(() => {
    const voucherOrder = searchParams.get('voucherOrder')
    if (voucherOrder === 'success') {
      setDrawSuccess(t('customer.cardPaySuccess'))
      setTicketDialogOpen(true)
    } else if (voucherOrder === 'cancelled') {
      setDrawError(t('customer.cardPayCancelled'))
      setTicketDialogOpen(true)
    }
    const creditTopUp = searchParams.get('creditTopUp')
    if (creditTopUp === 'success') {
      setCreditTopUpSuccess(t('customer.creditTopUpCardSuccess'))
      setDigitalServicesOpen(true)
      setDigitalServicesStep('card')
      if (customer) fetchCustomer(customer.uid).then((fresh) => fresh && setCustomer(fresh))
    } else if (creditTopUp === 'cancelled') {
      setCreditTopUpError(t('customer.cardPayCancelled'))
      setDigitalServicesOpen(true)
      setDigitalServicesStep('card')
    }
    if (voucherOrder || creditTopUp) {
      searchParams.delete('voucherOrder')
      searchParams.delete('creditTopUp')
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
    })
  }, [club])

  const setQty = (key: string, qty: number) => {
    setQuantities((prev) => ({ ...prev, [key]: Math.max(0, Math.min(20, qty)) }))
  }

  // KioskItemBuyPage.tsx's "Prihlásený ako X — kúpiť z vernostného účtu"
  // link (reached from a per-product QR code, see AdminKioskPage.tsx) —
  // pre-fills the first variant of the referenced product with qty 1 and
  // opens the same ticket dialog every other purchase here already uses,
  // rather than duplicating its redemption/credit/card logic on a second
  // page. A fresh fetch (not the `variants` effect above) since this only
  // ever runs once, keyed off `club` alone.
  useEffect(() => {
    const productId = searchParams.get('kupitProdukt')
    if (!productId || !club) return
    fetchKioskProducts(club.id).then((products: (KioskProduct & { id: string })[]) => {
      const product = products.find((p) => p.id === productId && p.active)
      const firstVariant = product?.variants[0]
      if (firstVariant) {
        setQty(firstVariant.id, 1)
        setTicketDialogOpen(true)
      }
      searchParams.delete('kupitProdukt')
      setSearchParams(searchParams, { replace: true })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club])

  const selectedEntries = variants.filter((v) => (quantities[v.key] ?? 0) > 0)
  // Redemption (points) and card payment both only ever handle one
  // variant per call (see lib/loyalty.ts) — so they're only offered at
  // all when exactly one ticket row has a nonzero count.
  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0] : null
  const selectedVariant = singleSelected?.variant
  const parsedQuantity = singleSelected ? quantities[singleSelected.key] ?? 0 : 0
  const parsedRedeemUnits = Number(redeemUnits)
  const pointsAvailable = customer?.loyaltyPoints?.arena ?? 0

  const redemptionFixed = club?.loyalty?.arena?.redemptionFixed
  const redemptionPercentTiers = club?.loyalty?.arena?.redemptionPercentTiers ?? []
  const selectedTier = redemptionPercentTiers.find((t) => t.percent.toString() === selectedTierPercent)
  // A mode only ever counts as offerable when it's both configured AND
  // its own toggle (AdminLoyaltyPage.tsx) hasn't been switched off — see
  // LoyaltyDomainConfig.redemptionEnabled's own doc comment.
  const redemptionEnabled = club?.loyalty?.arena?.redemptionEnabled
  const fixedActive = !!redemptionFixed && redemptionEnabled?.fixed !== false
  const percentActive = redemptionPercentTiers.length > 0 && redemptionEnabled?.percent !== false

  // Mirrors functions/src/loyalty.ts's own computeRedemption — purely for
  // a live preview; the server always re-validates and is the only thing
  // that actually moves a balance.
  const redemption = useMemo(() => {
    const baseTotal = selectedVariant && Number.isFinite(parsedQuantity) && parsedQuantity > 0 ? selectedVariant.price * parsedQuantity : 0
    if (!selectedVariant || redemptionMode === 'none') {
      return { pointsNeeded: 0, freeTicketCount: 0, discountPercent: 0, totalAmount: baseTotal }
    }
    if (redemptionMode === 'fixed' && fixedActive && redemptionFixed && Number.isInteger(parsedRedeemUnits) && parsedRedeemUnits >= 1) {
      const freeTicketCount = Math.min(parsedRedeemUnits, parsedQuantity)
      const pointsNeeded = freeTicketCount * redemptionFixed.pointsPerTicket
      return {
        pointsNeeded,
        freeTicketCount,
        discountPercent: 0,
        totalAmount: selectedVariant.price * (parsedQuantity - freeTicketCount)
      }
    }
    if (redemptionMode === 'percent' && percentActive && selectedTier) {
      const discountPercent = Math.min(100, selectedTier.percent)
      return { pointsNeeded: selectedTier.points, freeTicketCount: 0, discountPercent, totalAmount: baseTotal * (1 - discountPercent / 100) }
    }
    return { pointsNeeded: 0, freeTicketCount: 0, discountPercent: 0, totalAmount: baseTotal }
  }, [selectedVariant, parsedQuantity, redemptionMode, parsedRedeemUnits, redemptionFixed, fixedActive, percentActive, selectedTier])

  // Redemption only ever applies to the single-selected case (its own
  // totalAmount already reflects that); with several ticket types picked
  // at once there's nothing to redeem against, so it's a plain sum.
  const plainTotal = selectedEntries.reduce((sum, v) => sum + v.variant.price * (quantities[v.key] ?? 0), 0)
  const totalPrice = singleSelected ? redemption.totalAmount : plainTotal
  const redemptionAffordable = redemption.pointsNeeded <= pointsAvailable

  // "Vybrať z kreditu" only ever meant "draw a voucher paying from
  // credit" — once points redemption is actually active, that label read
  // as wrong (nothing about points in it, even when the whole purchase
  // is covered by points and zero credit changes hands). Swaps to a
  // points-aware label whenever a single ticket type is selected AND
  // redemption is on; the plain credit label is unchanged otherwise.
  const drawButtonLabel =
    singleSelected && redemptionMode !== 'none'
      ? totalPrice <= 0
        ? t('customer.drawButtonPoints')
        : t('customer.drawButtonPointsAndCredit')
      : t('customer.drawButton')

  if (!customer) return null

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

  const handleDeleteAccount = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteMyAccount()
      await logout()
      navigate('/')
    } catch (err) {
      console.error('Delete customer account failed:', err)
      setDeleteError(t('customer.deleteAccountError'))
      setDeleting(false)
    }
  }

  const redemptionChoice = (): RedemptionChoice => {
    if (redemptionMode === 'none') return {}
    if (redemptionMode === 'fixed') return { redemptionMode, redeemUnits: parsedRedeemUnits }
    return { redemptionMode, tierPercent: selectedTier?.percent }
  }

  // Loops one drawCreditVoucher call per selected ticket type — each call
  // is already its own atomic transaction, so a sequence of independent
  // calls is safe; redemption (if active) only ever applies to the one
  // row that's also `singleSelected`, never the others. On a failure
  // partway through, already-drawn rows are zeroed out (not reset to
  // their typed count) so a retry can't re-draw the same tickets twice.
  const handleDraw = async () => {
    if (!club || selectedEntries.length === 0) {
      setDrawError(t('customer.drawInvalid'))
      return
    }
    setDrawError(null)
    setDrawSuccess(null)
    setDrawing(true)
    const succeededKeys: string[] = []
    let succeededCount = 0
    let failure: unknown = null
    for (const entry of selectedEntries) {
      const qty = quantities[entry.key] ?? 0
      if (qty < 1) continue
      const isRedeemed = singleSelected?.key === entry.key && redemptionMode !== 'none'
      try {
        await drawCreditVoucher(club.id, entry.variant.id, qty, isRedeemed ? redemptionChoice() : {})
        succeededKeys.push(entry.key)
        succeededCount += qty
      } catch (err) {
        console.error('Draw credit voucher failed:', err)
        failure = err
        break
      }
    }
    try {
      const fresh = await fetchCustomer(customer.uid)
      if (fresh) setCustomer(fresh)
    } catch (err) {
      console.error('Refresh customer after draw failed:', err)
    }
    if (failure) {
      setQuantities((prev) => {
        const next = { ...prev }
        succeededKeys.forEach((key) => {
          next[key] = 0
        })
        return next
      })
      setDrawError(failure instanceof Error ? failure.message : t('customer.drawError'))
    } else {
      setDrawSuccess(t('customer.drawSuccess', { count: succeededCount, email: customer.email }))
      setQuantities({})
      setRedemptionMode('none')
    }
    setDrawing(false)
  }

  const handlePayByCard = async () => {
    if (!club || !singleSelected || parsedQuantity < 1) {
      setDrawError(t('customer.drawInvalid'))
      return
    }
    setDrawError(null)
    setDrawSuccess(null)
    setPayingByCard(true)
    try {
      // Redirects the browser to Stripe — nothing more happens here;
      // control never returns to this component on the success path.
      await payForVoucherByCard(club.id, singleSelected.variant.id, parsedQuantity, redemptionChoice())
    } catch (err) {
      console.error('Create voucher checkout session failed:', err)
      setDrawError(err instanceof Error ? err.message : t('customer.drawError'))
      setPayingByCard(false)
    }
  }

  const openDigitalServices = () => {
    setDigitalServicesStep('menu')
    setCreditTopUpError(null)
    setCreditTopUpSuccess(null)
    setTransferError(null)
    setTransferSuccess(null)
    setDigitalServicesOpen(true)
  }

  const handleBuyCreditByCard = async () => {
    if (!club) return
    setCreditTopUpError(null)
    setCreditTopUpSuccess(null)
    setCreditTopUpSubmitting(true)
    try {
      // Redirects the browser to Stripe — nothing more happens here.
      await payForCreditTopUpByCard(club.id, creditTopUpAmount)
    } catch (err) {
      console.error('Create credit top-up checkout session failed:', err)
      setCreditTopUpError(err instanceof Error ? err.message : t('customer.drawError'))
      setCreditTopUpSubmitting(false)
    }
  }

  const handleTransferCredit = async () => {
    if (!club) return
    const email = transferEmail.trim()
    if (!email || transferAmount < 1) {
      setTransferError(t('customer.transferInvalid'))
      return
    }
    if (email === customer.email) {
      setTransferError(t('customer.transferSelf'))
      return
    }
    setTransferError(null)
    setTransferSuccess(null)
    setTransferSubmitting(true)
    try {
      const newBalance = await transferCredit(club.id, email, transferAmount)
      setCustomer((c) => (c ? { ...c, credit: newBalance } : c))
      setTransferSuccess(t('customer.transferSuccess', { amount: transferAmount.toFixed(2), email }))
      setTransferEmail('')
      setTransferAmount(MIN_TRANSFER)
    } catch (err) {
      console.error('Transfer credit failed:', err)
      const details = getInsufficientDetails(err)
      if (details) {
        setTransferError(t('customer.notEnoughCredit', { balance: details.balance.toFixed(2), needed: details.needed.toFixed(2) }))
      } else {
        setTransferError(err instanceof Error ? err.message : t('customer.transferError'))
      }
    } finally {
      setTransferSubmitting(false)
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
          <HubTile icon={<Smartphone className="h-5 w-5" />} label={t('customer.digitalServices')} onClick={openDigitalServices} />
        </div>

        <div className="shrink-0 flex items-center justify-center">
          <button
            type="button"
            onClick={() => setQrDialogOpen(true)}
            aria-label={t('customer.showQr')}
            className="h-11 w-11 rounded-full border border-border text-primary flex items-center justify-center hover:border-primary transition-colors"
          >
            <QrCode className="h-5 w-5" />
          </button>
        </div>
      </div>

      <Dialog open={qrDialogOpen} onOpenChange={setQrDialogOpen}>
        <DialogContent className="max-w-sm flex flex-col items-center">
          <DialogHeader>
            <DialogTitle className="text-white text-center">{t('customer.yourQr')}</DialogTitle>
          </DialogHeader>
          <QrCodeDisplay
            value={customer.customerNumber}
            filename={`vernostna-karta-${customer.customerNumber}.png`}
            label={t('customer.yourNumber', { number: customer.customerNumber })}
            size={240}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={digitalServicesOpen} onOpenChange={setDigitalServicesOpen}>
        <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.digitalServices')}</DialogTitle>
          </DialogHeader>

          {digitalServicesStep !== 'menu' && (
            <button
              type="button"
              onClick={() => setDigitalServicesStep('menu')}
              className="flex items-center gap-1 text-text-muted text-sm hover:text-primary -mt-1"
            >
              <ChevronLeft className="h-4 w-4" /> {t('common.back')}
            </button>
          )}

          {digitalServicesStep === 'menu' && (
            <div className="flex flex-col gap-2">
              <HubTile icon={<Wallet className="h-5 w-5" />} label={t('customer.buyCreditCash')} onClick={() => setDigitalServicesStep('cash')} />
              {club?.paymentsEnabled && (
                <HubTile
                  icon={<CreditCard className="h-5 w-5" />}
                  label={t('customer.buyCreditCard')}
                  onClick={() => setDigitalServicesStep('card')}
                />
              )}
              <HubTile
                icon={<ArrowLeftRight className="h-5 w-5" />}
                label={t('customer.transferCreditMenu')}
                onClick={() => setDigitalServicesStep('transfer')}
              />
            </div>
          )}

          {digitalServicesStep === 'cash' && (
            <div className="flex flex-col items-center gap-3">
              <p className="text-text-secondary text-sm text-center">{t('customer.cashTopUpInstructions')}</p>
              <QrCodeDisplay
                value={customer.customerNumber}
                filename={`vernostna-karta-${customer.customerNumber}.png`}
                label={t('customer.yourNumber', { number: customer.customerNumber })}
                size={180}
              />
            </div>
          )}

          {digitalServicesStep === 'card' && (
            <div className="space-y-3">
              {creditTopUpError && <p className="text-status-danger text-sm">{creditTopUpError}</p>}
              {creditTopUpSuccess && <p className="text-status-success text-sm">{creditTopUpSuccess}</p>}
              <p className="text-text-secondary text-sm">{t('customer.creditTopUpCardIntro')}</p>
              <AmountStepper
                value={creditTopUpAmount}
                step={CREDIT_TOP_UP_STEP}
                min={MIN_CREDIT_TOP_UP}
                onChange={setCreditTopUpAmount}
                suffix="€"
              />
              <Button
                type="button"
                disabled={creditTopUpSubmitting}
                onClick={handleBuyCreditByCard}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {creditTopUpSubmitting ? t('customer.drawing') : t('customer.payByCard')}
              </Button>
            </div>
          )}

          {digitalServicesStep === 'transfer' && (
            <div className="space-y-3">
              {transferError && <p className="text-status-danger text-sm">{transferError}</p>}
              {transferSuccess && <p className="text-status-success text-sm">{transferSuccess}</p>}
              <div>
                <Label htmlFor="transferEmail" className="text-white">{t('customer.transferRecipientEmail')}</Label>
                <Input
                  id="transferEmail"
                  type="email"
                  value={transferEmail}
                  onChange={(e) => setTransferEmail(e.target.value)}
                  className="bg-background-dark border-border text-white"
                />
              </div>
              <AmountStepper value={transferAmount} step={TRANSFER_STEP} min={MIN_TRANSFER} onChange={setTransferAmount} suffix="€" />
              <Button
                type="button"
                disabled={transferSubmitting}
                onClick={handleTransferCredit}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {transferSubmitting ? t('customer.transferring') : t('customer.transferButton')}
              </Button>
            </div>
          )}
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
            <button
              type="button"
              onClick={() => {
                setDeleteError(null)
                setEditDialogOpen(false)
                setDeleteDialogOpen(true)
              }}
              className="w-full pt-3 border-t border-border text-status-danger text-sm hover:underline"
            >
              {t('customer.deleteAccount')}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.deleteAccountWarningTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {deleteError && <p className="text-status-danger text-sm">{deleteError}</p>}
            <p className="text-text-secondary text-sm">{t('customer.deleteAccountWarningText')}</p>
            <Button
              type="button"
              disabled={deleting}
              onClick={handleDeleteAccount}
              className="w-full bg-status-danger hover:bg-status-danger/90 text-white"
            >
              {deleting ? t('customer.deleting') : t('customer.deleteAccountConfirmButton')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteDialogOpen(false)}
              className="w-full"
            >
              {t('common.cancel')}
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
              <div className="space-y-2">
                <Label className="text-white">{t('customer.selectTicket')}</Label>
                {variants.map((v) => {
                  const qty = quantities[v.key] ?? 0
                  return (
                    <div key={v.key} className="flex items-center gap-3 border border-border rounded-lg px-3 py-2.5">
                      <div className="flex-1 min-w-0">
                        <p className="text-white font-semibold text-sm truncate">
                          {v.productName} — {v.variant.name}
                        </p>
                        <p className="text-text-muted text-xs">{v.variant.price.toFixed(2)} €</p>
                      </div>
                      <button
                        type="button"
                        aria-label={t('cashRegister.decreaseQuantity')}
                        disabled={qty <= 0}
                        onClick={() => setQty(v.key, qty - 1)}
                        className="h-8 w-8 shrink-0 rounded-full border-2 border-border flex items-center justify-center text-white font-semibold disabled:opacity-30"
                      >
                        −
                      </button>
                      <span className="w-5 shrink-0 text-center text-white font-bold tabular-nums">{qty}</span>
                      <button
                        type="button"
                        aria-label={t('cashRegister.increaseQuantity')}
                        disabled={qty >= 20}
                        onClick={() => setQty(v.key, qty + 1)}
                        className="h-8 w-8 shrink-0 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-semibold disabled:opacity-30"
                      >
                        +
                      </button>
                    </div>
                  )
                })}
              </div>

              {selectedEntries.length > 1 && <p className="text-text-muted text-xs">{t('customer.multiTypeNote')}</p>}

              {singleSelected && pointsAvailable > 0 && !fixedActive && !percentActive && (redemptionFixed || redemptionPercentTiers.length > 0) && (
                <p className="text-text-muted text-xs">{t('customer.redemptionInactive')}</p>
              )}

              {singleSelected && (fixedActive || percentActive) && pointsAvailable > 0 && (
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
                    {fixedActive && redemptionFixed && (
                      <option value="fixed" className="bg-background-dark text-white">
                        {t('customer.redemptionModeFixed', { points: redemptionFixed.pointsPerTicket })}
                      </option>
                    )}
                    {percentActive && (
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
                  disabled={drawing || payingByCard || selectedEntries.length === 0 || !redemptionAffordable}
                  onClick={handleDraw}
                  className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
                >
                  {drawing ? t('customer.drawing') : drawButtonLabel}
                </Button>
                {club?.paymentsEnabled && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={drawing || payingByCard || !singleSelected || !redemptionAffordable || totalPrice <= 0}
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
