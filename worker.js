import { dispatchNodeHandler } from './functions/_lib/adapter.js'
import authHandler from './api/auth.js'
import cartHandler from './api/cart.js'
import chatHandler from './api/chat.js'
import cvsMapCallbackHandler from './api/cvs-map-callback.js'
import ecpayCvsMapHandler from './api/ecpay-cvs-map.js'
import ecpayNotifyHandler from './api/ecpay-notify.js'
import ecpayRequestHandler from './api/ecpay-request.js'
import ecpayReturnHandler from './api/ecpay-return.js'
import linepayConfirmHandler from './api/linepay-confirm.js'
import linepayRequestHandler from './api/linepay-request.js'
import marketingCmsHandler from './api/marketing-cms.js'
import ordersHandler from './api/orders.js'
import productsHandler from './api/products.js'
import sitemapHandler from './api/sitemap.js'
import productHtmlHandler from './api/product-html.js'

const API_ROUTES = {
  '/api/auth': authHandler,
  '/api/cart': cartHandler,
  '/api/chat': chatHandler,
  '/api/cvs-map-callback': cvsMapCallbackHandler,
  '/api/ecpay-cvs-map': ecpayCvsMapHandler,
  '/api/ecpay-notify': ecpayNotifyHandler,
  '/api/ecpay-request': ecpayRequestHandler,
  '/api/ecpay-return': ecpayReturnHandler,
  '/api/linepay-confirm': linepayConfirmHandler,
  '/api/linepay-request': linepayRequestHandler,
  '/api/marketing-cms': marketingCmsHandler,
  '/api/orders': ordersHandler,
  '/api/products': productsHandler,
  '/api/sitemap': sitemapHandler,
  '/api/product-html': productHtmlHandler
}

const EDGE_CACHEABLE_GET_ROUTES = new Set(['/api/products', '/api/marketing-cms'])

const CACHE_PURGE_MAP = {
  '/api/products': ['/api/products'],
  '/api/marketing-cms': ['/api/marketing-cms'],
  '/api/orders': ['/api/products'],
  '/api/linepay-confirm': ['/api/products'],
  '/api/ecpay-notify': ['/api/products'],
  '/api/ecpay-return': ['/api/products']
}

async function purgeEdgeCache(origin, paths) {
  if (typeof caches === 'undefined' || !caches.default || !Array.isArray(paths)) return
  const cache = caches.default
  await Promise.allSettled(
    paths.map((p) => cache.delete(new Request(`${origin}${p}`, { method: 'GET' })))
  )
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const pathname = url.pathname
    const context = {
      request,
      env,
      waitUntil: (promise) => ctx.waitUntil(promise)
    }

    if (pathname === '/sitemap.xml') {
      return await dispatchNodeHandler(sitemapHandler, context)
    }

    const productMatch = pathname.match(/^\/product\/([^/]+)\/?$/)
    if (productMatch) {
      return await dispatchNodeHandler(productHtmlHandler, context, {
        id: decodeURIComponent(productMatch[1])
      })
    }

    if (pathname.startsWith('/api/')) {
      const normalized = pathname.replace(/\/+$/, '')
      const handler = API_ROUTES[normalized]
      if (!handler) {
        return new Response(
          JSON.stringify({ success: false, message: `Unknown API route: ${pathname}` }),
          {
            status: 404,
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
          }
        )
      }

      const isCacheableGet =
        request.method === 'GET' &&
        EDGE_CACHEABLE_GET_ROUTES.has(normalized) &&
        !url.search &&
        !request.headers.get('authorization') &&
        typeof caches !== 'undefined' &&
        Boolean(caches.default)

      if (isCacheableGet) {
        const cacheKey = new Request(`${url.origin}${normalized}`, { method: 'GET' })
        const cached = await caches.default.match(cacheKey)
        if (cached) {
          return cached
        }
        const response = await dispatchNodeHandler(handler, context)
        if (response.ok) {
          ctx.waitUntil(caches.default.put(cacheKey, response.clone()))
        }
        return response
      }

      const response = await dispatchNodeHandler(handler, context)

      if (
        request.method !== 'GET' &&
        request.method !== 'HEAD' &&
        response.ok &&
        CACHE_PURGE_MAP[normalized]
      ) {
        ctx.waitUntil(purgeEdgeCache(url.origin, CACHE_PURGE_MAP[normalized]))
      }

      return response
    }

    return await env.ASSETS.fetch(request)
  }
}