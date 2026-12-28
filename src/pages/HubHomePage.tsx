import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useClubData } from '@/hooks/useClubData'
import { useAuth } from '@/contexts/AuthContext'
import { useMagneticHover } from '@/hooks/useMagneticHover'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

interface ServiceCardProps {
  title: string
  description: string
  href?: string
  external?: boolean
}

function ServiceCard({ title, description, href, external }: ServiceCardProps) {
  const { t } = useTranslation()
  const enabled = Boolean(href)
  const magnetic = useMagneticHover<HTMLAnchorElement>()

  const content = (
    <Card className={`arena-card h-full ${enabled ? '' : 'opacity-60'}`}>
      <CardHeader>
        <CardTitle className="text-white">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button disabled={!enabled} className="w-full bg-primary hover:bg-primary-gold text-primary-foreground">
          {enabled ? title : t('hub.comingSoon')}
        </Button>
      </CardContent>
    </Card>
  )

  if (!enabled) return content
  if (external) {
    return (
      <a
        ref={magnetic.ref}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="block h-full"
        onMouseMove={magnetic.onMouseMove}
        onMouseLeave={magnetic.onMouseLeave}
        style={magnetic.style}
      >
        {content}
      </a>
    )
  }
  return (
    <Link
      ref={magnetic.ref}
      to={href!}
      className="block h-full"
      onMouseMove={magnetic.onMouseMove}
      onMouseLeave={magnetic.onMouseLeave}
      style={magnetic.style}
    >
      {content}
    </Link>
  )
}

export default function HubHomePage() {
  const { t } = useTranslation()
  const { club, loading, error } = useClubData()
  const { staff } = useAuth()
  // Same access model as TournamentsPage.tsx's own guard — a signed-in
  // trainer/staff member gets the real internal planning tool, everyone
  // else gets the real public schedule page (/turnaje) now that both
  // exist — no more falling back to the never-configured external
  // tournamentsUrl placeholder for anyone.
  const canManageTournaments =
    staff?.isTrainer || staff?.role === 'assistant' || staff?.role === 'owner' || staff?.role === 'superadmin'

  if (loading) {
    return <div className="content-container py-12 text-center text-text-muted">{t('common.loading')}</div>
  }

  if (error || !club) {
    return (
      <div className="content-container py-12 text-center text-status-danger">
        {error ?? t('home.clubNotFound')}
      </div>
    )
  }

  return (
    <div className="content-container py-8 space-y-8">
      <div className="flex flex-col items-center text-center gap-4">
        <img
          src="/icon-512.png"
          alt={club.name}
          className="w-28 h-28 rounded-2xl shadow-lg"
        />
        <div>
          <h1>{club.name}</h1>
          <p className="text-text-secondary max-w-md mx-auto">{t('hub.tagline')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <ServiceCard title={t('hub.reserveRink')} description={t('hub.reserveRinkDesc')} href="/book" />
        <ServiceCard
          title={t('hub.trainingReservations')}
          description={t('hub.trainingReservationsDesc')}
          href="/treningy"
        />
        <ServiceCard
          title={t('hub.tournaments')}
          description={t('hub.tournamentsDesc')}
          href={canManageTournaments ? '/admin/turnaje' : '/turnaje'}
        />
      </div>
    </div>
  )
}
