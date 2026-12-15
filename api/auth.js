import bcrypt from 'bcryptjs'
import {
  pool,
  query,
  withTransaction,
  signToken,
  verifyAuth,
  getClientIp,
  writeAuditLog,
  syncAndGetUserPointsSummary,
  ensureVipTierColumns,
  ensurePointTransactionsTable,
  resolveVipTierCycleState,
  addMonthsToDate
} from './_lib/db.js'

const globalForAuth = globalThis
const PBKDF2_ITERATIONS = 100000
const PBKDF2_PREFIX = 'pbkdf2_sha256'
const MAX_PASSWORD_LENGTH = 128
const VIP_TIERS_CACHE_TTL_MS = 5 * 60 * 1000

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
const RATE_LIMIT_MAX_ATTEMPTS = 8
const authFailureStore = globalForAuth.__mdAuthFailureStore || (globalForAuth.__mdAuthFailureStore = new Map())

const DUMMY_PBKDF2_HASH = 'pbkdf2_sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

const USER_PROFILE_COLUMNS = `
  id, name, email, phone, birthday, avatar, role, vip_tier_id,
  total_spent, cycle_spent, vip_tier_started_at, vip_tier_expires_at,
  points, order_count, abandon_count, risk_status, notes
`

function getAllowedOrigins(req) {
  const allowed = new Set([
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://localhost:8787',
    'https://md-ecommerce.md20200704.workers.dev'
  ])

  const appBase = (process.env.APP_BASE_URL || '').trim()
  if (appBase) {
    try {
      allowed.add(new URL(appBase).origin)
    } catch {}
  }

  const host = (req.headers?.host || '').trim()
  if (host && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) {
    const proto = host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https'
    allowed.add(`${proto}://${host}`)
  }

  return allowed
}

function handleCors(req, res) {
  const reqOrigin = (req.headers?.origin || '').trim()
  const allowed = getAllowedOrigins(req)
  if (reqOrigin && allowed.has(reqOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin)
  }
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With')
  res.setHeader('Access-Control-Max-Age', '86400')

  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return true
  }
  return false
}

function parseBody(req) {
  if (!req || !req.body) return {}
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body)
    } catch {
      return {}
    }
  }
  return typeof req.body === 'object' ? req.body : {}
}

function formatDateOnly(val) {
  if (!val) return ''
  if (val instanceof Date) return val.toISOString().slice(0, 10)
  return String(val).slice(0, 10)
}

function normalizePhone(val) {
  return String(val || '').replace(/\D+/g, '').trim()
}

function bytesToBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToBytes(b64) {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

async function derivePbkdf2Bits(password, saltBytes, iterations) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('Web Crypto subtle API unavailable')
  }
  const enc = new TextEncoder()
  const keyMaterial = await subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  )
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  )
  return new Uint8Array(bits)
}

