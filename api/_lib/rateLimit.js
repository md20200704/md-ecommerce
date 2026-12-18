import { getClientIp } from './db.js'

const globalForRateLimit = globalThis
const stores = globalForRateLimit.__mdRateLimitStores || (globalForRateLimit.__mdRateLimitStores = new Map())

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://localhost:8787',
  'https://md-ecommerce.md20200704.workers.dev'
]

function getBucketStore(bucket) {
  let store = stores.get(bucket)
  if (!store) {
    store = new Map()
    stores.set(bucket, store)
  }
  return store
}

function pruneExpired(store, now, maxEntries = 2000) {
  if (store.size < maxEntries) return
  for (const [key, entry] of store.entries()) {
    if (!entry || entry.resetAt <= now) {
      store.delete(key)
    }
  }
}

/**
 * 輕量級滑動視窗限流檢查（單一 Worker Isolate / Node Process 內有效）
 * 建議正式環境同步搭配 Cloudflare WAF Rate Limiting Rules 做跨節點防護。
 */
export function enforceRateLimit(req, res, {
  bucket = 'default',
  key = '',
  windowMs = 60 * 1000,
  max = 20,
  message = '請求次數過於頻繁，請稍後再試'
} = {}) {
  const now = Date.now()
  const store = getBucketStore(bucket)
  pruneExpired(store, now)

  const clientKey = String(key || getClientIp(req) || 'unknown')
  let entry = store.get(clientKey)

  if (!entry || entry.resetAt <= now) {
    entry = { count: 1, resetAt: now + windowMs }
    store.set(clientKey, entry)
  } else {
    entry.count += 1
  }

  const remaining = Math.max(0, max - entry.count)
  const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))

  if (typeof res?.setHeader === 'function') {
    res.setHeader('X-RateLimit-Limit', String(max))
    res.setHeader('X-RateLimit-Remaining', String(remaining))
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)))
  }

  if (entry.count > max) {
    if (typeof res?.setHeader === 'function') {
      res.setHeader('Retry-After', String(retryAfterSec))
    }
    res.status(429).json({
      success: false,
      code: 'RATE_LIMITED',
      retryAfterSec,
      message
    })
    return false
  }

  return true
}

/**
 * 嚴格驗證回呼或導向的 origin，防止 Open Redirect / Callback URL 劫持
 */
export function resolveSafeOrigin(rawOriginUrl, fallbackOrigin) {
  const fallback = String(fallbackOrigin || 'https://md-ecommerce.md20200704.workers.dev').replace(/\/+$/, '')
  const allowed = new Set(DEFAULT_ALLOWED_ORIGINS)

  const appBase = String(process.env.APP_BASE_URL || '').trim()
  if (appBase) {
    try {
      allowed.add(new URL(appBase).origin)
    } catch {}
  }

  try {
    allowed.add(new URL(fallback).origin)
  } catch {}

  const candidate = String(rawOriginUrl || '').trim()
  if (!candidate) return fallback

  try {
    const parsed = new URL(candidate)
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && allowed.has(parsed.origin)) {
      return parsed.origin
    }
  } catch {
    // invalid URL -> fallback
  }

  return fallback
}