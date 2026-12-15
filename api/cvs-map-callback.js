import querystring from 'querystring'

function parseFormBody(req) {
  if (!req || !req.body) return {}
  if (typeof req.body === 'object') return req.body
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body)
    } catch {
      return querystring.parse(req.body)
    }
  }
  return {}
}

function getPublicOrigin(req) {
  if (process.env.APP_BASE_URL) {
    return process.env.APP_BASE_URL.replace(/\/+$/, '')
  }
  const rawProto = String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim().toLowerCase()
  const proto = rawProto === 'http' ? 'http' : 'https'
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  const host = /^[a-zA-Z0-9.-]+(:\d+)?$/.test(rawHost) ? rawHost : 'md-ecommerce.md20200704.workers.dev'
  return `${proto}://${host}`
}

function redirectTo(res, location) {
  if (typeof res.redirect === 'function') {
    return res.redirect(302, location)
  }
  res.writeHead(302, { Location: location })
  res.end()
}

function resolveCvsBrand(data) {
  const subType = String(data.LogisticsSubType || '').trim().toUpperCase()
  const extraData = String(data.ExtraData || '').trim().toUpperCase()
  const queryBrand = String(data.brand || '').trim()

  if (subType.startsWith('FAMI') || extraData === 'FAMI' || queryBrand === '全家') {
    return '全家'
  }
  if (subType.startsWith('HILIFE')) {
    return '萊爾富'
  }
  if (subType.startsWith('OKMART')) {
    return 'OK超商'
  }
  if (queryBrand) {
    return queryBrand
  }
  return '7-11'
}

export default async function handler(req, res) {
  const origin = getPublicOrigin(req)
  const data = { ...(req.query || {}), ...parseFormBody(req) }

  const storeId = String(data.storeid || data.CVSStoreID || data.storeId || '').trim()
  const storeName = String(data.storename || data.CVSStoreName || data.storeName || '').trim()
  const storeAddress = String(data.storeaddress || data.CVSAddress || data.storeAddress || '').trim()
  const brand = resolveCvsBrand(data)

  const params = new URLSearchParams()
  params.set('brand', brand)
  if (storeId) {
    params.set('cvsSelected', '1')
    params.set('storeId', storeId)
    params.set('storeName', storeName)
    params.set('storeAddress', storeAddress)
  } else {
    params.set('cvsError', '1')
  }

  return redirectTo(res, `${origin}/checkout?${params.toString()}`)
}