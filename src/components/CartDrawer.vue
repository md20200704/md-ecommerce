<template>
  <Teleport to="body">
    <div v-if="cartStore.isOpen" class="position-fixed top-0 start-0 w-100 h-100" style="z-index: 1090;">
      <div class="position-absolute top-0 start-0 w-100 h-100 bg-dark opacity-50" @click="handleCloseDrawer"></div>

      <div class="position-absolute top-0 end-0 h-100 bg-white shadow-xl d-flex flex-column cart-drawer-panel" style="width: 100%; max-width: 440px; z-index: 1091;">

        <div class="p-3 p-sm-4 border-bottom d-flex justify-content-between align-items-center gap-2">
          <div class="d-flex align-items-center flex-wrap gap-2" style="min-width: 0;">
            <h2 class="h5 fw-bold text-dark font-serif mb-0">購物車</h2>
            <span class="badge bg-light text-dark border rounded-pill font-monospace" style="font-size: 11px;">
              共 {{ cartStore.totalBagCount }} 件 · 已選 {{ cartStore.totalCount }} 件
            </span>
          </div>

          <button type="button" class="btn-close flex-shrink-0" @click="handleCloseDrawer"></button>
        </div>

        <div v-if="cartStore.items.length > 0" class="px-3 px-sm-4 py-2 py-sm-3 bg-light border-bottom d-flex justify-content-between align-items-center flex-wrap gap-2 small">
          <div class="form-check m-0 d-flex align-items-center gap-2">
            <input
              type="checkbox"
              class="form-check-input"
              id="selectAllCart"
              v-model="allSelectedProxy"
              style="cursor: pointer; width: 18px; height: 18px;"
            />
            <label class="form-check-label fw-bold text-dark" for="selectAllCart" style="cursor: pointer;">
              全選所有商品
            </label>
          </div>
          <span class="text-muted font-monospace d-none d-sm-inline" style="font-size: 11px;">
            點擊商品卡片即可勾選
          </span>
          <span class="text-muted font-monospace d-inline d-sm-none" style="font-size: 11px;">
            ← 左滑商品可刪除
          </span>
        </div>

        <div class="flex-grow-1 overflow-y-auto p-3 p-sm-4 d-flex flex-column gap-3">
          <div v-if="cartStore.items.length > 0" class="d-flex flex-column gap-3">
            <div
              v-for="item in cartStore.items"
              :key="item.cartItemId"
              class="cart-swipe-container rounded-4 position-relative overflow-hidden"
            >
              <!-- 左滑顯示的刪除按鈕底層 -->
              <button
                type="button"
                class="cart-swipe-delete-btn d-flex flex-column align-items-center justify-content-center border-0 text-white fw-bold"
                @click="handleDeleteItem(item.cartItemId)"
              >
                <span style="font-size: 15px; line-height: 1.1;">🗑</span>
                <span style="font-size: 11px;">刪除</span>
              </button>

              <!-- 前景商品卡片 -->
              <div
                class="p-3 rounded-4 border bg-white d-flex align-items-center gap-2 gap-sm-3 cart-item-card"
                :class="{
                  'is-selected': item.selected,
                  'is-swiping': swipeState.activeId === item.cartItemId && swipeState.isSwiping
                }"
                :style="{ transform: `translateX(${getItemTranslateX(item.cartItemId)}px)` }"
                @touchstart.passive="onTouchStart(item.cartItemId, $event)"
                @touchmove="onTouchMove(item.cartItemId, $event)"
                @touchend="onTouchEnd(item.cartItemId)"
                @touchcancel="onTouchEnd(item.cartItemId)"
                @click="onCardClick(item)"
              >
                <div class="form-check m-0 flex-shrink-0" @click.stop>
                  <input
                    type="checkbox"
                    class="form-check-input"
                    v-model="item.selected"
                    style="cursor: pointer; width: 18px; height: 18px;"
                    @change="onToggleItem(item)"
                  />
                </div>

                <div class="rounded-3 overflow-hidden border flex-shrink-0" style="width: 54px; height: 68px; background-color: #f5f2ed;">
                  <img :src="item.image" class="w-100 h-100 object-fit-cover" />
                </div>

                <div class="flex-grow-1" style="min-width: 0; overflow: hidden;">
                  <div class="fw-bold text-dark text-truncate small mb-1" :title="item.name">{{ item.name }}</div>
                  <div class="text-muted font-monospace text-truncate mb-2" style="font-size: 11px;">
                    規格：{{ item.color }} / {{ item.size }}
                  </div>
                  <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
                    <span class="font-monospace fw-bold text-dark text-nowrap" style="font-size: 14px;">
                      NT$ {{ (cartStore.getLiveUnitPrice(item) * item.quantity).toLocaleString() }}
                    </span>

                    <div class="d-flex align-items-center gap-2 border rounded-pill px-2 py-1 bg-light flex-shrink-0" @click.stop>
                      <button type="button" class="btn btn-link p-0 text-dark text-decoration-none fw-bold qty-btn" @click="decreaseQty(item)">-</button>
                      <span class="font-monospace small px-1 fw-bold">{{ item.quantity }}</span>
                      <button type="button" class="btn btn-link p-0 text-dark text-decoration-none fw-bold qty-btn" @click="increaseQty(item)">+</button>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  class="btn btn-link text-muted p-1 text-decoration-none flex-shrink-0 d-none d-sm-inline-flex align-items-center justify-content-center"
                  style="font-size: 18px;"
                  title="移除商品"
                  @click.stop="handleDeleteItem(item.cartItemId)"
                >
                  ×
                </button>
              </div>
            </div>
          </div>

          <div v-else class="text-center py-5 text-muted small my-auto">
            購物車內尚無任何商品。
          </div>
        </div>

        <div v-if="cartStore.items.length > 0" class="p-3 p-sm-4 border-top bg-light">
          <div
            v-if="freeShippingEnabled"
            class="mb-3 px-3 py-2 rounded-3 border bg-white font-monospace d-flex justify-content-between align-items-center flex-wrap gap-1"
            style="font-size: 11px;"
          >
            <span v-if="cartStore.totalPrice >= freeShippingThreshold" class="text-success fw-bold">
              ✓ 已達免運門檻（滿 NT$ {{ freeShippingThreshold.toLocaleString() }}）
            </span>
            <span v-else class="text-secondary">
              再消費 <strong class="text-dark">NT$ {{ (freeShippingThreshold - cartStore.totalPrice).toLocaleString() }}</strong> 即享免運
            </span>
          </div>

          <div class="d-flex justify-content-between align-items-center gap-2 mb-3 font-monospace">
            <span class="text-secondary small">已選商品總計 ({{ cartStore.totalCount }} 件)</span>
            <strong class="fs-5 fw-bold text-dark text-nowrap">NT$ {{ cartStore.totalPrice.toLocaleString() }}</strong>
          </div>

          <button
            type="button"
            class="btn btn-dark w-100 rounded-pill py-3 fw-bold shadow-2xs"
            :disabled="cartStore.selectedItems.length === 0"
            @click="goToCheckout"
          >
            {{ cartStore.selectedItems.length === 0 ? '請至少勾選一項商品' : '前往結帳 (已選 ' + cartStore.totalCount + ' 件)' }}
          </button>
        </div>

      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useCartStore } from '../stores/cartStore'
