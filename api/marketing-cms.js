import { query, withTransaction, verifyAuth, getClientIp, writeAuditLog, ensureStoreSettingsTable, getStoreSettings, ensureVipTierColumns } from './_lib/db.js'

const DEFAULT_HOME_SECTIONS = [
  { id: 'hero-banner', name: '首頁主輪播圖文 (Hero Banner)', visible: true },
  { id: 'featured-recommendation', name: '熱門排行與當季新品專區 (Hot & Seasonal New)', visible: true }
]

function normalizeHomeSections(raw) {
  const inputMap = new Map()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object' && item.id) {
        inputMap.set(String(item.id), item)
      }
    }
  }
  return DEFAULT_HOME_SECTIONS.map((def) => {
    const matched = inputMap.get(def.id)
    return {
      id: def.id,
      name: def.name,
      visible: matched ? matched.visible !== false : def.visible
    }
  })
}

async function ensureHomeSectionsColumn(executor = { query }) {
  await ensureStoreSettingsTable(executor)
  await executor.query(`
    ALTER TABLE store_settings
    ADD COLUMN IF NOT EXISTS home_sections JSONB DEFAULT NULL
  `)
}

function buildCategoryTree(rows) {
  const primaries = rows.filter(r => r.level === 1)
  return primaries.map(p => {
    const groups = rows.filter(r => r.level === 2 && r.parent_id === p.id)
    return {
      id: p.id,
      name: p.name,
      subcategories: groups.map(g => ({
        id: g.id,
        name: g.name,
        items: rows.filter(r => r.level === 3 && r.parent_id === g.id).map(i => i.name)
      }))
    }
  })
}

