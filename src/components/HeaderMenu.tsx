import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Menu, ChevronDown, Download, LogOut, Wrench, Zap, Users } from 'lucide-react'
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
 *
 * **Grouped into 3 collapsible sections** ("Správa Areny" / "Digitálne
 * služby" / "Pre verejnosť") once the flat list grew too long to scan —
 * each section header is its own toggle (`areaOpen`/`digitalOpen`/
 * `publicOpen`), independent of the others (more than one can be open at
 * once), state kept in this component so it survives closing/reopening
 * the dropdown within the same page visit (no localStorage — not asked
 * for). "Pre verejnosť" defaults open (short, relevant to every visitor);
 * the two staff-only sections default closed, since most visitors never
 * see them at all. A section header itself only renders when at least
 * one of its own items would be visible to the signed-in account — each
 * item keeps its own existing, more specific role check unchanged
 * (`canManageTrainings`, `canViewSubscription`, etc.); only the header's
 * own visibility was coarsened to "is this section non-empty."
 */
export default function HeaderMenu({ club }: HeaderMenuProps) {
  const { t } = useTranslation()
  const { staff, customer, logout } = useAuth()
  const { canInstall } = usePwaInstall()
  const [open, setOpen] = useState(false)
  const [areaOpen, setAreaOpen] = useState(false)
  const [digitalOpen, setDigitalOpen] = useState(false)
  const [publicOpen, setPublicOpen] = useState(true)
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

  // "Správa Areny" section header: every item inside it is already
  // covered by canManageTrainings (cognitiveTraining's narrower
  // isTrainer||owner/superadmin check and canViewSubscription's
  // owner/superadmin are both already subsets of it), so the header
  // itself needs no broader check.
  const canSeeArenaSection = canManageTrainings

  // "Digitálne služby" section header: Skenovať QR (moved in from "Správa
  // Areny" per club follow-up) keeps its original canManageTrainings gate
  // — the broadest of this section's four items' checks, since it alone
  // also admits a plain isTrainer account with no ice-rink staff role.
  // DigitalCashRegisterPage.tsx's own assistant/owner/superadmin check and
  // manageKiosk/manageLoyalty's owner/superadmin are both subsets of it.
  const canSeeDigitalSection = canManageTrainings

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
          {/* "Správa Areny" — training/schedule/free-ice/tournament
              management plus the subscription overview. Header shown
              only when at least one item below it would be visible;
              each item still keeps its own original, more specific
              check unchanged. */}
          {canSeeArenaSection && (
            <>
              <button
                type="button"
                onClick={() => setAreaOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-primary hover:text-primary-gold"
                aria-expanded={areaOpen}
              >
                <span className="flex items-center gap-1.5">
                  <Wrench className="h-3.5 w-3.5" />
                  {t('nav.sectionManageArena')}
                </span>
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${areaOpen ? 'rotate-180' : ''}`} />
              </button>
              {areaOpen && (
                <>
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
                      to="/admin/rozvrh"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.manageRinkSchedule')}
                    </Link>
                  )}
                  {/* Moved here from "Pre verejnosť" per explicit club
                      request — the public board itself (/rozvrh) is
                      unchanged and still needs no login (TV kiosks, QR
                      codes), this only removes it from the nav a
                      signed-out visitor sees. */}
                  {canManageTrainings && (
                    <Link
                      to="/rozvrh"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.rinkSchedule')}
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
                  {/* isTrainer, OR owner/superadmin — narrower than every
                      other item in this section (which also allows a
                      plain assistant): per explicit product direction a
                      plain assistant with no isTrainer flag has no reason
                      to run a cognitive-training drill, but an
                      owner/superadmin gets the same "full control"
                      extension the training domain's own session-creation
                      tool already grants them (see TrainerDashboardPage.tsx). */}
                  {(staff?.isTrainer || staff?.role === 'owner' || staff?.role === 'superadmin') && (
                    <Link
                      to="/admin/treningy/kognitivny"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.cognitiveTraining')}
                    </Link>
                  )}
                  {canManageTrainings && (
                    <Link
                      to="/admin/turnaje"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.manageTournaments')}
                    </Link>
                  )}
                  {canViewSubscription && (
                    <Link
                      to="/admin/predplatne"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.subscription')}
                    </Link>
                  )}
                </>
              )}
              <div className="my-1 border-t border-border" />
            </>
          )}

          {/* "Digitálne služby" — kiosk pricing, cash register, loyalty
              config. Header's own gate is the broadest of its three
              items' checks (DigitalCashRegisterPage.tsx's
              assistant/owner/superadmin); manageKiosk/manageLoyalty's
              owner/superadmin are subsets, unchanged below. */}
          {canSeeDigitalSection && (
            <>
              <button
                type="button"
                onClick={() => setDigitalOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-primary hover:text-primary-gold"
                aria-expanded={digitalOpen}
              >
                <span className="flex items-center gap-1.5">
                  <Zap className="h-3.5 w-3.5" />
                  {t('nav.sectionDigitalServices')}
                </span>
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${digitalOpen ? 'rotate-180' : ''}`} />
              </button>
              {digitalOpen && (
                <>
                  {canManageTrainings && (
                    <Link
                      to="/admin/treningy/scan-qr"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.scanQr')}
                    </Link>
                  )}
                  {/* Owner/superadmin only — pricing for the entrance
                      kiosk is an owner-level decision, see
                      AdminKioskPage.tsx's own doc comment. */}
                  {canViewSubscription && (
                    <Link
                      to="/admin/kiosk"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.manageKiosk')}
                    </Link>
                  )}
                  {(staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin') && (
                    <Link
                      to="/admin/pokladna"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.cashRegister')}
                    </Link>
                  )}
                  {(staff?.role === 'owner' || staff?.role === 'superadmin') && (
                    <Link
                      to="/admin/odmenovanie"
                      onClick={() => setOpen(false)}
                      className="block px-4 py-2 text-sm text-primary hover:text-primary-gold hover:bg-background-dark"
                    >
                      {t('nav.manageLoyalty')}
                    </Link>
                  )}
                </>
              )}
              <div className="my-1 border-t border-border" />
            </>
          )}

          {/* "Pre verejnosť" — always visible, no role gate; defaults
              open since it's short and relevant to every visitor. */}
          <button
            type="button"
            onClick={() => setPublicOpen((o) => !o)}
            className="flex w-full items-center justify-between gap-2 px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-text-secondary hover:text-primary"
            aria-expanded={publicOpen}
          >
            <span className="flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />
              {t('nav.sectionPublic')}
            </span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${publicOpen ? 'rotate-180' : ''}`} />
          </button>
          {publicOpen && (
            <>
              <Link
                to="/treningy"
                onClick={() => setOpen(false)}
                className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
              >
                {t('nav.trainings')}
              </Link>
              <Link
                to="/turnaje"
                onClick={() => setOpen(false)}
                className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
              >
                {t('nav.tournaments')}
              </Link>
              <Link
                to="/my-booking"
                onClick={() => setOpen(false)}
                className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
              >
                {t('nav.manageBooking')}
              </Link>
            </>
          )}
          <div className="my-1 border-t border-border" />

          <Link
            to={customer ? '/moj-ucet' : '/prihlasenie'}
            onClick={() => setOpen(false)}
            className="block px-4 py-2 text-sm text-text-secondary hover:text-primary hover:bg-background-dark"
          >
            {customer ? t('nav.myAccount') : t('nav.customerLogin')}
          </Link>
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
