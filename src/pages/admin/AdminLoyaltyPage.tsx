import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { updateArenaEarnConfig, updateArenaRedemptionConfig } from '@/lib/club'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'

/**
 * "Odmeňovací systém" — owner/superadmin-only CONFIGURATION for the
 * loyalty program: how many points a cash ticket sale earns, and how
 * points can be redeemed for a discount. This page no longer scans a
 * customer's QR or applies any balance change itself — that operational,
 * any-staff-member tool now lives at "Digitálna pokladňa"
 * (DigitalCashRegisterPage.tsx, /admin/pokladna), which reads the two
 * configs set here. Every balance change still goes through an Admin-SDK
 * callable (lib/loyalty.ts) from that page — this one only ever writes
 * the `clubs/{clubId}.loyalty.arena` config fields.
 *
 * Scoped to the `arena` domain only for this pass (the café's own version
 * waits on its MK-soft integration, see CLAUDE.md).
 */
export default function AdminLoyaltyPage() {
  const { t } = useTranslation()
  const { staff } = useAuth()
  const { club } = useClubData()

  // Both configs on this page are an owner/superadmin decision, same gate
  // AdminClubSettingsPanel-style club fields already use elsewhere.
  const canConfigureRedemption = staff?.role === 'owner' || staff?.role === 'superadmin'

  const [earnPointsPerTicket, setEarnPointsPerTicket] = useState('')
  const [savingEarnConfig, setSavingEarnConfig] = useState(false)
  const [earnConfigSaved, setEarnConfigSaved] = useState(false)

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
    setEarnPointsPerTicket(club?.loyalty?.arena?.earnPointsPerTicket?.toString() ?? '')
    setPointsPerTicket(club?.loyalty?.arena?.redemptionFixed?.pointsPerTicket?.toString() ?? '')
    const tiers = club?.loyalty?.arena?.redemptionPercentTiers
    setTierRows(tiers && tiers.length > 0 ? tiers.map((t) => ({ percent: t.percent.toString(), points: t.points.toString() })) : [{ percent: '', points: '' }])
  }, [club])

  if (!canConfigureRedemption) {
    return (
      <div className="content-container py-12 max-w-md mx-auto text-center space-y-4">
        <BackButton fallback="/admin" />
        <h1 className="text-white text-xl font-bold">{t('loyalty.notAuthorizedTitle')}</h1>
        <p className="text-text-secondary">{t('loyalty.notAuthorizedNotice')}</p>
      </div>
    )
  }

  const handleSaveEarnConfig = async () => {
    if (!club) return
    const parsed = earnPointsPerTicket.trim() === '' ? null : Number(earnPointsPerTicket)
    setSavingEarnConfig(true)
    setEarnConfigSaved(false)
    try {
      await updateArenaEarnConfig(club.id, parsed != null && parsed > 0 ? parsed : null)
      setEarnConfigSaved(true)
    } finally {
      setSavingEarnConfig(false)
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
      <a href="/admin/pokladna" className="inline-block text-primary hover:text-primary-gold text-sm underline">
        {t('loyalty.openCashRegister')}
      </a>

      <Card className="arena-card">
        <CardHeader>
          <CardTitle className="text-white">{t('loyalty.earnConfigTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-text-secondary text-sm">{t('loyalty.earnConfigHint')}</p>
          {earnConfigSaved && <p className="text-status-success text-sm">{t('loyalty.earnConfigSaved')}</p>}
          <div>
            <Label htmlFor="earnPointsPerTicket" className="text-white">{t('loyalty.earnPointsPerTicket')}</Label>
            <Input
              id="earnPointsPerTicket"
              type="number"
              min="1"
              value={earnPointsPerTicket}
              onChange={(e) => setEarnPointsPerTicket(e.target.value)}
              className="bg-background-dark border-border text-white"
              placeholder={t('loyalty.notConfigured')}
            />
          </div>
          <Button
            type="button"
            disabled={savingEarnConfig}
            onClick={handleSaveEarnConfig}
            className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
          >
            {savingEarnConfig ? t('common.saving') : t('common.save')}
          </Button>
        </CardContent>
      </Card>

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
    </div>
  )
}
