import crypto from 'crypto'
import querystring from 'querystring'
import { writeAuditLog, consumeUserPoints } from './db.js'

export function getEcpayConfig() {
  const customMerchantId = String(process.env.ECPAY_MERCHANT_ID || '').trim()
  const customHashKey = String(process.env.ECPAY_HASH_KEY || '').trim()
  const customHashIv = String(process.env.ECPAY_HASH_IV || '').trim()

  const hasCustom = Boolean(customMerchantId && customHashKey && customHashIv)
  const isStage = hasCustom ? String(process.env.ECPAY_STAGE || 'false').toLowerCase() === 'true' : true

  return {
    merchantId: hasCustom ? customMerchantId : '3002607',
    hashKey: hasCustom ? customHashKey : 'pwFHCqoQZGmho4w6',
    hashIv: hasCustom ? customHashIv : 'EkRm7iFT261dpevs',
    isStage,
    checkoutUrl: isStage
      ? 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5'
      : 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5'
  }
}

export function getEcpayLogisticsConfig() {
  const customLogisticsId = String(process.env.ECPAY_LOGISTICS_MERCHANT_ID || '').trim()
  const customMerchantId = String(process.env.ECPAY_MERCHANT_ID || '').trim()
  const mode = String(process.env.ECPAY_LOGISTICS_MODE || 'C2C').trim().toUpperCase() === 'B2C' ? 'B2C' : 'C2C'
  const isStageEnv = String(process.env.ECPAY_STAGE || '').trim().toLowerCase()

  const hasCustomLogistics = Boolean(customLogisticsId)
  const hasProdMerchant = Boolean(customMerchantId && isStageEnv === 'false')
  const isStage = hasCustomLogistics
    ? isStageEnv === 'true'
    : !hasProdMerchant

  const merchantId = customLogisticsId
    || (hasProdMerchant ? customMerchantId : (mode === 'B2C' ? '2000132' : '2000933'))

  return {
    merchantId,
    mode,
    isStage,
    mapUrl: isStage
      ? 'https://logistics-stage.ecpay.com.tw/Express/map'
      : 'https://logistics.ecpay.com.tw/Express/map'
  }
}

export function ecpayUrlEncode(str) {
  return encodeURIComponent(String(str ?? ''))
    .replace(/%20/g, '+')
    .replace(/~/g, '%7e')
    .replace(/'/g, '%27')
    .toLowerCase()
}

export function generateCheckMacValue(params, hashKey, hashIv) {
  const keys = Object.keys(params || {})
    .filter((k) => k !== 'CheckMacValue' && params[k] !== undefined && params[k] !== null)
    .sort((a, b) => {
      const la = a.toLowerCase()
      const lb = b.toLowerCase()
      if (la < lb) return -1
      if (la > lb) return 1
      return 0
    })

  const rawQuery = keys.map((k) => `${k}=${params[k]}`).join('&')
  const raw = `HashKey=${hashKey}&${rawQuery}&HashIV=${hashIv}`
  const encoded = ecpayUrlEncode(raw)

  return crypto.createHash('sha256').update(encoded).digest('hex').toUpperCase()
}

export function verifyCheckMacValue(params, hashKey, hashIv) {
  const received = String(params?.CheckMacValue || '').trim().toUpperCase()
  if (!received) return false
  const expected = generateCheckMacValue(params, hashKey, hashIv)
  return received === expected
}

export function formatEcpayTradeDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date)
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  return `${map.year}/${map.month}/${map.day} ${map.hour}:${map.minute}:${map.second}`
}

export function parseEcpayBody(req) {
  if (!req || !req.body) return {}
  if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body)
  try {
    return JSON.parse(raw)
  } catch {
    return querystring.parse(raw)
  }
}

export function getPublicOrigin(req) {
  if (process.env.APP_BASE_URL) {
    return process.env.APP_BASE_URL.replace(/\/+$/, '')
  }
  const proto = req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  const host = /^[a-zA-Z0-9.-]+(:\d+)?$/.test(rawHost) ? rawHost : 'md-ecommerce.md20200704.workers.dev'
  return `${proto}://${host}`
}

export async function confirmEcpayOrderPaid(client, { orderId, merchantTradeNo, tradeAmt, data, ip }) {
  const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
  const ord = ordRes.rows[0]
  if (!ord) {
    throw new Error(`找不到訂單 ${orderId}`)
  }
  if (ord.payment_status === 'PAID') {
    return { alreadyPaid: true, order: ord }
  }

  const expectedAmt = Math.round(Number(ord.total_amount || 0))
  const paidAmt = Math.round(Number(tradeAmt || 0))
  if (expectedAmt !== paidAmt) {
    throw new Error(`付款金額不符（應付 ${expectedAmt}，實付 ${paidAmt}）`)
  }

  await client.query(
    `UPDATE orders
     SET status = '待出貨',
         payment_status = 'PAID',
         created_at = NOW()
     WHERE order_id = $1`,
    [orderId]
  )

  await client.query(
    `UPDATE payment_transactions
     SET status = 'CONFIRMED',
         return_code = $2,
         return_message = $3,
         raw_response = $4::jsonb
     WHERE transaction_id = $1`,
    [
      String(merchantTradeNo),
      String(data.RtnCode || '1'),
      String(data.RtnMsg || 'Succeeded'),
      JSON.stringify(data)
    ]
  )

  const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [orderId])
  for (const item of itemsRes.rows) {
    if (item.sku_id) {
      const skuUpd = await client.query(
        `UPDATE product_skus SET stock = GREATEST(0, stock - $2) WHERE sku_id = $1 RETURNING stock`,
        [item.sku_id, item.quantity]
      )
      if (skuUpd.rows[0]) {
        await client.query(
          `INSERT INTO stock_logs (id, sku_id, product_name, change_qty, after_stock, reason, operator)
           VALUES ($1, $2, $3, $4, $5, $6, '系統自動')`,
          [
            'LOG-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 10),
            item.sku_id,
            `${item.name} (${item.color}/${item.size})`,
            -item.quantity,
            skuUpd.rows[0].stock,
            `顧客結帳扣除 (訂單 ${orderId})`
          ]
        )
      }
    }
    if (item.product_id) {
      await client.query(
        `UPDATE products
         SET sales_count = sales_count + $2,
             is_published = CASE
               WHEN (SELECT COALESCE(SUM(stock), 0) FROM product_skus WHERE product_id = $1) = 0 THEN FALSE
               ELSE is_published
             END
         WHERE id = $1`,
        [item.product_id, item.quantity]
      )
    }
  }

  if (ord.user_coupon_id) {
    await client.query(
      `UPDATE user_coupons SET is_used = TRUE, used_at = NOW() WHERE instance_id = $1`,
      [ord.user_coupon_id]
    )
  }

  if (Number(ord.points_used) > 0 && ord.user_id) {
    await consumeUserPoints(client, { userId: ord.user_id, points: Number(ord.points_used) })
    await client.query(
      `UPDATE users SET points = GREATEST(0, points - $2) WHERE id = $1`,
      [ord.user_id, Number(ord.points_used)]
    )
  }

  await writeAuditLog(client, {
    actor: '綠界 ECPay 金流系統',
    role: 'SYSTEM',
    ip: ip || '',
    action: '綠界付款完成',
    target: orderId,
    details: `訂單 #${orderId} 透過綠界（${ord.payment_method}）扣款完成，交易編號：${data.TradeNo || merchantTradeNo}，實付 NT$ ${ord.total_amount}`
  })

  return { alreadyPaid: false, order: ord }
}