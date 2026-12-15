import { AsyncLocalStorage } from 'node:async_hooks'
import pg from 'pg'
import jwt from 'jsonwebtoken'

const { Pool } = pg
const globalForPg = globalThis
const cfPoolStorage = new AsyncLocalStorage()
const cfEnvStorage = new AsyncLocalStorage()

const createPool = (max = 10) => {
  const cfEnv = cfEnvStorage.getStore()
  const connStr = cfEnv?.HYPERDRIVE?.connectionString || process.env.DATABASE_URL
  const isHyperdrive = Boolean(cfEnv?.HYPERDRIVE?.connectionString) || process.env.CF_HYPERDRIVE === '1'
  return new Pool({
    connectionString: connStr,
    ssl: isHyperdrive || connStr?.includes('localhost') ? false : { rejectUnauthorized: false },
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 20000,
    keepAlive: true
  })
}

export function getPool() {
  const reqPool = cfPoolStorage.getStore()
  if (reqPool) return reqPool
  return globalForPg.__mdPgPool || (globalForPg.__mdPgPool = createPool(10))
}

export async function runWithCfRequestPool(fn, context) {
  return await cfEnvStorage.run(context?.env || {}, async () => {
    const reqPool = createPool(3)
    try {
      return await cfPoolStorage.run(reqPool, fn)
    } finally {
      const cleanup = reqPool.end().catch(() => {})
      if (context && typeof context.waitUntil === 'function') {
        context.waitUntil(cleanup)
      } else {
        await cleanup
      }
    }
  })
}

export const pool = new Proxy(
  {},
  {
    get(_target, prop) {
      const active = getPool()
      const val = active[prop]
      return typeof val === 'function' ? val.bind(active) : val
    }
  }
)

const ensureCache = globalForPg.__mdEnsureCache || (globalForPg.__mdEnsureCache = {})

const getJwtSecret = () => {
  const cfEnv = cfEnvStorage.getStore()
  const secret = String(cfEnv?.JWT_SECRET || process.env.JWT_SECRET || '').trim()
  if (secret) return secret
  const isProd =
    process.env.NODE_ENV === 'production' ||
    Boolean(cfEnv?.HYPERDRIVE?.connectionString) ||
    process.env.CF_HYPERDRIVE === '1' ||
    globalThis.navigator?.userAgent === 'Cloudflare-Workers'
  if (isProd) {
    throw new Error('[Security] 正式環境未設定 JWT_SECRET 環境變數')
  }
  return 'md-select-dev-secret-local-only'
}
const SESSION_TTL = '15m'

export const query = (text, params = []) => getPool().query(text, params)

export async function withTransaction(callback) {
  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

export function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    getJwtSecret(),
    { expiresIn: SESSION_TTL, algorithm: 'HS256' }
  )
}

export function verifyAuth(req) {
  const authHeader = req.headers.authorization || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (!token) return null
  try {
    return jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] })
  } catch {
    return null
  }
}

export function getClientIp(req) {
  const fwd = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']
  if (fwd) return String(fwd).split(',')[0].trim()
  return req.socket?.remoteAddress || '127.0.0.1'
}

