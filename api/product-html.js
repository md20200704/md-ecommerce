import fs from 'node:fs/promises'
import path from 'node:path'
import { query } from './_lib/db.js'

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const getBaseHtml = async (baseUrl, req) => {
  if (req?.__cfAssets && typeof req.__cfAssets.fetch === 'function') {
    try {
      const assetResp = await req.__cfAssets.fetch(new URL('/index.html', req.__cfOrigin || baseUrl))
      if (assetResp.ok) {
        return await assetResp.text()
      }
    } catch {
      // fallback to fs / fetch
    }
  }

  const candidates = [
    path.resolve(process.cwd(), 'dist', 'index.html'),
    path.resolve(process.cwd(), 'index.html')
  ]

  for (const filePath of candidates) {
    try {
      const html = await fs.readFile(filePath, 'utf-8')
      if (html && html.includes('</head>')) return html
    } catch {
      // ignore missing local path
    }
  }

  const resp = await fetch(`${baseUrl}/index.html`)
  if (!resp.ok) {
    throw new Error(`Unable to load base index.html (${resp.status})`)
  }
  return await resp.text()
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).send('Method Not Allowed')
  }

  const rawProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim().toLowerCase()
  const proto = rawProto === 'http' ? 'http' : 'https'
  const rawHost = String(req.headers.host || '').split(',')[0].trim()
  const host = /^[a-zA-Z0-9.-]+(:\d+)?$/.test(rawHost) ? rawHost : 'md-ecommerce.md20200704.workers.dev'
  const baseUrl = (process.env.APP_BASE_URL || `${proto}://${host}`).replace(/\/+$/, '')

  try {
    let html = await getBaseHtml(baseUrl, req)
    const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id
    const productId = Number(rawId)

    if (!Number.isInteger(productId) || productId <= 0) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.status(200).send(html)
    }

    const [prodRes, imgRes, skuRes, revRes] = await Promise.all([
      query(
        `SELECT id, name, category, subcategory, price, cover_image, description, is_published
         FROM products
         WHERE id = $1
         LIMIT 1`,
        [productId]
      ),
      query(
        `SELECT image_url FROM product_images WHERE product_id = $1 ORDER BY sort_order ASC, id ASC`,
        [productId]
      ),
      query(
        `SELECT COALESCE(SUM(stock), 0) AS total_stock FROM product_skus WHERE product_id = $1`,
        [productId]
      ),
      query(
        `SELECT COUNT(*)::int AS review_count, COALESCE(ROUND(AVG(rating)::numeric, 1), 0) AS avg_rating
         FROM product_reviews
         WHERE product_id = $1`,
        [productId]
      )
    ])

    const prod = prodRes.rows[0]
    if (!prod) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.status(200).send(html)
    }

    const price = Number(prod.price || 0)
    const totalStock = Number(skuRes.rows[0]?.total_stock || 0)
    const inStock = prod.is_published !== false && totalStock > 0
    const reviewCount = Number(revRes.rows[0]?.review_count || 0)
    const avgRating = Number(revRes.rows[0]?.avg_rating || 0)

    const rawImages = imgRes.rows.map((r) => r.image_url).filter(Boolean)
    if (prod.cover_image && !rawImages.includes(prod.cover_image)) {
      rawImages.unshift(prod.cover_image)
    }
    const resolvedImages = (rawImages.length ? rawImages : ['/logo.jpg']).map((img) =>
      img.startsWith('http://') || img.startsWith('https://')
        ? img
        : `${baseUrl}${img.startsWith('/') ? img : `/${img}`}`
    )

    const canonicalUrl = `${baseUrl}/product/${prod.id}`
    const plainDesc = String(
      prod.description || `${prod.name}（${prod.category}），NT$ ${price.toLocaleString()}，M & D 品牌選物正韓原裝直送。`
    )
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    const pageTitle = `${prod.name}｜${prod.category}・正韓女裝 | M & D 品牌選物`
    const metaDesc = `${prod.name}（${prod.category}）售價 NT$ ${price.toLocaleString()}｜正韓質感女裝，${plainDesc}`.slice(0, 160)

    const productSchema = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: prod.name,
      image: resolvedImages,
      description: plainDesc.slice(0, 300),
      sku: String(prod.id),
      category: prod.subcategory ? `${prod.category} > ${prod.subcategory}` : prod.category,
      brand: {
        '@type': 'Brand',
        name: 'M & D 品牌選物'
      },
      offers: {
        '@type': 'Offer',
        url: canonicalUrl,
        priceCurrency: 'TWD',
        price,
        availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        itemCondition: 'https://schema.org/NewCondition'
      }
    }

    if (reviewCount > 0) {
      productSchema.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: avgRating,
        reviewCount
      }
    }

    const breadcrumbSchema = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首頁', item: `${baseUrl}/` },
        { '@type': 'ListItem', position: 2, name: prod.category || '韓系女裝', item: `${baseUrl}/category?cat=${encodeURIComponent(prod.category || '')}` },
        { '@type': 'ListItem', position: 3, name: prod.name, item: canonicalUrl }
      ]
    }
    const safeJsonLd = JSON.stringify([productSchema, breadcrumbSchema]).replace(/</g, '\\u003c')

    html = html
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
      .replace(/<meta\s+name="description"[\s\S]*?\/>/i, `<meta name="description" content="${escapeHtml(metaDesc)}" />`)
      .replace(/<meta\s+property="og:type"[\s\S]*?\/>/i, `<meta property="og:type" content="product" />`)
      .replace(/<meta\s+property="og:title"[\s\S]*?\/>/i, `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`)
      .replace(/<meta\s+property="og:description"[\s\S]*?\/>/i, `<meta property="og:description" content="${escapeHtml(metaDesc)}" />`)
      .replace(/<meta\s+property="og:image"[\s\S]*?\/>/i, `<meta property="og:image" content="${escapeHtml(resolvedImages[0])}" />`)

    const injectedTags = [
      `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
      `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
      `<script id="md-seo-jsonld" type="application/ld+json">${safeJsonLd}</script>`
    ].join('\n    ')

    html = html.replace('</head>', `    ${injectedTags}\n  </head>`)

    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=3600')
    return res.status(200).send(html)
  } catch (err) {
    console.error('[api/product-html] error:', err)
    try {
      const fallback = await getBaseHtml(baseUrl, req)
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.status(200).send(fallback)
    } catch {
      return res.status(500).send('Internal Server Error')
    }
  }
}