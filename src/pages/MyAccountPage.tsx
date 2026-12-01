import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import BackButton from '@/components/BackButton'
import QrCodeDisplay from '@/components/QrCodeDisplay'

// Fáza 1: identity only — name/email/phone + the personal QR a future
// "Odmeňovací systém" admin tool (Fáza 3) will scan to credit/redeem
// points. No points/credit balance here yet — that lands in Fáza 2.
export default function MyAccountPage() {
  const { t } = useTranslation()
  const { customer, logout } = useAuth()
  const navigate = useNavigate()

  if (!customer) return null

  const handleLogout = async () => {
    await logout()
    navigate('/')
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

          <Button type="button" variant="outline" className="w-full" onClick={handleLogout}>
            {t('customer.logout')}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
