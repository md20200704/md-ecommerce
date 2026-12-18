import { getEcpayLogisticsConfig, getPublicOrigin } from './_lib/ecpay.js'
import { enforceRateLimit, resolveSafeOrigin } from './_lib/rateLimit.js'

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' })
  }

  if (!enforceRateLimit(req, res, {
    bucket: 'ecpay-cvs-map',
    windowMs: 60 * 1000,
    max: 20,
    message: '超商電子地圖查詢過於頻繁，請稍後再試'
  })) {
    return
  }

  try {
    const body = req.method === 'POST' ? (req.body || {}) : (req.query || {})
    const rawBrand = String(body.brand || '全家').trim()
    const isFami = rawBrand === '全家' || rawBrand.toUpperCase().includes('FAMI')
    const normalizedBrand = isFami ? '全家' : '7-11'

    const logistics = getEcpayLogisticsConfig()
    const logisticsSubType = isFami
      ? (logistics.mode === 'B2C' ? 'FAMI' : 'FAMIC2C')
      : (logistics.mode === 'B2C' ? 'UNIMART' : 'UNIMARTC2C')

    const origin = resolveSafeOrigin(body.originUrl, getPublicOrigin(req))

    const merchantTradeNo = 'MAP' + Date.now().toString().slice(-10) + Math.floor(10 + Math.random() * 90)
    const device = String(body.device || '0') === '1' ? '1' : '0'
    const isCollection = String(body.isCollection || 'N').toUpperCase() === 'Y' ? 'Y' : 'N'

    const formFields = {
      MerchantID: logistics.merchantId,
      MerchantTradeNo: merchantTradeNo,
      LogisticsType: 'CVS',
      LogisticsSubType: logisticsSubType,
      IsCollection: isCollection,
      ServerReplyURL: `${origin}/api/cvs-map-callback?brand=${encodeURIComponent(normalizedBrand)}`,
      ExtraData: isFami ? 'FAMI' : '7-11',
      Device: device
    }

    return res.status(200).json({
      success: true,
      isStage: logistics.isStage,
      mode: logistics.mode,
      brand: normalizedBrand,
      actionUrl: logistics.mapUrl,
      formFields
    })
  } catch (err) {
    console.error('ecpay-cvs-map error:', err)
    return res.status(500).json({
      success: false,
      message: '建立綠界電子地圖參數失敗：' + err.message
    })
  }
}