export default async function handler(req, res) {
  try {
    const authUser = verifyAuth(req)
    const resource = req.query.resource || req.body?.resource

    // GET：一次載入所有前台/後台行銷與 CMS 設定
    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120, stale-while-revalidate=300')
      const [bannersRes, catsRes, tiersRes, couponsRes, rulesRes, storeSettings] = await Promise.all([
        query(`SELECT * FROM cms_banners ORDER BY sort_order ASC, id ASC`),
        query(`SELECT * FROM categories WHERE is_active = TRUE ORDER BY level ASC, sort_order ASC, id ASC`),
        query(`SELECT * FROM vip_tiers ORDER BY min_spend ASC`),
        query(`SELECT * FROM coupon_templates ORDER BY created_at DESC`),
        query(`SELECT * FROM auto_dispatch_rules ORDER BY created_at DESC`),
        getStoreSettings()
      ])

      let resolvedHomeSections = storeSettings?.homeSections
      if (!Array.isArray(resolvedHomeSections)) {
        try {
          await ensureHomeSectionsColumn()
          const secRes = await query(`SELECT home_sections FROM store_settings WHERE id = 1 LIMIT 1`)
          resolvedHomeSections = normalizeHomeSections(secRes.rows[0]?.home_sections)
        } catch {
          resolvedHomeSections = normalizeHomeSections(null)
        }
      }

      return res.status(200).json({
        success: true,
        storeSettings: {
          ...storeSettings,
          homeSections: normalizeHomeSections(resolvedHomeSections)
        },
        banners: bannersRes.rows.map(b => ({
          id: b.id,
          tag: b.tag || '',
          title: b.title,
          subtitle: b.subtitle || '',
          buttonText: b.button_text,
          linkType: b.link_type,
          linkUrl: b.link_url,
          image: b.image,
          sortOrder: b.sort_order,
          isExternal: b.is_external,
          isActive: b.is_active
        })),
        categoryTree: buildCategoryTree(catsRes.rows),
        vipTiers: tiersRes.rows.map(t => ({
          id: t.id,
          name: t.name,
          minSpend: Number(t.min_spend),
          maintainSpend: Number(t.maintain_spend || 0),
          validityMonths: Number(t.validity_months || 12),
          discountRate: Number(t.discount_rate),
          pointsEarnRate: Number(t.points_earn_rate),
          badgeColor: t.badge_color,
          description: t.description
        })),
        couponTemplates: couponsRes.rows.map(c => ({
          id: c.id,
          code: c.code,
          title: c.title,
          type: c.type,
          value: Number(c.value),
          maxDiscount: Number(c.max_discount),
          minSpend: Number(c.min_spend),
          expiryDate: c.expiry_date ? c.expiry_date.toISOString().slice(0, 10) : '',
          isActive: c.is_active,
          description: c.description
        })),
        autoDispatchRules: rulesRes.rows.map(r => ({
          id: r.id,
          name: r.name,
          targetGroup: r.target_group,
          scheduleType: r.schedule_type,
          specificDate: r.specific_date ? r.specific_date.toISOString().slice(0, 10) : '',
          couponCode: r.coupon_code,
          isActive: r.is_active
        }))
      })
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')

    if (!authUser || authUser.role !== 'ADMIN') {
      return res.status(403).json({ success: false, message: '僅限管理員操作' })
    }

    // 商店促銷規則設定（免運門檻、紅利折抵上限 % 與可折抵商品類別）
    if (resource === 'store-settings' && (req.method === 'POST' || req.method === 'PUT')) {
      const s = req.body || {}
      const freeShippingEnabled = s.freeShippingEnabled !== false
      const freeShippingThreshold = Math.max(0, Math.round(Number(s.freeShippingThreshold ?? 1500)))
      const pointsMaxDiscountPercent = Math.min(100, Math.max(0, Math.round(Number(s.pointsMaxDiscountPercent ?? 50))))
      const pointsEligibleCategories = Array.isArray(s.pointsEligibleCategories)
        ? [...new Set(s.pointsEligibleCategories.map(c => String(c).trim()).filter(Boolean))]
        : null

      await withTransaction(async (client) => {
        await ensureStoreSettingsTable(client)
        await client.query(
          `INSERT INTO store_settings
           (id, free_shipping_enabled, free_shipping_threshold, points_max_discount_percent, points_eligible_categories, updated_at)
           VALUES (1, $1, $2, $3, $4::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE
           SET free_shipping_enabled = EXCLUDED.free_shipping_enabled,
               free_shipping_threshold = EXCLUDED.free_shipping_threshold,
               points_max_discount_percent = EXCLUDED.points_max_discount_percent,
               points_eligible_categories = EXCLUDED.points_eligible_categories,
               updated_at = NOW()`,
          [
            freeShippingEnabled,
            freeShippingThreshold,
            pointsMaxDiscountPercent,
            pointsEligibleCategories ? JSON.stringify(pointsEligibleCategories) : null
          ]
        )

        const shippingDesc = freeShippingEnabled ? `滿 NT$${freeShippingThreshold} 免運` : '未啟用免運'
        const catDesc = pointsEligibleCategories === null
          ? '全類別'
          : (pointsEligibleCategories.length > 0 ? pointsEligibleCategories.join('、') : '未開放任何類別')
        await writeAuditLog(client, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '更新免運與紅利折抵規則',
          detail: `免運：${shippingDesc}；紅利上限：${pointsMaxDiscountPercent}%；適用類別：${catDesc}`
        })
      })

      const updatedSettings = await getStoreSettings()
      return res.status(200).json({
        success: true,
        storeSettings: updatedSettings
      })
    }

    // 首頁版面區塊開關設定
    if (resource === 'home-sections' && (req.method === 'POST' || req.method === 'PUT')) {
      const normalized = normalizeHomeSections(req.body?.homeSections)
      await withTransaction(async (client) => {
        await ensureHomeSectionsColumn(client)
        await client.query(
          `UPDATE store_settings SET home_sections = $1::jsonb, updated_at = NOW() WHERE id = 1`,
          [JSON.stringify(normalized)]
        )
        const summary = normalized.map(s => `${s.id}:${s.visible ? '顯示' : '隱藏'}`).join('、')
        await writeAuditLog(client, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '更新首頁版面區塊開關',
          detail: summary
        })
      })
      return res.status(200).json({
        success: true,
        homeSections: normalized
      })
    }

    // VIP 階級 CRUD
    if (resource === 'vip-tier') {
      if (req.method === 'POST' || req.method === 'PUT') {
        await ensureVipTierColumns()
        const t = req.body
        const id = (t.id || 'TIER_' + Date.now()).trim().toUpperCase()
        const maintainSpend = Math.max(0, Math.round(Number(t.maintainSpend || 0)))
        const validityMonths = Math.max(1, Math.round(Number(t.validityMonths || 12)))
        await query(
          `INSERT INTO vip_tiers (id, name, min_spend, maintain_spend, validity_months, discount_rate, points_earn_rate, badge_color, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE
           SET name = EXCLUDED.name, min_spend = EXCLUDED.min_spend,
               maintain_spend = EXCLUDED.maintain_spend, validity_months = EXCLUDED.validity_months,
               discount_rate = EXCLUDED.discount_rate, points_earn_rate = EXCLUDED.points_earn_rate,
               badge_color = EXCLUDED.badge_color, description = EXCLUDED.description`,
          [id, t.name, Number(t.minSpend || 0), maintainSpend, validityMonths, Number(t.discountRate || 1), Number(t.pointsEarnRate ?? 100), t.badgeColor || 'bg-secondary-subtle text-secondary', t.description || '']
        )
        return res.status(200).json({ success: true })
      }
      if (req.method === 'DELETE') {
        await query(`DELETE FROM vip_tiers WHERE id = $1`, [req.query.id || req.body?.id])
        return res.status(200).json({ success: true })
      }
    }

    // 優惠券模板 CRUD
    if (resource === 'coupon') {
      if (req.method === 'POST' || req.method === 'PUT') {
        const c = req.body || {}
        const id = String(c.id || 'CPN-' + Date.now().toString().slice(-5)).trim()
        const cleanCode = String(c.code || '').trim().toUpperCase()
        const cleanTitle = String(c.title || '').trim()
        if (!cleanCode || !cleanTitle) {
          return res.status(400).json({ success: false, message: '請填寫優惠代碼與優惠券標題' })
        }

        const dupCode = await query(
          `SELECT id FROM coupon_templates WHERE UPPER(code) = $1 AND id <> $2 LIMIT 1`,
          [cleanCode, id]
        )
        if (dupCode.rows.length > 0) {
          return res.status(409).json({ success: false, message: `優惠代碼【${cleanCode}】已存在，請使用其他代碼` })
        }

        const saved = await withTransaction(async (client) => {
          const upsertRes = await client.query(
            `INSERT INTO coupon_templates (id, code, title, type, value, max_discount, min_spend, expiry_date, is_active, description)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO UPDATE
             SET code = EXCLUDED.code, title = EXCLUDED.title, type = EXCLUDED.type, value = EXCLUDED.value,
                 max_discount = EXCLUDED.max_discount, min_spend = EXCLUDED.min_spend,
                 expiry_date = EXCLUDED.expiry_date, is_active = EXCLUDED.is_active, description = EXCLUDED.description
             RETURNING *`,
            [
              id,
              cleanCode,
              cleanTitle,
              c.type || 'FIXED',
              Number(c.value || 0),
              c.type === 'PERCENT' ? Math.max(0, Number(c.maxDiscount || 0)) : 0,
              Math.max(0, Number(c.minSpend || 0)),
              c.expiryDate,
              c.isActive !== false,
              c.description || `${cleanTitle} 專屬優惠`
            ]
          )
          await writeAuditLog(client, {
            operator: authUser.name,
            ip: getClientIp(req),
            action: req.method === 'PUT' ? '編輯優惠券模板' : '新增優惠券模板',
            detail: `${req.method === 'PUT' ? '更新' : '建立'}優惠券【${cleanCode} - ${cleanTitle}】`
          })
          return upsertRes.rows[0]
        })

        return res.status(200).json({
          success: true,
          id,
          coupon: {
            id: saved.id,
            code: saved.code,
            title: saved.title,
            type: saved.type,
            value: Number(saved.value),
            maxDiscount: Number(saved.max_discount),
            minSpend: Number(saved.min_spend),
            expiryDate: saved.expiry_date ? saved.expiry_date.toISOString().slice(0, 10) : '',
            isActive: saved.is_active,
            description: saved.description
          }
        })
      }
      if (req.method === 'DELETE') {
        const targetId = String(req.query.id || req.body?.id || '').trim()
        if (!targetId) {
          return res.status(400).json({ success: false, message: '缺少優惠券 ID' })
        }
        await withTransaction(async (client) => {
          const existing = await client.query(`SELECT id, code, title FROM coupon_templates WHERE id = $1 LIMIT 1`, [targetId])
          await client.query(`UPDATE user_coupons SET template_id = NULL WHERE template_id = $1`, [targetId])
          await client.query(`DELETE FROM coupon_templates WHERE id = $1`, [targetId])
          const cpn = existing.rows[0]
          await writeAuditLog(client, {
            operator: authUser.name,
            ip: getClientIp(req),
            action: '刪除優惠券模板',
            detail: cpn ? `刪除優惠券【${cpn.code} - ${cpn.title}】` : `刪除優惠券 ID: ${targetId}`
          })
        })
        return res.status(200).json({ success: true })
      }
    }

    // 自動發券規則 CRUD
    if (resource === 'rule') {
      if (req.method === 'POST') {
        const r = req.body
        const id = 'RULE-' + Date.now().toString().slice(-6)
        await query(
          `INSERT INTO auto_dispatch_rules (id, name, target_group, schedule_type, specific_date, coupon_code, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
          [id, r.name, r.targetGroup, r.scheduleType, r.specificDate || null, r.couponCode]
        )
        return res.status(201).json({ success: true, id })
      }
      if (req.method === 'DELETE') {
        await query(`DELETE FROM auto_dispatch_rules WHERE id = $1`, [req.query.id || req.body?.id])
        return res.status(200).json({ success: true })
      }
    }

    // CMS 首頁 Banner CRUD
    if (resource === 'banner') {
      if (req.method === 'POST') {
        const b = req.body
        const { rows } = await query(
          `INSERT INTO cms_banners (tag, title, subtitle, button_text, link_type, link_url, image, sort_order, is_external, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [b.tag || '', b.title, b.subtitle || '', b.buttonText || '探索新品', b.linkType || 'category', b.linkUrl, b.image, Number(b.sortOrder || 1), Boolean(b.isExternal), b.isActive !== false]
        )
        return res.status(201).json({ success: true, id: rows[0].id })
      }
      if (req.method === 'PUT') {
        const b = req.body
        await query(
          `UPDATE cms_banners
           SET tag = $2, title = $3, subtitle = $4, button_text = $5, link_type = $6,
               link_url = $7, image = $8, sort_order = $9, is_external = $10, is_active = $11
           WHERE id = $1`,
          [Number(b.id), b.tag || '', b.title, b.subtitle || '', b.buttonText || '探索新品', b.linkType || 'category', b.linkUrl, b.image, Number(b.sortOrder || 1), Boolean(b.isExternal), b.isActive !== false]
        )
        return res.status(200).json({ success: true })
      }
      if (req.method === 'DELETE') {
        await query(`DELETE FROM cms_banners WHERE id = $1`, [Number(req.query.id || req.body?.id)])
        return res.status(200).json({ success: true })
      }
    }

    // CMS 主分類排序更新
    if (resource === 'category-order' && (req.method === 'POST' || req.method === 'PUT')) {
      const orderedIds = Array.isArray(req.body?.orderedIds)
        ? req.body.orderedIds.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0)
        : []
      if (orderedIds.length === 0) {
        return res.status(400).json({ success: false, message: '缺少有效的分類排序資料' })
      }
      await withTransaction(async (client) => {
        for (let i = 0; i < orderedIds.length; i++) {
          await client.query(
            `UPDATE categories SET sort_order = $2 WHERE id = $1 AND level = 1`,
            [orderedIds[i], i + 1]
          )
        }
        await writeAuditLog(client, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '更新導覽主分類排序',
          detail: `更新主分類順序 IDs: ${orderedIds.join(', ')}`
        })
      })
      return res.status(200).json({ success: true })
    }

    // CMS 分類樹儲存（整棵主分類取代更新）
    if (resource === 'category' && (req.method === 'POST' || req.method === 'PUT')) {
      const { id, name, subcategories = [] } = req.body
      await withTransaction(async (client) => {
        let sortOrder = 1
        if (id) {
          const prevRes = await client.query(`SELECT sort_order FROM categories WHERE id = $1 LIMIT 1`, [Number(id)])
          if (prevRes.rows[0]?.sort_order != null) {
            sortOrder = Number(prevRes.rows[0].sort_order)
          }
          await client.query(`DELETE FROM categories WHERE id = $1`, [Number(id)])
        } else {
          const maxRes = await client.query(`SELECT COALESCE(MAX(sort_order), 0)::int AS max_order FROM categories WHERE level = 1`)
          sortOrder = Number(maxRes.rows[0]?.max_order || 0) + 1
        }
        const pRes = await client.query(
          `INSERT INTO categories (parent_id, level, name, sort_order) VALUES (NULL, 1, $1, $2) RETURNING id`,
          [name, sortOrder]
        )
        const primaryId = pRes.rows[0].id
        for (let i = 0; i < subcategories.length; i++) {
          const g = subcategories[i]
          const gRes = await client.query(
            `INSERT INTO categories (parent_id, level, name, sort_order) VALUES ($1, 2, $2, $3) RETURNING id`,
            [primaryId, g.name || '精選分類', i + 1]
          )
          const groupId = gRes.rows[0].id
          for (let j = 0; j < (g.items || []).length; j++) {
            await client.query(
              `INSERT INTO categories (parent_id, level, name, sort_order) VALUES ($1, 3, $2, $3)`,
              [groupId, g.items[j], j + 1]
            )
          }
        }
        await writeAuditLog(client, {
          operator: authUser.name,
          ip: getClientIp(req),
          action: '更新導覽分類樹',
          detail: `更新主分類【${name}】`
        })
      })
      return res.status(200).json({ success: true })
    }

    if (resource === 'category' && req.method === 'DELETE') {
      await query(`DELETE FROM categories WHERE id = $1`, [Number(req.query.id || req.body?.id)])
      return res.status(200).json({ success: true })
    }

    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message })
  }
}