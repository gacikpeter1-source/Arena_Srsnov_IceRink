import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import QrScanner from 'qr-scanner'
import QrScannerWorkerPath from 'qr-scanner/qr-scanner-worker.min.js?url'
import { FirebaseError } from 'firebase/app'
import { PlusCircle, Percent, Wallet, ArrowDownToLine, ArrowUpFromLine, ChevronLeft, AlertCircle } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { addLoyaltyPoints, redeemLoyaltyPoints, topUpCredit, drawCreditVoucherAsStaff } from '@/lib/loyalty'
import { KioskProduct, KioskVariant } from '@/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'

QrScanner.WORKER_PATH = QrScannerWorkerPath

interface FlatVariant {
  key: string
  productName: string
  variant: KioskVariant
}

type Step =
  | 'menu'
  | 'creditMenu'
  | 'earnForm'
  | 'redeemForm'
  | 'redeemPercentForm'
  | 'redeemFixedForm'
  | 'creditTopUpForm'
  | 'creditUseForm'
  | 'scan'
  | 'result'
  | 'insufficient'

type PendingAction =
  | { kind: 'earn'; points: number }
  | { kind: 'redeem'; points: number }
  | { kind: 'creditTopUp'; amount: number }
  | { kind: 'creditUse'; kioskVariantId: string; productName: string; variantName: string; quantity: number }

// How many euro one click of the credit top-up stepper adds/removes — also
// the smallest amount of credit this club sells, per explicit product
// direction (see CLAUDE.md's "Digitálna pokladňa" note).
const CREDIT_TOP_UP_STEP = 5

// A failed-precondition error from addLoyaltyPoints/redeemLoyaltyPoints/
// drawCreditVoucherAsStaff (functions/src/loyalty.ts) that's specifically
// about an insufficient balance carries {balance, needed} as its `details`
// — every other failure (misconfiguration, a bad customer number, a
// network error) doesn't, so this is how the insufficient-balance screen
// is told apart from a generic error.
interface InsufficientBalanceInfo {
  unit: 'points' | 'credit'
  balance: number
  needed: number
}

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

// The house tile pattern established on MyAccountPage.tsx (see CLAUDE.md's
// "MyAccountPage's look is the new default design language" note) — no
// grey card background, just a border that lights up on hover/focus.
// Unlike that page's own compact row-style `HubTile` (a phone-sized thin
// row), this is a big tile: the cash register runs on a staff tablet,
// where the whole point is a cashier picking one of a handful of options
// at a glance, so each option gets a large, easy-to-hit target instead of
// a thin list row. `h-full` only actually stretches the tile when its
// grid row has a definite height (the `sm:h-full`/`sm:grid-cols-*`
// wrappers below, i.e. tablet width) — on a narrow phone in portrait,
// where the grid collapses to one column, the row height is auto/content-
// based, so each tile naturally sizes to a compact rectangle instead of
// one third of the screen each (see the "stacked on narrow screens" note
// below).
function BigTile({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-full w-full flex flex-col items-center justify-center gap-3 rounded-2xl border border-border px-4 py-6 hover:border-primary transition-colors text-center"
    >
      <div className="h-16 w-16 rounded-full border border-border flex items-center justify-center text-primary">{icon}</div>
      <p className="text-white font-semibold text-base">{label}</p>
    </button>
  )
}

function BackLink({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-1.5 text-text-muted text-sm hover:text-primary transition-colors">
      <ChevronLeft className="h-4 w-4" /> {label}
    </button>
  )
}

function ModeButton({ onClick, title, hint }: { onClick: () => void; title: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left rounded-xl border border-border px-4 py-3.5 hover:border-primary transition-colors"
    >
      <p className="text-white font-semibold text-sm">{title}</p>
      <p className="text-text-muted text-xs mt-0.5">{hint}</p>
    </button>
  )
}

