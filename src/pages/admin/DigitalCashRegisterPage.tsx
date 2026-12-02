import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import QrScanner from 'qr-scanner'
import QrScannerWorkerPath from 'qr-scanner/qr-scanner-worker.min.js?url'
import { PlusCircle, Percent, Wallet, ChevronLeft } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { addLoyaltyPoints, redeemLoyaltyPoints, topUpCredit, drawCreditVoucherAsStaff } from '@/lib/loyalty'
import { KioskProduct, KioskVariant } from '@/types'
import { Card, CardContent } from '@/components/ui/card'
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

type Step = 'menu' | 'creditMenu' | 'earnForm' | 'redeemForm' | 'creditTopUpForm' | 'creditUseForm' | 'scan' | 'result'

type PendingAction =
  | { kind: 'earn'; points: number }
  | { kind: 'redeem'; points: number }
  | { kind: 'creditTopUp'; amount: number }
  | { kind: 'creditUse'; kioskVariantId: string; productName: string; variantName: string; quantity: number }

/**
 * "Digitálna pokladňa" — the staff-operated, kiosk-styled cash register for
 * in-person loyalty actions, scanning the customer's QR LAST (not first,
 * unlike the old AdminLoyaltyPage.tsx flow this replaces): the cashier
 * picks a function and fills in its amount/count first, then the customer
 * presents their QR to actually commit it. Every balance change still goes
 * through the same Admin-SDK callables (lib/loyalty.ts) AdminLoyaltyPage.tsx
 * used to call directly — this page only decides WHAT to call and with
 * what amount, computed from the two configs set on that page
 * (earnPointsPerTicket / redemptionFixed / redemptionPercentTiers).
 *
 * Three top-level functions:
 * - "Pripísať body za vstupenky" — cashier enters a ticket COUNT (a cash
 *   sale); points = count × club.loyalty.arena.earnPointsPerTicket.
 * - "Uplatniť body pre zľavu" — the customer tells the cashier which
 *   configured discount they want (fixed exchange or a percent tier); the
 *   club must have that mode configured for it to be offered here.
 * - "Kredit" — Pripísať kredit (plain top-up) or Použiť kredit (draws a
 *   real entrance voucher from the customer's credit, same mechanism as
 *   /moj-ucet's own "Vybrať z kreditu", via drawCreditVoucherAsStaff).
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

  const canManage = staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin'

  const [step, setStep] = useState<Step>('menu')
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [returnStep, setReturnStep] = useState<Step>('menu')

  const [ticketCount, setTicketCount] = useState('1')
  const [redeemMode, setRedeemMode] = useState<'fixed' | 'percent'>('fixed')
  const [redeemUnits, setRedeemUnits] = useState('1')
  const [selectedTierPercent, setSelectedTierPercent] = useState('')
  const [creditAmount, setCreditAmount] = useState('')
  const [variants, setVariants] = useState<FlatVariant[]>([])
  const [selectedVariantKey, setSelectedVariantKey] = useState('')
  const [creditQuantity, setCreditQuantity] = useState('1')

  const [customerNumber, setCustomerNumber] = useState('')
  const [manualNumber, setManualNumber] = useState('')
  const [cameraError, setCameraError] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const earnPointsPerTicket = club?.loyalty?.arena?.earnPointsPerTicket
  const redemptionFixed = club?.loyalty?.arena?.redemptionFixed
  const redemptionPercentTiers = club?.loyalty?.arena?.redemptionPercentTiers ?? []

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
    if (!redemptionFixed && redemptionPercentTiers.length > 0) setRedeemMode('percent')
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

  if (!canManage) {
    return (
      <div className="content-container py-12 max-w-md mx-auto text-center space-y-4">
        <BackButton fallback="/admin" />
        <h1 className="text-white text-xl font-bold">{t('loyalty.notAuthorizedTitle')}</h1>
        <p className="text-text-secondary">{t('loyalty.notAuthorizedNotice')}</p>
      </div>
    )
  }

  const activeNumber = customerNumber || manualNumber
  const selectedVariant = variants.find((v) => v.key === selectedVariantKey)?.variant
  const selectedTier = redemptionPercentTiers.find((tr) => tr.percent.toString() === selectedTierPercent)

  const resetAll = () => {
    setStep('menu')
    setPendingAction(null)
    setTicketCount('1')
    setRedeemUnits('1')
    setCreditAmount('')
    setCreditQuantity('1')
    setCustomerNumber('')
    setManualNumber('')
    setCameraError(false)
    setError(null)
    setResult(null)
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
    } catch (err) {
      console.error('Cash register action failed:', err)
      setError(err instanceof Error ? err.message : t('cashRegister.actionError'))
    } finally {
      setSubmitting(false)
    }
  }

  const parsedTicketCount = Number(ticketCount)
  const earnPreviewPoints =
    earnPointsPerTicket && Number.isInteger(parsedTicketCount) && parsedTicketCount > 0 ? parsedTicketCount * earnPointsPerTicket : 0

  const parsedRedeemUnits = Number(redeemUnits)
  const redeemPreviewPoints =
    redeemMode === 'fixed'
      ? redemptionFixed && Number.isInteger(parsedRedeemUnits) && parsedRedeemUnits > 0
        ? parsedRedeemUnits * redemptionFixed.pointsPerTicket
        : 0
      : selectedTier?.points ?? 0

  const parsedCreditAmount = Number(creditAmount)
  const parsedCreditQuantity = Number(creditQuantity)

  const MenuTile = ({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) => (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center justify-center gap-2.5 rounded-2xl bg-background-card border border-border p-6 hover:border-primary transition-colors"
    >
      <div className="h-12 w-12 rounded-2xl bg-background-dark flex items-center justify-center text-primary">{icon}</div>
      <p className="font-extrabold text-center text-sm">{label}</p>
    </button>
  )

  return (
    <div className="content-container py-12 max-w-md mx-auto space-y-6">
      <BackButton fallback="/admin" />
      <h1 className="text-white text-xl font-bold">{t('cashRegister.title')}</h1>

      {step === 'menu' && (
        <div className="grid grid-cols-2 gap-3">
          <MenuTile icon={<PlusCircle className="h-6 w-6" />} label={t('cashRegister.menuEarn')} onClick={() => setStep('earnForm')} />
          <MenuTile icon={<Percent className="h-6 w-6" />} label={t('cashRegister.menuRedeem')} onClick={() => setStep('redeemForm')} />
          <MenuTile icon={<Wallet className="h-6 w-6" />} label={t('cashRegister.menuCredit')} onClick={() => setStep('creditMenu')} />
        </div>
      )}

      {step === 'creditMenu' && (
        <div className="space-y-4">
          <button type="button" onClick={() => setStep('menu')} className="flex items-center gap-1.5 text-text-muted text-sm">
            <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
          </button>
          <div className="grid grid-cols-2 gap-3">
            <MenuTile icon={<Wallet className="h-6 w-6" />} label={t('cashRegister.creditTopUp')} onClick={() => setStep('creditTopUpForm')} />
            <MenuTile icon={<Wallet className="h-6 w-6" />} label={t('cashRegister.creditUse')} onClick={() => setStep('creditUseForm')} />
          </div>
        </div>
      )}

      {step === 'earnForm' && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4">
            <button type="button" onClick={() => setStep('menu')} className="flex items-center gap-1.5 text-text-muted text-sm">
              <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
            </button>
            {!earnPointsPerTicket ? (
              <p className="text-status-danger text-sm">{t('cashRegister.earnNotConfigured')}</p>
            ) : (
              <>
                <div>
                  <Label htmlFor="ticketCount" className="text-white">{t('cashRegister.ticketCount')}</Label>
                  <Input
                    id="ticketCount"
                    type="number"
                    min="1"
                    value={ticketCount}
                    onChange={(e) => setTicketCount(e.target.value)}
                    className="bg-background-dark border-border text-white"
                  />
                </div>
                <p className="text-text-secondary text-sm">{t('cashRegister.earnPreview', { points: earnPreviewPoints })}</p>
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
          </CardContent>
        </Card>
      )}

      {step === 'redeemForm' && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4">
            <button type="button" onClick={() => setStep('menu')} className="flex items-center gap-1.5 text-text-muted text-sm">
              <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
            </button>
            {!redemptionFixed && redemptionPercentTiers.length === 0 ? (
              <p className="text-status-danger text-sm">{t('cashRegister.redeemNotConfigured')}</p>
            ) : (
              <>
                {redemptionFixed && redemptionPercentTiers.length > 0 && (
                  <div>
                    <Label htmlFor="redeemMode" className="text-white">{t('cashRegister.redeemMode')}</Label>
                    <select
                      id="redeemMode"
                      value={redeemMode}
                      onChange={(e) => setRedeemMode(e.target.value as 'fixed' | 'percent')}
                      className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
                    >
                      <option value="fixed">{t('cashRegister.redeemModeFixed', { points: redemptionFixed.pointsPerTicket })}</option>
                      <option value="percent">{t('cashRegister.redeemModePercent')}</option>
                    </select>
                  </div>
                )}
                {redeemMode === 'fixed' && redemptionFixed && (
                  <div>
                    <Label htmlFor="redeemUnits" className="text-white">{t('cashRegister.redeemUnitsLabel')}</Label>
                    <Input
                      id="redeemUnits"
                      type="number"
                      min="1"
                      value={redeemUnits}
                      onChange={(e) => setRedeemUnits(e.target.value)}
                      className="bg-background-dark border-border text-white"
                    />
                  </div>
                )}
                {redeemMode === 'percent' && redemptionPercentTiers.length > 0 && (
                  <div>
                    <Label htmlFor="tierPercent" className="text-white">{t('cashRegister.selectTier')}</Label>
                    <select
                      id="tierPercent"
                      value={selectedTierPercent}
                      onChange={(e) => setSelectedTierPercent(e.target.value)}
                      className="w-full bg-background-dark border border-border text-white rounded-md px-3 py-2"
                    >
                      {redemptionPercentTiers.map((tr) => (
                        <option key={tr.percent} value={tr.percent}>
                          {t('cashRegister.tierOption', { percent: tr.percent, points: tr.points })}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <p className="text-text-secondary text-sm">{t('cashRegister.redeemPreview', { points: redeemPreviewPoints })}</p>
                <Button
                  type="button"
                  disabled={redeemPreviewPoints <= 0}
                  onClick={() => goToScan({ kind: 'redeem', points: redeemPreviewPoints }, 'redeemForm')}
                  className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
                >
                  {t('cashRegister.continueButton')}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {step === 'creditTopUpForm' && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4">
            <button type="button" onClick={() => setStep('creditMenu')} className="flex items-center gap-1.5 text-text-muted text-sm">
              <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
            </button>
            <div>
              <Label htmlFor="creditAmount" className="text-white">{t('cashRegister.creditAmountLabel')}</Label>
              <Input
                id="creditAmount"
                type="number"
                min="0.01"
                step="0.01"
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
                className="bg-background-dark border-border text-white"
              />
            </div>
            <Button
              type="button"
              disabled={!Number.isFinite(parsedCreditAmount) || parsedCreditAmount <= 0}
              onClick={() => goToScan({ kind: 'creditTopUp', amount: parsedCreditAmount }, 'creditTopUpForm')}
              className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
            >
              {t('cashRegister.continueButton')}
            </Button>
          </CardContent>
        </Card>
      )}

      {step === 'creditUseForm' && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4">
            <button type="button" onClick={() => setStep('creditMenu')} className="flex items-center gap-1.5 text-text-muted text-sm">
              <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
            </button>
            {variants.length === 0 ? (
              <p className="text-status-danger text-sm">{t('cashRegister.noProducts')}</p>
            ) : (
              <>
                <div>
                  <Label htmlFor="creditVariant" className="text-white">{t('cashRegister.creditUseVariant')}</Label>
                  <select
                    id="creditVariant"
                    value={selectedVariantKey}
                    onChange={(e) => setSelectedVariantKey(e.target.value)}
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
                  <Label htmlFor="creditQuantity" className="text-white">{t('cashRegister.quantity')}</Label>
                  <Input
                    id="creditQuantity"
                    type="number"
                    min="1"
                    max="20"
                    value={creditQuantity}
                    onChange={(e) => setCreditQuantity(e.target.value)}
                    className="bg-background-dark border-border text-white"
                  />
                </div>
                <Button
                  type="button"
                  disabled={!selectedVariant || !Number.isInteger(parsedCreditQuantity) || parsedCreditQuantity < 1}
                  onClick={() =>
                    selectedVariant &&
                    goToScan(
                      {
                        kind: 'creditUse',
                        kioskVariantId: selectedVariant.id,
                        productName: variants.find((v) => v.key === selectedVariantKey)?.productName ?? '',
                        variantName: selectedVariant.name,
                        quantity: parsedCreditQuantity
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
          </CardContent>
        </Card>
      )}

      {step === 'scan' && pendingAction && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4">
            <button type="button" onClick={() => setStep(returnStep)} className="flex items-center gap-1.5 text-text-muted text-sm">
              <ChevronLeft className="h-4 w-4" /> {t('cashRegister.back')}
            </button>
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
              <div className="aspect-square w-full max-w-xs mx-auto overflow-hidden rounded-md bg-background-dark">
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
          </CardContent>
        </Card>
      )}

      {step === 'result' && (
        <Card className="arena-card">
          <CardContent className="py-5 space-y-4 text-center">
            <p className="text-status-success font-medium">{result}</p>
            <Button type="button" onClick={resetAll} className="w-full bg-primary hover:bg-primary-gold text-primary-foreground">
              {t('cashRegister.newTransaction')}
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
