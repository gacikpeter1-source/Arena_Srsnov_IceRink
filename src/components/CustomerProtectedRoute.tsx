import { Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'

// Separate from ProtectedRoute (which guards on `staff`) — a customer
// account grants no staff permissions and vice versa, see Customer's own
// doc comment in src/types/index.ts.
export default function CustomerProtectedRoute({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const { customer, loading } = useAuth()

  if (loading) {
    return <div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>
  }

  if (!customer) {
    return <Navigate to="/prihlasenie" replace />
  }

  return <>{children}</>
}