import { useMarketingStore } from '../stores/marketingStore'
import { apiRequest, getAuthToken } from '../services/apiClient'
import { showToast } from '../composables/useToast'

const CHECKOUT_DRAFT_KEY = 'md_checkout_form_draft_v1'
const SWIPE_ACTION_WIDTH = 84

const router = useRouter()
const cartStore = useCartStore()
const marketingStore = useMarketingStore()

const freeShippingEnabled = computed(() => marketingStore.storeSettings?.freeShippingEnabled !== false)
const freeShippingThreshold = computed(() => Math.max(0, Number(marketingStore.storeSettings?.freeShippingThreshold ?? 1500)))

const allSelectedProxy = computed({
  get: () => cartStore.isAllSelected,
  set: (val) => cartStore.toggleSelectAll(val)
})

// 左滑刪除手勢狀態
const openSwipeId = ref(null)
const lastSwipeAt = ref(0)
const swipeState = reactive({
  activeId: null,
  startX: 0,
  startY: 0,
  baseOffset: 0,
  currentOffset: 0,
  isSwiping: false,
  isLockedVertical: false
})

const getItemTranslateX = (cartItemId) => {
  if (swipeState.activeId === cartItemId && swipeState.isSwiping) {
    return swipeState.currentOffset
  }
  return openSwipeId.value === cartItemId ? -SWIPE_ACTION_WIDTH : 0
}

