import { defineStore } from 'pinia'
import { ref } from 'vue'
import { apiRequest } from '../services/apiClient'

const MARKETING_CACHE_KEY = 'md_select_marketing_cache_v1'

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

function loadMarketingCache() {
  try {
    const raw = localStorage.getItem(MARKETING_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function saveMarketingCache(payload) {
  try {
    localStorage.setItem(MARKETING_CACHE_KEY, JSON.stringify({
      banners: payload.banners || [],
      categoryTree: payload.categoryTree || [],
      vipTiers: payload.vipTiers || [],
      storeSettings: payload.storeSettings || null
    }))
  } catch {
    // 忽略儲存限制
  }
}

export const useMarketingStore = defineStore('marketing', () => {
  const initialCache = typeof window !== 'undefined' ? loadMarketingCache() : null

  const banners = ref(Array.isArray(initialCache?.banners) ? initialCache.banners : [])
  const categoryTree = ref(Array.isArray(initialCache?.categoryTree) ? initialCache.categoryTree : [])

  const vipTiers = ref(
    Array.isArray(initialCache?.vipTiers) && initialCache.vipTiers.length > 0
      ? initialCache.vipTiers
      : [
          {
            id: 'GENERAL',
            name: '一般會員 (GENERAL)',
            minSpend: 0,
            maintainSpend: 0,
            validityMonths: 12,
            discountRate: 1.0,
            pointsEarnRate: 100,
            badgeColor: 'bg-secondary-subtle text-secondary',
            description: '註冊即享基礎會員資格，實付 $1 回饋 1 點紅利（每 100 點折 $10）'
          }
        ]
  )

  const storeSettings = ref(
    initialCache?.storeSettings
      ? {
          freeShippingEnabled: initialCache.storeSettings.freeShippingEnabled !== false,
          freeShippingThreshold: Number(initialCache.storeSettings.freeShippingThreshold ?? 1500),
          pointsMaxDiscountPercent: Number(initialCache.storeSettings.pointsMaxDiscountPercent ?? 50),
          pointsEligibleCategories: Array.isArray(initialCache.storeSettings.pointsEligibleCategories)
            ? initialCache.storeSettings.pointsEligibleCategories
            : null,
          homeSections: normalizeHomeSections(initialCache.storeSettings.homeSections)
        }
      : {
          freeShippingEnabled: true,
          freeShippingThreshold: 1500,
          pointsMaxDiscountPercent: 50,
          pointsEligibleCategories: null,
          homeSections: normalizeHomeSections(null)
        }
  )

  const homeSections = ref(normalizeHomeSections(storeSettings.value.homeSections))

  const couponTemplates = ref([])
  const autoDispatchRules = ref([])
  const isLoaded = ref(Boolean(initialCache && Array.isArray(initialCache.categoryTree) && initialCache.categoryTree.length > 0))

  const fetchMarketingConfig = async () => {
    try {
      const res = await apiRequest('/api/marketing-cms')
      if (res.success) {
        if (Array.isArray(res.banners)) banners.value = res.banners
        if (Array.isArray(res.categoryTree)) {
          categoryTree.value = res.categoryTree
        }
        if (Array.isArray(res.vipTiers) && res.vipTiers.length > 0) {
          vipTiers.value = res.vipTiers
        }
        if (res.storeSettings) {
          const normalizedSections = normalizeHomeSections(res.storeSettings.homeSections)
          storeSettings.value = {
            freeShippingEnabled: res.storeSettings.freeShippingEnabled !== false,
            freeShippingThreshold: Number(res.storeSettings.freeShippingThreshold ?? 1500),
            pointsMaxDiscountPercent: Number(res.storeSettings.pointsMaxDiscountPercent ?? 50),
            pointsEligibleCategories: Array.isArray(res.storeSettings.pointsEligibleCategories)
              ? res.storeSettings.pointsEligibleCategories
              : null,
            homeSections: normalizedSections
          }
          homeSections.value = normalizedSections
        }
        if (Array.isArray(res.couponTemplates)) couponTemplates.value = res.couponTemplates
        if (Array.isArray(res.autoDispatchRules)) autoDispatchRules.value = res.autoDispatchRules
        isLoaded.value = true
        saveMarketingCache({
          banners: banners.value,
          categoryTree: categoryTree.value,
          vipTiers: vipTiers.value,
          storeSettings: storeSettings.value
        })
      }
    } catch (err) {
      console.warn('[marketingStore] 載入資料庫行銷設定失敗：', err.message)
    }
  }

  const saveStoreSettings = async (payload) => {
    const res = await apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'store-settings', ...payload })
    })
    if (res.success && res.storeSettings) {
      const normalizedSections = normalizeHomeSections(res.storeSettings.homeSections ?? homeSections.value)
      storeSettings.value = {
        ...res.storeSettings,
        homeSections: normalizedSections
      }
      homeSections.value = normalizedSections
      saveMarketingCache({
        banners: banners.value,
        categoryTree: categoryTree.value,
        vipTiers: vipTiers.value,
        storeSettings: storeSettings.value
      })
    }
    return res
  }

  const isHomeSectionVisible = (sectionId) => {
    const matched = homeSections.value.find(s => s.id === sectionId)
    return matched ? matched.visible !== false : true
  }

  const updateHomeSections = async (sections) => {
    const normalized = normalizeHomeSections(sections)
    const res = await apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'home-sections', homeSections: normalized })
    })
    if (res.success) {
      const saved = normalizeHomeSections(res.homeSections || normalized)
      homeSections.value = saved
      storeSettings.value = {
        ...storeSettings.value,
        homeSections: saved
      }
      saveMarketingCache({
        banners: banners.value,
        categoryTree: categoryTree.value,
        vipTiers: vipTiers.value,
        storeSettings: storeSettings.value
      })
    }
    return res
  }

  const getSubItemsByCategory = (categoryName) => {
    const cat = categoryTree.value.find(c => c.name === categoryName)
    if (!cat || !cat.subcategories) return []
    const items = []
    cat.subcategories.forEach(group => {
      if (Array.isArray(group.items)) items.push(...group.items)
    })
    return items
  }

  const addCouponTemplate = async (couponForm) => {
    const cleanTitle = String(couponForm.title || '').trim()
    const payload = {
      id: 'CPN-' + Date.now().toString().slice(-5),
      code: String(couponForm.code || '').trim().toUpperCase(),
      title: cleanTitle,
      type: couponForm.type || 'FIXED',
      value: Number(couponForm.value || 0),
      maxDiscount: couponForm.type === 'PERCENT' ? Math.max(0, Number(couponForm.maxDiscount) || 0) : 0,
      minSpend: Math.max(0, Number(couponForm.minSpend || 0)),
      expiryDate: couponForm.expiryDate,
      isActive: couponForm.isActive !== false,
      description: couponForm.description || `${cleanTitle} 專屬優惠`
    }
    const res = await apiRequest('/api/marketing-cms', {
      method: 'POST',
      body: JSON.stringify({ resource: 'coupon', ...payload })
    })
    const saved = res.coupon || payload
    couponTemplates.value.unshift(saved)
    return saved
  }

  const updateCouponTemplate = async (couponForm) => {
    const cleanTitle = String(couponForm.title || '').trim()
    const payload = {
      id: couponForm.id,
      code: String(couponForm.code || '').trim().toUpperCase(),
      title: cleanTitle,
      type: couponForm.type || 'FIXED',
      value: Number(couponForm.value || 0),
      maxDiscount: couponForm.type === 'PERCENT' ? Math.max(0, Number(couponForm.maxDiscount) || 0) : 0,
      minSpend: Math.max(0, Number(couponForm.minSpend || 0)),
      expiryDate: couponForm.expiryDate,
      isActive: couponForm.isActive !== false,
      description: couponForm.description || `${cleanTitle} 專屬優惠`
    }
    const res = await apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'coupon', ...payload })
    })
    const saved = res.coupon || payload
    const idx = couponTemplates.value.findIndex(c => c.id === saved.id)
    if (idx > -1) {
      couponTemplates.value[idx] = { ...couponTemplates.value[idx], ...saved }
    }
    return saved
  }

  const deleteCouponTemplate = async (couponId) => {
    await apiRequest(`/api/marketing-cms?resource=coupon&id=${encodeURIComponent(couponId)}`, {
      method: 'DELETE'
    })
    couponTemplates.value = couponTemplates.value.filter(c => c.id !== couponId)
  }

  // VIP 階級 CRUD
  const addVipTier = (newTier) => {
    const cleanId = (newTier.id || 'TIER_' + Date.now()).trim().toUpperCase()
    if (vipTiers.value.some(t => t.id === cleanId)) {
      return { success: false, message: `階級代碼 ${cleanId} 已存在，請更換其他代碼！` }
    }
    const payload = {
      id: cleanId,
      name: newTier.name.trim(),
      minSpend: Number(newTier.minSpend) || 0,
      maintainSpend: Math.max(0, Number(newTier.maintainSpend) || 0),
      validityMonths: Math.max(1, Number(newTier.validityMonths) || 12),
      discountRate: Number(newTier.discountRate) || 1.0,
      pointsEarnRate: Number(newTier.pointsEarnRate ?? 100),
      badgeColor: newTier.badgeColor || 'bg-primary-subtle text-primary',
      description: newTier.description || '專屬 VIP 尊榮禮遇'
    }
    vipTiers.value.push(payload)
    vipTiers.value.sort((a, b) => a.minSpend - b.minSpend)

    apiRequest('/api/marketing-cms', {
      method: 'POST',
      body: JSON.stringify({ resource: 'vip-tier', ...payload })
    }).catch(err => console.error('新增 VIP 階級同步失敗:', err))

    return { success: true, message: `已新增 VIP 階級【${payload.name}】` }
  }

  const saveVipTier = async (tier) => {
    await apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'vip-tier', ...tier })
    })
  }

  const removeVipTier = (tierId) => {
    if (vipTiers.value.length <= 1) {
      return { success: false, message: '系統至少須保留一個會員階級，無法全部刪除！' }
    }
    const idx = vipTiers.value.findIndex(t => t.id === tierId)
    if (idx > -1) {
      const removedName = vipTiers.value[idx].name
      vipTiers.value.splice(idx, 1)
      apiRequest(`/api/marketing-cms?resource=vip-tier&id=${encodeURIComponent(tierId)}`, {
        method: 'DELETE'
      }).catch(err => console.error('刪除 VIP 階級同步失敗:', err))
      return { success: true, message: `已刪除 VIP 階級【${removedName}】` }
    }
    return { success: false, message: '找不到該階級' }
  }

  // 自動派發規則 CRUD
  const addAutoDispatchRule = (rule) => {
    const payload = {
      id: 'RULE-' + Date.now(),
      name: rule.name.trim(),
      targetGroup: rule.targetGroup,
      scheduleType: rule.scheduleType,
      specificDate: rule.scheduleType === 'SPECIFIC_DATE' ? rule.specificDate : '',
      couponCode: rule.couponCode,
      isActive: true
    }
    autoDispatchRules.value.unshift(payload)
    apiRequest('/api/marketing-cms', {
      method: 'POST',
      body: JSON.stringify({ resource: 'rule', ...payload })
    }).then(() => fetchMarketingConfig()).catch(err => console.error('新增規則失敗:', err))
  }

  const removeAutoDispatchRule = (ruleId) => {
    autoDispatchRules.value = autoDispatchRules.value.filter(r => r.id !== ruleId)
    apiRequest(`/api/marketing-cms?resource=rule&id=${encodeURIComponent(ruleId)}`, {
      method: 'DELETE'
    }).catch(err => console.error('刪除規則失敗:', err))
  }

  // CMS 主分類樹 CRUD
  const addPrimaryCategory = (payload) => {
    categoryTree.value.push(payload)
    saveMarketingCache({
      banners: banners.value,
      categoryTree: categoryTree.value,
      vipTiers: vipTiers.value,
      storeSettings: storeSettings.value
    })
    apiRequest('/api/marketing-cms', {
      method: 'POST',
      body: JSON.stringify({ resource: 'category', ...payload })
    }).then(() => fetchMarketingConfig()).catch(err => console.error('新增分類失敗:', err))
  }

  const updatePrimaryCategory = (idx, payload) => {
    const existing = categoryTree.value[idx]
    categoryTree.value[idx] = { ...existing, ...payload }
    saveMarketingCache({
      banners: banners.value,
      categoryTree: categoryTree.value,
      vipTiers: vipTiers.value,
      storeSettings: storeSettings.value
    })
    apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'category', id: existing?.id, ...payload })
    }).then(() => fetchMarketingConfig()).catch(err => console.error('更新分類失敗:', err))
  }

  const movePrimaryCategory = async (idx, direction) => {
    const targetIdx = idx + direction
    if (idx < 0 || targetIdx < 0 || idx >= categoryTree.value.length || targetIdx >= categoryTree.value.length) {
      return { success: false, message: '已達邊界位置' }
    }
    const prevTree = [...categoryTree.value]
    const nextTree = [...categoryTree.value]
    const [moved] = nextTree.splice(idx, 1)
    nextTree.splice(targetIdx, 0, moved)
    categoryTree.value = nextTree
    saveMarketingCache({
      banners: banners.value,
      categoryTree: categoryTree.value,
      vipTiers: vipTiers.value,
      storeSettings: storeSettings.value
    })

    const orderedIds = nextTree.map(c => Number(c?.id)).filter(id => Number.isInteger(id) && id > 0)
    if (orderedIds.length === nextTree.length) {
      try {
        const res = await apiRequest('/api/marketing-cms', {
          method: 'PUT',
          body: JSON.stringify({ resource: 'category-order', orderedIds })
        })
        if (!res?.success) {
          throw new Error(res?.message || '排序儲存失敗')
        }
        return { success: true }
      } catch (err) {
        categoryTree.value = prevTree
        saveMarketingCache({
          banners: banners.value,
          categoryTree: categoryTree.value,
          vipTiers: vipTiers.value,
          storeSettings: storeSettings.value
        })
        console.error('更新分類排序失敗:', err)
        return { success: false, message: err.message || '排序儲存失敗' }
      }
    }
    return { success: true }
  }

  const deletePrimaryCategory = (idx) => {
    const target = categoryTree.value[idx]
    categoryTree.value.splice(idx, 1)
    saveMarketingCache({
      banners: banners.value,
      categoryTree: categoryTree.value,
      vipTiers: vipTiers.value,
      storeSettings: storeSettings.value
    })
    if (target?.id) {
      apiRequest(`/api/marketing-cms?resource=category&id=${target.id}`, {
        method: 'DELETE'
      }).catch(err => console.error('刪除分類失敗:', err))
    }
  }

  // CMS Banner CRUD
  const addBanner = (bannerForm) => {
    const payload = { ...bannerForm, id: Date.now() }
    banners.value.push(payload)
    apiRequest('/api/marketing-cms', {
      method: 'POST',
      body: JSON.stringify({ resource: 'banner', ...bannerForm })
    }).then(() => fetchMarketingConfig()).catch(err => console.error('新增輪播失敗:', err))
  }

  const updateBanner = (id, bannerForm) => {
    const idx = banners.value.findIndex(b => b.id === id)
    if (idx > -1) banners.value[idx] = { ...banners.value[idx], ...bannerForm }
    apiRequest('/api/marketing-cms', {
      method: 'PUT',
      body: JSON.stringify({ resource: 'banner', id, ...bannerForm })
    }).catch(err => console.error('更新輪播失敗:', err))
  }

  const deleteBanner = (id) => {
    banners.value = banners.value.filter(b => b.id !== id)
    apiRequest(`/api/marketing-cms?resource=banner&id=${id}`, {
      method: 'DELETE'
    }).catch(err => console.error('刪除輪播失敗:', err))
  }

  const getTierById = (tierId) => {
    return vipTiers.value.find(t => t.id === tierId) || vipTiers.value[0]
  }

  const findCouponByCode = (code) => {
    if (!code) return null
    const cleanCode = code.trim().toUpperCase()
    return couponTemplates.value.find(c => c.code === cleanCode && c.isActive) || null
  }

  return {
    banners,
    categoryTree,
    vipTiers,
    storeSettings,
    homeSections,
    couponTemplates,
    autoDispatchRules,
    isLoaded,
    fetchMarketingConfig,
    saveStoreSettings,
    isHomeSectionVisible,
    updateHomeSections,
    getSubItemsByCategory,
    addCouponTemplate,
    updateCouponTemplate,
    deleteCouponTemplate,
    addVipTier,
    saveVipTier,
    removeVipTier,
    addAutoDispatchRule,
    removeAutoDispatchRule,
    addPrimaryCategory,
    updatePrimaryCategory,
    movePrimaryCategory,
    deletePrimaryCategory,
    addBanner,
    updateBanner,
    deleteBanner,
    getTierById,
    findCouponByCode
  }
})