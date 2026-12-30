import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthContext'
import { useClubData } from '@/hooks/useClubData'
import {
  createKioskProduct,
  deleteKioskProduct,
  fetchKioskProducts,
  setKioskProductActive,
  updateKioskProduct,
  uploadKioskProductImage
} from '@/lib/kiosk'
import { Image as ImageIcon, QrCode } from 'lucide-react'
import { KioskProduct, KioskVariant } from '@/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import BackButton from '@/components/BackButton'
import QrCodeDisplay from '@/components/QrCodeDisplay'

interface VariantRow {
  id?: string
  name: string
  price: string
  // Loyalty program — how many points a customer earns for buying one
  // unit of this variant (see KioskVariant.loyaltyPointsEarned's own
  // doc comment in src/types/index.ts). Kept as a plain string input
  // like `price`; blank means "no points for this variant", not 0 —
  // matches the field's own optional-and-unset-is-inert semantics.
  points: string
}

const EMPTY_VARIANT_ROW: VariantRow = { name: '', price: '', points: '' }

/**
 * "Kiosk — položky a ceny" — the owner-only backend behind the entrance
 * kiosk tablet (see CLAUDE.md's "Riešenie 2" discussion: a touch kiosk,
 * one square tile per product, tap a tile to pick a variant — dospelí/
 * dieťa/s voucherom — and a quantity, pay by card). This page only ever
 * manages the catalog (KioskProduct docs); the public kiosk page itself,
 * the Stripe Checkout wiring, and the QR/entrance check-in are a separate,
 * later pass — this is deliberately just the "what's on offer and for how
 * much" half, which is also the one piece an owner needs to be able to
 * change without a code deploy.
 *
 * Owner/superadmin only — narrower than every other staff-config page in
 * this app (which typically also trusts a plain assistant/trainer), per
 * explicit product direction that pricing is an owner-level decision.
 *
 * Visual design follows the house style established on MyAccountPage.tsx
 * (see CLAUDE.md's "MyAccountPage's look is the new default design
 * language" note) and already carried over to DigitalCashRegisterPage.tsx
 * — no grey `.arena-card`/`bg-background-dark` panels, just a plain
 * border that lights up on hover, with spacing (not a filled background)
 * doing the grouping.
 *
 * The add/edit form lives in a `Dialog` popup (triggered by a button up
 * near the kiosk-preview link, and by "Upraviť" on any product row)
 * rather than sitting inline at the bottom of the page — it used to be a
 * normal section there, which meant scrolling all the way down past a
 * long product list just to add or edit one. Same "popup instead of an
 * off-screen inline form" fix `FreeIceSlotEditModal.tsx` already applied
 * to the sibling free-ice-slot admin page (see CLAUDE.md's own note on
 * that fix).
 *
 * Each product row also has its own QR button — opens a popup with a QR
 * pointing straight at that product's own `/kiosk/polozka/:id` buy page
 * (KioskItemBuyPage.tsx), meant to be printed and stuck next to the real
 * item (a poster, a vending spot, a seat) so a customer can scan it with
 * their own phone and buy that exact ticket without finding the tablet or
 * browsing the whole catalog — see CLAUDE.md's "QR vstupenka na položku"
 * note.
 */
