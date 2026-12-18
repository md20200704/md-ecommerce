import crypto from 'crypto'
import { withTransaction, verifyAuth, getCleanLinePaySite, getStoreSettings, ensureProductsSeasonColumn, getClientIp, writeAuditLog } from './_lib/db.js'
import { enforceRateLimit, resolveSafeOrigin } from './_lib/rateLimit.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  }

  if (!enforceRateLimit(req, res, {
    bucket: 'linepay-request',
    windowMs: 60 * 1000,
    max: 10,
    message: '建立付款請求過於頻繁，請稍後再試'
  })) {
    return
  }

  const CHANNEL_ID = process.env.LINE_PAY_CHANNEL_ID
  const CHANNEL_SECRET = process.env.LINE_PAY_CHANNEL_SECRET
  const LINE_PAY_SITE = getCleanLinePaySite()

  if (!CHANNEL_ID || !CHANNEL_SECRET) {
    return res.status(500).json({
      success: false,
      message: '尚未設定 LINE_PAY_CHANNEL_ID 或 LINE_PAY_CHANNEL_SECRET 環境變數'
    })
  }

  try {
    const authUser = verifyAuth(req)
    const {
      orderId: clientOrderId,
      retryOrderId,
      returnTo,
      amount: clientAmount,
      packages: clientPackages,
      originUrl,
      orderDraft
    } = req.body || {}

    const safeOriginUrl = resolveSafeOrigin(originUrl, 'https://md-ecommerce.md20200704.workers.dev')

    let finalOrderId = clientOrderId || 'MD-' + Date.now()
    let linePayOrderId = finalOrderId
    let finalAmount = Math.round(Number(clientAmount || 0))
    let packages = clientPackages

    if (retryOrderId) {
      if (!authUser?.id) {
        return res.status(401).json({ success: false, message: '請先登入會員後再重新發起付款' })
      }

      const retryResult = await withTransaction(async (client) => {
        const uRes = await client.query(`SELECT risk_status, points FROM users WHERE id = $1`, [authUser.id])
        const userRow = uRes.rows[0]
        if (['BLOCK_ORDER', 'BANNED'].includes(userRow?.risk_status)) {
          throw new Error('帳號受風控管制，無法發起付款')
        }
        const userPoints = Math.max(0, Number(userRow?.points || 0))

        const ordRes = await client.query(
          `SELECT * FROM orders WHERE order_id = $1 LIMIT 1 FOR UPDATE`,
          [String(retryOrderId).trim()]
        )
        const ord = ordRes.rows[0]
        if (!ord) {
          throw new Error('找不到此訂單')
        }
        const isAdmin = authUser.role === 'ADMIN'
        const sameUserId = Boolean(ord.user_id && String(ord.user_id) === String(authUser.id))
        const sameEmail = Boolean(ord.email && authUser.email && String(ord.email).toLowerCase() === String(authUser.email).toLowerCase())
        if (!isAdmin && !sameUserId && !(!ord.user_id && sameEmail)) {
          throw new Error('無權限操作此訂單')
        }
        if (ord.status !== '待付款' || String(ord.payment_status || '').toUpperCase() === 'PAID') {
          throw new Error(`此訂單目前狀態為「${ord.status}」，無法重新發起付款`)
        }

        const itemsRes = await client.query(`SELECT * FROM order_items WHERE order_id = $1`, [ord.order_id])
        if (itemsRes.rows.length === 0) {
          throw new Error('此訂單缺少商品明細，無法發起付款')
        }

        let itemsSubtotal = 0
        const lineProducts = []
        const outOfStockItems = []
        const inStockItems = []
        for (const item of itemsRes.rows) {
          const qty = Math.max(1, Number(item.quantity || 1))
          const unitPrice = Math.round(Number(item.price || 0))
          itemsSubtotal += unitPrice * qty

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
            outOfStockItems.push({
              productId: item.product_id,
              skuId: sku.sku_id || item.sku_id || null,
              name: item.name,
              color: item.color,
              size: item.size,
              requestedQty: qty,
              availableStock: currentStock
            })
          } else {
            inStockItems.push({
              productId: item.product_id,
              skuId: sku?.sku_id || item.sku_id || null,
              name: item.name,
              color: item.color,
              size: item.size,
              quantity: qty
            })
            lineProducts.push({
              id: String(item.product_id || item.id),
              name: `${item.name} (${item.color}/${item.size})`,
              quantity: qty,
              price: unitPrice
            })
          }
        }

        if (outOfStockItems.length > 0) {
          const outNames = outOfStockItems
            .map(i => `${i.name} (${i.color}/${i.size})${i.availableStock > 0 ? ` [僅剩 ${i.availableStock} 件]` : ''}`)
            .join('、')
          const cancelReason = `付款前檢查無庫存自動取消（${outNames}）`
          await client.query(
            `UPDATE orders
             SET status = '已取消',
                 cancelled_at = NOW(),
                 cancel_reason = $2
             WHERE order_id = $1`,
            [ord.order_id, cancelReason]
          )

          const targetUserId = ord.user_id || authUser.id
          let returnedCount = 0
          if (targetUserId) {
            for (const okItem of inStockItems) {
              if (!okItem.productId) continue
              const cartItemId = `${okItem.productId}-${okItem.color}-${okItem.size}`
              await client.query(
                `INSERT INTO cart_items (cart_item_id, user_id, product_id, sku_id, color, size, quantity, selected)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
                 ON CONFLICT (user_id, cart_item_id) DO UPDATE
                 SET quantity = cart_items.quantity + EXCLUDED.quantity, selected = TRUE`,
                [cartItemId, targetUserId, Number(okItem.productId), okItem.skuId || null, okItem.color, okItem.size, okItem.quantity]
              )
              returnedCount += 1
            }
          }

          await writeAuditLog(client, {
            actor: authUser.name || authUser.email || '會員',
            role: authUser.role || 'USER',
            ip: getClientIp(req),
            action: '待付款無庫存自動取消',
            target: ord.order_id,
            details: `訂單 #${ord.order_id} 重新付款時發現無庫存商品（${outNames}），已自動取消訂單並將 ${returnedCount} 項有庫存商品退回購物車`
          })

          return {
            outOfStock: true,
            orderId: ord.order_id,
            outOfStockItems,
            outNames,
            returnedCount
          }
        }

        if (ord.user_coupon_id) {
          const cpnRes = await client.query(
            `SELECT *,
                    (expiry_date IS NOT NULL AND expiry_date < (NOW() AT TIME ZONE 'Asia/Taipei')::date) AS is_expired
             FROM user_coupons
             WHERE instance_id = $1 AND user_id = $2
             LIMIT 1
             FOR UPDATE`,
            [ord.user_coupon_id, authUser.id]
          )
          const cpn = cpnRes.rows[0]
          if (!cpn || cpn.is_used) {
            throw new Error('此訂單綁定的優惠券已使用或無效，無法重新付款')
          }
          if (cpn.is_expired) {
            throw new Error(`優惠券【${cpn.title}】已過期，請重新下單`)
          }
          const usedBeforeRes = await client.query(
            `SELECT instance_id FROM user_coupons WHERE user_id = $1 AND code = $2 AND is_used = TRUE LIMIT 1`,
            [authUser.id, cpn.code]
          )
          if (usedBeforeRes.rows.length > 0) {
            throw new Error(`優惠券【${cpn.title}】每個帳號限使用一次，您已使用過此優惠券`)
          }
        }

        const pointsUsed = Math.max(0, Number(ord.points_used || 0))
        if (pointsUsed > 0 && userPoints < pointsUsed) {
          throw new Error(`您的紅利點數餘額不足（需 ${pointsUsed} 點），無法重新付款`)
        }

        const shippingFee = Math.max(0, Math.round(Number(ord.shipping_fee || 0)))
        const totalAmount = Math.max(0, Math.round(Number(ord.total_amount || 0)))
        if (shippingFee > 0) {
          lineProducts.push({ id: 'SHIPPING', name: '物流運費', quantity: 1, price: shippingFee })
        }

        const effectiveDiscount = Math.max(0, itemsSubtotal + shippingFee - totalAmount)
        if (effectiveDiscount > 0) {
          lineProducts.push({ id: 'DISCOUNT', name: '優惠券與點數折抵', quantity: 1, price: -effectiveDiscount })
        }

        return {
          finalOrderId: ord.order_id,
          linePayOrderId: `${ord.order_id}-R${Date.now().toString().slice(-6)}`,
          totalAmount,
          packages: [{ id: 'PKG-' + ord.order_id, amount: totalAmount, name: 'M&D SELECT 選品訂單', products: lineProducts }]
        }
      })

      if (retryResult.outOfStock) {
        return res.status(409).json({
          success: false,
          outOfStock: true,
          orderId: retryResult.orderId,
          outOfStockItems: retryResult.outOfStockItems,
          returnedCount: retryResult.returnedCount,
          message: `商品【${retryResult.outNames}】已無庫存，系統已自動取消訂單 #${retryResult.orderId}${retryResult.returnedCount > 0 ? `，並將其餘 ${retryResult.returnedCount} 項有庫存商品自動退回您的購物車` : ''}。`
        })
      }

      finalOrderId = retryResult.finalOrderId
      linePayOrderId = retryResult.linePayOrderId
      finalAmount = retryResult.totalAmount
      packages = retryResult.packages
    } else if (orderDraft && Array.isArray(orderDraft.items) && orderDraft.items.length > 0) {
      const dbResult = await withTransaction(async (client) => {
        let userPoints = 0
        if (authUser?.id) {
          const uRes = await client.query(`SELECT risk_status, points FROM users WHERE id = $1`, [authUser.id])
          if (['BLOCK_ORDER', 'BANNED'].includes(uRes.rows[0]?.risk_status)) {
            throw new Error('帳號受風控管制，無法建立新訂單')
          }
          userPoints = Math.max(0, Number(uRes.rows[0]?.points || 0))
        }

        const isCvs = (orderDraft.shippingMethod || 'HOME') === 'CVS'
        if (isCvs && (!String(orderDraft.storeId || '').trim() || !String(orderDraft.storeName || '').trim())) {
          throw new Error('選擇超商純取貨時，請完整填寫超商門市代號與門市名稱')
        }

        await ensureProductsSeasonColumn(client)
        const storeSettings = await getStoreSettings(client)

        let subtotal = 0
        const verifiedItems = []
        for (const item of orderDraft.items) {
          const pRes = await client.query(
            `SELECT id, name, category, season_type, price, cost, cover_image FROM products WHERE id = $1`,
            [Number(item.id)]
          )
          const prod = pRes.rows[0]
          if (!prod) throw new Error(`找不到商品 ID #${item.id}`)

          const skuRes = await client.query(
            `SELECT sku_id, stock FROM product_skus WHERE product_id = $1 AND color = $2 AND size = $3 LIMIT 1`,
            [prod.id, item.color, item.size]
          )
          const sku = skuRes.rows[0]
          if (sku && Number(sku.stock) < Number(item.quantity)) {
            throw new Error(`商品【${prod.name} (${item.color}/${item.size})】庫存不足`)
          }

          const qty = Math.max(1, Number(item.quantity))
          subtotal += Number(prod.price) * qty
          verifiedItems.push({
            productId: prod.id,
            skuId: sku?.sku_id || null,
            name: prod.name,
            category: prod.category || '',
            seasonType: prod.season_type || 'NEW',
            color: item.color,
            size: item.size,
            price: Number(prod.price),
            cost: Number(prod.cost || 0),
            quantity: qty,
            image: item.image || prod.cover_image
          })
        }

        let couponDiscount = 0
        let verifiedCouponInstanceId = null
        if (orderDraft.appliedCouponInstanceId) {
          if (!authUser?.id) {
            throw new Error('請先登入會員後再使用優惠券')
          }
          const cpnRes = await client.query(
            `SELECT *,
                    (expiry_date IS NOT NULL AND expiry_date < (NOW() AT TIME ZONE 'Asia/Taipei')::date) AS is_expired
             FROM user_coupons
             WHERE instance_id = $1 AND user_id = $2
             LIMIT 1
             FOR UPDATE`,
            [orderDraft.appliedCouponInstanceId, authUser.id]
          )
          const cpn = cpnRes.rows[0]
          if (!cpn) {
            throw new Error('找不到選擇的優惠券或優惠券不屬於您的帳號')
          }
          if (cpn.is_used) {
            throw new Error(`優惠券【${cpn.title}】已使用過，無法重複使用`)
          }
          if (cpn.is_expired) {
            throw new Error(`優惠券【${cpn.title}】已過期`)
          }
          const usedBeforeRes = await client.query(
            `SELECT instance_id
             FROM user_coupons
             WHERE user_id = $1
               AND code = $2
               AND is_used = TRUE
             LIMIT 1`,
            [authUser.id, cpn.code]
          )
          if (usedBeforeRes.rows.length > 0) {
            throw new Error(`優惠券【${cpn.title}】每個帳號限使用一次，您已使用過此優惠券！`)
          }
          if (subtotal < Number(cpn.min_spend || 0)) {
            throw new Error(`未達優惠券【${cpn.title}】最低消費門檻 NT$ ${Number(cpn.min_spend || 0).toLocaleString()}`)
          }
          if (cpn.type === 'FIXED') {
            couponDiscount = Math.min(subtotal, Math.round(Number(cpn.value || 0)))
          } else if (cpn.type === 'PERCENT') {
            const rawDiscount = Math.round(subtotal * (1 - Number(cpn.value || 1)))
            const maxDisc = Number(cpn.max_discount || 0)
            couponDiscount = maxDisc > 0 ? Math.min(rawDiscount, maxDisc) : rawDiscount
          }
          couponDiscount = Math.max(0, couponDiscount)
          verifiedCouponInstanceId = cpn.instance_id
        }
        const subtotalAfterCoupon = Math.max(0, subtotal - couponDiscount)

        // 依後台設定計算可折抵紅利上限（含商品類別複選與折抵 % 數），100 點折 NT$ 10
        const eligibleSet = Array.isArray(storeSettings.pointsEligibleCategories)
          ? new Set(storeSettings.pointsEligibleCategories)
          : null
        const eligibleSubtotal = verifiedItems.reduce((sum, vi) => {
          if (!eligibleSet || eligibleSet.has(vi.seasonType)) {
            return sum + vi.price * vi.quantity
          }
          return sum
        }, 0)
        const categoryCapTwd = Math.floor(eligibleSubtotal * (storeSettings.pointsMaxDiscountPercent / 100))
        const maxDiscountTwd = Math.min(subtotalAfterCoupon, categoryCapTwd)
        const maxUsablePoints = Math.min(Math.floor(userPoints / 100) * 100, Math.floor(maxDiscountTwd / 10) * 100)
        const requestedPoints = Math.max(0, Math.floor(Number(orderDraft.pointsUsed || 0) / 100) * 100)
        const pointsUsed = Math.min(requestedPoints, maxUsablePoints)
        const pointsDiscountTwd = Math.floor(pointsUsed / 10)

        // 依後台免運門檻設定計算運費
        const isFreeShipping = storeSettings.freeShippingEnabled && subtotal >= storeSettings.freeShippingThreshold
        const shippingFee = isFreeShipping ? 0 : (isCvs ? 60 : 100)
        const totalAmount = Math.max(0, subtotal - couponDiscount - pointsDiscountTwd) + shippingFee

        const cvsBrand = String(orderDraft.logisticsSubType || '7-11').trim() === '全家' ? '全家' : '7-11'
        const formattedAddress = isCvs
          ? `[${cvsBrand}] ${String(orderDraft.storeName).trim()} (${String(orderDraft.storeId).trim()})${orderDraft.storeAddress ? ` - ${String(orderDraft.storeAddress).trim()}` : ''}`
          : orderDraft.shippingAddress

        await client.query(
          `INSERT INTO orders
           (order_id, user_id, customer_name, recipient_name, phone, email, status,
            subtotal, user_coupon_id, coupon_discount, points_used, shipping_fee, total_amount,
            payment_method, payment_status, shipping_method, shipping_address,
            logistics_subtype, store_id, store_name, store_address, shipping_status)
           VALUES ($1, $2, $3, $4, $5, $6, '待付款', $7, $8, $9, $10, $11, $12, 'LINE Pay', 'UNPAID', $13, $14,
                   $15, $16, $17, $18, 'UNCREATED')`,
          [
            finalOrderId,
            authUser?.id || null,
            orderDraft.recipientName,
            orderDraft.recipientName,
            orderDraft.phone,
            orderDraft.email,
            subtotal,
            verifiedCouponInstanceId,
            couponDiscount,
            pointsUsed,
            shippingFee,
            totalAmount,
            isCvs ? 'CVS' : 'HOME',
            formattedAddress,
            isCvs ? cvsBrand : null,
            isCvs ? String(orderDraft.storeId).trim() : null,
            isCvs ? String(orderDraft.storeName).trim() : null,
            isCvs ? String(orderDraft.storeAddress || '').trim() : null
          ]
        )

        for (const vi of verifiedItems) {
          await client.query(
            `INSERT INTO order_items (order_id, product_id, sku_id, name, color, size, price, cost, quantity, image)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [finalOrderId, vi.productId, vi.skuId, vi.name, vi.color, vi.size, vi.price, vi.cost, vi.quantity, vi.image]
          )
        }

        if (authUser?.id) {
          await client.query(`DELETE FROM cart_items WHERE user_id = $1 AND selected = TRUE`, [authUser.id])
        }

        const lineProducts = verifiedItems.map(vi => ({
          id: String(vi.productId),
          name: `${vi.name} (${vi.color}/${vi.size})`,
          quantity: vi.quantity,
          price: vi.price
        }))
        if (shippingFee > 0) {
          lineProducts.push({ id: 'SHIPPING', name: '物流運費', quantity: 1, price: shippingFee })
        }
        if (couponDiscount + pointsDiscountTwd > 0) {
          lineProducts.push({ id: 'DISCOUNT', name: '優惠券與點數折抵', quantity: 1, price: -(couponDiscount + pointsDiscountTwd) })
        }

        return {
          totalAmount,
          packages: [{ id: 'PKG-' + finalOrderId, amount: totalAmount, name: 'M&D SELECT 選品訂單', products: lineProducts }]
        }
      })

      finalAmount = dbResult.totalAmount
      packages = dbResult.packages
    }

    const cancelUrl = returnTo === 'profile'
      ? `${safeOriginUrl}/profile?canceled=1`
      : `${safeOriginUrl}/checkout?canceled=1`

    const uri = '/v3/payments/request'
    const nonce = crypto.randomUUID()
    const requestBody = {
      amount: finalAmount,
      currency: 'TWD',
      orderId: linePayOrderId,
      packages,
      redirectUrls: {
        confirmUrl: `${safeOriginUrl}/order-success?orderId=${encodeURIComponent(finalOrderId)}&amount=${finalAmount}`,
        cancelUrl
      }
    }

    const bodyString = JSON.stringify(requestBody)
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

    if (data.returnCode === '0000' && data.info?.paymentUrl?.web) {
      if (orderDraft || retryOrderId) {
        await withTransaction(async (client) => {
          await client.query(
            `INSERT INTO payment_transactions (order_id, provider, transaction_id, amount, status, return_code, return_message, raw_response)
             VALUES ($1, 'LINE_PAY', $2, $3, 'REQUESTED', $4, $5, $6::jsonb)`,
            [finalOrderId, String(data.info.transactionId), finalAmount, data.returnCode, data.returnMessage, JSON.stringify(data)]
          )
        })
      }

      return res.status(200).json({
        success: true,
        paymentUrl: data.info.paymentUrl.web,
        transactionId: String(data.info.transactionId)
      })
    }

    return res.status(400).json({
      success: false,
      returnCode: data.returnCode,
      message: data.returnMessage || 'LINE Pay 請求失敗'
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message })
  }
}