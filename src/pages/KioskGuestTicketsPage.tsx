import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Printer } from 'lucide-react'
import { useClubData } from '@/hooks/useClubData'
import { fetchVouchersByOrderId, PurchasedVoucher } from '@/lib/loyalty'
import { generateQrDataUrl } from '@/lib/qrcode'
import BackButton from '@/components/BackButton'
import { Button } from '@/components/ui/button'

const POLL_MS = 2500
// Stripe webhooks are normally near-instant, but this is a genuine network
// hop outside our control — matches the same generous timeout KioskPage.tsx's
// own post-payment poll already uses for the tablet-redirects-itself case.
const POLL_TIMEOUT_MS = 30000

interface VoucherWithQr extends PurchasedVoucher {
  qrDataUrl: string
}

function fmt(n: number): string {
  return n.toFixed(2).replace('.', ',')
}

/**
 * Where createGuestVoucherCheckoutSession's Stripe Checkout redirects back
 * to once a no-account ("guest") purchase succeeds — see
 * KioskItemBuyPage.tsx/CLAUDE.md's "QR vstupenka na položku" note. Unlike
 * the signed-in flow (which just shows a plain acknowledgement and relies
 * entirely on e-mail), this page shows every purchased ticket's own QR
 * directly on screen the moment the webhook finishes, since a guest buyer
 * has no "Môj účet" to come back to later.
 *
 * `voucherOrders` (the Admin-SDK-only handoff doc the webhook actually
 * reads) is never read from the client — this instead polls the fully
 * publicly-readable `creditVouchers` collection by the `voucherOrderId`
 * `fulfillVoucherOrder` stamps on each one it creates (see
 * CreditVoucher.voucherOrderId's own doc comment), the same "doc-id-as-
 * capability" trust level this app's email-link flows already use
 * elsewhere. Finding ANY voucher for this order means finding ALL of
 * them — they're all created inside the one webhook transaction, so there
 * is no partial state to worry about.
 */
export default function KioskGuestTicketsPage() {
  const { t } = useTranslation()
  const { orderId } = useParams<{ orderId: string }>()
  const { club } = useClubData()
  const [vouchers, setVouchers] = useState<VoucherWithQr[] | null>(null)
  const [timedOut, setTimedOut] = useState(false)
  const cancelledRef = useRef(false)

  useEffect(() => {
    if (!club || !orderId) return
    cancelledRef.current = false
    const startedAt = Date.now()
    const poll = async () => {
      if (cancelledRef.current) return
      const found = await fetchVouchersByOrderId(club.id, orderId)
      if (cancelledRef.current) return
      if (found.length > 0) {
        const withQr = await Promise.all(
          found.map(async (v) => ({
            ...v,
            qrDataUrl: await generateQrDataUrl(`${window.location.origin}/kredit/vstupenka/${v.id}/${v.token}`)
          }))
        )
        setVouchers(withQr)
        return
      }
      if (Date.now() - startedAt > POLL_TIMEOUT_MS) {
        setTimedOut(true)
        return
      }
      setTimeout(poll, POLL_MS)
    }
    poll()
    return () => {
      cancelledRef.current = true
    }
  }, [club, orderId])

  return (
    <>
      <div className="content-container py-10 max-w-md mx-auto space-y-6 print:hidden">
        <BackButton fallback="/" />
        <h1 className="text-white text-xl font-bold">{t('kioskTickets.title')}</h1>

        {vouchers === null && !timedOut && (
          <div className="flex flex-col items-center gap-4 py-10 text-center">
            <div className="h-10 w-10 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            <p className="text-text-secondary text-sm">{t('kioskTickets.waiting')}</p>
          </div>
        )}

        {timedOut && (
          <p className="text-text-secondary text-sm text-center">{t('kioskTickets.timedOut')}</p>
        )}

        {vouchers && vouchers.length > 0 && (
          <>
            <p className="text-text-secondary text-sm text-center">{t('kioskTickets.emailedNote')}</p>
            <div className="space-y-4">
              {vouchers.map((v, i) => (
                <div key={v.id} className="flex flex-col items-center gap-3 rounded-xl border border-border px-5 py-5">
                  <p className="text-text-muted text-xs">{t('kioskTickets.ticketLabel', { index: i + 1, total: vouchers.length })}</p>
                  <p className="text-white font-semibold text-sm text-center">
                    {v.productName} — {v.variantName}
                  </p>
                  <img src={v.qrDataUrl} alt={t('kioskTickets.ticketLabel', { index: i + 1, total: vouchers.length })} className="w-48 h-48 rounded-lg bg-white p-2" />
                  <p className="text-primary font-bold text-sm tabular-nums">{fmt(v.amount)} €</p>
                </div>
              ))}
            </div>
            <Button type="button" variant="outline" onClick={() => window.print()} className="w-full flex items-center justify-center gap-2">
              <Printer className="h-4 w-4" />
              {t('kioskTickets.printButton')}
            </Button>
          </>
        )}
      </div>

      {/* Hidden print-only receipt, same pattern KioskPage.tsx's own
          print block already uses — white background, one page's worth of
          QR codes, since the on-screen dark theme wastes ink/doesn't
          render well printed. */}
      {vouchers && vouchers.length > 0 && (
        <div className="hidden print:flex print:flex-col print:items-center print:gap-6 print:p-6 print:text-black">
          {vouchers.map((v, i) => (
            <div key={v.id} className="flex flex-col items-center gap-2">
              <p className="font-bold">{t('kioskTickets.ticketLabel', { index: i + 1, total: vouchers.length })}</p>
              <p>
                {v.productName} — {v.variantName}
              </p>
              <img src={v.qrDataUrl} alt="" className="w-48 h-48" />
              <p>{fmt(v.amount)} €</p>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
