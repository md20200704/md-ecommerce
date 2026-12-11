import crypto from 'crypto'
import { query, withTransaction, getClientIp, writeAuditLog, getCleanLinePaySite, consumeUserPoints } from './_lib/db.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  }

  const CHANNEL_ID = process.env.LINE_PAY_CHANNEL_ID
  const CHANNEL_SECRET = process.env.LINE_PAY_CHANNEL_SECRET
  const LINE_PAY_SITE = getCleanLinePaySite()

  try {
    const { transactionId, amount, orderId } = req.body || {}
    const parsedAmount = Math.round(Number(amount))
    if (!transactionId || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ success: false, message: '缺少 transactionId 或金額格式錯誤' })
    }

    // 1. 呼叫 LINE Pay 確認扣款前，先從資料庫驗證訂單存在、尚未付款且金額完全一致
    let lookupOrderId = orderId ? String(orderId).trim() : ''
    if (!lookupOrderId) {
      const txRes = await query(
        `SELECT order_id FROM payment_transactions WHERE transaction_id = $1 LIMIT 1`,
        [String(transactionId)]
      )
      lookupOrderId = txRes.rows[0]?.order_id || ''
    }

    if (!lookupOrderId) {
      return res.status(400).json({ success: false, message: '無法對應訂單編號，拒絕確認付款' })
    }

    const preOrderRes = await query(
      `SELECT order_id, total_amount, payment_status FROM orders WHERE order_id = $1 LIMIT 1`,
      [lookupOrderId]
    )
    const preOrder = preOrderRes.rows[0]
    if (!preOrder) {
      return res.status(404).json({ success: false, message: '找不到對應訂單' })
    }
    if (preOrder.payment_status === 'PAID') {
      return res.status(409).json({ success: false, message: '此訂單已完成付款，請勿重複確認' })
    }

    const expectedAmount = Math.round(Number(preOrder.total_amount))
    if (expectedAmount !== parsedAmount) {
      return res.status(400).json({ success: false, message: '付款金額與訂單應付金額不符' })
    }

    const uri = `/v3/payments/${encodeURIComponent(String(transactionId))}/confirm`
    const nonce = crypto.randomUUID()
    const bodyString = JSON.stringify({
      amount: expectedAmount,
      currency: 'TWD'
    })

    const signature = crypto
      .createHmac('sha256', CHANNEL_SECRET)
      .update(CHANNEL_SECRET + uri + bodyString + nonce)
      .digest('base64')

    const lineRes = await fetch(`${LINE_PAY_SITE}${uri}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-LINE-ChannelId': CHANNEL_ID,
        'X-LINE-Authorization-Nonce': nonce,
        'X-LINE-Authorization': signature
      },
      body: bodyString
    })

    const data = await lineRes.json()

    if (data.returnCode !== '0000') {
      return res.status(400).json({
        success: false,
        returnCode: data.returnCode,
        message: data.returnMessage || 'LINE Pay 確認扣款失敗'
      })
    }

    // 付款成功：以付款完成當下作為訂單成立時間 (created_at = NOW())，並原子化扣庫存、核銷優惠券與點數、清空已結帳購物車
    const targetOrderId = preOrder.order_id || data.info?.orderId
    if (targetOrderId) {
      await withTransaction(async (client) => {
        const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [targetOrderId])
        const ord = ordRes.rows[0]
        if (!ord || ord.payment_status === 'PAID') return

        await client.query(
          `UPDATE orders
           SET status = '待出貨',
               payment_status = 'PAID',
               created_at = NOW()
           WHERE order_id = $1`,
          [targetOrderId]
        )

        await client.query(
          `UPDATE payment_transactions
           SET status = 'CONFIRMED', return_code = $2, return_message = $3, raw_response = $4::jsonb
           WHERE transaction_id = $1`,
          [String(transactionId), data.returnCode, data.returnMessage, JSON.stringify(data)]
        )

        const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [targetOrderId])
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
                ['LOG-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 10), item.sku_id, `${item.name} (${item.color}/${item.size})`, -item.quantity, skuUpd.rows[0].stock, `顧客結帳扣除 (訂單 ${targetOrderId})`]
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

        if (ord.user_id) {
          await client.query(`DELETE FROM cart_items WHERE user_id = $1 AND selected = TRUE`, [ord.user_id])
        }

        await writeAuditLog(client, {
          actor: 'LINE Pay 金流系統',
          role: 'SYSTEM',
          ip: getClientIp(req),
          action: 'LINE Pay 付款完成',
          target: targetOrderId,
          details: `訂單 #${targetOrderId} 扣款完成（序號：${transactionId}），實付 NT$ ${ord.total_amount}`
        })
      })
    }

    return res.status(200).json({
      success: true,
      info: data.info,
      message: 'LINE Pay 付款確認成功！'
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message })
  }
}