import { pool, query, withTransaction, verifyAuth, getClientIp, writeAuditLog, ensureProductsSeasonColumn } from './_lib/db.js'

export default async function handler(req, res) {
  try {
    const authUser = verifyAuth(req)
    const action = req.query.action || req.body?.action

    // GET：讀取全部商品（含多圖、SKU 明細）與評價
    if (req.method === 'GET') {
      const isAdminUser = authUser?.role === 'ADMIN'
      if (isAdminUser) {
        res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate')
      } else {
        res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120, stale-while-revalidate=300')
      }

      const runGetQueries = () => Promise.all([
        query(`SELECT id, name, category, season_type, subcategory, price, original_price, cost, sales_count, tag, cover_image, description, is_published, is_hot_ranking, is_seasonal_new, featured_order FROM products ORDER BY featured_order ASC, id DESC`),
        query(`SELECT product_id, image_url FROM product_images ORDER BY sort_order ASC, id ASC`),
        query(`SELECT sku_id, product_id, color, size, stock FROM product_skus ORDER BY sku_id ASC`),
        query(`SELECT id, order_id, product_id, user_name, rating, content, images_json, created_at FROM product_reviews ORDER BY created_at DESC`)
      ])

      let prodRes, imgRes, skuRes, revRes
      try {
        ;[prodRes, imgRes, skuRes, revRes] = await runGetQueries()
      } catch (err) {
        if (err?.code === '42703') {
          await ensureProductsSeasonColumn()
          ;[prodRes, imgRes, skuRes, revRes] = await runGetQueries()
        } else {
          throw err
        }
      }

      const imagesMap = {}
      for (const img of imgRes.rows) {
        if (!imagesMap[img.product_id]) imagesMap[img.product_id] = []
        imagesMap[img.product_id].push(img.image_url)
      }

      const skusMap = {}
      for (const s of skuRes.rows) {
        if (!skusMap[s.product_id]) skusMap[s.product_id] = []
        skusMap[s.product_id].push({
          skuId: s.sku_id,
          color: s.color,
          size: s.size,
          stock: Number(s.stock)
        })
      }

      const products = prodRes.rows.map(p => ({
        id: Number(p.id),
        name: p.name,
        category: p.category,
        seasonType: p.season_type || 'NEW',
        subcategory: p.subcategory || '',
        price: Number(p.price),
        originalPrice: p.original_price != null ? Number(p.original_price) : Number(p.price),
        ...(isAdminUser ? { cost: Number(p.cost) } : {}),
        salesCount: Number(p.sales_count || 0),
        tag: p.tag || '',
        image: p.cover_image || '',
        images: imagesMap[p.id]?.length ? imagesMap[p.id] : (p.cover_image ? [p.cover_image] : []),
        description: p.description || '',
        isPublished: p.is_published,
        isHotRanking: p.is_hot_ranking,
        isSeasonalNew: p.is_seasonal_new,
        featuredOrder: Number(p.featured_order || 99),
        skus: skusMap[p.id] || []
      }))

      const reviews = revRes.rows.map(r => ({
        id: r.id,
        orderId: r.order_id,
        productId: Number(r.product_id),
        userName: r.user_name,
        rating: Number(r.rating),
        content: r.content,
        images: Array.isArray(r.images_json) ? r.images_json : [],
        createdAt: r.created_at ? r.created_at.toISOString().slice(0, 16).replace('T', ' ') : ''
      }))

      return res.status(200).json({ success: true, products, reviews })
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')

    // POST：新增商品評價 或 管理員新增商品
    if (req.method === 'POST') {
      if (action === 'add-review') {
        if (!authUser) return res.status(401).json({ success: false, message: '請先登入會員再發表評價' })
        const { orderId, productId, userName, rating, content, images = [] } = req.body || {}
        const numericProductId = Number(productId)
        if (!Number.isInteger(numericProductId) || numericProductId <= 0) {
          return res.status(400).json({ success: false, message: '無效的商品編號' })
        }
        const safeRating = Math.min(5, Math.max(1, Math.round(Number(rating) || 5)))
        const safeContent = String(content || '').trim().slice(0, 1000)
        if (!safeContent) {
          return res.status(400).json({ success: false, message: '請填寫商品評價內容' })
        }
        const safeImages = Array.isArray(images)
          ? images.filter(u => typeof u === 'string' && u.trim()).slice(0, 6)
          : []
        const revId = 'REV-' + Date.now().toString().slice(-6)
        await withTransaction(async (client) => {
          let verifiedOrderId = null
          if (orderId) {
            const ownOrder = await client.query(
              `SELECT id FROM orders WHERE id = $1 AND user_id = $2 LIMIT 1`,
              [String(orderId), authUser.id]
            )
            if (ownOrder.rows.length === 0) {
              throw Object.assign(new Error('無權對此訂單發表評價'), { statusCode: 403 })
            }
            verifiedOrderId = ownOrder.rows[0].id
          }
          await client.query(
            `INSERT INTO product_reviews (id, order_id, product_id, user_id, user_name, rating, content, images_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
            [revId, verifiedOrderId, numericProductId, authUser.id, String(userName || authUser.name || '認證會員').slice(0, 50), safeRating, safeContent, JSON.stringify(safeImages)]
          )
          if (verifiedOrderId) {
            await client.query(
              `UPDATE order_items SET reviewed = TRUE WHERE order_id = $1 AND product_id = $2`,
              [verifiedOrderId, numericProductId]
            )
          }
        })
        return res.status(201).json({ success: true, id: revId, message: '評價已成功發布！' })
      }

      if (!authUser || authUser.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: '僅限管理員操作' })
      }

      const p = req.body
      const createdId = await withTransaction(async (client) => {
        await ensureProductsSeasonColumn(client)
        const cover = Array.isArray(p.images) ? (p.images.filter(Boolean)[0] || '') : (p.image || '')
        const totalStock = (p.skus || []).reduce((sum, s) => sum + Number(s.stock || 0), 0)
        const isPublished = p.isPublished !== false && totalStock > 0

        const { rows } = await client.query(
          `INSERT INTO products (name, category, subcategory, price, original_price, cost, tag, cover_image, description, is_published, is_hot_ranking, is_seasonal_new, featured_order, season_type)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
          [p.name, p.category, p.subcategory || null, Number(p.price), p.originalPrice != null && Number(p.originalPrice) > 0 ? Math.round(Number(p.originalPrice)) : Math.round(Number(p.price)), Number(p.cost || 0), p.tag || null, cover, p.description || '', isPublished, Boolean(p.isHotRanking), Boolean(p.isSeasonalNew), Number(p.featuredOrder || 99), p.seasonType === 'OFF_SEASON' ? 'OFF_SEASON' : 'NEW']
        )
        const newId = rows[0].id

        const imgList = Array.isArray(p.images) ? p.images.filter(Boolean) : (cover ? [cover] : [])
        for (let i = 0; i < imgList.length; i++) {
          await client.query(
            `INSERT INTO product_images (product_id, image_url, is_cover, sort_order) VALUES ($1, $2, $3, $4)`,
            [newId, imgList[i], i === 0, i]
          )
        }

        for (let i = 0; i < (p.skus || []).length; i++) {
          const s = p.skus[i]
          const skuId = s.skuId || `SKU-${newId}-${Date.now().toString().slice(-3)}${i}`
          await client.query(
            `INSERT INTO product_skus (sku_id, product_id, color, size, stock) VALUES ($1, $2, $3, $4, $5)`,
            [skuId, newId, s.color, s.size, Math.max(0, Number(s.stock || 0))]
          )
        }

        await writeAuditLog(client, {
          actor: authUser.name,
          role: authUser.role,
          ip: getClientIp(req),
          action: '新增商品',
          target: String(newId),
          details: `新增商品【${p.name}】（售價 NT$ ${p.price}，成本 NT$ ${p.cost || 0}）`
        })
        return newId
      })

      return res.status(201).json({ success: true, id: Number(createdId) })
    }

    // PUT：管理員編輯商品、上下架或切換首頁精選
    if (req.method === 'PUT') {
      if (!authUser || authUser.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: '僅限管理員操作' })
      }
      const p = req.body
      const prodId = Number(p.id)
      if (!Number.isFinite(prodId) || prodId <= 0) {
        return res.status(400).json({ success: false, message: '無效的商品編號' })
      }

      await withTransaction(async (client) => {
        await ensureProductsSeasonColumn(client)
        if (action === 'toggle-featured') {
          const col = p.field === 'isHotRanking' ? 'is_hot_ranking' : 'is_seasonal_new'
          await client.query(`UPDATE products SET ${col} = NOT ${col} WHERE id = $1`, [prodId])
          return
        }

        const cover = Array.isArray(p.images) ? (p.images.filter(Boolean)[0] || '') : (p.image || '')
        const totalStock = Array.isArray(p.skus)
          ? p.skus.reduce((sum, s) => sum + Number(s.stock || 0), 0)
          : 1
        const isPublished = p.isPublished !== false && totalStock > 0

        await client.query(
          `UPDATE products
           SET name = $2, category = $3, subcategory = $4, price = $5, original_price = $6, cost = $7,
               tag = $8, cover_image = $9, description = $10, is_published = $11,
               is_hot_ranking = COALESCE($12, is_hot_ranking),
               is_seasonal_new = COALESCE($13, is_seasonal_new),
               featured_order = COALESCE($14, featured_order),
               season_type = COALESCE($15, season_type)
           WHERE id = $1`,
          [prodId, p.name, p.category, p.subcategory || null, Number(p.price), p.originalPrice != null && Number(p.originalPrice) > 0 ? Math.round(Number(p.originalPrice)) : Math.round(Number(p.price)), Number(p.cost || 0), p.tag || null, cover, p.description || '', isPublished, p.isHotRanking ?? null, p.isSeasonalNew ?? null, p.featuredOrder ?? null, p.seasonType ?? null]
        )

        if (Array.isArray(p.images)) {
          const cleanImages = p.images.filter(Boolean)
          await client.query(`DELETE FROM product_images WHERE product_id = $1`, [prodId])
          for (let i = 0; i < cleanImages.length; i++) {
            await client.query(
              `INSERT INTO product_images (product_id, image_url, is_cover, sort_order) VALUES ($1, $2, $3, $4)`,
              [prodId, cleanImages[i], i === 0, i]
            )
          }
        }

        if (Array.isArray(p.skus)) {
          const incomingIds = p.skus.map(s => s.skuId).filter(Boolean)
          if (incomingIds.length > 0) {
            await client.query(
              `DELETE FROM product_skus WHERE product_id = $1 AND NOT (sku_id = ANY($2::varchar[]))`,
              [prodId, incomingIds]
            )
          }
          for (let i = 0; i < p.skus.length; i++) {
            const s = p.skus[i]
            const skuId = s.skuId || `SKU-${prodId}-${Date.now().toString().slice(-3)}${i}`
            await client.query(
              `INSERT INTO product_skus (sku_id, product_id, color, size, stock)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (sku_id) DO UPDATE
               SET color = EXCLUDED.color, size = EXCLUDED.size, stock = EXCLUDED.stock`,
              [skuId, prodId, s.color, s.size, Math.max(0, Number(s.stock || 0))]
            )
          }
        }

        await writeAuditLog(client, {
          actor: authUser.name,
          role: authUser.role,
          ip: getClientIp(req),
          action: '更新商品資料',
          target: String(prodId),
          details: `更新商品 #${prodId}【${p.name}】與規格庫存`
        })
      })

      return res.status(200).json({ success: true, message: '商品已更新' })
    }

    // DELETE：永久刪除商品
    if (req.method === 'DELETE') {
      if (!authUser || authUser.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: '僅限管理員操作' })
      }
      const prodId = Number(req.query.id || req.body?.id)
      await query(`DELETE FROM products WHERE id = $1`, [prodId])
      await writeAuditLog(pool, {
        actor: authUser.name,
        role: authUser.role,
        ip: getClientIp(req),
        action: '永久刪除商品',
        target: String(prodId),
        details: `刪除商品 ID #${prodId}`
      })
      return res.status(200).json({ success: true })
    }

    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  } catch (err) {
    return res.status(err?.statusCode || 500).json({ success: false, message: err.message })
  }
}