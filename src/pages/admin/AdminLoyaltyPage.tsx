import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import QrScanner from 'qr-scanner'
import QrScannerWorkerPath from 'qr-scanner/qr-scanner-worker.min.js?url'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { addLoyaltyPoints, redeemLoyaltyPoints, topUpCredit } from '@/lib/loyalty'
import { updateArenaRedemptionConfig } from '@/lib/club'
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
  // Club-level settings (how points get redeemed club-wide) are an
  // owner/superadmin decision, same gate AdminClubSettingsPanel-style
  // club fields already use elsewhere — a plain assistant can still
  // scan/action balances above, just not change the redemption rules.
  const canConfigureRedemption = staff?.role === 'owner' || staff?.role === 'superadmin'

  const [customerNumber, setCustomerNumber] = useState('')
  const [manualNumber, setManualNumber] = useState('')
  const [cameraError, setCameraError] = useState(false)
  const [amount, setAmount] = useState('')
  const [submitting, setSubmitting] = useState<Action | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const [pointsPerTicket, setPointsPerTicket] = useState('')
  // One row per discount tier the owner has configured — see
  // LoyaltyDomainConfig's own doc comment. Kept as strings (not numbers)
  // for the same reason `pointsPerTicket` already is: an input mid-edit
  // (e.g. a cleared field) is valid UI state even though it isn't a
  // valid number yet.
  const [tierRows, setTierRows] = useState<{ percent: string; points: string }[]>([{ percent: '', points: '' }])
  const [savingConfig, setSavingConfig] = useState(false)
  const [configSaved, setConfigSaved] = useState(false)

  useEffect(() => {
    setPointsPerTicket(club?.loyalty?.arena?.redemptionFixed?.pointsPerTicket?.toString() ?? '')
    const tiers = club?.loyalty?.arena?.redemptionPercentTiers
    setTierRows(tiers && tiers.length > 0 ? tiers.map((t) => ({ percent: t.percent.toString(), points: t.points.toString() })) : [{ percent: '', points: '' }])
  }, [club])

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

  const updateTierRow = (index: number, field: 'percent' | 'points', value: string) => {
    setTierRows((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  const addTierRow = () => setTierRows((rows) => [...rows, { percent: '', points: '' }])

  const removeTierRow = (index: number) => setTierRows((rows) => rows.filter((_, i) => i !== index))

  const handleSaveConfig = async () => {
    if (!club) return
    const parsedPointsPerTicket = pointsPerTicket.trim() === '' ? null : Number(pointsPerTicket)
    const percentTiers = tierRows
      .filter((row) => row.percent.trim() !== '' && row.points.trim() !== '')
      .map((row) => ({ percent: Number(row.percent), points: Number(row.points) }))
      .filter((t) => Number.isFinite(t.percent) && t.percent > 0 && Number.isFinite(t.points) && t.points > 0)
    setSavingConfig(true)
    setConfigSaved(false)
    try {
      await updateArenaRedemptionConfig(club.id, {
        pointsPerTicket: parsedPointsPerTicket != null && parsedPointsPerTicket > 0 ? parsedPointsPerTicket : null,
        percentTiers
      })
      setConfigSaved(true)
    } finally {
      setSavingConfig(false)
    }
  }

  return (
    <div className="content-container py-12 max-w-md mx-auto space-y-6">
      <BackButton fallback="/admin" />
      <h1 className="text-white text-xl font-bold">{t('loyalty.title')}</h1>

      {canConfigureRedemption && (
        <Card className="arena-card">
          <CardHeader>
            <CardTitle className="text-white">{t('loyalty.redemptionConfigTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-text-secondary text-sm">{t('loyalty.redemptionConfigHint')}</p>
            {configSaved && <p className="text-status-success text-sm">{t('loyalty.redemptionConfigSaved')}</p>}
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-white text-sm font-medium">{t('loyalty.redemptionFixedTitle')}</p>
              <div>
                <Label htmlFor="pointsPerTicket" className="text-white">{t('loyalty.pointsPerTicket')}</Label>
                <Input
                  id="pointsPerTicket"
                  type="number"
                  min="1"
                  value={pointsPerTicket}
                  onChange={(e) => setPointsPerTicket(e.target.value)}
                  className="bg-background-dark border-border text-white"
                  placeholder={t('loyalty.notConfigured')}
                />
              </div>
            </div>
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-white text-sm font-medium">{t('loyalty.redemptionPercentTitle')}</p>
              {tierRows.map((row, i) => (
                <div key={i} className="flex items-end gap-2">
                  <div className="flex-1">
                    <Label htmlFor={`tierPercent-${i}`} className="text-white text-xs">{t('loyalty.tierPercent')}</Label>
                    <Input
                      id={`tierPercent-${i}`}
                      type="number"
                      min="1"
                      max="100"
                      value={row.percent}
                      onChange={(e) => updateTierRow(i, 'percent', e.target.value)}
                      className="bg-background-dark border-border text-white"
                      placeholder="10"
                    />
                  </div>
                  <div className="flex-1">
                    <Label htmlFor={`tierPoints-${i}`} className="text-white text-xs">{t('loyalty.tierPoints')}</Label>
                    <Input
                      id={`tierPoints-${i}`}
                      type="number"
                      min="1"
                      value={row.points}
                      onChange={(e) => updateTierRow(i, 'points', e.target.value)}
                      className="bg-background-dark border-border text-white"
                      placeholder="10"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => removeTierRow(i)}
                    disabled={tierRows.length === 1}
                    className="shrink-0"
                  >
                    {t('common.delete')}
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" onClick={addTierRow} className="w-full">
                {t('loyalty.addTierRow')}
              </Button>
            </div>
            <Button type="button" disabled={savingConfig} onClick={handleSaveConfig} className="w-full bg-primary hover:bg-primary-gold text-primary-foreground">
              {savingConfig ? t('common.saving') : t('common.save')}
            </Button>
          </CardContent>
        </Card>
      )}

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