// The −/count/+ stepper every amount-entry screen in the cash register
// uses, so the cashier never types a number by hand — see CLAUDE.md's
// "Digitálna pokladňa" note for why.
function Stepper({
  value,
  displayValue,
  onDec,
  onInc,
  label,
  decLabel,
  incLabel
}: {
  value: number
  displayValue?: string
  onDec: () => void
  onInc: () => void
  label: string
  decLabel: string
  incLabel: string
}) {
  return (
    <div className="flex items-center justify-center gap-6 py-2">
      <button
        type="button"
        aria-label={decLabel}
        onClick={onDec}
        className="h-14 w-14 min-w-[56px] rounded-full border-2 border-border flex items-center justify-center text-white text-2xl font-semibold hover:border-primary transition-colors"
      >
        −
      </button>
      <div className="flex flex-col items-center min-w-[100px]">
        <span className="text-5xl font-extrabold text-primary tabular-nums leading-none">{displayValue ?? value}</span>
        <span className="text-xs text-text-muted mt-1 tracking-wide">{label}</span>
      </div>
      <button
        type="button"
        aria-label={incLabel}
        onClick={onInc}
        className="h-14 w-14 min-w-[56px] rounded-full bg-primary text-primary-foreground flex items-center justify-center text-2xl font-semibold"
      >
        +
      </button>
    </div>
  )
}

/**
 * "Digitálna pokladňa" — the staff-operated, kiosk-styled cash register for
 * in-person loyalty actions, scanning the customer's QR LAST (not first,
 * unlike the old AdminLoyaltyPage.tsx flow this replaces): the cashier
 * picks a function and fills in its amount/count first (always via a
 * −/count/+ stepper, never a typed number), then the customer presents
 * their QR to actually commit it. Every balance change still goes through
 * the same Admin-SDK callables (lib/loyalty.ts) AdminLoyaltyPage.tsx used
 * to call directly — this page only decides WHAT to call and with what
 * amount, computed from the two configs set on that page
 * (earnPointsPerTicket / redemptionFixed / redemptionPercentTiers).
 *
 * Visual design deliberately follows the customer-facing house style (see
 * CLAUDE.md's "MyAccountPage's look is the new default design language"
 * note) rather than the older `.arena-card` admin look — an explicit,
 * requested exception to that section's general "don't retroactively
 * reskin existing admin pages" guidance: no grey panels, bordered tiles
 * for menus, borders instead of filled boxes for summaries. Laid out as a
 * fixed-height, no-scroll screen (`App.tsx`'s `isFixedHeightPage`, same
 * mechanism `/moj-ucet` uses) with large tiles, since this runs on a
 * staff tablet at the till and the whole point is a cashier picking one
 * of a handful of options at a glance without hunting or scrolling.
 *
 * Three top-level functions:
 * - "Pripísať body za vstupenky" — the stepper counts TICKETS sold, not
 *   points directly (one + click = one ticket); points = tickets ×
 *   club.loyalty.arena.earnPointsPerTicket, shown live underneath.
 * - "Uplatniť zľavu alebo body" — a mode picker (percent tier vs. fixed
 *   exchange) that navigates straight into that mode's own ticket-count
 *   stepper screen, rather than one form with a mode <select> — matches
 *   how "Pripísať body" already works, per explicit product direction.
 * - "Kredit" — Pripísať kredit (a stepper incrementing by
 *   CREDIT_TOP_UP_STEP €, the smallest amount sellable) or Použiť kredit
 *   (a selectable list of real ticket types — not a dropdown — plus a
 *   quantity stepper; draws a real entrance voucher from the customer's
 *   credit via drawCreditVoucherAsStaff, same mechanism as /moj-ucet's
 *   own "Vybrať z kreditu").
 *
 * A failed-precondition "not enough points/credit" error shows a
 * dedicated red screen with the customer's real balance and what was
 * needed — dismissed only by an explicit OK tap, never automatically.
 * Every other successful action instead returns to the menu on its own a
 * couple of seconds after showing its result, ready for the next
 * customer, with a manual button to skip the wait.
 *
 * Gated the same as every other ice-rink-staff tool — assistant/owner/
 * superadmin.
 */