async function hashPassword(password) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    return bcrypt.hash(String(password), 10)
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const derived = await derivePbkdf2Bits(String(password), salt, PBKDF2_ITERATIONS)
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`
}

async function verifyPassword(password, storedHash) {
  const rawHash = String(storedHash || '')
  if (!rawHash) return { ok: false, needsUpgrade: false }

  if (rawHash.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parts = rawHash.split('$')
    if (parts.length !== 4) return { ok: false, needsUpgrade: false }
    const iterations = Number(parts[1])
    if (!Number.isFinite(iterations) || iterations < 10000) {
      return { ok: false, needsUpgrade: false }
    }
    try {
      const salt = base64ToBytes(parts[2])
      const expected = base64ToBytes(parts[3])
      const actual = await derivePbkdf2Bits(String(password), salt, iterations)
      const ok = timingSafeEqualBytes(actual, expected)
      return { ok, needsUpgrade: ok && iterations < PBKDF2_ITERATIONS }
    } catch {
      return { ok: false, needsUpgrade: false }
    }
  }

  const ok = await bcrypt.compare(String(password), rawHash)
  return { ok, needsUpgrade: ok }
}

function getRateLimitKey(ip, identifier) {
  return `${ip || 'unknown'}:${String(identifier || '').trim().toLowerCase()}`
}

function checkAuthRateLimit(ip, identifier) {
  const now = Date.now()
  const key = getRateLimitKey(ip, identifier)
  const entry = authFailureStore.get(key)
  if (!entry) return { blocked: false, retryAfterSec: 0 }

  const recent = entry.filter(ts => now - ts < RATE_LIMIT_WINDOW_MS)
  if (recent.length === 0) {
    authFailureStore.delete(key)
    return { blocked: false, retryAfterSec: 0 }
  }
  if (recent.length !== entry.length) {
    authFailureStore.set(key, recent)
  }
  if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    const oldest = recent[0]
    const retryAfterSec = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000))
    return { blocked: true, retryAfterSec }
  }
  return { blocked: false, retryAfterSec: 0 }
}

function recordAuthFailure(ip, identifier) {
  const now = Date.now()
  const key = getRateLimitKey(ip, identifier)
  const entry = (authFailureStore.get(key) || []).filter(ts => now - ts < RATE_LIMIT_WINDOW_MS)
  entry.push(now)
  authFailureStore.set(key, entry)

  if (authFailureStore.size > 2000) {
    for (const [k, list] of authFailureStore.entries()) {
      if (!list.length || now - list[list.length - 1] >= RATE_LIMIT_WINDOW_MS) {
        authFailureStore.delete(k)
      }
    }
  }
  return entry.length
}

function clearAuthFailures(ip, identifier) {
  authFailureStore.delete(getRateLimitKey(ip, identifier))
}

async function getCachedVipTiers() {
  const cached = globalForAuth.__mdVipTiersCache
  if (cached && Date.now() - cached.fetchedAt < VIP_TIERS_CACHE_TTL_MS && Array.isArray(cached.rows)) {
    return cached.rows
  }
  const { rows } = await query(`SELECT * FROM vip_tiers ORDER BY min_spend ASC`)
  globalForAuth.__mdVipTiersCache = { rows, fetchedAt: Date.now() }
  return rows
}

function buildUserProfileResponse(u, addresses, coupons, wishlist, pointsSummary) {
  return {
    id: u.id,
    isLoggedIn: true,
    name: u.name,
    email: u.email,
    phone: u.phone || '',
    birthday: formatDateOnly(u.birthday),
    avatar: u.avatar,
    role: u.role,
    isAdmin: u.role === 'ADMIN',
    vipTierId: u.vip_tier_id,
    totalSpent: Number(u.total_spent || 0),
    cycleSpent: Number(u.cycle_spent || 0),
    vipTierStartedAt: formatDateOnly(u.vip_tier_started_at),
    vipTierExpiresAt: formatDateOnly(u.vip_tier_expires_at),
    points: pointsSummary.activePoints,
    expiringPointsInMonth: pointsSummary.expiringPointsInMonth,
    nearestExpiryDate: pointsSummary.nearestExpiryDate,
    orderCount: Number(u.order_count || 0),
    abandonCount: Number(u.abandon_count || 0),
    riskStatus: u.risk_status,
    blockReason: u.notes || '',
    wishlist: (Array.isArray(wishlist) ? wishlist : []).map(id => Number(id)),
    savedAddresses: (Array.isArray(addresses) ? addresses : []).map(a => ({
      id: Number(a.id),
      type: a.type,
      recipientName: a.recipient_name,
      phone: a.phone,
      city: a.city,
      district: a.district,
      detail: a.detail,
      isDefault: Boolean(a.is_default)
    })),
    myCoupons: (Array.isArray(coupons) ? coupons : []).map(c => ({
      instanceId: c.instance_id,
      code: c.code,
      title: c.title,
      type: c.type,
      value: Number(c.value),
      maxDiscount: Number(c.max_discount || 0),
      minSpend: Number(c.min_spend || 0),
      expiryDate: formatDateOnly(c.expiry_date),
      isUsed: Boolean(c.is_used),
      claimedAt: c.claimed_at || null,
      usedAt: c.used_at || null,
      source: c.source
    }))
  }
}

async function fetchLoginBundle(isEmailLogin, cleanIdentifier) {
  const whereClause = isEmailLogin
    ? `LOWER(email) = $1`
    : `phone = $1`

  const buildSql = (where) => `
    WITH target_user AS (
      SELECT ${USER_PROFILE_COLUMNS}, password_hash
      FROM users
      WHERE ${where}
      LIMIT 1
    )
    SELECT
      row_to_json(u.*) AS user_row,
      COALESCE((
        SELECT json_agg(a ORDER BY a.is_default DESC, a.id ASC)
        FROM user_addresses a WHERE a.user_id = u.id
      ), '[]'::json) AS addresses,
      COALESCE((
        SELECT json_agg(c ORDER BY c.claimed_at DESC)
        FROM user_coupons c WHERE c.user_id = u.id
      ), '[]'::json) AS coupons,
      COALESCE((
        SELECT json_agg(w.product_id)
        FROM user_wishlists w WHERE w.user_id = u.id
      ), '[]'::json) AS wishlist,
      COALESCE((
        SELECT json_build_object(
          'total_cnt', COUNT(*)::int,
          'active_points', COALESCE(SUM(remaining_points) FILTER (WHERE remaining_points > 0 AND expires_at > NOW()), 0)::int,
          'expiring_soon_points', COALESCE(SUM(remaining_points) FILTER (WHERE remaining_points > 0 AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL '1 month'), 0)::int,
          'nearest_expiry_at', MIN(expires_at) FILTER (WHERE remaining_points > 0 AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL '1 month'),
          'has_expired_unmarked', COALESCE(BOOL_OR(remaining_points > 0 AND expires_at <= NOW()), FALSE)
        )
        FROM point_transactions pt WHERE pt.user_id = u.id
      ), '{}'::json) AS points_meta
    FROM target_user u`

  let res
  try {
    res = await query(buildSql(whereClause), [cleanIdentifier])
  } catch (err) {
    if (err?.code === '42P01' || err?.code === '42703') {
      await Promise.all([ensureVipTierColumns(), ensurePointTransactionsTable()])
      res = await query(buildSql(whereClause), [cleanIdentifier])
    } else {
      throw err
    }
  }

  // 若手機登入以純數字精確比對查無結果，再補查含連字號的舊格式手機
  if (!isEmailLogin && res.rows.length === 0) {
    res = await query(
      buildSql(`REGEXP_REPLACE(COALESCE(phone, ''), '\\D', '', 'g') = $1`),
      [cleanIdentifier]
    )
  }

  return res.rows?.[0] || null
}

async function loadFullUserProfile(userId, prefetchedUser = null) {
  const hasVipCols = Boolean(
    prefetchedUser && Object.prototype.hasOwnProperty.call(prefetchedUser, 'cycle_spent')
  )
  if (!hasVipCols) {
    await ensureVipTierColumns()
  }

  const userPromise = prefetchedUser
    ? Promise.resolve({ rows: [prefetchedUser] })
    : query(`SELECT ${USER_PROFILE_COLUMNS} FROM users WHERE id = $1 LIMIT 1`, [userId])

  const tiersPromise = getCachedVipTiers()
  const relatedPromise = query(
    `SELECT
       COALESCE((
         SELECT json_agg(a ORDER BY a.is_default DESC, a.id ASC)
         FROM user_addresses a WHERE a.user_id = $1
       ), '[]'::json) AS addresses,
       COALESCE((
         SELECT json_agg(c ORDER BY c.claimed_at DESC)
         FROM user_coupons c WHERE c.user_id = $1
       ), '[]'::json) AS coupons,
       COALESCE((
         SELECT json_agg(w.product_id)
         FROM user_wishlists w WHERE w.user_id = $1
       ), '[]'::json) AS wishlist`,
    [userId]
  )

  const preloadedPointsPromise = prefetchedUser
    ? syncAndGetUserPointsSummary(pool, prefetchedUser.id, prefetchedUser.points)
    : null

  const [userRes, tiersRows, relatedRes] = await Promise.all([userPromise, tiersPromise, relatedPromise])

  const u = userRes.rows?.[0]
  if (!u) return null

  const vipResolved = resolveVipTierCycleState(u, tiersRows)
  const pointsPromise = preloadedPointsPromise || syncAndGetUserPointsSummary(pool, u.id, u.points)
  if (vipResolved.dirty) {
    await Promise.all([
      query(
        `UPDATE users
         SET vip_tier_id = $2,
             cycle_spent = $3,
             vip_tier_started_at = $4,
             vip_tier_expires_at = $5
         WHERE id = $1`,
        [u.id, vipResolved.vipTierId, vipResolved.cycleSpent, vipResolved.vipTierStartedAt, vipResolved.vipTierExpiresAt]
      ),
      pointsPromise
    ])
  }
  const pointsSummary = await pointsPromise

  u.vip_tier_id = vipResolved.vipTierId
  u.cycle_spent = vipResolved.cycleSpent
  u.vip_tier_started_at = vipResolved.vipTierStartedAt
  u.vip_tier_expires_at = vipResolved.vipTierExpiresAt

  const rel = relatedRes.rows?.[0] || { addresses: [], coupons: [], wishlist: [] }
  return buildUserProfileResponse(u, rel.addresses, rel.coupons, rel.wishlist, pointsSummary)
}

export default async function handler(req, res) {
  if (handleCors(req, res)) return

  try {
    const body = parseBody(req)
    const authUser = verifyAuth(req)
    const action = req.query?.action || body.action

    // GET：取得當前登入者資料 或 後台會員名冊
    if (req.method === 'GET') {
      if (action === 'members') {
        if (!authUser || authUser.role !== 'ADMIN') {
          return res.status(403).json({ success: false, message: '無管理員權限' })
        }
        await ensureVipTierColumns()
        const { rows } = await query(
          `SELECT id, name, phone, email, birthday, vip_tier_id, total_spent, cycle_spent, vip_tier_expires_at,
                  order_count, abandon_count, risk_status, notes, updated_at
           FROM users ORDER BY created_at DESC`
        )
        return res.status(200).json({
          success: true,
          members: rows.map(m => ({
            id: m.id,
            name: m.name,
            phone: m.phone || '',
            email: m.email,
            birthday: formatDateOnly(m.birthday),
            vipTierId: m.vip_tier_id,
            totalSpent: Number(m.total_spent || 0),
            cycleSpent: Number(m.cycle_spent || 0),
            vipTierExpiresAt: formatDateOnly(m.vip_tier_expires_at),
            orderCount: Number(m.order_count || 0),
            abandonCount: Number(m.abandon_count || 0),
            riskStatus: m.risk_status,
            notes: m.notes || '',
            updatedAt: formatDateOnly(m.updated_at)
          }))
        })
      }

      if (!authUser) {
        return res.status(401).json({ success: false, message: '尚未登入' })
      }
      const user = await loadFullUserProfile(authUser.id)
      if (!user) {
        return res.status(404).json({ success: false, message: '找不到會員資料' })
      }
      return res.status(200).json({ success: true, user })
    }

    // POST：登入、註冊、忘記密碼重設、修改密碼、領券、收藏、新增地址、補貨通知、批次派券
    if (req.method === 'POST') {
      if (action === 'login') {
        const { account, email, password } = body
        const identifier = String(email || account || '').trim()
        const rawPassword = String(password || '')

        if (!identifier || !rawPassword) {
          return res.status(400).json({ success: false, message: '請輸入帳號與密碼' })
        }
        if (rawPassword.length > MAX_PASSWORD_LENGTH) {
          return res.status(400).json({ success: false, message: '密碼格式不正確' })
        }

        const clientIp = getClientIp(req)
        const rateStatus = checkAuthRateLimit(clientIp, identifier)
        if (rateStatus.blocked) {
          const mins = Math.max(1, Math.ceil(rateStatus.retryAfterSec / 60))
          return res.status(429).json({
            success: false,
            message: `登入嘗試次數過多，請於 ${mins} 分鐘後再試`
          })
        }

        const isEmailLogin = identifier.includes('@')
        const cleanIdentifier = isEmailLogin ? identifier.toLowerCase() : normalizePhone(identifier)
        if (!cleanIdentifier) {
          return res.status(400).json({ success: false, message: '請輸入有效的電子信箱或手機號碼' })
        }

        // 單次 SQL 往返同步取回會員主檔、地址、優惠券、收藏與點數摘要，並並行讀取快取 VIP 階級
        const [bundle, tiersRows] = await Promise.all([
          fetchLoginBundle(isEmailLogin, cleanIdentifier),
          getCachedVipTiers()
        ])

        const userRow = bundle?.user_row || null
        if (!userRow) {
          await verifyPassword(rawPassword, DUMMY_PBKDF2_HASH)
          const attempts = recordAuthFailure(clientIp, identifier)
          if (attempts >= 5) {
            writeAuditLog(pool, {
              actor: identifier,
              role: 'GUEST',
              action: '登入失敗（帳號不存在）',
              details: `連續失敗 ${attempts} 次`,
              ip: clientIp
            }).catch(() => {})
          }
          return res.status(401).json({ success: false, message: '帳號或密碼錯誤' })
        }

        const { ok: passwordOk, needsUpgrade } = await verifyPassword(rawPassword, userRow.password_hash)
        if (!passwordOk) {
          const attempts = recordAuthFailure(clientIp, identifier)
          if (attempts >= 5) {
            writeAuditLog(pool, {
              actor: userRow.email,
              role: userRow.role || 'MEMBER',
              action: '登入密碼錯誤警告',
              target: userRow.id,
              details: `連續失敗 ${attempts} 次`,
              ip: clientIp
            }).catch(() => {})
          }
          return res.status(401).json({ success: false, message: '帳號或密碼錯誤' })
        }

        if (userRow.risk_status === 'BANNED') {
          return res.status(403).json({ success: false, message: '此帳號已被系統封鎖，請聯繫客服' })
        }

        clearAuthFailures(clientIp, identifier)

        const { password_hash: _omitHash, ...safeUserRow } = userRow
        const token = signToken(safeUserRow)
        const vipResolved = resolveVipTierCycleState(safeUserRow, tiersRows)
        safeUserRow.vip_tier_id = vipResolved.vipTierId
        safeUserRow.cycle_spent = vipResolved.cycleSpent
        safeUserRow.vip_tier_started_at = vipResolved.vipTierStartedAt
        safeUserRow.vip_tier_expires_at = vipResolved.vipTierExpiresAt

        const ptMeta = bundle.points_meta || {}
        const legacyPts = Math.max(0, Math.floor(Number(safeUserRow.points || 0)))
        const needLegacyInit = Number(ptMeta.total_cnt || 0) === 0 && legacyPts > 0
        const activePoints = needLegacyInit ? legacyPts : Number(ptMeta.active_points || 0)
        const pointsSummary = {
          activePoints,
          expiringPointsInMonth: needLegacyInit ? 0 : Number(ptMeta.expiring_soon_points || 0),
          nearestExpiryDate: needLegacyInit || !ptMeta.nearest_expiry_at
            ? ''
            : new Date(ptMeta.nearest_expiry_at).toISOString().slice(0, 10)
        }

        const maintenanceTasks = []
        if (ptMeta.has_expired_unmarked) {
          maintenanceTasks.push(
            query(
              `UPDATE point_transactions SET remaining_points = 0
               WHERE user_id = $1 AND remaining_points > 0 AND expires_at <= NOW()`,
              [safeUserRow.id]
            ).catch(() => {})
          )
        } else if (needLegacyInit) {
          maintenanceTasks.push(
            query(
              `INSERT INTO point_transactions (user_id, order_id, points, remaining_points, expires_at)
               VALUES ($1, 'LEGACY_INIT', $2, $2, NOW() + INTERVAL '1 year')`,
              [safeUserRow.id, legacyPts]
            ).catch(() => {})
          )
        }

        const pointsChanged = !needLegacyInit && activePoints !== legacyPts
        if (needsUpgrade || vipResolved.dirty || pointsChanged) {
          const updateClauses = []
          const updateParams = [safeUserRow.id]

          if (needsUpgrade) {
            const newHash = await hashPassword(rawPassword)
            updateParams.push(newHash)
            updateClauses.push(`password_hash = $${updateParams.length}`)
          }
          if (vipResolved.dirty) {
            updateParams.push(
              vipResolved.vipTierId,
              vipResolved.cycleSpent,
              vipResolved.vipTierStartedAt,
              vipResolved.vipTierExpiresAt
            )
            const pIdx = updateParams.length
            updateClauses.push(
              `vip_tier_id = $${pIdx - 3}, cycle_spent = $${pIdx - 2}, vip_tier_started_at = $${pIdx - 1}, vip_tier_expires_at = $${pIdx}`
            )
          }
          if (pointsChanged) {
            updateParams.push(activePoints)
            updateClauses.push(`points = $${updateParams.length}`)
          }

          if (updateClauses.length > 0) {
            maintenanceTasks.push(
              query(`UPDATE users SET ${updateClauses.join(', ')} WHERE id = $1`, updateParams).catch(err =>
                console.warn('[auth] user maintenance update skipped:', err.message)
              )
            )
          }
        }

        if (maintenanceTasks.length > 0) {
          await Promise.all(maintenanceTasks)
        }

        const profile = buildUserProfileResponse(
          safeUserRow,
          bundle.addresses,
          bundle.coupons,
          bundle.wishlist,
          pointsSummary
        )
        return res.status(200).json({ success: true, token, user: profile })
      }

      if (action === 'register') {
        const { name, phone, email, birthday, password } = body
        const rawPassword = String(password || '')
        if (!name || !phone || !email || !rawPassword) {
          return res.status(400).json({ success: false, message: '請填寫完整註冊資料' })
        }
        if (rawPassword.length < 6 || rawPassword.length > MAX_PASSWORD_LENGTH) {
          return res.status(400).json({ success: false, message: '密碼長度需為 6 至 128 個字元' })
        }

        const cleanEmail = String(email).trim().toLowerCase()
        const cleanPhone = normalizePhone(phone)

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
          return res.status(400).json({ success: false, message: '請輸入有效的電子郵件格式（例如 name@example.com）' })
        }
        if (!/^09\d{8}$/.test(cleanPhone)) {
          return res.status(400).json({ success: false, message: '請輸入正確的台灣手機號碼（09 開頭共 10 碼數字）' })
        }

        const exists = await query(
          `SELECT id FROM users WHERE LOWER(email) = $1 OR REGEXP_REPLACE(COALESCE(phone, ''), '\\D', '', 'g') = $2`,
          [cleanEmail, cleanPhone]
        )
        if (exists.rows.length > 0) {
          return res.status(409).json({ success: false, message: '此 Email 或手機號碼已被註冊' })
        }

        const newId = 'MB-' + Date.now().toString().slice(-6)
        const hash = await hashPassword(rawPassword)
        await query(
          `INSERT INTO users (id, name, email, phone, password_hash, birthday, role, vip_tier_id, points)
           VALUES ($1, $2, $3, $4, $5, $6, 'MEMBER', 'GENERAL', 100)`,
          [newId, String(name).trim(), cleanEmail, cleanPhone, hash, birthday || null]
        )

        const token = signToken({ id: newId, email: cleanEmail, role: 'MEMBER', name: String(name).trim() })
        const profile = await loadFullUserProfile(newId)
        return res.status(201).json({ success: true, token, user: profile })
      }

      if (action === 'reset-password') {
        const { email, phone, newPassword } = body
        const cleanEmail = String(email || '').trim().toLowerCase()
        const cleanPhone = normalizePhone(phone)
        const rawNewPassword = String(newPassword || '')

        if (!cleanEmail || !cleanPhone || !rawNewPassword) {
          return res.status(400).json({ success: false, message: '請完整填寫註冊信箱、手機號碼與新密碼' })
        }
        if (rawNewPassword.length < 6 || rawNewPassword.length > MAX_PASSWORD_LENGTH) {
          return res.status(400).json({ success: false, message: '新密碼長度需為 6 至 128 個字元' })
        }

        const clientIp = getClientIp(req)
        const rateStatus = checkAuthRateLimit(clientIp, `reset:${cleanEmail}`)
        if (rateStatus.blocked) {
          const mins = Math.max(1, Math.ceil(rateStatus.retryAfterSec / 60))
          return res.status(429).json({
            success: false,
            message: `重設密碼嘗試次數過多，請於 ${mins} 分鐘後再試`
          })
        }

        const uRes = await query(
          `SELECT id, name, email, phone, risk_status FROM users WHERE LOWER(email) = $1 LIMIT 1`,
          [cleanEmail]
        )
        const userRow = uRes.rows?.[0]
        const dbPhone = normalizePhone(userRow?.phone)

        if (!userRow || !dbPhone || dbPhone !== cleanPhone) {
          recordAuthFailure(clientIp, `reset:${cleanEmail}`)
          return res.status(400).json({ success: false, message: '電子信箱或手機號碼不相符，無法重設密碼' })
        }
        if (userRow.risk_status === 'BANNED') {
          return res.status(403).json({ success: false, message: '此帳號已被系統封鎖，無法重設密碼' })
        }

        clearAuthFailures(clientIp, `reset:${cleanEmail}`)
        const hash = await hashPassword(rawNewPassword)
        await query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userRow.id, hash])
        await writeAuditLog(pool, {
          actor: userRow.name || userRow.email,
          role: 'MEMBER',
          ip: clientIp,
          action: '忘記密碼重設成功',
          target: userRow.id,
          details: `會員 ${userRow.email}（手機已核對相符）完成密碼重設`
        })

        return res.status(200).json({ success: true, message: 'Email 與手機號碼核對相符，密碼已重設完成，請使用新密碼登入' })
      }

      if (!authUser) {
        return res.status(401).json({ success: false, message: '請先登入會員' })
      }

      if (action === 'change-password') {
        const { email, phone, newPassword } = body
        const cleanEmail = String(email || '').trim().toLowerCase()
        const cleanPhone = normalizePhone(phone)
        const rawNewPassword = String(newPassword || '')

        if (!cleanEmail || !cleanPhone || !rawNewPassword) {
          return res.status(400).json({ success: false, message: '請完整填寫電子信箱、手機號碼與新密碼' })
        }
        if (rawNewPassword.length < 6 || rawNewPassword.length > MAX_PASSWORD_LENGTH) {
          return res.status(400).json({ success: false, message: '新密碼長度需為 6 至 128 個字元' })
        }

        const uRes = await query(`SELECT id, email, phone, name FROM users WHERE id = $1 LIMIT 1`, [authUser.id])
        const userRow = uRes.rows?.[0]
        if (!userRow) {
          return res.status(404).json({ success: false, message: '找不到會員帳號' })
        }

        const dbEmail = String(userRow.email || '').trim().toLowerCase()
        const dbPhone = normalizePhone(userRow.phone)
        if (cleanEmail !== dbEmail || !dbPhone || cleanPhone !== dbPhone) {
          return res.status(400).json({ success: false, message: '輸入的電子信箱與手機號碼與本帳號資料不相符' })
        }

        const hash = await hashPassword(rawNewPassword)
        await query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userRow.id, hash])
        await writeAuditLog(pool, {
          actor: userRow.name || userRow.email,
          role: 'MEMBER',
          ip: getClientIp(req),
          action: '會員修改密碼成功',
          target: userRow.id,
          details: `會員 ${userRow.email}（手機已核對相符）完成密碼變更`
        })

        return res.status(200).json({ success: true, message: 'Email 與手機號碼核對相符，密碼已更新完成！' })
      }

      if (action === 'refresh') {
        const { rows } = await query(
          `SELECT id, name, email, role, risk_status FROM users WHERE id = $1 LIMIT 1`,
          [authUser.id]
        )
        const userRow = rows?.[0]
        if (!userRow || userRow.risk_status === 'BANNED') {
          return res.status(401).json({ success: false, message: '帳號狀態異常，請重新登入' })
        }
        const token = signToken(userRow)
        return res.status(200).json({ success: true, token })
      }

      if (action === 'claim-coupon') {
        const { code, source = '輸入優惠碼領取' } = body
        const cleanCode = String(code || '').trim().toUpperCase()
        if (!cleanCode) {
          return res.status(400).json({ success: false, message: '請輸入優惠碼' })
        }

        const userRes = await query(`SELECT risk_status FROM users WHERE id = $1 LIMIT 1`, [authUser.id])
        if (userRes.rows?.[0]?.risk_status === 'RESTRICT_PROMO') {
          return res.status(403).json({ success: false, message: '您的帳號目前優惠功能受限，無法領取優惠券' })
        }

        const tplRes = await query(
          `SELECT * FROM coupon_templates
           WHERE code = $1
             AND is_active = TRUE
             AND expiry_date >= (NOW() AT TIME ZONE 'Asia/Taipei')::date
           LIMIT 1`,
          [cleanCode]
        )
        const tpl = tplRes.rows?.[0]
        if (!tpl) {
          return res.status(404).json({ success: false, message: '無效或已過期的優惠碼' })
        }

        const existingCoupon = await query(
          `SELECT instance_id, is_used
           FROM user_coupons
           WHERE user_id = $1 AND code = $2
           ORDER BY is_used ASC
           LIMIT 1`,
          [authUser.id, tpl.code]
        )
        if (existingCoupon.rows.length > 0) {
          const isAlreadyUsed = Boolean(existingCoupon.rows[0].is_used)
          return res.status(409).json({
            success: false,
            message: isAlreadyUsed
              ? `優惠券【${tpl.title}】每個帳號限兌換使用一次，您已使用過此優惠券`
              : `您的錢包內已有【${tpl.title}】，結帳時可直接選用`
          })
        }

        const instanceId = 'UCPN-' + Date.now() + Math.floor(Math.random() * 100)
        await query(
          `INSERT INTO user_coupons
           (instance_id, user_id, template_id, code, title, type, value, max_discount, min_spend, expiry_date, source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [instanceId, authUser.id, tpl.id, tpl.code, tpl.title, tpl.type, tpl.value, tpl.max_discount, tpl.min_spend, tpl.expiry_date, source]
        )
        const user = await loadFullUserProfile(authUser.id)
        return res.status(200).json({
          success: true,
          message: `領取成功！【${tpl.title}】已存入您的錢包`,
          user
        })
      }

      if (action === 'toggle-wishlist') {
        const productId = Number(body.productId)
        if (!Number.isFinite(productId) || productId <= 0) {
          return res.status(400).json({ success: false, message: '無效的商品編號' })
        }

        const exists = await query(
          `SELECT id FROM user_wishlists WHERE user_id = $1 AND product_id = $2 LIMIT 1`,
          [authUser.id, productId]
        )
        if (exists.rows.length > 0) {
          await query(
            `DELETE FROM user_wishlists WHERE user_id = $1 AND product_id = $2`,
            [authUser.id, productId]
          )
          return res.status(200).json({ success: true, added: false, message: '已從收藏清單移除' })
        }
        await query(
          `INSERT INTO user_wishlists (user_id, product_id) VALUES ($1, $2)`,
          [authUser.id, productId]
        )
        return res.status(200).json({ success: true, added: true, message: '已加入愛心收藏清單！' })
      }

      if (action === 'add-address') {
        const { type = 'HOME', recipientName, phone, city, district, detail, isDefault = false } = body
        if (isDefault) {
          await query(`UPDATE user_addresses SET is_default = FALSE WHERE user_id = $1`, [authUser.id])
        }
        const { rows } = await query(
          `INSERT INTO user_addresses (user_id, type, recipient_name, phone, city, district, detail, is_default)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
          [authUser.id, type, recipientName, phone, city, district, detail, Boolean(isDefault)]
        )
        return res.status(201).json({ success: true, address: rows[0] })
      }

      if (action === 'restock-alert') {
        const { productId, skuId, email, phone } = body
        await query(
          `INSERT INTO restock_requests (user_id, product_id, sku_id, notify_email, notify_phone)
           VALUES ($1, $2, $3, $4, $5)`,
          [authUser.id, Number(productId), skuId || null, email || null, phone || null]
        )
        return res.status(201).json({ success: true, message: '已登記貨到通知，補貨時將第一時間通知您！' })
      }

      if (action === 'dispatch-coupons') {
        if (authUser.role !== 'ADMIN') {
          return res.status(403).json({ success: false, message: '無管理員權限' })
        }
        const { couponCode, targetGroup, sourceName = '系統活動派發' } = body

        const result = await withTransaction(async (client) => {
          const tplRes = await client.query(
            `SELECT * FROM coupon_templates WHERE code = $1 AND is_active = TRUE LIMIT 1`,
            [String(couponCode || '').trim().toUpperCase()]
          )
          const tpl = tplRes.rows?.[0]
          if (!tpl) throw new Error('找不到對應的有效優惠券模板')

          let whereSql = `risk_status <> 'BANNED'`
          const params = []
          if (targetGroup === 'BIRTHDAY_MONTH') {
            whereSql += ` AND EXTRACT(MONTH FROM birthday) = EXTRACT(MONTH FROM CURRENT_DATE)`
          } else if (targetGroup === 'ALL_VIP') {
            whereSql += ` AND vip_tier_id <> 'GENERAL'`
          } else if (typeof targetGroup === 'string' && targetGroup.startsWith('TIER:')) {
            params.push(targetGroup.replace('TIER:', ''))
            whereSql += ` AND vip_tier_id = $1`
          }

          const targets = await client.query(`SELECT id FROM users WHERE ${whereSql}`, params)
          for (const m of targets.rows) {
            const instanceId = 'UCPN-' + Date.now() + Math.floor(Math.random() * 10000)
            await client.query(
              `INSERT INTO user_coupons
               (instance_id, user_id, template_id, code, title, type, value, max_discount, min_spend, expiry_date, source)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [instanceId, m.id, tpl.id, tpl.code, tpl.title, tpl.type, tpl.value, tpl.max_discount, tpl.min_spend, tpl.expiry_date, sourceName]
            )
          }

          await writeAuditLog(client, {
            actor: authUser.name,
            role: 'ADMIN',
            ip: getClientIp(req),
            action: '執行派發優惠券',
            target: tpl.code,
            details: `派發【${tpl.title} (${tpl.code})】給 ${targets.rows.length} 位會員`
          })
          return { count: targets.rows.length, title: tpl.title, code: tpl.code }
        })

        return res.status(200).json({
          success: true,
          count: result.count,
          message: `已成功派發【${result.title} (${result.code})】給 ${result.count} 位會員！`
        })
      }

      return res.status(400).json({ success: false, message: '不支援的請求操作' })
    }

    // PUT：更新個人資料 或 後台更新會員等級/風控狀態
    if (req.method === 'PUT') {
      if (!authUser) return res.status(401).json({ success: false, message: '請先登入' })

      if (action === 'admin-update-member') {
        if (authUser.role !== 'ADMIN') {
          return res.status(403).json({ success: false, message: '無管理員權限' })
        }
        await ensureVipTierColumns()
        const { memberId, name, phone, birthday, vipTierId, riskStatus, notes } = body
        let nextStartedAt = undefined
        let nextExpiresAt = undefined
        if (vipTierId) {
          const tRes = await query(`SELECT id, min_spend, maintain_spend, validity_months FROM vip_tiers WHERE id = $1 LIMIT 1`, [vipTierId])
          const t = tRes.rows[0]
          if (t && Number(t.min_spend || 0) === 0 && Number(t.maintain_spend || 0) === 0) {
            nextStartedAt = null
            nextExpiresAt = null
          } else {
            nextStartedAt = new Date()
            nextExpiresAt = addMonthsToDate(nextStartedAt, Number(t?.validity_months || 12))
          }
        }
        if (nextStartedAt !== undefined) {
          await query(
            `UPDATE users
             SET name = COALESCE($2, name),
                 phone = COALESCE($3, phone),
                 birthday = COALESCE($4, birthday),
                 vip_tier_id = COALESCE($5, vip_tier_id),
                 vip_tier_started_at = $6,
                 vip_tier_expires_at = $7,
                 risk_status = COALESCE($8, risk_status),
                 notes = COALESCE($9, notes)
             WHERE id = $1`,
            [memberId, name ?? null, phone ?? null, birthday || null, vipTierId ?? null, nextStartedAt, nextExpiresAt, riskStatus ?? null, notes ?? null]
          )
        } else {
          await query(
            `UPDATE users
             SET name = COALESCE($2, name),
                 phone = COALESCE($3, phone),
                 birthday = COALESCE($4, birthday),
                 vip_tier_id = COALESCE($5, vip_tier_id),
                 risk_status = COALESCE($6, risk_status),
                 notes = COALESCE($7, notes)
             WHERE id = $1`,
            [memberId, name ?? null, phone ?? null, birthday || null, vipTierId ?? null, riskStatus ?? null, notes ?? null]
          )
        }
        await writeAuditLog(pool, {
          actor: authUser.name,
          role: 'ADMIN',
          ip: getClientIp(req),
          action: '更新會員資料/風控',
          target: memberId,
          details: `管理員更新會員 ${memberId}（VIP: ${vipTierId || '未變'}, 風控: ${riskStatus || '未變'}）`
        })
        return res.status(200).json({ success: true, message: '會員資料已更新' })
      }

      const { name, phone, birthday } = body
      await query(
        `UPDATE users
         SET name = COALESCE($2, name),
             phone = COALESCE($3, phone),
             birthday = COALESCE(users.birthday, $4)
         WHERE id = $1`,
        [authUser.id, name ?? null, phone ?? null, birthday || null]
      )
      const user = await loadFullUserProfile(authUser.id)
      return res.status(200).json({ success: true, user })
    }

    // DELETE：移除常用地址
    if (req.method === 'DELETE' && action === 'remove-address') {
      if (!authUser) return res.status(401).json({ success: false, message: '請先登入' })
      const addressId = Number(req.query?.id || body.id)
      if (!Number.isFinite(addressId) || addressId <= 0) {
        return res.status(400).json({ success: false, message: '無效的地址編號' })
      }
      await query(
        `DELETE FROM user_addresses WHERE id = $1 AND user_id = $2`,
        [addressId, authUser.id]
      )
      return res.status(200).json({ success: true })
    }

    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  } catch (err) {
    console.error('[api/auth error]:', err)
    return res.status(500).json({
      success: false,
      message: err?.message || '伺服器內部錯誤',
      code: err?.code || null
    })
  }
}