export default function AdminKioskPage() {
  const { t } = useTranslation()
  const { staff } = useAuth()
  const { club, loading: clubLoading } = useClubData()

  const canManage = staff?.role === 'owner' || staff?.role === 'superadmin'

  const [products, setProducts] = useState<(KioskProduct & { id: string })[]>([])
  const [loading, setLoading] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  // See KioskProduct.grantsEntry's own doc comment — defaults to false
  // (safe default) for a brand-new product; handleEdit reads the real
  // value for an existing one.
  const [grantsEntry, setGrantsEntry] = useState(false)
  const [variantRows, setVariantRows] = useState<VariantRow[]>([{ ...EMPTY_VARIANT_ROW }])
  // Product photo — a newly-picked file waits here until submit (uploaded
  // then, not immediately), `existingImageUrl` is what the product being
  // edited already has, and `removeImage` is an explicit "clear it" flag;
  // see handleSubmit for how these combine into KioskProductFields.imageUrl.
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imageFilePreview, setImageFilePreview] = useState<string | null>(null)
  const [existingImageUrl, setExistingImageUrl] = useState<string | null>(null)
  const [removeImage, setRemoveImage] = useState(false)
  const [busy, setBusy] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [qrProduct, setQrProduct] = useState<(KioskProduct & { id: string }) | null>(null)

  const refresh = async () => {
    if (!club) return
    setLoading(true)
    try {
      setProducts(await fetchKioskProducts(club.id))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club])

  // Object URLs must be revoked or they leak — recreated whenever a
  // different file is picked, torn down on unmount/replacement either way.
  useEffect(() => {
    if (!imageFile) {
      setImageFilePreview(null)
      return
    }
    const url = URL.createObjectURL(imageFile)
    setImageFilePreview(url)
    return () => URL.revokeObjectURL(url)
  }, [imageFile])

  const resetForm = () => {
    setEditingId(null)
    setName('')
    setGrantsEntry(false)
    setVariantRows([{ ...EMPTY_VARIANT_ROW }])
    setImageFile(null)
    setExistingImageUrl(null)
    setRemoveImage(false)
  }

  const openAddDialog = () => {
    resetForm()
    setFormOpen(true)
  }

  const handleEdit = (product: KioskProduct & { id: string }) => {
    setEditingId(product.id)
    setName(product.name)
    setGrantsEntry(product.grantsEntry ?? false)
    setVariantRows(
      product.variants.map((v) => ({
        id: v.id,
        name: v.name,
        price: String(v.price).replace('.', ','),
        points: v.loyaltyPointsEarned !== undefined ? String(v.loyaltyPointsEarned) : ''
      }))
    )
    setImageFile(null)
    setExistingImageUrl(product.imageUrl ?? null)
    setRemoveImage(false)
    setFormOpen(true)
  }

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null
    setImageFile(file)
    if (file) setRemoveImage(false)
  }

  const handleRemoveImage = () => {
    setImageFile(null)
    setRemoveImage(true)
  }

  const imagePreview = imageFilePreview ?? (!removeImage ? existingImageUrl : null)

  const handleVariantChange = (index: number, field: 'name' | 'price' | 'points', value: string) => {
    setVariantRows((rows) => rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)))
  }

  const handleAddVariantRow = () => setVariantRows((rows) => [...rows, { ...EMPTY_VARIANT_ROW }])

  const handleRemoveVariantRow = (index: number) =>
    setVariantRows((rows) => (rows.length > 1 ? rows.filter((_, i) => i !== index) : rows))

  const parsedVariants = variantRows
    .map((r) => {
      const trimmedPoints = r.points.trim()
      const parsedPoints = trimmedPoints === '' ? undefined : parseFloat(trimmedPoints.replace(',', '.'))
      return {
        id: r.id,
        name: r.name.trim(),
        price: parseFloat(r.price.replace(',', '.')),
        ...(parsedPoints !== undefined && Number.isFinite(parsedPoints) && parsedPoints > 0
          ? { loyaltyPointsEarned: parsedPoints }
          : {})
      }
    })
    .filter((v) => v.name && Number.isFinite(v.price) && v.price >= 0)

  const canSubmit = name.trim().length > 0 && parsedVariants.length > 0 && !busy

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!club || !staff || !canSubmit) return
    setBusy(true)
    try {
      // undefined = leave whatever's already there untouched (update) /
      // no photo (create); a string = a freshly-uploaded replacement;
      // null = the user explicitly cleared it (handleRemoveImage).
      let imageUrl: string | null | undefined
      if (imageFile) {
        imageUrl = await uploadKioskProductImage(club.id, imageFile)
      } else if (removeImage) {
        imageUrl = null
      }

      if (editingId) {
        const existing = products.find((p) => p.id === editingId)
        await updateKioskProduct(editingId, {
          name: name.trim(),
          ...(imageUrl !== undefined ? { imageUrl } : {}),
          grantsEntry,
          variants: parsedVariants as KioskVariant[],
          active: existing?.active ?? true,
          sortOrder: existing?.sortOrder ?? products.length
        })
      } else {
        await createKioskProduct({
          clubId: club.id,
          name: name.trim(),
          ...(imageUrl ? { imageUrl } : {}),
          grantsEntry,
          variants: parsedVariants,
          active: true,
          sortOrder: products.length,
          createdBy: staff.uid,
          createdByName: staff.name
        })
      }
      resetForm()
      setFormOpen(false)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleToggleActive = async (product: KioskProduct & { id: string }) => {
    setTogglingId(product.id)
    try {
      await setKioskProductActive(product.id, !product.active)
      await refresh()
    } finally {
      setTogglingId(null)
    }
  }

  const handleDelete = async (product: KioskProduct & { id: string }) => {
    if (!window.confirm(t('kiosk.confirmDelete', { name: product.name }))) return
    await deleteKioskProduct(product.id)
    if (editingId === product.id) {
      resetForm()
      setFormOpen(false)
    }
    await refresh()
  }

  if (!canManage) {
    return (
      <div className="content-container py-12 max-w-md mx-auto text-center space-y-4">
        <BackButton fallback="/admin" />
        <h1 className="text-white text-xl font-bold">{t('kiosk.notAuthorizedTitle')}</h1>
        <p className="text-text-secondary">{t('kiosk.notAuthorizedNotice')}</p>
      </div>
    )
  }

  return (
    <div className="content-container py-6 space-y-6 max-w-2xl mx-auto">
      <BackButton fallback="/admin" />
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('kiosk.title')}</h1>
          <p className="text-text-secondary text-sm mt-1">{t('kiosk.intro')}</p>
          <a href="/kiosk" target="_blank" rel="noreferrer" className="inline-block mt-2 text-primary hover:text-primary-gold text-sm underline">
            {t('kiosk.openKiosk')}
          </a>
        </div>
        <Button type="button" onClick={openAddDialog} className="shrink-0 bg-primary hover:bg-primary-gold text-primary-foreground">
          {t('kiosk.addProduct')}
        </Button>
      </div>

      {clubLoading || loading ? (
        <p className="text-text-muted">{t('common.loading')}</p>
      ) : (
        <div className="space-y-3">
          {products.length === 0 && <p className="text-text-muted text-sm">{t('kiosk.none')}</p>}
          {products.map((product) => (
            <div
              key={product.id}
              className={`rounded-xl border border-border px-4 py-4 flex flex-col gap-3 ${product.active ? '' : 'opacity-55'}`}
            >
              <div className="flex items-start gap-4">
                {product.imageUrl ? (
                  <img src={product.imageUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg border border-border object-cover" />
                ) : (
                  <div className="h-12 w-12 shrink-0 rounded-lg border border-border flex items-center justify-center text-text-muted">
                    <ImageIcon className="h-5 w-5" />
                  </div>
                )}
                <div className="flex-1 min-w-0 space-y-2">
                  <p className="text-white font-semibold text-base flex items-center gap-2 flex-wrap">
                    {product.name}
                    {product.grantsEntry && (
                      <span className="text-xs font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-status-success/15 text-status-success">
                        {t('kiosk.grantsEntryBadge')}
                      </span>
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {product.variants.map((v) => (
                      <span
                        key={v.id}
                        className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs text-text-secondary"
                      >
                        {v.name}
                        <span className="text-primary font-semibold mono">{v.price.toFixed(2).replace('.', ',')} €</span>
                        {!!v.loyaltyPointsEarned && (
                          <span className="text-status-success font-semibold mono">
                            {t('kiosk.pointsBadge', { points: v.loyaltyPointsEarned })}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={product.active}
                  aria-label={product.active ? t('kiosk.deactivate', { name: product.name }) : t('kiosk.activate', { name: product.name })}
                  disabled={togglingId === product.id}
                  onClick={() => handleToggleActive(product)}
                  className="relative w-11 h-6 shrink-0 rounded-full border-none cursor-pointer disabled:opacity-50"
                  style={{ background: product.active ? '#22c55e' : '#3a3a3a' }}
                >
                  <span
                    className="absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all"
                    style={{ left: product.active ? '22px' : '2px' }}
                  />
                </button>
              </div>
              <div className="flex flex-wrap justify-end gap-1">
                <Button type="button" variant="outline" size="sm" onClick={() => setQrProduct(product)} aria-label={t('kiosk.itemQrTitle', { name: product.name })}>
                  <QrCode className="h-4 w-4" />
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => handleEdit(product)}>
                  {t('common.edit')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-status-danger"
                  onClick={() => handleDelete(product)}
                >
                  {t('common.delete')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open)
          if (!open) resetForm()
        }}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-white">{editingId ? t('kiosk.editProduct') : t('kiosk.newProduct')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="kioskName">{t('kiosk.productName')}</Label>
              <Input
                id="kioskName"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('kiosk.productNamePlaceholder')}
              />
            </div>

            <div className="rounded-lg border border-status-warning/40 bg-status-warning/5 px-3 py-2.5 flex items-start gap-2.5">
              <input
                id="kioskGrantsEntry"
                type="checkbox"
                checked={grantsEntry}
                onChange={(e) => setGrantsEntry(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <label htmlFor="kioskGrantsEntry" className="text-sm">
                <span className="text-white font-medium block">{t('kiosk.grantsEntryLabel')}</span>
                <span className="text-text-muted text-xs">{t('kiosk.grantsEntryHint')}</span>
              </label>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kioskImage">{t('kiosk.productImage')}</Label>
              <div className="flex items-center gap-3">
                {imagePreview ? (
                  <img src={imagePreview} alt="" className="h-20 w-20 rounded-xl border border-border object-cover" />
                ) : (
                  <div className="h-20 w-20 rounded-xl border border-border flex items-center justify-center text-text-muted">
                    <ImageIcon className="h-7 w-7" />
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  <input
                    id="kioskImage"
                    type="file"
                    accept="image/*"
                    onChange={handleImageChange}
                    className="text-xs text-text-secondary file:mr-2 file:rounded-lg file:border file:border-border file:bg-transparent file:px-3 file:py-1.5 file:text-white file:text-xs"
                  />
                  {imagePreview && (
                    <button type="button" onClick={handleRemoveImage} className="text-status-danger text-xs text-left">
                      {t('kiosk.removeImage')}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t('kiosk.variants')}</Label>
              <p className="text-text-muted text-xs">{t('kiosk.variantPointsHint')}</p>
              {variantRows.map((row, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    value={row.name}
                    onChange={(e) => handleVariantChange(index, 'name', e.target.value)}
                    placeholder={t('kiosk.variantNamePlaceholder')}
                    className="flex-1"
                  />
                  <Input
                    value={row.price}
                    onChange={(e) => handleVariantChange(index, 'price', e.target.value)}
                    placeholder="3,50"
                    className="w-24 mono"
                    inputMode="decimal"
                  />
                  <span className="text-text-muted text-sm">€</span>
                  <Input
                    value={row.points}
                    onChange={(e) => handleVariantChange(index, 'points', e.target.value)}
                    placeholder={t('kiosk.variantPointsPlaceholder')}
                    className="w-16 mono"
                    inputMode="numeric"
                    aria-label={t('kiosk.variantPointsPlaceholder')}
                  />
                  <span className="text-text-muted text-sm">{t('kiosk.pointsSuffix')}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleRemoveVariantRow(index)}
                    disabled={variantRows.length <= 1}
                    aria-label={t('kiosk.removeVariant')}
                  >
                    ×
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={handleAddVariantRow}>
                {t('kiosk.addVariant')}
              </Button>
            </div>

            <div className="flex gap-2">
              <Button type="submit" disabled={!canSubmit} className="bg-primary hover:bg-primary-gold text-primary-foreground">
                {busy ? t('common.saving') : editingId ? t('common.save') : t('kiosk.addProduct')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFormOpen(false)
                  resetForm()
                }}
              >
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!qrProduct} onOpenChange={(open) => !open && setQrProduct(null)}>
        <DialogContent className="max-w-sm flex flex-col items-center">
          <DialogHeader>
            <DialogTitle className="text-white text-center">{t('kiosk.itemQrTitle', { name: qrProduct?.name ?? '' })}</DialogTitle>
          </DialogHeader>
          {qrProduct && (
            <>
              <p className="text-text-secondary text-sm text-center">{t('kiosk.itemQrHint')}</p>
              <QrCodeDisplay
                value={`${window.location.origin}/kiosk/polozka/${qrProduct.id}`}
                filename={`kiosk-${qrProduct.name.toLowerCase().replace(/\s+/g, '-')}.png`}
                label={qrProduct.name}
                size={220}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
