import { dispatchNodeHandler } from './functions/_lib/adapter.js'
import authHandler from './api/auth.js'
import cartHandler from './api/cart.js'
import chatHandler from './api/chat.js'
import cvsMapCallbackHandler from './api/cvs-map-callback.js'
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
  '/api/linepay-confirm': linepayConfirmHandler,
  '/api/linepay-request': linepayRequestHandler,
  '/api/marketing-cms': marketingCmsHandler,
  '/api/orders': ordersHandler,
  '/api/products': productsHandler,
  '/api/sitemap': sitemapHandler,
  '/api/product-html': productHtmlHandler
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
      return await dispatchNodeHandler(handler, context)
    }

    return await env.ASSETS.fetch(request)
  }
}