import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { setArenaRedemptionEnabled, updateArenaEarnConfig, updateArenaRedemptionConfig } from '@/lib/club'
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
 *
 * Visual design follows the house style established on MyAccountPage.tsx
 * (see CLAUDE.md's "MyAccountPage's look is the new default design
 * language" section) — no grey panels, just a plain border that lights up
 * on hover/focus; sections sit directly on the app's black background.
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

  // Independent on/off switches, kept separate from the saved values
  // above — see LoyaltyDomainConfig.redemptionEnabled's own doc comment.
  // Missing reads as ON (not off), matching that same backward-compatible
  // default.
  const [fixedEnabled, setFixedEnabled] = useState(true)
  const [percentEnabled, setPercentEnabled] = useState(true)
  const [togglingMode, setTogglingMode] = useState<'fixed' | 'percent' | null>(null)

  useEffect(() => {
    setEarnPointsPerTicket(club?.loyalty?.arena?.earnPointsPerTicket?.toString() ?? '')
    setPointsPerTicket(club?.loyalty?.arena?.redemptionFixed?.pointsPerTicket?.toString() ?? '')
    const tiers = club?.loyalty?.arena?.redemptionPercentTiers
    setTierRows(tiers && tiers.length > 0 ? tiers.map((t) => ({ percent: t.percent.toString(), points: t.points.toString() })) : [{ percent: '', points: '' }])
    setFixedEnabled(club?.loyalty?.arena?.redemptionEnabled?.fixed !== false)
    setPercentEnabled(club?.loyalty?.arena?.redemptionEnabled?.percent !== false)
  }, [club])

  // A mode only actually does anything for a customer once it's both
  // configured (has saved values) AND its own toggle is on.
  const fixedConfigured = !!club?.loyalty?.arena?.redemptionFixed
  const percentConfigured = (club?.loyalty?.arena?.redemptionPercentTiers?.length ?? 0) > 0
  const fixedActive = fixedConfigured && fixedEnabled
  const percentActive = percentConfigured && percentEnabled

  const handleToggleMode = async (mode: 'fixed' | 'percent') => {
    if (!club) return
    const next = mode === 'fixed' ? !fixedEnabled : !percentEnabled
    setTogglingMode(mode)
    try {
      await setArenaRedemptionEnabled(club.id, mode, next)
      if (mode === 'fixed') setFixedEnabled(next)
      else setPercentEnabled(next)
    } finally {
      setTogglingMode(null)
    }
  }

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

      <div className="rounded-xl border border-border px-4 py-4 space-y-4 hover:border-primary transition-colors">
        <h2 className="text-white font-semibold text-base">{t('loyalty.earnConfigTitle')}</h2>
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
      </div>

      <div className="rounded-xl border border-border px-4 py-4 space-y-4 hover:border-primary transition-colors">
        <h2 className="text-white font-semibold text-base">{t('loyalty.redemptionConfigTitle')}</h2>
        <p className="text-text-secondary text-sm">{t('loyalty.redemptionConfigHint')}</p>
        {!fixedActive && !percentActive && (
          <p className="text-status-warning text-sm font-medium">{t('loyalty.inactive')}</p>
        )}
        {configSaved && <p className="text-status-success text-sm">{t('loyalty.redemptionConfigSaved')}</p>}
        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-white text-sm font-medium">{t('loyalty.redemptionFixedTitle')}</p>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                  fixedActive ? 'bg-status-success/15 text-status-success' : 'bg-background-dark text-text-muted'
                }`}
              >
                {fixedActive ? t('loyalty.active') : t('loyalty.inactive')}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={togglingMode === 'fixed'}
                onClick={() => handleToggleMode('fixed')}
              >
                {fixedEnabled ? t('loyalty.disable') : t('loyalty.enable')}
              </Button>
            </div>
          </div>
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
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-white text-sm font-medium">{t('loyalty.redemptionPercentTitle')}</p>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                  percentActive ? 'bg-status-success/15 text-status-success' : 'bg-background-dark text-text-muted'
                }`}
              >
                {percentActive ? t('loyalty.active') : t('loyalty.inactive')}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={togglingMode === 'percent'}
                onClick={() => handleToggleMode('percent')}
              >
                {percentEnabled ? t('loyalty.disable') : t('loyalty.enable')}
              </Button>
            </div>
          </div>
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
      </div>
    </div>
  )
}
