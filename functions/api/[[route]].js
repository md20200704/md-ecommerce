import { dispatchNodeHandler } from '../_lib/adapter.js'
import authHandler from '../../api/auth.js'
import cartHandler from '../../api/cart.js'
import chatHandler from '../../api/chat.js'
import cvsMapCallbackHandler from '../../api/cvs-map-callback.js'
import ecpayCvsMapHandler from '../../api/ecpay-cvs-map.js'
import ecpayNotifyHandler from '../../api/ecpay-notify.js'
import ecpayRequestHandler from '../../api/ecpay-request.js'
import ecpayReturnHandler from '../../api/ecpay-return.js'
import linepayConfirmHandler from '../../api/linepay-confirm.js'
import linepayRequestHandler from '../../api/linepay-request.js'
import marketingCmsHandler from '../../api/marketing-cms.js'
import ordersHandler from '../../api/orders.js'
import productsHandler from '../../api/products.js'
import sitemapHandler from '../../api/sitemap.js'
import productHtmlHandler from '../../api/product-html.js'

const ROUTES = {
  auth: authHandler,
  cart: cartHandler,
  chat: chatHandler,
  'cvs-map-callback': cvsMapCallbackHandler,
  'ecpay-cvs-map': ecpayCvsMapHandler,
  'ecpay-notify': ecpayNotifyHandler,
  'ecpay-request': ecpayRequestHandler,
  'ecpay-return': ecpayReturnHandler,
  'linepay-confirm': linepayConfirmHandler,
  'linepay-request': linepayRequestHandler,
  'marketing-cms': marketingCmsHandler,
  orders: ordersHandler,
  products: productsHandler,
  sitemap: sitemapHandler,
  'product-html': productHtmlHandler
}

export async function onRequest(context) {
  const parts = context.params?.route
  const routeKey = Array.isArray(parts) ? parts.join('/') : String(parts || '')
  const handler = ROUTES[routeKey]

  if (!handler) {
    return new Response(JSON.stringify({ success: false, message: `Unknown API route: /api/${routeKey}` }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    })
  }

  return await dispatchNodeHandler(handler, context)
}