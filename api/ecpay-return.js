import { query, withTransaction, getClientIp } from './_lib/db.js'
import {
  getEcpayConfig,
  verifyCheckMacValue,
  parseEcpayBody,
  getPublicOrigin,
  confirmEcpayOrderPaid
} from './_lib/ecpay.js'

function redirectTo(res, location) {
  if (typeof res.redirect === 'function') {
    return res.redirect(302, location)
  }
  res.writeHead(302, { Location: location })
  res.end()
}

export default async function handler(req, res) {
  const origin = getPublicOrigin(req)
  const data = { ...(req.query || {}), ...parseEcpayBody(req) }

  try {
    const config = getEcpayConfig()
    const isValidMac = verifyCheckMacValue(data, config.hashKey, config.hashIv)
    const merchantTradeNo = String(data.MerchantTradeNo || '').trim()
    let orderId = String(data.CustomField1 || '').trim()

    if (!orderId && merchantTradeNo) {
      const txRes = await query(
        `SELECT order_id FROM payment_transactions WHERE transaction_id = $1 LIMIT 1`,
        [merchantTradeNo]
      )
      orderId = txRes.rows[0]?.order_id || ''
    }

    const rtnCode = String(data.RtnCode || '').trim()
    const rtnMsg = String(data.RtnMsg || '').trim()

    if (isValidMac && orderId && rtnCode === '1') {
      await withTransaction(async (client) => {
        await confirmEcpayOrderPaid(client, {
          orderId,
          merchantTradeNo,
          tradeAmt: data.TradeAmt,
          data,
          ip: getClientIp(req)
        })
      })
    }

    const params = new URLSearchParams()
    params.set('provider', 'ecpay')
    if (orderId) params.set('orderId', orderId)
    if (data.TradeAmt) params.set('amount', String(data.TradeAmt))
    if (rtnCode) params.set('rtnCode', isValidMac ? rtnCode : 'MAC_ERR')
    if (rtnMsg) params.set('rtnMsg', isValidMac ? rtnMsg : '檢查碼驗證失敗')
    if (data.TradeNo) params.set('tradeNo', String(data.TradeNo))

    return redirectTo(res, `${origin}/order-success?${params.toString()}`)
  } catch (error) {
    const params = new URLSearchParams({
      provider: 'ecpay',
      rtnCode: 'ERR',
      rtnMsg: error.message
    })
    return redirectTo(res, `${origin}/order-success?${params.toString()}`)
  }
}