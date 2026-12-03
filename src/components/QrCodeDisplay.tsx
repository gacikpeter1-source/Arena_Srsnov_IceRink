import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { downloadDataUrl, generateQrDataUrl } from '@/lib/qrcode'
import { Button } from './ui/button'

interface QrCodeDisplayProps {
  value: string
  filename: string
  label: string
  /** The QR image's own width/height in px — defaults to 128 (the size
   * every existing caller already used). The source image is always
   * generated at 512px (see generateQrDataUrl), so scaling this up for
   * a caller that wants a bigger, easier-to-scan code (e.g. a popup
   * meant to be held up to a scanner) costs no sharpness. */
  size?: number
}

export default function QrCodeDisplay({ value, filename, label, size = 128 }: QrCodeDisplayProps) {
  const { t } = useTranslation()
  const [dataUrl, setDataUrl] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setDataUrl(null)
    generateQrDataUrl(value).then((url) => {
      if (!cancelled) setDataUrl(url)
    })
    return () => {
      cancelled = true
    }
  }, [value])

  return (
    <div className="flex flex-col items-center gap-2 p-3 border border-border rounded-md bg-background-dark" style={{ width: size + 32 }}>
      <p className="text-white text-xs text-center break-words">{label}</p>
      {dataUrl ? (
        <img src={dataUrl} alt={label} className="bg-white p-1 rounded" style={{ width: size, height: size }} />
      ) : (
        <div className="flex items-center justify-center text-text-muted text-xs" style={{ width: size, height: size }}>{t('common.loading')}</div>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={!dataUrl}
        onClick={() => dataUrl && downloadDataUrl(dataUrl, filename)}
        className="w-full"
      >
        {t('admin.download')}
      </Button>
    </div>
  )
}
