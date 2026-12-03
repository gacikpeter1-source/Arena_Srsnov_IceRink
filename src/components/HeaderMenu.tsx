import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Menu, ChevronDown, Download, LogOut } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { roleLabelKey } from '@/lib/staff'
import { usePwaInstall } from '@/hooks/usePwaInstall'
import { promptInstall } from '@/lib/pwaInstall'
import { Club } from '@/types'
import ContactUsButton from './ContactUsButton'

interface HeaderMenuProps {
  club: Club | null
}

/**
 * Consolidates the header's nav links (Trainings, Manage my booking,
 * Contact us) plus the signed-in identity into one dropdown, so the
 * header itself only ever holds the logo/brand, the language switcher,
 * and this single trigger — regardless of how many nav items get added
 * later. The trigger shows the staff member's name when signed in (so
 * identity stays glanceable without opening the menu — see CLAUDE.md's
 * "signed-in identity is always visible" requirement), or a plain menu
 * icon for a signed-out visitor.
 */
export default function HeaderMenu({ club }: HeaderMenuProps) {
  const { t } = useTranslation()
  const { staff, customer, logout } = useAuth()
  const { canInstall } = usePwaInstall()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  const handleLogout = async () => {
    setOpen(false)
    await logout()
    navigate('/')
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const roleLabel = staff
    ? staff.isTrainer && staff.role !== 'pending'
      ? `${t(roleLabelKey(staff.role))} + ${t('admin.roleTrainer')}`
      : staff.isTrainer
        ? t('admin.roleTrainer')
        : t(roleLabelKey(staff.role))
    : ''

  // Any of these three roles has real tools on /admin/treningy (create
  // sessions, roster/attendance, or the ice log) and /admin/turnaje
  // (quick tournament planning) — see TrainerDashboardPage.tsx's and
  // TournamentsPage.tsx's own access guards, which this mirrors.
  const canManageTrainings =
    staff?.isTrainer || staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin'

  // The subscription/pricing overview is only meaningful to whoever
  // decides what the club pays for — same role check
  // AdminSubscriptionPage.tsx itself gates viewing on.
  const canViewSubscription = staff?.role === 'owner' || staff?.role === 'superadmin'

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-sm text-text-secondary hover:text-primary py-1.5 px-2 rounded-md"
        aria-label={t('nav.menu')}
        aria-expanded={open}
      >
        {staff || customer ? (
          <span className="max-w-[8rem] truncate">{staff ? staff.name : customer!.name}</span>
        ) : (
          <Menu className="h-5 w-5" />
        )}
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-60 rounded-lg border border-border bg-background-card shadow-lg py-2 z-50">
          {staff && (
            <div className="px-4 py-2 border-b border-border mb-1">
              <p className="text-white text-sm font-medium truncate">{staff.name}</p>
              <p className="text-text-muted text-xs">{roleLabel}</p>
            </div>
          )}
          {/* Layered, not swapped: the same person can hold a staff/trainer
              role AND a loyalty account at once (e.g. a trainer who's also
              a paying customer) — both blocks show together. */}
          {customer && (
            <div className="px-4 py-2 border-b border-border mb-1">
              <p className="text-white text-sm font-medium truncate">{customer.name}</p>
              <p className="text-text-muted text-xs">{t('customer.accountTitle')}</p>
            </div>
          )}
          {canInstall && (
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                promptInstall()
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              <Download className="h-4 w-4" />
              {t('nav.installApp')}
            </button>
          )}
          <Link
            to="/treningy"
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {t('nav.trainings')}
          </Link>
          {canManageTrainings && (
            <Link
              to="/admin/treningy"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.manageTrainings')}
            </Link>
          )}
          {canManageTrainings && (
            <Link
              to="/admin/treningy/scan-qr"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.scanQr')}
            </Link>
          )}
          {canManageTrainings && (
            <Link
              to="/admin/rozvrh"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.manageRinkSchedule')}
            </Link>
          )}
          {canManageTrainings && (
            <Link
              to="/admin/volne-lady"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.manageFreeIce')}
            </Link>
          )}
          {/* isTrainer, OR owner/superadmin — narrower than every other
              link in this block (which also allows a plain assistant):
              per explicit product direction a plain assistant with no
              isTrainer flag has no reason to run a cognitive-training
              drill, but an owner/superadmin gets the same "full control"
              extension the training domain's own session-creation tool
              already grants them (see TrainerDashboardPage.tsx). */}
          {(staff?.isTrainer || staff?.role === 'owner' || staff?.role === 'superadmin') && (
            <Link
              to="/admin/treningy/kognitivny"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.cognitiveTraining')}
            </Link>
          )}
          <Link
            to="/turnaje"
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {t('nav.tournaments')}
          </Link>
          {canManageTrainings && (
            <Link
              to="/admin/turnaje"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
            >
              {t('nav.manageTournaments')}
            </Link>
          )}
          <Link
            to="/rozvrh"
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {t('nav.rinkSchedule')}
          </Link>
          <Link
            to="/my-booking"
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {t('nav.manageBooking')}
          </Link>
          <Link
            to={customer ? '/moj-ucet' : '/prihlasenie'}
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {customer ? t('nav.myAccount') : t('nav.customerLogin')}
          </Link>
          {canViewSubscription && (
            <Link
              to="/admin/predplatne"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              {t('nav.subscription')}
            </Link>
          )}
          {/* Owner/superadmin only, same gate as Subscription above — pricing
              for the entrance kiosk is an owner-level decision, see
              AdminKioskPage.tsx's own doc comment. */}
          {canViewSubscription && (
            <Link
              to="/admin/kiosk"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              {t('nav.manageKiosk')}
            </Link>
          )}
          {/* assistant/owner/superadmin — same gate as DigitalCashRegisterPage.tsx
              itself (the operational tool); AdminLoyaltyPage.tsx below it is
              config-only, owner/superadmin, but still linked here for any
              staff member to find their way to the settings page from it. */}
          {(staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin') && (
            <Link
              to="/admin/pokladna"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              {t('nav.cashRegister')}
            </Link>
          )}
          {(staff?.role === 'owner' || staff?.role === 'superadmin') && (
            <Link
              to="/admin/odmenovanie"
              onClick={() => setOpen(false)}
              className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              {t('nav.manageLoyalty')}
            </Link>
          )}
          {club && (
            <div className="px-4 py-2">
              <ContactUsButton club={club} />
            </div>
          )}
          {(staff || customer) && (
            <button
              type="button"
              onClick={handleLogout}
              className="flex w-full items-center gap-2 px-4 py-2 mt-1 pt-3 border-t border-border text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
            >
              <LogOut className="h-4 w-4" />
              {t('nav.logout')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
