const SITE_NAME = 'M & D 品牌選物｜正韓女裝・韓系質感穿搭'
const DEFAULT_DESCRIPTION =
  'M & D 品牌選物專為台灣女生打造的韓系女裝選品店，嚴選正韓設計服飾、顯瘦剪裁上衣、氣質洋裝、高腰寬褲與日常配件，支援超商取貨與 LINE Pay 付款。'
const DEFAULT_KEYWORDS =
  '韓系女裝,正韓服飾,女生穿搭,顯瘦穿搭,韓系洋裝,針織上衣,高腰寬褲,M&D品牌選物'

const upsertMeta = (attrName, attrValue, content) => {
  if (typeof document === 'undefined') return
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`)
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attrName, attrValue)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

const upsertCanonical = (href) => {
  if (typeof document === 'undefined') return
  let el = document.head.querySelector('link[rel="canonical"]')
  if (!el) {
    el = document.createElement('link')
    el.setAttribute('rel', 'canonical')
    document.head.appendChild(el)
  }
  el.setAttribute('href', href)
}

const updateJsonLd = (schema) => {
  if (typeof document === 'undefined') return
  const existing = document.getElementById('md-seo-jsonld')
  if (!schema || (Array.isArray(schema) && schema.length === 0)) {
    if (existing) existing.remove()
    return
  }
  const scriptEl = existing || document.createElement('script')
  scriptEl.id = 'md-seo-jsonld'
  scriptEl.type = 'application/ld+json'
  scriptEl.textContent = JSON.stringify(schema)
  if (!existing) {
    document.head.appendChild(scriptEl)
  }
}

export function updatePageSeo({
  title = SITE_NAME,
  description = DEFAULT_DESCRIPTION,
  keywords = DEFAULT_KEYWORDS,
  canonicalPath,
  image = '/logo.jpg',
  imageAlt = 'M & D 品牌選物 正韓女裝服飾',
  type = 'website',
  noindex = false,
  jsonLd = null
} = {}) {
  if (typeof document === 'undefined') return

  const origin = window.location.origin
  const fullCanonical = canonicalPath
    ? `${origin}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`
    : `${origin}${window.location.pathname}${window.location.search}`

  const resolvedImage =
    image && (image.startsWith('http://') || image.startsWith('https://'))
      ? image
      : `${origin}${image?.startsWith('/') ? image : `/${image || 'logo.jpg'}`}`

  const cleanDesc = String(description || DEFAULT_DESCRIPTION)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)

  const cleanKeywords = String(keywords || DEFAULT_KEYWORDS)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  document.title = title
  upsertMeta('name', 'description', cleanDesc)
  upsertMeta('name', 'keywords', cleanKeywords)
  upsertMeta('name', 'robots', noindex ? 'noindex, nofollow' : 'index, follow')
  upsertMeta('property', 'og:type', type)
  upsertMeta('property', 'og:title', title)
  upsertMeta('property', 'og:description', cleanDesc)
  upsertMeta('property', 'og:url', fullCanonical)
  upsertMeta('property', 'og:image', resolvedImage)
  upsertMeta('property', 'og:image:alt', imageAlt)
  upsertMeta('name', 'twitter:title', title)
  upsertMeta('name', 'twitter:description', cleanDesc)
  upsertMeta('name', 'twitter:image', resolvedImage)
  upsertCanonical(fullCanonical)
  updateJsonLd(jsonLd)
}