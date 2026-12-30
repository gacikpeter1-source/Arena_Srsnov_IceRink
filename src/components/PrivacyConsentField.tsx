import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

interface PrivacyConsentFieldProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

/**
 * The registration-time consent checkbox + its full-text popup, shown on
 * CustomerSignupPage.tsx — every new customer account must have this
 * checked before signing up (the submit button stays disabled until it
 * is); see Customer.termsAcceptedAt's own doc comment for what gets
 * stamped onto the account once it is. Deliberately a single checkbox
 * with a "(zobraziť podmienky)" link into the full text, not a modal
 * that auto-opens and blocks the page — the full text is always one tap
 * away, but checking the box itself is what actually confirms it;
 * opening the popup and tapping its own "Rozumiem a súhlasím" button is
 * just a second, equivalent way to check the same box without closing
 * the popup first.
 */
export default function PrivacyConsentField({ checked, onCheckedChange }: PrivacyConsentFieldProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <>
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          id="privacyConsent"
          checked={checked}
          onChange={(e) => onCheckedChange(e.target.checked)}
          className="mt-1 h-4 w-4 shrink-0 accent-primary"
        />
        <label htmlFor="privacyConsent" className="text-text-secondary text-sm">
          {t('customer.consentCheckboxLabel')}{' '}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-primary hover:text-primary-gold underline"
          >
            {t('customer.consentViewLink')}
          </button>
        </label>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-white">{t('customer.consentTitle')}</DialogTitle>
          </DialogHeader>
          <p className="text-text-secondary text-sm whitespace-pre-line">{t('customer.consentText')}</p>
          <Button
            type="button"
            onClick={() => {
              onCheckedChange(true)
              setOpen(false)
            }}
            className="w-full bg-primary hover:bg-primary-gold text-primary-foreground"
          >
            {t('customer.consentAgreeButton')}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  )
}