const onTouchStart = (cartItemId, e) => {
  if (!e.touches || e.touches.length !== 1) return
  if (openSwipeId.value && openSwipeId.value !== cartItemId) {
    openSwipeId.value = null
  }
  const touch = e.touches[0]
  swipeState.activeId = cartItemId
  swipeState.startX = touch.clientX
  swipeState.startY = touch.clientY
  swipeState.baseOffset = openSwipeId.value === cartItemId ? -SWIPE_ACTION_WIDTH : 0
  swipeState.currentOffset = swipeState.baseOffset
  swipeState.isSwiping = false
  swipeState.isLockedVertical = false
}

const onTouchMove = (cartItemId, e) => {
  if (swipeState.activeId !== cartItemId || swipeState.isLockedVertical) return
  if (!e.touches || e.touches.length !== 1) return
  const touch = e.touches[0]
  const dx = touch.clientX - swipeState.startX
  const dy = touch.clientY - swipeState.startY

  if (!swipeState.isSwiping) {
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
      swipeState.isLockedVertical = true
      return
    }
    if (Math.abs(dx) > 8) {
      swipeState.isSwiping = true
    } else {
      return
    }
  }

  if (e.cancelable) e.preventDefault()
  const nextOffset = Math.min(0, Math.max(-SWIPE_ACTION_WIDTH, swipeState.baseOffset + dx))
  swipeState.currentOffset = nextOffset
}

const onTouchEnd = (cartItemId) => {
  if (swipeState.activeId !== cartItemId) return
  if (swipeState.isSwiping) {
    openSwipeId.value = swipeState.currentOffset <= -(SWIPE_ACTION_WIDTH / 2) ? cartItemId : null
    lastSwipeAt.value = Date.now()
  }
  swipeState.activeId = null
  swipeState.isSwiping = false
  swipeState.isLockedVertical = false
  swipeState.currentOffset = 0
}

const onCardClick = (item) => {
  if (Date.now() - lastSwipeAt.value < 250) return
  if (openSwipeId.value === item.cartItemId) {
    openSwipeId.value = null
    return
  }
  if (openSwipeId.value) {
    openSwipeId.value = null
  }
  item.selected = !item.selected
  onToggleItem(item)
}

const handleDeleteItem = (cartItemId) => {
  openSwipeId.value = null
  cartStore.removeItem(cartItemId)
}

const handleCloseDrawer = () => {
  openSwipeId.value = null
  cartStore.closeDrawer()
}

watch(
  () => cartStore.isOpen,
  (isOpen) => {
    if (!isOpen) openSwipeId.value = null
  }
)

const syncItemQuantity = (item) => {
  if (getAuthToken()) {
    apiRequest('/api/cart', {
      method: 'PUT',
      body: JSON.stringify({ cartItemId: item.cartItemId, quantity: item.quantity })
    }).catch(err => console.error('更新購物車數量同步失敗:', err))
  }
}

const decreaseQty = (item) => {
  if (item.quantity > 1) {
    item.quantity--
    syncItemQuantity(item)
  }
}

const increaseQty = (item) => {
  item.quantity++
  syncItemQuantity(item)
}

const onToggleItem = (item) => {
  if (getAuthToken()) {
    apiRequest('/api/cart', {
      method: 'PUT',
      body: JSON.stringify({ cartItemId: item.cartItemId, selected: item.selected })
    }).catch(err => console.error('更新勾選狀態同步失敗:', err))
  }
}

const goToCheckout = () => {
  if (cartStore.selectedItems.length === 0) {
    showToast('請先勾選要結帳的商品！', 'warning', '尚未勾選商品')
    return
  }
  try {
    sessionStorage.removeItem(CHECKOUT_DRAFT_KEY)
  } catch {
    // ignore storage error
  }
  handleCloseDrawer()
  router.push('/checkout')
}
</script>

<style scoped>
.cart-swipe-container {
  background-color: #dc3545;
}

.cart-swipe-delete-btn {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 84px;
  background-color: #dc3545;
  gap: 2px;
  cursor: pointer;
  z-index: 0;
}

.cart-swipe-delete-btn:active {
  background-color: #bb2d3b;
}

.cart-item-card {
  position: relative;
  z-index: 1;
  border-color: #e8e2da !important;
  transition: transform 0.22s ease, border-color 0.2s ease, background-color 0.2s ease;
  touch-action: pan-y;
  cursor: pointer;
  user-select: none;
}

.cart-item-card.is-swiping {
  transition: none;
}

.cart-item-card:hover {
  border-color: #c8bfb5 !important;
}

.cart-item-card.is-selected {
  border-color: #2d2621 !important;
  background-color: #fcfaf7 !important;
}

.qty-btn {
  font-size: 13px;
  min-width: 18px;
  line-height: 1.2;
}
</style>