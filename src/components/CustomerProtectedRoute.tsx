import { useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import BackButton from '@/components/BackButton'

// Separate from ProtectedRoute (which guards on `staff`) — a customer
// account grants no staff permissions and vice versa, see Customer's own
// doc comment in src/types/index.ts.
export default function CustomerProtectedRoute({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const { user, customer, pendingEmailVerification, resendVerificationEmail, loading } = useAuth()
  const [resent, setResent] = useState(false)

  if (loading) {
    return <div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>
  }

  // Not signed in at all — straight to login, same as before.
  if (!user) {
    return <Navigate to="/prihlasenie" replace />
  }

  // Signed in, but no real customer doc yet — either mid email-
  // verification (show a real notice + resend button) or this account
  // never signed up as a customer (fall back to login, as before).
  if (!customer) {
    if (!pendingEmailVerification) {
      return <Navigate to="/prihlasenie" replace />
    }
    return (
      <div className="content-container py-12 max-w-sm mx-auto">
        <BackButton fallback="/" />
        <Card className="arena-card">
          <CardHeader>
            <CardTitle className="text-white">{t('customer.verifyEmailTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-text-secondary text-sm">{t('customer.verifyEmailPending')}</p>
            {resent ? (
              <p className="text-text-secondary text-sm">{t('customer.verifyEmailResent')}</p>
            ) : (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => {
                  resendVerificationEmail()
                  setResent(true)
                }}
              >
                {t('customer.resendVerification')}
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  return <>{children}</>
}
