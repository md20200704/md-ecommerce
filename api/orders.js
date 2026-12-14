import crypto from 'crypto'
import { pool, query, withTransaction, verifyAuth, getClientIp, writeAuditLog, grantUserPoints, resolveVipTierCycleState, addMonthsToDate, ensureVipTierColumns, ensurePointTransactionsTable, getCleanLinePaySite } from './_lib/db.js'

async function callLinePayRefundRequest(site, channelId, channelSecret, uri, bodyString) {
  const nonce = crypto.randomUUID()
  const signature = crypto
    .createHmac('sha256', channelSecret)
    .update(channelSecret + uri + bodyString + nonce)
    .digest('base64')

  const fetchOptions = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-LINE-ChannelId': channelId,
      'X-LINE-Authorization-Nonce': nonce,
      'X-LINE-Authorization': signature
    }
  }
  if (bodyString) {
    fetchOptions.body = bodyString
  }

  const lineRes = await fetch(`${site}${uri}`, fetchOptions)
  const data = await lineRes.json()
  return { status: lineRes.status, data }
}

async function refundLinePayIfNeeded(client, orderId, ord) {
  if (String(ord.payment_status || '').toUpperCase() !== 'PAID') {
    return { attempted: false, refunded: false, note: '訂單尚未付款，無需呼叫金流退款' }
  }
  const txRes = await client.query(
    `SELECT transaction_id, amount FROM payment_transactions WHERE order_id = $1 AND status = 'CONFIRMED' ORDER BY created_at DESC LIMIT 1`,
    [orderId]
  )
  const transactionId = String(txRes.rows[0]?.transaction_id || '').trim()
  if (!transactionId) {
    return { attempted: false, refunded: false, note: '查無 LINE Pay 扣款紀錄（非 LINE Pay 付款或測試單）' }
  }
  if (!/^\d{19}$/.test(transactionId)) {
    await client.query(
      `UPDATE payment_transactions SET status = 'REFUNDED', return_code = 'LOCAL_SKIP', return_message = 'Non-19-digit test transaction skipped' WHERE transaction_id = $1`,
      [transactionId]
    )
    return {
      attempted: false,
      refunded: true,
      transactionId,
      refundTransactionId: '',
      refundAmount: Math.max(1, Math.round(Number(txRes.rows[0]?.amount || ord.total_amount || 0))),
      note: '測試交易序號（非 19 碼 LINE Pay 交易），已略過外部金流並標記為已退款'
    }
  }

  const CHANNEL_ID = process.env.LINE_PAY_CHANNEL_ID
  const CHANNEL_SECRET = process.env.LINE_PAY_CHANNEL_SECRET
  const LINE_PAY_SITE = getCleanLinePaySite()
  if (!CHANNEL_ID || !CHANNEL_SECRET) {
    throw new Error('尚未設定 LINE_PAY_CHANNEL_ID 或 LINE_PAY_CHANNEL_SECRET，無法執行 LINE Pay 退款')
  }

  const refundAmount = Math.max(1, Math.round(Number(txRes.rows[0]?.amount || ord.total_amount || 0)))
  const uri = `/v3/payments/${encodeURIComponent(transactionId)}/refund`

  // LINE Pay v3 全額退款不需傳入 refundAmount（省略 body），僅部分退款才帶入 refundAmount
  let { status, data } = await callLinePayRefundRequest(LINE_PAY_SITE, CHANNEL_ID, CHANNEL_SECRET, uri, '')
  if (data.returnCode === '2101' || data.returnCode === '2102') {
    const fallbackBody = JSON.stringify({ refundAmount })
    ;({ status, data } = await callLinePayRefundRequest(LINE_PAY_SITE, CHANNEL_ID, CHANNEL_SECRET, uri, fallbackBody))
  }

  if (data.returnCode !== '0000' && data.returnCode !== '1165') {
    throw new Error(`LINE Pay 退款失敗 (${data.returnCode || status})：${data.returnMessage || '請稍後再試'} [tx:${transactionId}]`)
  }

  await client.query(
    `UPDATE payment_transactions SET status = 'REFUNDED', return_code = $2, return_message = $3, raw_response = $4::jsonb WHERE transaction_id = $1`,
    [transactionId, data.returnCode, data.returnMessage || 'Refunded', JSON.stringify(data)]
  )

  return {
    attempted: true,
    refunded: true,
    transactionId,
    refundTransactionId: data.info?.refundTransactionId ? String(data.info.refundTransactionId) : '',
    refundAmount
  }
}