export default function DigitalCashRegisterPage() {
  const { t } = useTranslation()
  const { staff } = useAuth()
  const { club } = useClubData()
  const videoRef = useRef<HTMLVideoElement>(null)
  const scannerRef = useRef<QrScanner | null>(null)
  const autoReturnTimeoutRef = useRef<number | null>(null)

  const canManage = staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin'

  const [step, setStep] = useState<Step>('menu')
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [returnStep, setReturnStep] = useState<Step>('menu')

  const [ticketCount, setTicketCount] = useState(0)
  const [redeemFixedTickets, setRedeemFixedTickets] = useState(0)
  const [redeemPercentTickets, setRedeemPercentTickets] = useState(0)
  const [selectedTierPercent, setSelectedTierPercent] = useState('')
  const [creditAmount, setCreditAmount] = useState(0)
  const [variants, setVariants] = useState<FlatVariant[]>([])
  const [selectedVariantKey, setSelectedVariantKey] = useState('')
  const [creditQuantity, setCreditQuantity] = useState(1)

  const [customerNumber, setCustomerNumber] = useState('')
  const [manualNumber, setManualNumber] = useState('')
  const [cameraError, setCameraError] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [insufficient, setInsufficient] = useState<InsufficientBalanceInfo | null>(null)

  const earnPointsPerTicket = club?.loyalty?.arena?.earnPointsPerTicket
  const redemptionFixed = club?.loyalty?.arena?.redemptionFixed
  const redemptionPercentTiers = club?.loyalty?.arena?.redemptionPercentTiers ?? []
  // A mode only counts as usable here when it's both configured AND its
  // own toggle (AdminLoyaltyPage.tsx) hasn't been switched off — see
  // LoyaltyDomainConfig.redemptionEnabled's own doc comment.
  const redemptionEnabled = club?.loyalty?.arena?.redemptionEnabled
  const fixedActive = !!redemptionFixed && redemptionEnabled?.fixed !== false
  const percentActive = redemptionPercentTiers.length > 0 && redemptionEnabled?.percent !== false

  useEffect(() => {
    if (!club) return
    fetchKioskProducts(club.id).then((products: (KioskProduct & { id: string })[]) => {
      const flat = products.filter((p) => p.active).flatMap((p) => p.variants.map((v) => ({ key: v.id, productName: p.name, variant: v })))
      setVariants(flat)
      if (flat.length > 0) setSelectedVariantKey(flat[0].key)
    })
  }, [club])

  useEffect(() => {
    if (redemptionPercentTiers.length > 0 && !selectedTierPercent) {
      setSelectedTierPercent(redemptionPercentTiers[0].percent.toString())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club])

  useEffect(() => {
    if (step !== 'scan' || !canManage || !videoRef.current) return
    const scanner = new QrScanner(
      videoRef.current,
      (r) => {
        setCustomerNumber(r.data)
        setError(null)
      },
      { highlightScanRegion: true, highlightCodeOutline: true, maxScansPerSecond: 5 }
    )
    scannerRef.current = scanner
    scanner.start().catch(() => setCameraError(true))
    return () => {
      scanner.stop()
      scanner.destroy()
    }
  }, [step, canManage])

  useEffect(() => {
    return () => {
      if (autoReturnTimeoutRef.current) window.clearTimeout(autoReturnTimeoutRef.current)
    }
  }, [])

  if (!canManage) {
    return (
      <div className="h-full flex flex-col overflow-y-auto">
        <div className="content-container py-12 max-w-md mx-auto text-center space-y-4">
          <BackButton fallback="/admin" />
          <h1 className="text-white text-xl font-bold">{t('loyalty.notAuthorizedTitle')}</h1>
          <p className="text-text-secondary">{t('loyalty.notAuthorizedNotice')}</p>
        </div>
      </div>
    )
  }

  const activeNumber = customerNumber || manualNumber
  const selectedVariant = variants.find((v) => v.key === selectedVariantKey)?.variant
  const selectedTier = redemptionPercentTiers.find((tr) => tr.percent.toString() === selectedTierPercent)

  const ticketWord = (n: number) => {
    if (n === 1) return t('cashRegister.ticketWordOne')
    if (n >= 2 && n <= 4) return t('cashRegister.ticketWordFew')
    return t('cashRegister.ticketWordMany')
  }

  const clearAutoReturn = () => {
    if (autoReturnTimeoutRef.current) {
      window.clearTimeout(autoReturnTimeoutRef.current)
      autoReturnTimeoutRef.current = null
    }
  }

  const resetAll = () => {
    clearAutoReturn()
    setStep('menu')
    setPendingAction(null)
    setTicketCount(0)
    setRedeemFixedTickets(0)
    setRedeemPercentTickets(0)
    setCreditAmount(0)
    setCreditQuantity(1)
    setCustomerNumber('')
    setManualNumber('')
    setCameraError(false)
    setError(null)
    setResult(null)
    setInsufficient(null)
  }

  const goToScan = (action: PendingAction, from: Step) => {
    setPendingAction(action)
    setReturnStep(from)
    setCustomerNumber('')
    setManualNumber('')
    setCameraError(false)
    setError(null)
    setStep('scan')
  }

  const handleConfirm = async () => {
    if (!club || !pendingAction || !activeNumber) return
    setSubmitting(true)
    setError(null)
    try {
      if (pendingAction.kind === 'earn') {
        const newBalance = await addLoyaltyPoints(club.id, activeNumber, pendingAction.points, 'arena')
        setResult(t('cashRegister.earnResult', { points: pendingAction.points, balance: newBalance }))
      } else if (pendingAction.kind === 'redeem') {
        const newBalance = await redeemLoyaltyPoints(club.id, activeNumber, pendingAction.points, 'arena')
        setResult(t('cashRegister.redeemResult', { points: pendingAction.points, balance: newBalance }))
      } else if (pendingAction.kind === 'creditTopUp') {
        const newBalance = await topUpCredit(club.id, activeNumber, pendingAction.amount)
        setResult(t('cashRegister.creditTopUpResult', { amount: pendingAction.amount.toFixed(2), balance: newBalance.toFixed(2) }))
      } else {
        const { voucherIds } = await drawCreditVoucherAsStaff(
          club.id,
          activeNumber,
          pendingAction.kioskVariantId,
          pendingAction.quantity,
          window.location.origin
        )
        setResult(t('cashRegister.creditUseResult', { count: voucherIds.length }))
      }
      setStep('result')
      clearAutoReturn()
      autoReturnTimeoutRef.current = window.setTimeout(resetAll, 2500)
    } catch (err) {
      console.error('Cash register action failed:', err)
      const unit: 'points' | 'credit' | null =
        pendingAction.kind === 'redeem' ? 'points' : pendingAction.kind === 'creditUse' ? 'credit' : null
      const details = unit ? getInsufficientDetails(err) : null
      if (unit && details) {
        setInsufficient({ unit, balance: details.balance, needed: details.needed })
        setStep('insufficient')
      } else {
        setError(err instanceof Error ? err.message : t('cashRegister.actionError'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const earnPreviewPoints = earnPointsPerTicket && ticketCount > 0 ? ticketCount * earnPointsPerTicket : 0
  const redeemFixedPreviewPoints = redemptionFixed && redeemFixedTickets > 0 ? redeemFixedTickets * redemptionFixed.pointsPerTicket : 0
  const creditUseTotal = selectedVariant ? selectedVariant.price * creditQuantity : 0

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="content-container max-w-3xl mx-auto w-full flex-1 min-h-0 flex flex-col py-4 gap-3">
        <div className="shrink-0">
          <BackButton fallback="/admin" />
        </div>
        <h1 className="shrink-0 text-white text-xl font-bold">{t('cashRegister.title')}</h1>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {step === 'menu' && (
            <div className="grid grid-cols-1 gap-3 sm:h-full sm:grid-cols-3">
              <BigTile icon={<PlusCircle className="h-7 w-7" />} label={t('cashRegister.menuEarn')} onClick={() => setStep('earnForm')} />
              <BigTile icon={<Percent className="h-7 w-7" />} label={t('cashRegister.menuRedeem')} onClick={() => setStep('redeemForm')} />
              <BigTile icon={<Wallet className="h-7 w-7" />} label={t('cashRegister.menuCredit')} onClick={() => setStep('creditMenu')} />
            </div>
          )}

          {step === 'creditMenu' && (
            <div className="flex flex-col gap-3 sm:h-full">
              <BackLink onClick={() => setStep('menu')} label={t('cashRegister.back')} />
              <div className="grid grid-cols-1 gap-3 sm:flex-1 sm:min-h-0 sm:grid-cols-2">
                <BigTile
                  icon={<ArrowDownToLine className="h-7 w-7" />}
                  label={t('cashRegister.creditTopUp')}
                  onClick={() => setStep('creditTopUpForm')}
                />
                <BigTile
                  icon={<ArrowUpFromLine className="h-7 w-7" />}
                  label={t('cashRegister.creditUse')}
                  onClick={() => setStep('creditUseForm')}
                />
              </div>
            </div>
          )}

          {step === 'earnForm' && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep('menu')} label={t('cashRegister.back')} />
              {!earnPointsPerTicket ? (
                <p className="text-status-danger text-sm">{t('cashRegister.earnNotConfigured')}</p>
              ) : (
                <>
                  <p className="text-text-secondary text-sm text-center">{t('cashRegister.ticketCount')}</p>
                  <Stepper
                    value={ticketCount}
                    onDec={() => setTicketCount((n) => Math.max(0, n - 1))}
                    onInc={() => setTicketCount((n) => n + 1)}
                    label={ticketWord(ticketCount)}
                    decLabel={t('cashRegister.decreaseTicket')}
                    incLabel={t('cashRegister.increaseTicket')}
                  />
                  <p className="text-center text-primary font-bold text-sm">{t('cashRegister.earnPreview', { points: earnPreviewPoints })}</p>
                  <Button
                    type="button"
                    disabled={earnPreviewPoints <= 0}
                    onClick={() => goToScan({ kind: 'earn', points: earnPreviewPoints }, 'earnForm')}
                    className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
                  >
                    {t('cashRegister.continueButton')}
                  </Button>
                </>
              )}
            </div>
          )}

          {step === 'redeemForm' && (
            <div className="space-y-3">
              <BackLink onClick={() => setStep('menu')} label={t('cashRegister.back')} />
              {!redemptionFixed && redemptionPercentTiers.length === 0 ? (
                <p className="text-status-danger text-sm">{t('cashRegister.redeemNotConfigured')}</p>
              ) : !fixedActive && !percentActive ? (
                <p className="text-status-danger text-sm">{t('cashRegister.redeemInactive')}</p>
              ) : (
                <>
                  <p className="text-text-secondary text-sm">{t('cashRegister.redeemHint')}</p>
                  {percentActive && (
                    <ModeButton
                      onClick={() => setStep('redeemPercentForm')}
                      title={t('cashRegister.redeemModePercent')}
                      hint={t('cashRegister.redeemModePercentHint')}
                    />
                  )}
                  {fixedActive && redemptionFixed && (
                    <ModeButton
                      onClick={() => setStep('redeemFixedForm')}
                      title={t('cashRegister.redeemModeFixed', { points: redemptionFixed.pointsPerTicket })}
                      hint={t('cashRegister.redeemModeFixedHint')}
                    />
                  )}
                </>
              )}
            </div>
          )}

          {step === 'redeemPercentForm' && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep('redeemForm')} label={t('cashRegister.back')} />
              <div>
                <h2 className="text-white font-semibold text-base">{t('cashRegister.redeemModePercent')}</h2>
                <p className="text-text-secondary text-sm mt-1">{t('cashRegister.redeemPercentHint')}</p>
              </div>
              <div>
                <Label className="text-white">{t('cashRegister.selectTier')}</Label>
                <div className="flex flex-wrap gap-2 mt-1.5">
                  {redemptionPercentTiers.map((tr) => {
                    const active = selectedTierPercent === tr.percent.toString()
                    return (
                      <button
                        key={tr.percent}
                        type="button"
                        onClick={() => setSelectedTierPercent(tr.percent.toString())}
                        className={`px-3.5 py-2 rounded-full text-xs font-bold border transition-colors ${
                          active ? 'bg-primary text-primary-foreground border-primary' : 'text-text-secondary border-border hover:border-primary'
                        }`}
                      >
                        {t('cashRegister.tierOption', { percent: tr.percent, points: tr.points })}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="h-px bg-border" />
              <p className="text-text-secondary text-sm text-center">{t('cashRegister.redeemTicketCountLabel')}</p>
              <Stepper
                value={redeemPercentTickets}
                onDec={() => setRedeemPercentTickets((n) => Math.max(0, n - 1))}
                onInc={() => setRedeemPercentTickets((n) => n + 1)}
                label={ticketWord(redeemPercentTickets)}
                decLabel={t('cashRegister.decreaseTicket')}
                incLabel={t('cashRegister.increaseTicket')}
              />
              <div className="flex items-center justify-between rounded-lg border border-border px-3.5 py-2.5">
                <span className="text-text-secondary text-sm">{t('cashRegister.redeemPercentDeductLabel')}</span>
                <span className="text-primary font-extrabold text-lg">
                  {selectedTier ? `${selectedTier.points} ${t('cashRegister.insufficientPointsUnit')}` : t('cashRegister.selectTierPlaceholder')}
                </span>
              </div>
              <Button
                type="button"
                disabled={!selectedTier || redeemPercentTickets <= 0}
                onClick={() => selectedTier && goToScan({ kind: 'redeem', points: selectedTier.points }, 'redeemPercentForm')}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {t('cashRegister.continueButton')}
              </Button>
            </div>
          )}

          {step === 'redeemFixedForm' && redemptionFixed && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep('redeemForm')} label={t('cashRegister.back')} />
              <div>
                <h2 className="text-white font-semibold text-base">{t('cashRegister.redeemModeFixed', { points: redemptionFixed.pointsPerTicket })}</h2>
                <p className="text-text-secondary text-sm mt-1">{t('cashRegister.redeemFixedHint')}</p>
              </div>
              <p className="text-text-secondary text-sm text-center">{t('cashRegister.redeemFixedTicketLabel')}</p>
              <Stepper
                value={redeemFixedTickets}
                onDec={() => setRedeemFixedTickets((n) => Math.max(0, n - 1))}
                onInc={() => setRedeemFixedTickets((n) => n + 1)}
                label={ticketWord(redeemFixedTickets)}
                decLabel={t('cashRegister.decreaseTicket')}
                incLabel={t('cashRegister.increaseTicket')}
              />
              <p className="text-center text-primary font-bold text-sm">{t('cashRegister.redeemPreview', { points: redeemFixedPreviewPoints })}</p>
              <Button
                type="button"
                disabled={redeemFixedPreviewPoints <= 0}
                onClick={() => goToScan({ kind: 'redeem', points: redeemFixedPreviewPoints }, 'redeemFixedForm')}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {t('cashRegister.continueButton')}
              </Button>
            </div>
          )}

          {step === 'creditTopUpForm' && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep('creditMenu')} label={t('cashRegister.back')} />
              <p className="text-text-secondary text-sm">{t('cashRegister.creditTopUpHint', { step: CREDIT_TOP_UP_STEP })}</p>
              <Stepper
                value={creditAmount}
                displayValue={`${creditAmount} €`}
                onDec={() => setCreditAmount((n) => Math.max(0, n - CREDIT_TOP_UP_STEP))}
                onInc={() => setCreditAmount((n) => n + CREDIT_TOP_UP_STEP)}
                label={t('cashRegister.creditLabelBelow')}
                decLabel={t('cashRegister.decreaseCredit')}
                incLabel={t('cashRegister.increaseCredit')}
              />
              <Button
                type="button"
                disabled={creditAmount <= 0}
                onClick={() => goToScan({ kind: 'creditTopUp', amount: creditAmount }, 'creditTopUpForm')}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {t('cashRegister.continueButton')}
              </Button>
            </div>
          )}

          {step === 'creditUseForm' && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep('creditMenu')} label={t('cashRegister.back')} />
              {variants.length === 0 ? (
                <p className="text-status-danger text-sm">{t('cashRegister.noProducts')}</p>
              ) : (
                <>
                  <div>
                    <Label className="text-white">{t('cashRegister.creditUseVariant')}</Label>
                    <p className="text-text-secondary text-xs mt-0.5 mb-2">{t('cashRegister.creditUseHint')}</p>
                    <div className="space-y-2">
                      {variants.map((v) => {
                        const active = v.key === selectedVariantKey
                        return (
                          <button
                            key={v.key}
                            type="button"
                            onClick={() => setSelectedVariantKey(v.key)}
                            className={`w-full flex items-center gap-3 text-left rounded-xl border px-3.5 py-3 transition-colors ${
                              active ? 'border-primary bg-primary/10' : 'border-border hover:border-primary'
                            }`}
                          >
                            <span
                              className={`h-5 w-5 min-w-[20px] rounded-full border-2 ${active ? 'border-primary bg-primary' : 'border-border'}`}
                            />
                            <span className="flex-1 text-white font-semibold text-sm">
                              {v.productName} — {v.variant.name}
                            </span>
                            <span className="text-primary font-bold text-sm tabular-nums">{v.variant.price.toFixed(2)} €</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="h-px bg-border" />
                  <div className="flex items-center justify-between">
                    <span className="text-text-secondary text-sm">{t('cashRegister.quantity')}</span>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        aria-label={t('cashRegister.decreaseQuantity')}
                        onClick={() => setCreditQuantity((n) => Math.max(1, n - 1))}
                        className="h-10 w-10 rounded-full border-2 border-border flex items-center justify-center text-lg font-semibold text-white hover:border-primary transition-colors"
                      >
                        −
                      </button>
                      <span className="text-xl font-extrabold text-white tabular-nums min-w-[24px] text-center">{creditQuantity}</span>
                      <button
                        type="button"
                        aria-label={t('cashRegister.increaseQuantity')}
                        onClick={() => setCreditQuantity((n) => n + 1)}
                        className="h-10 w-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-lg font-semibold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-border px-3.5 py-2.5">
                    <span className="text-text-secondary text-sm">{t('cashRegister.creditUseTotalLabel')}</span>
                    <span className="text-primary font-extrabold text-lg tabular-nums">{creditUseTotal.toFixed(2)} €</span>
                  </div>
                  <Button
                    type="button"
                    disabled={!selectedVariant || creditQuantity < 1}
                    onClick={() =>
                      selectedVariant &&
                      goToScan(
                        {
                          kind: 'creditUse',
                          kioskVariantId: selectedVariant.id,
                          productName: variants.find((v) => v.key === selectedVariantKey)?.productName ?? '',
                          variantName: selectedVariant.name,
                          quantity: creditQuantity
                        },
                        'creditUseForm'
                      )
                    }
                    className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
                  >
                    {t('cashRegister.continueButton')}
                  </Button>
                </>
              )}
            </div>
          )}

          {step === 'scan' && pendingAction && (
            <div className="space-y-4">
              <BackLink onClick={() => setStep(returnStep)} label={t('cashRegister.back')} />
              <p className="text-white font-medium text-sm">
                {pendingAction.kind === 'earn' && t('cashRegister.confirmSummaryEarn', { points: pendingAction.points })}
                {pendingAction.kind === 'redeem' && t('cashRegister.confirmSummaryRedeem', { points: pendingAction.points })}
                {pendingAction.kind === 'creditTopUp' && t('cashRegister.confirmSummaryCreditTopUp', { amount: pendingAction.amount.toFixed(2) })}
                {pendingAction.kind === 'creditUse' &&
                  t('cashRegister.confirmSummaryCreditUse', {
                    count: pendingAction.quantity,
                    productName: pendingAction.productName,
                    variantName: pendingAction.variantName
                  })}
              </p>
              <p className="text-text-secondary text-sm">{t('cashRegister.scanPrompt')}</p>
              {error && <p className="text-status-danger text-sm">{error}</p>}
              {cameraError ? (
                <p className="text-status-danger text-sm">{t('loyalty.cameraError')}</p>
              ) : (
                <div className="aspect-square w-full max-w-xs mx-auto overflow-hidden rounded-xl border border-border bg-background-darkest">
                  <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
                </div>
              )}
              <div>
                <Label htmlFor="manualNumber" className="text-white">{t('loyalty.manualNumber')}</Label>
                <Input
                  id="manualNumber"
                  value={manualNumber}
                  onChange={(e) => {
                    setManualNumber(e.target.value)
                    setCustomerNumber('')
                  }}
                  className="bg-background-dark border-border text-white"
                  placeholder="00000000"
                />
              </div>
              {activeNumber && <p className="text-text-secondary text-sm">{t('loyalty.selectedCustomer', { number: activeNumber })}</p>}
              <Button
                type="button"
                disabled={!activeNumber || submitting}
                onClick={handleConfirm}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {submitting ? t('common.saving') : t('cashRegister.confirmButton')}
              </Button>
            </div>
          )}

          {step === 'insufficient' && insufficient && (
            <div className="space-y-4 text-center rounded-xl border border-status-danger px-5 py-6">
              <div className="mx-auto h-16 w-16 rounded-full bg-status-danger/15 flex items-center justify-center">
                <AlertCircle className="h-8 w-8 text-status-danger" />
              </div>
              <h2 className="text-status-danger font-bold text-lg">{t('cashRegister.insufficientTitle')}</h2>
              <p className="text-text-secondary text-sm">
                {insufficient.unit === 'points' ? t('cashRegister.insufficientPointsMessage') : t('cashRegister.insufficientCreditMessage')}
              </p>
              <p className="text-sm text-text-secondary">
                {t('cashRegister.insufficientBalanceLine', {
                  balance:
                    insufficient.unit === 'points'
                      ? `${insufficient.balance} ${t('cashRegister.insufficientPointsUnit')}`
                      : `${insufficient.balance.toFixed(2)} ${t('cashRegister.insufficientCreditUnit')}`
                })}
                <br />
                {t('cashRegister.insufficientNeededLine', {
                  needed:
                    insufficient.unit === 'points'
                      ? `${insufficient.needed} ${t('cashRegister.insufficientPointsUnit')}`
                      : `${insufficient.needed.toFixed(2)} ${t('cashRegister.insufficientCreditUnit')}`
                })}
              </p>
              <Button type="button" onClick={resetAll} className="w-full bg-status-danger hover:bg-status-danger/90 text-white">
                OK
              </Button>
            </div>
          )}

          {step === 'result' && (
            <div className="space-y-2 text-center rounded-xl border border-border px-5 py-5">
              <p className="text-status-success font-medium">{result}</p>
              <p className="text-text-muted text-xs">{t('cashRegister.resultAutoReturnHint')}</p>
              <Button type="button" onClick={resetAll} className="w-full bg-primary hover:bg-primary-gold text-primary-foreground mt-2">
                {t('cashRegister.newTransaction')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
