import { query, withTransaction, getClientIp } from './_lib/db.js'
import {
  getEcpayConfig,
  verifyCheckMacValue,
  parseEcpayBody,
  confirmEcpayOrderPaid
} from './_lib/ecpay.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).send('0|Method Not Allowed')
  }

  try {
    const config = getEcpayConfig()
    const data = parseEcpayBody(req)

    if (!verifyCheckMacValue(data, config.hashKey, config.hashIv)) {
      return res.status(400).send('0|CheckMacValue Error')
    }

    const merchantTradeNo = String(data.MerchantTradeNo || '').trim()
    let orderId = String(data.CustomField1 || '').trim()

    if (!orderId && merchantTradeNo) {
      const txRes = await query(
        `SELECT order_id FROM payment_transactions WHERE transaction_id = $1 LIMIT 1`,
        [merchantTradeNo]
      )
      orderId = txRes.rows[0]?.order_id || ''
    }

    if (!orderId) {
      return res.status(400).send('0|Order Not Found')
    }

    const rtnCode = String(data.RtnCode || '').trim()

    // RtnCode 2 (ATM 取號成功) / 10100073 (CVS 超商代碼取號成功)：尚未付款，僅記錄取號資訊
    if (rtnCode === '2' || rtnCode === '10100073') {
      await query(
        `UPDATE payment_transactions
         SET return_code = $2,
             return_message = $3,
             raw_response = $4::jsonb
         WHERE transaction_id = $1`,
        [merchantTradeNo, rtnCode, String(data.RtnMsg || 'Payment Code Issued'), JSON.stringify(data)]
      )
      return res.status(200).send('1|OK')
    }

    if (rtnCode === '1') {
      await withTransaction(async (client) => {
        await confirmEcpayOrderPaid(client, {
          orderId,
          merchantTradeNo,
          tradeAmt: data.TradeAmt,
          data,
          ip: getClientIp(req)
        })
      })
      return res.status(200).send('1|OK')
    }

    await query(
      `UPDATE payment_transactions
       SET status = 'FAILED',
           return_code = $2,
           return_message = $3,
           raw_response = $4::jsonb
       WHERE transaction_id = $1`,
      [merchantTradeNo, rtnCode, String(data.RtnMsg || 'Payment Failed'), JSON.stringify(data)]
    )

    return res.status(200).send('1|OK')
  } catch (error) {
    return res.status(500).send(`0|${error.message}`)
  }
}