function formatTaipeiDateTime(val) {
  if (!val) return ''
  const date = val instanceof Date ? val : new Date(val)
  if (Number.isNaN(date.getTime())) return String(val).slice(0, 16).replace('T', ' ')
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date)
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]))
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}`
}

function getTaipeiYmd(val = new Date()) {
  const date = val instanceof Date ? val : new Date(val)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date)
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]))
  return `${map.year}-${map.month}-${map.day}`
}

function getReturnDeadlineYmd(ord) {
  const base = ord?.logistics_updated_at || ord?.created_at
  const baseYmd = getTaipeiYmd(base)
  if (!baseYmd) return ''
  const [y, m, d] = baseYmd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + 7))
  return dt.toISOString().slice(0, 10)
}

function isWithinSevenDayReturnWindow(ord) {
  const deadline = getReturnDeadlineYmd(ord)
  if (!deadline) return true
  const today = getTaipeiYmd(new Date())
  return today <= deadline
}

async function resolveOrderTargetUserId(client, ord, fallbackUserId = null) {
  if (ord?.user_id) return ord.user_id
  if (ord?.email) {
    const uRes = await client.query(`SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [ord.email])
    if (uRes.rows[0]?.id) return uRes.rows[0].id
  }
  return fallbackUserId || null
}

async function returnInStockOrderItemsToCart(client, orderId, targetUserId) {
  if (!targetUserId) return { returnedCount: 0, skippedCount: 0 }
  const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [orderId])
  let returnedCount = 0
  let skippedCount = 0

  for (const item of itemsRes.rows) {
    const qty = Math.max(1, Number(item.quantity || 1))
    let sku = null
    if (item.sku_id) {
      const skuRes = await client.query(
        `SELECT sku_id, stock FROM product_skus WHERE sku_id = $1 LIMIT 1`,
        [item.sku_id]
      )
      sku = skuRes.rows[0]
    } else if (item.product_id) {
      const skuRes = await client.query(
        `SELECT sku_id, stock FROM product_skus WHERE product_id = $1 AND color = $2 AND size = $3 LIMIT 1`,
        [item.product_id, item.color, item.size]
      )
      sku = skuRes.rows[0]
    }

    const currentStock = sku ? Number(sku.stock || 0) : null
    if (sku && currentStock < qty) {
      skippedCount += 1
      continue
    }

    if (!item.product_id) {
      skippedCount += 1
      continue
    }

    const cartItemId = `${item.product_id}-${item.color}-${item.size}`
    await client.query(
      `INSERT INTO cart_items (cart_item_id, user_id, product_id, sku_id, color, size, quantity, selected)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       ON CONFLICT (user_id, cart_item_id) DO UPDATE
       SET quantity = cart_items.quantity + EXCLUDED.quantity, selected = TRUE`,
      [cartItemId, targetUserId, Number(item.product_id), sku?.sku_id || item.sku_id || null, item.color, item.size, qty]
    )
    returnedCount += 1
  }

  return { returnedCount, skippedCount }
}

function isOrderOwnedByUser(ord, authUser) {
  if (!ord || !authUser) return false
  if (authUser.role === 'ADMIN') return true
  if (ord.user_id && String(ord.user_id) === String(authUser.id)) return true
  if (ord.email && authUser.email && String(ord.email).toLowerCase() === String(authUser.email).toLowerCase()) return true
  return false
}

async function settleOrderRewards(client, ord, fallbackUserId = null) {
  let earnedPoints = Number(ord.earned_points || 0)
  let upgradedTier = null
  let updatedUserSummary = null

  if (ord.rewards_settled) {
    return { earnedPoints, upgradedTier, updatedUserSummary }
  }

  if (ord.user_id || ord.email || fallbackUserId) {
    let userRes = ord.user_id
      ? await client.query(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [ord.user_id])
      : { rows: [] }
    if (!userRes.rows[0] && ord.email) {
      userRes = await client.query(`SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1 FOR UPDATE`, [ord.email])
    }
    if (!userRes.rows[0] && fallbackUserId) {
      userRes = await client.query(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [fallbackUserId])
    }

    const u = userRes.rows[0]
    if (u) {
      const tiersRes = await client.query(`SELECT * FROM vip_tiers ORDER BY min_spend ASC`)
      const tiers = tiersRes.rows
      const synced = resolveVipTierCycleState(u, tiers)

      const currentTier = tiers.find(t => t.id === synced.vipTierId) || tiers[0]
      earnedPoints = Math.max(1, Math.floor((Number(ord.total_amount) * Number(currentTier?.points_earn_rate ?? 100)) / 100))
      const newTotalSpent = Number(u.total_spent || 0) + Number(ord.total_amount)
      const newCycleSpent = Number(synced.cycleSpent || 0) + Number(ord.total_amount)

      let qualifiedTier = tiers[0]
      for (const t of tiers) {
        if (newCycleSpent >= Number(t.min_spend)) qualifiedTier = t
      }

      const oldIdx = tiers.findIndex(t => t.id === synced.vipTierId)
      const newIdx = tiers.findIndex(t => t.id === qualifiedTier.id)
      const upgraded = newIdx > oldIdx
      const nextTierId = upgraded ? qualifiedTier.id : synced.vipTierId
      if (upgraded) upgradedTier = qualifiedTier
      const nextStartedAt = upgraded ? new Date() : synced.vipTierStartedAt
      const nextExpiresAt = upgraded
        ? addMonthsToDate(nextStartedAt, Number(qualifiedTier?.validity_months || 12))
        : synced.vipTierExpiresAt

      await client.query(
        `UPDATE users
         SET total_spent = $2,
             cycle_spent = $3,
             points = points + $4,
             order_count = order_count + 1,
             vip_tier_id = $5,
             vip_tier_started_at = $6,
             vip_tier_expires_at = $7
         WHERE id = $1`,
        [u.id, newTotalSpent, newCycleSpent, earnedPoints, nextTierId, nextStartedAt, nextExpiresAt]
      )
      await grantUserPoints(client, { userId: u.id, orderId: ord.order_id, points: earnedPoints })
      updatedUserSummary = {
        id: u.id,
        totalSpent: newTotalSpent,
        cycleSpent: newCycleSpent,
        points: Number(u.points || 0) + earnedPoints,
        vipTierId: nextTierId,
        vipTierExpiresAt: nextExpiresAt ? nextExpiresAt.toISOString().slice(0, 10) : ''
      }
    }
  }

  return { earnedPoints, upgradedTier, updatedUserSummary }
}

