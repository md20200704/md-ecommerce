import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useProductStore } from './productStore'
import { useAuthStore } from './authStore'
import { apiRequest, getAuthToken } from '../services/apiClient'
import { showToast } from '../composables/useToast'
import { openAuthModal } from '../composables/useAuthModal'

export const useCartStore = defineStore('cartStore', () => {
  const productStore = useProductStore()

  const items = ref([])
  const isOpen = ref(false)

  const ensureLoggedIn = (message = '請先登入會員帳號！') => {
    const authStore = useAuthStore()
    if (authStore.isLoggedIn || getAuthToken()) {
      return true
    }
    showToast(message, 'warning', '請先登入')
    openAuthModal()
    return false
  }

  const openDrawer = () => {
    if (!ensureLoggedIn('請先登入會員帳號，即可查看與使用購物車！')) {
      return false
    }
    isOpen.value = true
    return true
  }

  const closeDrawer = () => {
    isOpen.value = false
  }

  const fetchCart = async () => {
    if (!getAuthToken()) return
    try {
      const res = await apiRequest('/api/cart')
      if (res.success && Array.isArray(res.items)) {
        items.value = res.items
      }
    } catch (err) {
      console.warn('[cartStore] 同步購物車失敗：', err.message)
    }
  }

  const getLiveUnitPrice = (item) => {
    const liveProd = (productStore.products || []).find(p => Number(p.id) === Number(item.id))
    if (liveProd) return Number(liveProd.price ?? liveProd.basePrice ?? item.price ?? 0)
    return Number(item.price || 0)
  }

  const addItem = (product, selectedColor, selectedSize, qty = 1) => {
    if (!ensureLoggedIn('請先登入會員帳號，即可將商品加入購物車！')) {
      return { success: false, requiresAuth: true, message: '請先登入會員' }
    }

    const color = typeof selectedColor === 'object' ? selectedColor.color : selectedColor
    const size = typeof selectedColor === 'object' ? selectedColor.size : selectedSize
    const count = typeof selectedColor === 'object' ? (Number(selectedSize) || 1) : (Number(qty) || 1)
    const skuObj = (product.skus || []).find(s => s.color === color && s.size === size)

    const cartItemId = `${product.id}-${color}-${size}`
    const livePrice = Number(product.price ?? product.basePrice ?? 0)
    const existing = items.value.find(i => i.cartItemId === cartItemId)

    if (existing) {
      existing.quantity += count
      existing.price = livePrice
      existing.name = product.name
      existing.category = product.category || existing.category || ''
      existing.seasonType = product.seasonType || existing.seasonType || 'NEW'
      existing.selected = true
    } else {
      items.value.push({
        id: product.id,
        cartItemId,
        skuId: skuObj?.skuId || null,
        name: product.name,
        category: product.category || '',
        seasonType: product.seasonType || 'NEW',
        price: livePrice,
        color,
        size,
        quantity: count,
        image: product.image || (product.images && product.images[0]),
        selected: true
      })
    }

    if (getAuthToken()) {
      apiRequest('/api/cart', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id,
          skuId: skuObj?.skuId || null,
          color,
          size,
          quantity: count
        })
      }).catch(err => console.error('加入購物車同步失敗:', err))
    }

    openDrawer()
    return { success: true, message: '已加入購物車' }
  }

  const addToCart = (product, skuOrColor, qtyOrSize, maybeQty) => addItem(product, skuOrColor, qtyOrSize, maybeQty)

  const removeItem = (cartItemId) => {
    const idx = items.value.findIndex(i => i.cartItemId === cartItemId)
    if (idx > -1) items.value.splice(idx, 1)
    if (getAuthToken()) {
      apiRequest(`/api/cart?cartItemId=${encodeURIComponent(cartItemId)}`, { method: 'DELETE' })
        .catch(err => console.error('移除購物車同步失敗:', err))
    }
  }

  const toggleItemSelect = (cartItemId) => {
    const item = items.value.find(i => i.cartItemId === cartItemId)
    if (item) {
      item.selected = !item.selected
      if (getAuthToken()) {
        apiRequest('/api/cart', {
          method: 'PUT',
          body: JSON.stringify({ cartItemId, selected: item.selected })
        }).catch(() => {})
      }
    }
  }

  const toggleSelectAll = (status) => {
    items.value.forEach(i => { i.selected = status })
    if (getAuthToken()) {
      apiRequest('/api/cart', {
        method: 'PUT',
        body: JSON.stringify({ selectAll: status })
      }).catch(() => {})
    }
  }

  const applySelectedSnapshot = (selectedIds = []) => {
    if (!Array.isArray(selectedIds)) return
    const selectedSet = new Set(selectedIds)
    items.value.forEach(item => {
      const nextSelected = selectedSet.has(item.cartItemId)
      if (item.selected !== nextSelected) {
        item.selected = nextSelected
        if (getAuthToken()) {
          apiRequest('/api/cart', {
            method: 'PUT',
            body: JSON.stringify({ cartItemId: item.cartItemId, selected: nextSelected })
          }).catch(() => {})
        }
      }
    })
  }

  const isAllSelected = computed(() => items.value.length > 0 && items.value.every(i => i.selected))

  const totalBagCount = computed(() =>
    items.value.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
  )

  const totalCount = computed(() =>
    items.value.filter(i => i.selected).reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
  )

  const totalPrice = computed(() =>
    items.value.filter(i => i.selected).reduce((sum, i) => sum + getLiveUnitPrice(i) * (Number(i.quantity) || 0), 0)
  )

  const selectedItems = computed(() =>
    items.value.filter(i => i.selected).map(i => {
      const liveProd = (productStore.products || []).find(p => Number(p.id) === Number(i.id))
      if (liveProd) {
        i.price = Number(liveProd.price ?? liveProd.basePrice ?? i.price ?? 0)
        i.name = liveProd.name || i.name
        i.category = liveProd.category || i.category || ''
        i.seasonType = liveProd.seasonType || i.seasonType || 'NEW'
      }
      return i
    })
  )

  return {
    items,
    isOpen,
    openDrawer,
    closeDrawer,
    fetchCart,
    getLiveUnitPrice,
    addItem,
    addToCart,
    removeItem,
    toggleItemSelect,
    toggleSelectAll,
    applySelectedSnapshot,
    isAllSelected,
    totalBagCount,
    totalCount,
    totalPrice,
    selectedItems
  }
})