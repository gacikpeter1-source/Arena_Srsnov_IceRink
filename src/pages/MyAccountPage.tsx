import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import { fetchKioskProducts } from '@/lib/kiosk'
import { drawCreditVoucher } from '@/lib/loyalty'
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

  const [customer, setCustomer] = useState(authCustomer)
  const [variants, setVariants] = useState<FlatVariant[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [drawing, setDrawing] = useState(false)
  const [drawError, setDrawError] = useState<string | null>(null)
  const [drawSuccess, setDrawSuccess] = useState<string | null>(null)

  useEffect(() => setCustomer(authCustomer), [authCustomer])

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
  const totalPrice = useMemo(
    () => (selectedVariant && Number.isFinite(parsedQuantity) && parsedQuantity > 0 ? selectedVariant.price * parsedQuantity : 0),
    [selectedVariant, parsedQuantity]
  )

  if (!customer) return null

  const handleLogout = async () => {
    await logout()
    navigate('/')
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
      const { newBalance } = await drawCreditVoucher(club.id, selectedVariant.id, parsedQuantity)
      setCustomer((c) => (c ? { ...c, credit: newBalance } : c))
      const fresh = await fetchCustomer(customer.uid)
      if (fresh) setCustomer(fresh)
      setDrawSuccess(t('customer.drawSuccess', { count: parsedQuantity, email: customer.email }))
      setQuantity('1')
    } catch (err) {
      console.error('Draw credit voucher failed:', err)
      setDrawError(err instanceof Error ? err.message : t('customer.drawError'))
    } finally {
      setDrawing(false)
    }
  }

  return (
    <div className="content-container py-12 max-w-sm mx-auto">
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

          {variants.length > 0 && (
            <div className="space-y-3 border-t border-border pt-4">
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
              <p className="text-text-secondary text-sm">{t('customer.totalPrice', { amount: totalPrice.toFixed(2) })}</p>
              <Button
                type="button"
                disabled={drawing || !selectedVariant}
                onClick={handleDraw}
                className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
              >
                {drawing ? t('customer.drawing') : t('customer.drawButton')}
              </Button>
            </div>
          )}

          <Button type="button" variant="outline" className="w-full" onClick={handleLogout}>
            {t('customer.logout')}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
