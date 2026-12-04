import { Suspense, lazy } from 'react'
import { Routes, Route, Link, Navigate, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import HubHomePage from './pages/HubHomePage'
import BookingPage from './pages/BookingPage'
import CancelLookupPage from './pages/CancelLookupPage'
import CancelViaTokenPage from './pages/CancelViaTokenPage'
import ConfirmBookingPage from './pages/ConfirmBookingPage'
import SeriesCancelPage from './pages/SeriesCancelPage'
import TrainingCalendarPage from './pages/TrainingCalendarPage'
import TrainerDirectoryPage from './pages/TrainerDirectoryPage'
import TournamentSchedulePage from './pages/TournamentSchedulePage'
import TvCodeRedirectPage from './pages/TvCodeRedirectPage'
import FreeIceListPage from './pages/FreeIceListPage'
import RinkScheduleBoardPage from './pages/RinkScheduleBoardPage'
import RinkScheduleAlternatingBoardPage from './pages/RinkScheduleAlternatingBoardPage'
import CognitiveTvPage from './pages/CognitiveTvPage'
import TrainingConfirmPage from './pages/TrainingConfirmPage'
import TrainingCancelPage from './pages/TrainingCancelPage'
import TrainingPaymentStatusPage from './pages/TrainingPaymentStatusPage'
import AdminLoginPage from './pages/admin/AdminLoginPage'
import AdminSignupPage from './pages/admin/AdminSignupPage'
import TrainerSignupPage from './pages/admin/TrainerSignupPage'
import CustomerSignupPage from './pages/CustomerSignupPage'
import CustomerLoginPage from './pages/CustomerLoginPage'
import MyAccountPage from './pages/MyAccountPage'
import ProtectedRoute from './components/ProtectedRoute'
import CustomerProtectedRoute from './components/CustomerProtectedRoute'
import LanguageSwitcher from './components/LanguageSwitcher'
import HeaderMenu from './components/HeaderMenu'
import { useAuth } from './contexts/AuthContext'
import { useClubData } from './hooks/useClubData'

// Code-split: the admin dashboard pulls in the xlsx library for
// import/export, which is sizable and irrelevant to the public booking
// flow most visitors use — keep it out of the main bundle.
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage'))
const TrainerDashboardPage = lazy(() => import('./pages/admin/TrainerDashboardPage'))
const IceAttendancePage = lazy(() => import('./pages/admin/IceAttendancePage'))
const TournamentsPage = lazy(() => import('./pages/admin/TournamentsPage'))
const TournamentCreatePage = lazy(() => import('./pages/admin/TournamentCreatePage'))
const TournamentDetailPage = lazy(() => import('./pages/admin/TournamentDetailPage'))
const AdminSubscriptionPage = lazy(() => import('./pages/admin/AdminSubscriptionPage'))
const AdminKioskPage = lazy(() => import('./pages/admin/AdminKioskPage'))
const KioskPage = lazy(() => import('./pages/KioskPage'))
const KioskTicketPage = lazy(() => import('./pages/KioskTicketPage'))
const KioskPayRedirectPage = lazy(() => import('./pages/KioskPayRedirectPage'))
const KioskItemBuyPage = lazy(() => import('./pages/KioskItemBuyPage'))
const KioskGuestTicketsPage = lazy(() => import('./pages/KioskGuestTicketsPage'))
const QrScanPage = lazy(() => import('./pages/admin/QrScanPage'))
const RinkSchedulePage = lazy(() => import('./pages/admin/RinkSchedulePage'))
const FreeIceSlotsPage = lazy(() => import('./pages/admin/FreeIceSlotsPage'))
const CognitiveTrainingPage = lazy(() => import('./pages/admin/CognitiveTrainingPage'))
const AdminLoyaltyPage = lazy(() => import('./pages/admin/AdminLoyaltyPage'))
const DigitalCashRegisterPage = lazy(() => import('./pages/admin/DigitalCashRegisterPage'))

function Footer() {
  const { t } = useTranslation()
  const { staff } = useAuth()

  return (
    <footer className="border-t border-border mt-12">
      <div className="content-container py-4 text-center">
        <Link to={staff ? '/admin' : '/admin/login'} className="text-xs text-text-muted hover:text-primary">
          {staff ? t('admin.dashboardTitle') : t('admin.loginTitle')}
        </Link>
      </div>
    </footer>
  )
}

export default function App() {
  const { t } = useTranslation()
  const { club } = useClubData()
  const location = useLocation()
  // The TV/spectator dashboard (?display=tv on /turnaje or /rozvrh) is
  // meant for an unattended screen — no back button, no language switcher,
  // no footer admin link, nothing clickable — and needs the full viewport
  // for its own no-scroll layout, so the shared app chrome is skipped
  // entirely rather than just hidden with CSS.
  // /rozvrh/strieda (the players'-bench alternating board) has no non-kiosk
  // variant at all — unlike /turnaje and /rozvrh, which only strip chrome
  // behind ?display=tv, this path is always a kiosk screen.
  // /treningy/kognitivny-tv(/:code) is likewise always a kiosk screen —
  // same reasoning as /rozvrh/strieda — hence startsWith rather than an
  // exact match, since the :code variant has a dynamic path segment.
  // /kiosk is likewise always a locked kiosk screen — same reasoning as
  // /rozvrh/strieda above (no non-kiosk variant exists at all), so there's
  // deliberately no UI way out of it.
  const isTvScreen =
    location.pathname === '/rozvrh/strieda' ||
    location.pathname === '/kiosk' ||
    location.pathname.startsWith('/kiosk/pay/') ||
    location.pathname.startsWith('/treningy/kognitivny-tv') ||
    (['/turnaje', '/rozvrh'].includes(location.pathname) && new URLSearchParams(location.search).get('display') === 'tv')

  // The signed-in customer's own "Môj účet" hub, and the staff "Digitálna
  // pokladňa" — unlike a TV screen, the normal header (logo/language
  // switcher/account menu) stays, but the page itself is a fixed-height,
  // no-scroll screen (per explicit product request — a cashier on a
  // tablet should see every option without scrolling), so <main> has to
  // be sized to exactly whatever's left under the header rather than
  // growing with its content the way every other page here does.
  const isFixedHeightPage = location.pathname === '/moj-ucet' || location.pathname === '/admin/pokladna'

  return (
    <div
      className={
        isTvScreen
          ? 'h-screen overflow-hidden'
          : isFixedHeightPage
            ? 'h-[100dvh] overflow-hidden flex flex-col'
            : 'min-h-screen'
      }
    >
      {!isTvScreen && (
        <header className={`border-b border-border relative z-20 ${isFixedHeightPage ? 'shrink-0' : ''}`}>
          <div className="content-container flex items-center justify-between py-3 gap-3">
            <Link to="/" className="flex items-center gap-2 font-semibold text-white">
              <img src="/icon-192.png" alt="" className="w-7 h-7 rounded-md" />
              {club?.name ?? t('nav.brand')}
            </Link>
            <div className="flex items-center gap-2">
              <LanguageSwitcher />
              <HeaderMenu club={club} />
            </div>
          </div>
        </header>
      )}

      <main className={isTvScreen ? 'h-full' : isFixedHeightPage ? 'flex-1 min-h-0 overflow-hidden' : undefined}>
        <Routes>
          <Route path="/" element={<HubHomePage />} />
          <Route path="/book" element={<BookingPage />} />
          <Route path="/my-booking" element={<CancelLookupPage />} />
          <Route path="/my-booking/:bookingId/:token" element={<CancelViaTokenPage />} />
          <Route path="/confirm-booking/:bookingId/:token" element={<ConfirmBookingPage />} />
          <Route path="/my-series/:seriesId/:token" element={<SeriesCancelPage />} />
          <Route path="/treningy" element={<TrainingCalendarPage />} />
          <Route path="/treningy/treneri" element={<TrainerDirectoryPage />} />
          <Route path="/treningy/potvrdit/:regId/:token" element={<TrainingConfirmPage kind="session" />} />
          <Route path="/treningy/zrusit/:regId/:token" element={<TrainingCancelPage kind="session" />} />
          <Route path="/treningy/kurz/potvrdit/:regId/:token" element={<TrainingConfirmPage kind="bundle" />} />
          <Route path="/treningy/kurz/zrusit/:regId/:token" element={<TrainingCancelPage kind="bundle" />} />
          <Route path="/treningy/platba" element={<TrainingPaymentStatusPage />} />
          <Route path="/turnaje" element={<TournamentSchedulePage />} />
          {/* /tv (no code) is the rink schedule board's own TV shortcut —
              unlike a tournament, there's only ever one of these per
              deployment, so no random code is needed, just a fixed alias. */}
          <Route path="/tv" element={<Navigate to="/rozvrh?display=tv" replace />} />
          <Route path="/tv/:code" element={<TvCodeRedirectPage />} />
          {/* /s is the same kind of fixed alias as /tv above, for the
              striedačka board — originally meant to shorten its corner QR
              (fewer modules to draw at a tiny on-screen size), but that QR
              was removed entirely (a real iPhone still couldn't scan it
              even at the smaller grid — see RinkScheduleAlternatingBoardPage.tsx).
              Kept as a plain short link in case a different QR approach
              comes back later. */}
          <Route path="/s" element={<Navigate to="/rozvrh/strieda" replace />} />
          {/* /vl is the same short-alias pattern as /tv and /s above — the
              free-ice list's own QR codes (AdminQrPanel.tsx, the striedačka
              footer) encode this shorter path rather than the full
              /volny-lad, for a coarser/more scannable QR module grid (see
              that footer's own doc comment on this whole topic). */}
          <Route path="/vl" element={<Navigate to="/volny-lad" replace />} />
          <Route path="/volny-lad" element={<FreeIceListPage />} />
          <Route path="/rozvrh" element={<RinkScheduleBoardPage />} />
          <Route path="/rozvrh/strieda" element={<RinkScheduleAlternatingBoardPage />} />
          <Route path="/kiosk" element={<KioskPage />} />
          <Route path="/kiosk/pay/:orderId" element={<KioskPayRedirectPage />} />
          <Route path="/kiosk/vstup/:orderId/:token" element={<KioskTicketPage />} />
          <Route path="/kiosk/polozka/:productId" element={<KioskItemBuyPage />} />
          <Route path="/kiosk/vstupenky/:orderId" element={<KioskGuestTicketsPage />} />
          <Route path="/treningy/kognitivny-tv" element={<CognitiveTvPage />} />
          <Route path="/treningy/kognitivny-tv/:code" element={<CognitiveTvPage />} />
          <Route path="/admin/login" element={<AdminLoginPage />} />
          <Route path="/admin/signup" element={<AdminSignupPage />} />
          <Route path="/admin/signup-trainer" element={<TrainerSignupPage />} />
          {/* Loyalty program, Fáza 1 — customer accounts, fully separate
              from the staff login above (see Customer in src/types/index.ts). */}
          <Route path="/registracia" element={<CustomerSignupPage />} />
          <Route path="/prihlasenie" element={<CustomerLoginPage />} />
          <Route
            path="/moj-ucet"
            element={
              <CustomerProtectedRoute>
                <MyAccountPage />
              </CustomerProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <AdminDashboardPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/treningy"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <TrainerDashboardPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/treningy/evidencia"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <IceAttendancePage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/turnaje"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <TournamentsPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/turnaje/novy"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <TournamentCreatePage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/turnaje/:tournamentId"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <TournamentDetailPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/predplatne"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <AdminSubscriptionPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/kiosk"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <AdminKioskPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/odmenovanie"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <AdminLoyaltyPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/pokladna"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <DigitalCashRegisterPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/treningy/scan-qr"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <QrScanPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/rozvrh"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <RinkSchedulePage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/volne-lady"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <FreeIceSlotsPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/treningy/kognitivny"
            element={
              <ProtectedRoute>
                <Suspense fallback={<div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>}>
                  <CognitiveTrainingPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
        </Routes>
      </main>

      {!isTvScreen && !isFixedHeightPage && <Footer />}
    </div>
  )
}