export async function writeAuditLog(_executor, { actor = '系統', role = 'SYSTEM', action = '', target = '', details = '', ip = '' }) {
  try {
    await getPool().query(
      `INSERT INTO audit_logs (actor, role, action, target, details, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor, role, action, target, details, ip]
    )
  } catch (err) {
    console.error('[AuditLog Write Error]:', err.message)
  }
}

export const DEFAULT_HOME_SECTIONS = [
  { id: 'hero-banner', name: '首頁主輪播圖文 (Hero Banner)', visible: true },
  { id: 'featured-recommendation', name: '熱門排行與當季新品專區 (Hot & Seasonal New)', visible: true }
]

export function normalizeHomeSections(raw) {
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

export async function ensureStoreSettingsTable(executor = getPool()) {
  if (ensureCache.storeSettings) return
  await executor.query(`
    CREATE TABLE IF NOT EXISTS store_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      free_shipping_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      free_shipping_threshold INTEGER NOT NULL DEFAULT 1500,
      points_max_discount_percent INTEGER NOT NULL DEFAULT 50,
      points_eligible_categories JSONB DEFAULT NULL,
      home_sections JSONB DEFAULT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `)
  await executor.query(`
    ALTER TABLE store_settings
    ADD COLUMN IF NOT EXISTS home_sections JSONB DEFAULT NULL
  `)
  await executor.query(`
    INSERT INTO store_settings (id, free_shipping_enabled, free_shipping_threshold, points_max_discount_percent, points_eligible_categories, home_sections)
    VALUES (1, TRUE, 1500, 50, NULL, NULL)
    ON CONFLICT (id) DO NOTHING
  `)
  ensureCache.storeSettings = true
}

export async function getStoreSettings(executor = getPool()) {
  await ensureStoreSettingsTable(executor)
  const { rows } = await executor.query(`SELECT * FROM store_settings WHERE id = 1 LIMIT 1`)
  const row = rows[0] || {}
  return {
    freeShippingEnabled: row.free_shipping_enabled !== false,
    freeShippingThreshold: Number(row.free_shipping_threshold ?? 1500),
    pointsMaxDiscountPercent: Number(row.points_max_discount_percent ?? 50),
    pointsEligibleCategories: Array.isArray(row.points_eligible_categories)
      ? row.points_eligible_categories
      : null,
    homeSections: normalizeHomeSections(row.home_sections)
  }
}

export async function ensureProductsSeasonColumn(executor = getPool()) {
  if (ensureCache.productsSeason) return
  try {
    await executor.query(`
      ALTER TABLE products
      ADD COLUMN IF NOT EXISTS season_type VARCHAR(30) DEFAULT 'NEW',
      ADD COLUMN IF NOT EXISTS original_price INTEGER DEFAULT NULL
    `)
    ensureCache.productsSeason = true
  } catch (err) {
    console.warn('[db] ensureProductsSeasonColumn skipped:', err.message)
  }
}

export async function ensurePointTransactionsTable(executor = getPool()) {
  if (ensureCache.pointTx) return
  await executor.query(`
    CREATE TABLE IF NOT EXISTS point_transactions (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      order_id VARCHAR(64) DEFAULT NULL,
      points INTEGER NOT NULL,
      remaining_points INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `)
  await executor.query(`
    CREATE INDEX IF NOT EXISTS idx_point_tx_user_exp
    ON point_transactions (user_id, expires_at)
  `)
  ensureCache.pointTx = true
}

export async function grantUserPoints(executor, { userId, orderId = null, points }) {
  const pts = Math.max(0, Math.floor(Number(points || 0)))
  if (!userId || pts <= 0) return
  await ensurePointTransactionsTable(executor)
  await executor.query(
    `INSERT INTO point_transactions (user_id, order_id, points, remaining_points, expires_at)
     VALUES ($1, $2, $3, $3, NOW() + INTERVAL '1 year')`,
    [userId, orderId, pts]
  )
}

export async function consumeUserPoints(executor, { userId, points }) {
  let toDeduct = Math.max(0, Math.floor(Number(points || 0)))
  if (!userId || toDeduct <= 0) return
  await ensurePointTransactionsTable(executor)

  const { rows } = await executor.query(
    `SELECT id, remaining_points
     FROM point_transactions
     WHERE user_id = $1 AND remaining_points > 0 AND expires_at > NOW()
     ORDER BY expires_at ASC, id ASC
     FOR UPDATE`,
    [userId]
  )

  for (const row of rows) {
    if (toDeduct <= 0) break
    const avail = Number(row.remaining_points || 0)
    const take = Math.min(avail, toDeduct)
    await executor.query(
      `UPDATE point_transactions SET remaining_points = remaining_points - $2 WHERE id = $1`,
      [row.id, take]
    )
    toDeduct -= take
  }
}

export async function syncAndGetUserPointsSummary(executor, userId, fallbackUserPoints = 0) {
  if (!userId) {
    return { activePoints: 0, expiringPointsInMonth: 0, nearestExpiryDate: '' }
  }

  const legacyPts = Math.max(0, Math.floor(Number(fallbackUserPoints || 0)))
  const summarySql = `
    WITH expired AS (
      UPDATE point_transactions
      SET remaining_points = 0
      WHERE user_id = $1 AND remaining_points > 0 AND expires_at <= NOW()
      RETURNING id
    )
    SELECT
      COUNT(*)::int AS total_cnt,
      COALESCE(SUM(remaining_points) FILTER (WHERE remaining_points > 0 AND expires_at > NOW()), 0)::int AS active_points,
      COALESCE(SUM(remaining_points) FILTER (WHERE remaining_points > 0 AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL '1 month'), 0)::int AS expiring_soon_points,
      MIN(expires_at) FILTER (WHERE remaining_points > 0 AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL '1 month') AS nearest_expiry_at
    FROM point_transactions
    WHERE user_id = $1`

  let sumRes
  try {
    sumRes = await executor.query(summarySql, [userId])
  } catch (err) {
    if (err?.code === '42P01') {
      await ensurePointTransactionsTable(executor)
      sumRes = await executor.query(summarySql, [userId])
    } else {
      throw err
    }
  }

  ensureCache.pointTx = true

  const row = sumRes.rows[0] || {}
  if (Number(row.total_cnt || 0) === 0 && legacyPts > 0) {
    await executor.query(
      `INSERT INTO point_transactions (user_id, order_id, points, remaining_points, expires_at)
       VALUES ($1, 'LEGACY_INIT', $2, $2, NOW() + INTERVAL '1 year')`,
      [userId, legacyPts]
    )
    return { activePoints: legacyPts, expiringPointsInMonth: 0, nearestExpiryDate: '' }
  }

  const activePoints = Number(row.active_points || 0)
  const expiringPointsInMonth = Number(row.expiring_soon_points || 0)
  const nearestExpiryDate = row.nearest_expiry_at
    ? new Date(row.nearest_expiry_at).toISOString().slice(0, 10)
    : ''

  if (activePoints !== legacyPts) {
    await executor.query(`UPDATE users SET points = $2 WHERE id = $1`, [userId, activePoints])
  }

  return { activePoints, expiringPointsInMonth, nearestExpiryDate }
}

export function getCleanLinePaySite() {
  const cfEnv = cfEnvStorage.getStore()
  const raw = String(cfEnv?.LINE_PAY_SITE || process.env.LINE_PAY_SITE || 'https://sandbox-api-pay.line.me').trim()
  const match = raw.match(/https?:\/\/[a-zA-Z0-9.-]+/)
  return match ? match[0] : 'https://sandbox-api-pay.line.me'
}

export async function ensureVipTierColumns(executor = getPool()) {
  if (ensureCache.vipCols) return
  try {
    await executor.query(`
      ALTER TABLE vip_tiers
      ADD COLUMN IF NOT EXISTS maintain_spend INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS validity_months INTEGER NOT NULL DEFAULT 12
    `)
    await executor.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS cycle_spent INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS vip_tier_started_at TIMESTAMPTZ DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS vip_tier_expires_at TIMESTAMPTZ DEFAULT NULL
    `)
    ensureCache.vipCols = true
  } catch (err) {
    console.warn('[db] ensureVipTierColumns skipped:', err.message)
  }
}

export function addMonthsToDate(date, months) {
  const d = new Date(date)
  d.setMonth(d.getMonth() + Math.max(1, Number(months || 12)))
  return d
}

export function resolveVipTierCycleState(u, tiers) {
  if (!u || !Array.isArray(tiers) || tiers.length === 0) {
    return {
      vipTierId: u?.vip_tier_id || 'GENERAL',
      cycleSpent: Number(u?.cycle_spent || 0),
      vipTierStartedAt: u?.vip_tier_started_at ? new Date(u.vip_tier_started_at) : null,
      vipTierExpiresAt: u?.vip_tier_expires_at ? new Date(u.vip_tier_expires_at) : null,
      dirty: false
    }
  }

  let currentIdx = tiers.findIndex(t => t.id === u.vip_tier_id)
  if (currentIdx < 0) currentIdx = 0

  let cycleSpent = Math.max(0, Number(u.cycle_spent || 0))
  let startedAt = u.vip_tier_started_at ? new Date(u.vip_tier_started_at) : null
  let expiresAt = u.vip_tier_expires_at ? new Date(u.vip_tier_expires_at) : null
  let dirty = false
  const now = new Date()

  if (currentIdx > 0 && !expiresAt) {
    const months = Math.max(1, Number(tiers[currentIdx].validity_months || 12))
    startedAt = startedAt || now
    expiresAt = addMonthsToDate(startedAt, months)
    dirty = true
  }

  if (currentIdx === 0 && Number(tiers[0].maintain_spend || 0) === 0 && expiresAt) {
    startedAt = null
    expiresAt = null
    dirty = true
  }

  while (currentIdx > 0 && expiresAt && expiresAt.getTime() <= now.getTime()) {
    const tier = tiers[currentIdx]
    const maintainSpend = Math.max(0, Number(tier.maintain_spend || 0))
    const validityMonths = Math.max(1, Number(tier.validity_months || 12))

    if (cycleSpent >= maintainSpend) {
      startedAt = new Date(expiresAt)
      expiresAt = addMonthsToDate(expiresAt, validityMonths)
      cycleSpent = 0
    } else {
      currentIdx = Math.max(0, currentIdx - 1)
      cycleSpent = 0
      if (currentIdx === 0 && Number(tiers[0].maintain_spend || 0) === 0) {
        startedAt = null
        expiresAt = null
      } else {
        const downMonths = Math.max(1, Number(tiers[currentIdx].validity_months || 12))
        startedAt = new Date(expiresAt)
        expiresAt = addMonthsToDate(expiresAt, downMonths)
      }
    }
    dirty = true
  }

  return {
    vipTierId: tiers[currentIdx].id,
    cycleSpent,
    vipTierStartedAt: startedAt,
    vipTierExpiresAt: expiresAt,
    dirty
  }
}

export async function syncUserVipTierCycle(executor, userId) {
  await ensureVipTierColumns(executor)
  if (!userId) {
    return { vipTierId: 'GENERAL', cycleSpent: 0, vipTierStartedAt: null, vipTierExpiresAt: null }
  }

  const userRes = await executor.query(
    `SELECT id, vip_tier_id, total_spent, cycle_spent, vip_tier_started_at, vip_tier_expires_at
     FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  )
  const tiersRes = await executor.query(`SELECT * FROM vip_tiers ORDER BY min_spend ASC`)
  const u = userRes.rows[0]
  const resolved = resolveVipTierCycleState(u, tiersRes.rows)

  if (u && resolved.dirty) {
    await executor.query(
      `UPDATE users
       SET vip_tier_id = $2,
           cycle_spent = $3,
           vip_tier_started_at = $4,
           vip_tier_expires_at = $5
       WHERE id = $1`,
      [userId, resolved.vipTierId, resolved.cycleSpent, resolved.vipTierStartedAt, resolved.vipTierExpiresAt]
    )
  }

  return resolved
}