async function autoCompleteExpiredDeliveredOrders() {
  const checkRes = await query(
    `SELECT 1
     FROM orders
     WHERE status IN ('已送達', '已取貨')
       AND ((COALESCE(logistics_updated_at, created_at) AT TIME ZONE 'Asia/Taipei')::date + INTERVAL '7 days') < (NOW() AT TIME ZONE 'Asia/Taipei')::date
     LIMIT 1`
  )
  if (checkRes.rows.length === 0) return

  await ensureVipTierColumns()
  await ensurePointTransactionsTable()

  await withTransaction(async (client) => {
    const expiredRes = await client.query(
      `SELECT *
       FROM orders
       WHERE status IN ('已送達', '已取貨')
         AND ((COALESCE(logistics_updated_at, created_at) AT TIME ZONE 'Asia/Taipei')::date + INTERVAL '7 days') < (NOW() AT TIME ZONE 'Asia/Taipei')::date
       FOR UPDATE SKIP LOCKED`
    )

    for (const ord of expiredRes.rows) {
      const { earnedPoints } = await settleOrderRewards(client, ord)
      await client.query(
        `UPDATE orders
         SET status = '已完成',
             earned_points = $2,
             rewards_settled = TRUE
         WHERE order_id = $1`,
        [ord.order_id, earnedPoints]
      )
      await writeAuditLog(client, {
        operator: '系統自動排程',
        ip: 'system',
        action: '鑑賞期滿自動完成訂單',
        detail: `訂單 #${ord.order_id} 已超過 7 天鑑賞期，狀態自動轉為「已完成」${earnedPoints > 0 ? `並入帳 ${earnedPoints} 點紅利` : ''}`
      })
    }
  })
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
    const authUser = verifyAuth(req)
    if (!authUser) {
      return res.status(401).json({ success: false, message: '請先登入' })
    }

    const action = req.query.action || req.body?.action

    if (req.method === 'GET') {
      if (action === 'logs') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })
        const [auditRes, stockRes] = await Promise.all([
          query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`),
          query(`SELECT * FROM stock_logs ORDER BY created_at DESC LIMIT 200`)
        ])
        return res.status(200).json({
          success: true,
          auditLogs: auditRes.rows.map(a => ({
            id: a.id,
            operator: a.operator,
            ip: a.ip,
            action: a.action,
            detail: a.detail,
            createdAt: formatTaipeiDateTime(a.created_at)
          })),
          stockLogs: stockRes.rows.map(s => ({
            id: s.id,
            skuId: s.sku_id,
            productName: s.product_name,
            changeQty: Number(s.change_qty),
            afterStock: Number(s.after_stock),
            reason: s.reason,
            operator: s.operator,
            createdAt: formatTaipeiDateTime(s.created_at)
          }))
        })
      }

      await autoCompleteExpiredDeliveredOrders()

      const isAdmin = authUser.role === 'ADMIN'
      const orderRes = isAdmin
        ? await query(`SELECT * FROM orders ORDER BY created_at DESC`)
        : await query(`SELECT * FROM orders WHERE user_id = $1 OR email = $2 ORDER BY created_at DESC`, [authUser.id, authUser.email])

      const orderIds = orderRes.rows.map(o => o.order_id)
      let itemsMap = {}
      let returnsMap = {}

      if (orderIds.length > 0) {
        const [itemsRes, retRes] = await Promise.all([
          query(`SELECT * FROM order_items WHERE order_id = ANY($1::varchar[])`, [orderIds]),
          query(`SELECT * FROM order_returns WHERE order_id = ANY($1::varchar[]) ORDER BY created_at ASC`, [orderIds])
        ])
        for (const it of itemsRes.rows) {
          if (!itemsMap[it.order_id]) itemsMap[it.order_id] = []
          itemsMap[it.order_id].push({
            id: Number(it.product_id),
            skuId: it.sku_id,
            name: it.name,
            color: it.color,
            size: it.size,
            price: Number(it.price),
            cost: Number(it.cost),
            quantity: Number(it.quantity),
            image: it.image,
            reviewed: it.reviewed
          })
        }
        for (const r of retRes.rows) {
          returnsMap[r.order_id] = {
            id: r.id,
            status: r.status,
            reasonType: r.reason_type,
            detailReason: r.detail_reason,
            reason: `[${r.reason_type}] ${r.detail_reason}`,
            images: Array.isArray(r.images_json) ? r.images_json : [],
            createdAt: formatTaipeiDateTime(r.created_at)
          }
        }
      }

      const orders = orderRes.rows.map(o => ({
        id: o.order_id,
        orderId: o.order_id,
        userId: o.user_id || '',
        customerName: o.customer_name,
        recipientName: o.recipient_name,
        phone: o.phone,
        email: o.email,
        status: o.status,
        subtotal: Number(o.subtotal),
        couponDiscount: Number(o.coupon_discount),
        pointsUsed: Number(o.points_used),
        shippingFee: Number(o.shipping_fee),
        totalAmount: Number(o.total_amount),
        amount: Number(o.total_amount),
        earnedPoints: Number(o.earned_points || 0),
        rewardsSettled: o.rewards_settled,
        paymentMethod: o.payment_method,
        paymentStatus: o.payment_status,
        shippingMethod: o.shipping_method,
        logisticsSubType: o.logistics_subtype || '',
        storeId: o.store_id || '',
        storeName: o.store_name || '',
        storeAddress: o.store_address || '',
        shippingStatus: o.shipping_status || 'UNCREATED',
        shippingAddress: o.shipping_address,
        trackingNumber: o.tracking_number || '',
        cancelReason: o.cancel_reason || '',
        returnRequest: returnsMap[o.order_id] || null,
        deliveredAt: formatTaipeiDateTime(o.logistics_updated_at || o.created_at),
        returnDeadline: getReturnDeadlineYmd(o),
        createdAt: formatTaipeiDateTime(o.created_at),
        items: itemsMap[o.order_id] || []
      }))

      return res.status(200).json({ success: true, orders })
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const { orderId } = req.body

      if (action === 'request-cancel') {
        const { reason = '顧客申請取消' } = req.body
        const { rows } = await query(`SELECT status, user_id, email FROM orders WHERE order_id = $1`, [orderId])
        if (!rows[0]) return res.status(404).json({ success: false, message: '找不到該筆訂單' })
        if (!isOrderOwnedByUser(rows[0], authUser)) return res.status(403).json({ success: false, message: '無權操作此訂單' })

        if (rows[0].status === '待付款') {
          const cancelOutcome = await withTransaction(async (client) => {
            const ordRes = await client.query(`SELECT order_id, status, user_id, email FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
            const ord = ordRes.rows[0]
            if (!ord) throw new Error('找不到該筆訂單')
            if (ord.status !== '待付款') {
              return { alreadyChanged: true, status: ord.status }
            }

            await client.query(
              `UPDATE orders SET status = '已取消', cancel_reason = $2, cancelled_at = NOW() WHERE order_id = $1`,
              [orderId, reason]
            )

            const fallbackUserId = authUser.role !== 'ADMIN' ? authUser.id : null
            const targetUserId = await resolveOrderTargetUserId(client, ord, fallbackUserId)
            const { returnedCount, skippedCount } = await returnInStockOrderItemsToCart(client, orderId, targetUserId)

            await writeAuditLog(client, {
              operator: authUser.name,
              ip: getClientIp(req),
              action: '顧客取消待付款訂單',
              detail: `訂單 #${orderId} 尚未付款，顧客已直接取消（原因：${reason}）${returnedCount > 0 ? `，已將 ${returnedCount} 項有庫存商品退回購物車` : ''}`
            })
            return { alreadyChanged: false, returnedCount, skippedCount }
          })

          if (cancelOutcome.alreadyChanged) {
            return res.status(400).json({ success: false, message: `訂單狀態已變更為「${cancelOutcome.status}」，無法直接取消` })
          }

          return res.status(200).json({
            success: true,
            status: '已取消',
            returnedCount: cancelOutcome.returnedCount,
            skippedCount: cancelOutcome.skippedCount,
            message: `已取消待付款訂單 #${orderId}${cancelOutcome.returnedCount > 0 ? `，並將 ${cancelOutcome.returnedCount} 項有庫存商品退回您的購物車` : ''}`
          })
        }

        if (!['待出貨', '處理中', '已付款', '已建立'].includes(rows[0].status)) {
          return res.status(400).json({ success: false, message: '此訂單無法直接申請取消' })
        }
        await query(
          `UPDATE orders SET status = '申請取消中', cancel_reason = $2, cancel_requested_at = NOW() WHERE order_id = $1`,
          [orderId, reason]
        )
        await writeAuditLog(pool, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '顧客申請取消訂單',
          detail: `訂單 #${orderId} 提出取消申請（原因：${reason}）`
        })
        return res.status(200).json({ success: true, status: '申請取消中', message: `已送出訂單 #${orderId} 取消申請` })
      }

      if (action === 'approve-cancel') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })

        const outcome = await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')
          if (ord.status === '已取消') throw new Error('此訂單已取消，請勿重複處理')

          const wasUnpaid = ord.status === '待付款'
          const refundInfo = wasUnpaid
            ? { attempted: false, refunded: false, note: '待付款訂單尚未付款，無需呼叫金流退款' }
            : await refundLinePayIfNeeded(client, orderId, ord)

          await client.query(
            `UPDATE orders
             SET status = '已取消',
                 cancelled_at = NOW(),
                 payment_status = CASE WHEN $2 THEN 'REFUNDED' ELSE payment_status END
             WHERE order_id = $1`,
            [orderId, refundInfo.refunded]
          )

          if (!wasUnpaid) {
            const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [orderId])
            for (const item of itemsRes.rows) {
              if (item.sku_id) {
                const skuUpd = await client.query(
                  `UPDATE product_skus SET stock = stock + $2 WHERE sku_id = $1 RETURNING stock`,
                  [item.sku_id, item.quantity]
                )
                if (skuUpd.rows[0]) {
                  await client.query(
                    `INSERT INTO stock_logs (id, sku_id, product_name, change_qty, after_stock, reason, operator)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    ['LOG-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 10), item.sku_id, `${item.name} (${item.color}/${item.size})`, item.quantity, skuUpd.rows[0].stock, `核准取消回補 (訂單 ${orderId})`, authUser.name]
                  )
                }
              }
              if (item.product_id) {
                await client.query(
                  `UPDATE products SET sales_count = GREATEST(0, sales_count - $2), is_published = TRUE WHERE id = $1`,
                  [item.product_id, item.quantity]
                )
              }
            }
          }

          const pts = wasUnpaid ? 0 : Number(ord.points_used || 0)
          if (pts > 0 && ord.user_id) {
            await client.query(`UPDATE users SET points = points + $2 WHERE id = $1`, [ord.user_id, pts])
            await grantUserPoints(client, { userId: ord.user_id, orderId: `${orderId}-REFUND`, points: pts })
          }

          let couponRestored = false
          if (!wasUnpaid && ord.user_coupon_id) {
            const cpnRes = await client.query(
              `UPDATE user_coupons
               SET is_used = FALSE, used_at = NULL
               WHERE instance_id = $1 AND is_used = TRUE`,
              [ord.user_coupon_id]
            )
            couponRestored = cpnRes.rowCount > 0
          }

          const targetUserId = await resolveOrderTargetUserId(client, ord)
          const { returnedCount } = await returnInStockOrderItemsToCart(client, orderId, targetUserId)

          await writeAuditLog(client, {
            actor: authUser.name,
            role: authUser.role,
            ip: getClientIp(req),
            action: '後台核准取消訂單',
            target: orderId,
            details: `核准取消 #${orderId}，${wasUnpaid ? '待付款單免回補庫存' : `庫存與 ${pts} 點紅利已回補`}${couponRestored ? '，優惠券已退還' : ''}${returnedCount > 0 ? `，已將 ${returnedCount} 項有庫存商品退回買家購物車` : ''}${refundInfo.refunded ? `，LINE Pay 已退款 NT$ ${refundInfo.refundAmount}（退款序號：${refundInfo.refundTransactionId || refundInfo.transactionId}）` : ''}`
          })
          return { wasUnpaid, pts, couponRestored, refundInfo, returnedCount }
        })

        const refundMsg = outcome.refundInfo.refunded
          ? `，已完成 LINE Pay 退款 NT$ ${outcome.refundInfo.refundAmount}${outcome.refundInfo.refundTransactionId ? `（序號：${outcome.refundInfo.refundTransactionId}）` : ''}`
          : (outcome.refundInfo.note ? `（${outcome.refundInfo.note}）` : '')
        return res.status(200).json({
          success: true,
          refund: outcome.refundInfo,
          returnedCount: outcome.returnedCount,
          message: `已核准取消訂單 #${orderId}${outcome.wasUnpaid ? '' : '，庫存已回補'}${outcome.pts > 0 ? `、退還 ${outcome.pts} 點紅利` : ''}${outcome.couponRestored ? '、退還優惠券' : ''}${outcome.returnedCount > 0 ? `、已將 ${outcome.returnedCount} 項有庫存商品退回買家購物車` : ''}${refundMsg}。`
        })
      }

      if (action === 'reject-cancel') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })
        await query(`UPDATE orders SET status = '待出貨', cancel_reason = NULL WHERE order_id = $1`, [orderId])
        await writeAuditLog(pool, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '後台駁回取消申請',
          detail: `訂單 #${orderId} 取消申請已駁回，恢復為待出貨`
        })
        return res.status(200).json({ success: true, message: `已駁回訂單 #${orderId} 的取消申請` })
      }

      if (action === 'ship') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })
        const { trackingNumber } = req.body
        await query(
          `UPDATE orders
           SET status = '配送中',
               shipping_status = 'SHIPPED',
               tracking_number = $2,
               logistics_updated_at = NOW()
           WHERE order_id = $1`,
          [orderId, trackingNumber]
        )
        await writeAuditLog(pool, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '商家更新訂單出貨',
          detail: `訂單 #${orderId} 已寄出並標記為配送中，寄件編號：${trackingNumber}`
        })
        return res.status(200).json({ success: true, message: '已標記為配送中並儲存寄件編號' })
      }

      if (action === 'update-shipping-status') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })
        const { shippingStatus, trackingNumber } = req.body
        const allowed = ['CREATED', 'SHIPPED', 'ARRIVED', 'DELIVERED', 'PICKED_UP', 'RETURNED']
        if (!allowed.includes(shippingStatus)) {
          return res.status(400).json({ success: false, message: '不支援的物流狀態' })
        }

        const statusLabels = {
          CREATED: '已建立寄件單',
          SHIPPED: '已寄出（配送中）',
          ARRIVED: '已到店（待取件）',
          DELIVERED: '已送達（進入 7 天鑑賞期）',
          PICKED_UP: '已取貨（進入 7 天鑑賞期）',
          RETURNED: '已退回（逾期未取）'
        }

        const outcome = await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')

          const finalTracking = trackingNumber ? String(trackingNumber).trim() : (ord.tracking_number || '')
          let nextOrderStatus = ord.status
          if (shippingStatus === 'SHIPPED' || shippingStatus === 'ARRIVED') nextOrderStatus = '配送中'
          if (shippingStatus === 'DELIVERED') nextOrderStatus = '已送達'
          if (shippingStatus === 'PICKED_UP') nextOrderStatus = '已取貨'
          if (shippingStatus === 'RETURNED') nextOrderStatus = '已退回'

          await client.query(
            `UPDATE orders
             SET shipping_status = $2,
                 status = $3,
                 tracking_number = $4,
                 logistics_updated_at = NOW()
             WHERE order_id = $1`,
            [orderId, shippingStatus, nextOrderStatus, finalTracking]
          )

          if (shippingStatus === 'RETURNED' && ord.user_id) {
            await client.query(
              `UPDATE users
               SET abandon_count = COALESCE(abandon_count, 0) + 1,
                   risk_status = CASE
                     WHEN COALESCE(abandon_count, 0) + 1 >= 2 AND risk_status = 'NORMAL' THEN 'BLOCK_ORDER'
                     ELSE risk_status
                   END
               WHERE id = $1`,
              [ord.user_id]
            )
          }

          await writeAuditLog(client, {
            operator: authUser.name,
            ip: getClientIp(req),
            action: `更新物流狀態：${statusLabels[shippingStatus]}`,
            detail: `訂單 #${orderId}${finalTracking ? `（寄件編號：${finalTracking}）` : ''} 狀態更新為「${statusLabels[shippingStatus]}」`
          })

          return { label: statusLabels[shippingStatus], nextOrderStatus }
        })

        return res.status(200).json({
          success: true,
          status: outcome.nextOrderStatus,
          message: `訂單 #${orderId} 已更新為「${outcome.label}」`
        })
      }

      if (action === 'complete') {
        await ensureVipTierColumns()
        await ensurePointTransactionsTable()
        const result = await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')
          if (!isOrderOwnedByUser(ord, authUser)) throw new Error('無權操作此訂單')

          const fallbackUserId = authUser?.id && authUser.role !== 'ADMIN' ? authUser.id : null
          const { earnedPoints, upgradedTier, updatedUserSummary } = await settleOrderRewards(client, ord, fallbackUserId)

          await client.query(
            `UPDATE orders
             SET status = '已完成',
                 shipping_status = CASE WHEN shipping_method = 'CVS' THEN 'PICKED_UP' ELSE 'DELIVERED' END,
                 logistics_updated_at = COALESCE(logistics_updated_at, NOW()),
                 earned_points = $2,
                 rewards_settled = TRUE
             WHERE order_id = $1`,
            [orderId, earnedPoints]
          )

          await writeAuditLog(client, {
            operator: authUser.name,
            ip: getClientIp(req),
            action: '完成訂單與點數結算',
            detail: `訂單 #${orderId} 已完成，入帳 ${earnedPoints} 點紅利`
          })
          return { earnedPoints, upgradedTier, updatedUserSummary }
        })

        return res.status(200).json({ success: true, ...result })
      }

      if (action === 'request-return') {
        const { reasonType, detailReason, images = [] } = req.body
        const retId = 'RET-' + Date.now().toString().slice(-6)
        await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT user_id, email, status, logistics_updated_at, created_at FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')
          if (!isOrderOwnedByUser(ord, authUser)) throw new Error('無權操作此訂單')
          if (ord.status === '已完成') throw new Error('訂單已完成，無法申請退貨')
          if (!['已送達', '已取貨'].includes(ord.status)) throw new Error('僅已送達或已取貨的訂單可申請退貨')
          if (!isWithinSevenDayReturnWindow(ord)) {
            throw new Error(`已超過商品到貨/取貨次日起 7 天鑑賞期（申請截止日：${getReturnDeadlineYmd(ord)}），無法申請退貨`)
          }
          await client.query(`UPDATE orders SET status = '退貨審核中' WHERE order_id = $1`, [orderId])
          await client.query(
            `INSERT INTO order_returns (id, order_id, user_id, reason_type, detail_reason, images_json)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
            [retId, orderId, authUser.id, reasonType || '退貨申請', detailReason || '', JSON.stringify(images)]
          )
          await writeAuditLog(client, {
            operator: authUser.name,
            ip: getClientIp(req),
            action: '會員申請售後退貨',
            detail: `訂單 #${orderId} 提出退貨申請（${reasonType}）`
          })
        })
        return res.status(201).json({ success: true, id: retId, message: '退貨申請已送出' })
      }

      if (action === 'approve-return') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })

        await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT status FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')
          if (ord.status === '已退貨') throw new Error('此訂單已完成退貨退款，請勿重複處理')
          if (ord.status === '退貨待收貨') throw new Error('此訂單已核准退貨，等待確認收貨後即可退款')

          await client.query(`UPDATE orders SET status = '退貨待收貨' WHERE order_id = $1`, [orderId])
          await client.query(`UPDATE order_returns SET status = 'APPROVED' WHERE order_id = $1`, [orderId])

          await writeAuditLog(client, {
            actor: authUser.name,
            role: authUser.role,
            ip: getClientIp(req),
            action: '後台核准退貨申請（待收貨）',
            target: orderId,
            details: `核准退貨申請 #${orderId}，等待買家寄回商品並確認收貨後執行退款`
          })
        })

        return res.status(200).json({
          success: true,
          message: `已核准訂單 #${orderId} 的退貨申請！請於實際收到退回商品後再點擊「確認收到退貨並退款」。`
        })
      }

      if (action === 'confirm-return-refund') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })

        const outcome = await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')
          if (ord.status === '已退貨') throw new Error('此訂單已完成退貨退款，請勿重複處理')

          const refundInfo = await refundLinePayIfNeeded(client, orderId, ord)

          await client.query(
            `UPDATE orders
             SET status = '已退貨',
                 payment_status = CASE WHEN $2 THEN 'REFUNDED' ELSE payment_status END
             WHERE order_id = $1`,
            [orderId, refundInfo.refunded]
          )
          await client.query(`UPDATE order_returns SET status = 'REFUNDED' WHERE order_id = $1`, [orderId])

          const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [orderId])
          for (const item of itemsRes.rows) {
            if (item.sku_id) {
              const skuUpd = await client.query(
                `UPDATE product_skus SET stock = stock + $2 WHERE sku_id = $1 RETURNING stock`,
                [item.sku_id, item.quantity]
              )
              if (skuUpd.rows[0]) {
                await client.query(
                  `INSERT INTO stock_logs (id, sku_id, product_name, change_qty, after_stock, reason, operator)
                   VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                  ['LOG-' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 10), item.sku_id, `${item.name} (${item.color}/${item.size})`, item.quantity, skuUpd.rows[0].stock, `確認收到退貨回補 (訂單 ${orderId})`, authUser.name]
                )
              }
            }
            if (item.product_id) {
              await client.query(
                `UPDATE products SET sales_count = GREATEST(0, sales_count - $2), is_published = TRUE WHERE id = $1`,
                [item.product_id, item.quantity]
              )
            }
          }

          let targetUserId = ord.user_id
          if (!targetUserId && ord.email) {
            const uRes = await client.query(`SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [ord.email])
            targetUserId = uRes.rows[0]?.id || null
          }

          const usedPts = Number(ord.points_used || 0)
          if (usedPts > 0 && targetUserId) {
            await client.query(`UPDATE users SET points = points + $2 WHERE id = $1`, [targetUserId, usedPts])
            await grantUserPoints(client, { userId: targetUserId, orderId: `${orderId}-RET-REFUND`, points: usedPts })
          }

          let couponRestored = false
          if (ord.user_coupon_id) {
            const cpnRes = await client.query(
              `UPDATE user_coupons
               SET is_used = FALSE, used_at = NULL
               WHERE instance_id = $1 AND is_used = TRUE`,
              [ord.user_coupon_id]
            )
            couponRestored = cpnRes.rowCount > 0
          }

          if (ord.rewards_settled && targetUserId) {
            const earnedPts = Number(ord.earned_points || 0)
            const amt = Number(ord.total_amount || 0)
            await client.query(
              `UPDATE users
               SET points = GREATEST(0, points - $2),
                   total_spent = GREATEST(0, total_spent - $3),
                   cycle_spent = GREATEST(0, cycle_spent - $3)
               WHERE id = $1`,
              [targetUserId, earnedPts, amt]
            )
          }

          await writeAuditLog(client, {
            actor: authUser.name,
            role: authUser.role,
            ip: getClientIp(req),
            action: '後台確認收到退貨並完成退款',
            target: orderId,
            details: `確認收到退貨 #${orderId}，庫存已回補${usedPts > 0 ? `，退還 ${usedPts} 點紅利` : ''}${couponRestored ? '，優惠券已退還' : ''}${refundInfo.refunded ? `，LINE Pay 已退款 NT$ ${refundInfo.refundAmount}（退款序號：${refundInfo.refundTransactionId || refundInfo.transactionId}）` : ''}`
          })
          return { usedPts, couponRestored, refundInfo }
        })

        const refundMsg = outcome.refundInfo.refunded
          ? `，已完成 LINE Pay 退款 NT$ ${outcome.refundInfo.refundAmount}${outcome.refundInfo.refundTransactionId ? `（序號：${outcome.refundInfo.refundTransactionId}）` : ''}`
          : (outcome.refundInfo.note ? `（${outcome.refundInfo.note}）` : '')
        return res.status(200).json({
          success: true,
          refund: outcome.refundInfo,
          message: `已確認收到訂單 #${orderId} 退貨並完成退款，庫存已回補${outcome.usedPts > 0 ? `、退還 ${outcome.usedPts} 點紅利` : ''}${outcome.couponRestored ? '、退還優惠券' : ''}${refundMsg}。`
        })
      }

      if (action === 'reject-return') {
        if (authUser.role !== 'ADMIN') return res.status(403).json({ success: false, message: '無權限' })
        await ensureVipTierColumns()
        await ensurePointTransactionsTable()
        await withTransaction(async (client) => {
          const ordRes = await client.query(`SELECT * FROM orders WHERE order_id = $1 FOR UPDATE`, [orderId])
          const ord = ordRes.rows[0]
          if (!ord) throw new Error('找不到該筆訂單')

          const stillInWindow = isWithinSevenDayReturnWindow(ord)
          const restoredStatus = stillInWindow
            ? (ord.shipping_method === 'CVS' ? '已取貨' : '已送達')
            : '已完成'

          if (restoredStatus === '已完成' && !ord.rewards_settled) {
            const { earnedPoints } = await settleOrderRewards(client, ord)
            await client.query(
              `UPDATE orders SET status = '已完成', earned_points = $2, rewards_settled = TRUE WHERE order_id = $1`,
              [orderId, earnedPoints]
            )
          } else {
            await client.query(`UPDATE orders SET status = $2 WHERE order_id = $1`, [orderId, restoredStatus])
          }

          await client.query(`UPDATE order_returns SET status = 'REJECTED' WHERE order_id = $1`, [orderId])
          await writeAuditLog(client, {
            actor: authUser.name,
            role: authUser.role,
            ip: getClientIp(req),
            action: '後台駁回退貨申請',
            target: orderId,
            details: `訂單 #${orderId} 退貨申請已駁回，恢復為${restoredStatus}`
          })
        })
        return res.status(200).json({ success: true, message: `已駁回訂單 #${orderId} 的退貨申請` })
      }
    }

    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message })
  }
}