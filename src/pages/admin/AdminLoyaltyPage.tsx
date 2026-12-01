import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import QrScanner from 'qr-scanner'
import QrScannerWorkerPath from 'qr-scanner/qr-scanner-worker.min.js?url'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { addLoyaltyPoints, redeemLoyaltyPoints, topUpCredit } from '@/lib/loyalty'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'

QrScanner.WORKER_PATH = QrScannerWorkerPath

type Action = 'earn' | 'redeem' | 'credit'

/**
 * "Odmeňovací systém" — the staff-side tool for the loyalty program
 * (Fáza 2): scan a customer's personal QR (which encodes their plain
 * `customerNumber`, not a URL — unlike every other QR in this app, see
 * Customer.customerNumber's own doc comment) or type the number by hand,
 * then pripísať/uplatniť body or nahrať kredit. Every balance change goes
 * through an Admin-SDK callable (lib/loyalty.ts) — this page never writes
 * to a customer doc directly.
 *
 * Scoped to the `arena` domain only for this pass (the café's own version
 * waits on its MK-soft integration, see CLAUDE.md). Gated the same as
 * every other ice-rink-staff tool — assistant/owner/superadmin, not a
 * plain trainer with no ice-rink role.
 */
export default function AdminLoyaltyPage() {
  const { t } = useTranslation()
  const { staff } = useAuth()
  const { club } = useClubData()
  const videoRef = useRef<HTMLVideoElement>(null)
  const scannerRef = useRef<QrScanner | null>(null)

  const canManage = staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin'

  const [customerNumber, setCustomerNumber] = useState('')
  const [manualNumber, setManualNumber] = useState('')
  const [cameraError, setCameraError] = useState(false)
  const [amount, setAmount] = useState('')
  const [submitting, setSubmitting] = useState<Action | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  useEffect(() => {
    if (!canManage || !videoRef.current) return
    const scanner = new QrScanner(
      videoRef.current,
      (r) => {
        setCustomerNumber(r.data)
        setError(null)
        setSuccess(null)
      },
      { highlightScanRegion: true, highlightCodeOutline: true, maxScansPerSecond: 5 }
    )
    scannerRef.current = scanner
    scanner.start().catch(() => setCameraError(true))
    return () => {
      scanner.stop()
      scanner.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage])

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

  const handleAction = async (action: Action) => {
    if (!club) return
    const parsedAmount = Number(amount)
    if (!activeNumber || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(t('loyalty.fillAllFields'))
      return
    }
    setError(null)
    setSuccess(null)
    setSubmitting(action)
    try {
      if (action === 'earn') {
        const newBalance = await addLoyaltyPoints(club.id, activeNumber, parsedAmount, 'arena')
        setSuccess(t('loyalty.pointsAdded', { amount: parsedAmount, balance: newBalance }))
      } else if (action === 'redeem') {
        const newBalance = await redeemLoyaltyPoints(club.id, activeNumber, parsedAmount, 'arena')
        setSuccess(t('loyalty.pointsRedeemed', { amount: parsedAmount, balance: newBalance }))
      } else {
        const newBalance = await topUpCredit(club.id, activeNumber, parsedAmount)
        setSuccess(t('loyalty.creditAdded', { amount: parsedAmount, balance: newBalance }))
      }
      setAmount('')
    } catch (err) {
      console.error('Loyalty action failed:', err)
      setError(err instanceof Error ? err.message : t('loyalty.actionError'))
    } finally {
      setSubmitting(null)
    }
  }

  return (
    <div className="content-container py-12 max-w-md mx-auto space-y-6">
      <BackButton fallback="/admin" />
      <h1 className="text-white text-xl font-bold">{t('loyalty.title')}</h1>

      <Card className="arena-card">
        <CardHeader>
          <CardTitle className="text-white">{t('loyalty.scanTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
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
        </CardContent>
      </Card>

      <Card className="arena-card">
        <CardHeader>
          <CardTitle className="text-white">{t('loyalty.actionTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {error && <p className="text-status-danger text-sm">{error}</p>}
          {success && <p className="text-status-success text-sm">{success}</p>}
          <div>
            <Label htmlFor="amount" className="text-white">{t('loyalty.amount')}</Label>
            <Input
              id="amount"
              type="number"
              min="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="bg-background-dark border-border text-white"
            />
          </div>
          <div className="grid grid-cols-1 gap-2">
            <Button type="button" disabled={submitting !== null} onClick={() => handleAction('earn')} className="w-full bg-primary hover:bg-primary-gold text-primary-foreground">
              {submitting === 'earn' ? t('common.saving') : t('loyalty.addPoints')}
            </Button>
            <Button type="button" variant="outline" disabled={submitting !== null} onClick={() => handleAction('redeem')} className="w-full">
              {submitting === 'redeem' ? t('common.saving') : t('loyalty.redeemPoints')}
            </Button>
            <Button type="button" variant="outline" disabled={submitting !== null} onClick={() => handleAction('credit')} className="w-full">
              {submitting === 'credit' ? t('common.saving') : t('loyalty.addCredit')}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
