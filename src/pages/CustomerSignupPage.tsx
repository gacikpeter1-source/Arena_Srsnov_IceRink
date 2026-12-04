import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FirebaseError } from 'firebase/app'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import BackButton from '@/components/BackButton'
import PrivacyConsentField from '@/components/PrivacyConsentField'

export default function CustomerSignupPage() {
  const { t } = useTranslation()
  const { customerSignup } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [consentChecked, setConsentChecked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // No navigation to /moj-ucet on success — the real customer doc doesn't
  // exist yet (see AuthContext.customerSignup's own doc comment), so
  // there's nothing there to show. Just tell them to check their inbox.
  const [signupDone, setSignupDone] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!consentChecked) {
      setError(t('customer.consentRequired'))
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await customerSignup(email, password, name, phone)
      setSignupDone(true)
    } catch (err) {
      console.error('Customer sign up failed:', err)
      // auth/email-already-in-use covers both a fully verified account AND
      // one still sitting in pendingCustomerSignups (Firebase Auth itself
      // refuses a second account for the same email either way) — give
      // that specific case its own message instead of the generic one.
      setError(
        err instanceof FirebaseError && err.code === 'auth/email-already-in-use'
          ? t('customer.emailAlreadyInUse')
          : t('customer.signupError')
      )
    } finally {
      setSubmitting(false)
    }
  }

  if (signupDone) {
    return (
      <div className="content-container py-12 max-w-sm mx-auto">
        <BackButton fallback="/" />
        <Card className="arena-card">
          <CardHeader>
            <CardTitle className="text-white">{t('customer.verifyEmailTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-text-secondary text-sm">{t('customer.verifyEmailSent', { email })}</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="content-container py-12 max-w-sm mx-auto">
      <BackButton fallback="/" />
      <Card className="arena-card">
        <CardHeader>
          <CardTitle className="text-white">{t('customer.signupTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && <p className="text-status-danger text-sm">{error}</p>}
            <div>
              <Label htmlFor="name" className="text-white">{t('common.name')}</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="bg-background-dark border-border text-white"
                required
              />
            </div>
            <div>
              <Label htmlFor="email" className="text-white">{t('common.email')}</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="bg-background-dark border-border text-white"
                required
              />
            </div>
            <div>
              <Label htmlFor="phone" className="text-white">{t('common.phone')}</Label>
              <Input
                id="phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="bg-background-dark border-border text-white"
                required
              />
            </div>
            <div>
              <Label htmlFor="password" className="text-white">{t('admin.password')}</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="bg-background-dark border-border text-white"
                minLength={6}
                required
              />
            </div>
            <PrivacyConsentField checked={consentChecked} onCheckedChange={setConsentChecked} />
            <Button
              type="submit"
              disabled={submitting || !consentChecked}
              className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
            >
              {submitting ? t('customer.signingUp') : t('customer.signUp')}
            </Button>
          </form>
          <p className="text-text-muted text-sm text-center mt-4">
            <Link to="/prihlasenie" className="hover:text-primary">{t('customer.haveAccount')}</Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
