<template>
  <div class="product-item-wrap h-100">
    <div
      class="product-item h-100 cursor-pointer"
      @click="goToDetail"
    >
      <!-- 1. 圖片容器 (1:1 比例壓縮高度，細邊框，角標與愛心內縮 14px) -->
      <div
        class="img-box position-relative overflow-hidden"
        @mouseenter="onCardMouseEnter"
        @mouseleave="isHovered = false"
      >
        <!-- 圖片載入前輕量骨架 -->
        <div v-if="!mainImgLoaded" class="img-skeleton" aria-hidden="true"></div>

        <!-- 主圖 -->
        <img
          :src="product.image"
          :alt="product.name"
          width="400"
          height="400"
          decoding="async"
          loading="lazy"
          class="main-img w-100 h-100 object-fit-cover transition"
          :class="{ 'opacity-0': isHovered && hasSecondImage, 'is-loaded': mainImgLoaded }"
          @load="mainImgLoaded = true"
          @error="mainImgLoaded = true"
        />

        <!-- 次圖：僅於首次 Hover 時才掛載載入，減少首屏 50% 圖片頻寬 -->
        <img
          v-if="hasSecondImage && hasHoveredOnce"
          :src="secondImage"
          :alt="product.name"
          width="400"
          height="400"
          decoding="async"
          class="sub-img position-absolute top-0 start-0 w-100 h-100 object-fit-cover transition"
          :class="{ 'opacity-100': isHovered, 'opacity-0': !isHovered }"
        />

        <!-- 商品角標 (內縮 14px，不貼齊邊框) -->
        <div v-if="product.tag || product.subcategory" class="tag-badge-wrap position-absolute">
          <span class="product-badge font-monospace">
            {{ product.tag || product.subcategory }}
          </span>
        </div>

        <!-- 浮動愛心按鈕 (內縮 14px，不貼齊邊框) -->
        <button
          @click.stop="handleWishlistToggle"
          type="button"
          class="heart-btn position-absolute"
          :class="{ 'is-active': authStore.isInWishlist && authStore.isInWishlist(product.id) }"
          :aria-label="authStore.isInWishlist && authStore.isInWishlist(product.id) ? '從願望清單移除' : '加入願望清單'"
        >
          <Heart
            class="heart-icon"
            :class="{ 'text-danger': authStore.isInWishlist && authStore.isInWishlist(product.id) }"
            :fill="authStore.isInWishlist && authStore.isInWishlist(product.id) ? '#a85858' : 'none'"
          />
        </button>

        <!-- 庫存少於 2 件預警 -->
        <div
          v-if="isLowStock"
          class="stock-warning-badge position-absolute bottom-0 start-0 w-100 text-center py-1 font-monospace"
        >
          即將售完
        </div>
      </div>

      <!-- 2. 資訊區域 -->
      <div class="info-box d-flex flex-column justify-content-between flex-grow-1">
        <div>
          <!-- 分類名稱 -->
          <div class="category-name text-uppercase font-monospace mb-1">
            {{ product.category }}<span v-if="product.subcategory"> · {{ product.subcategory }}</span>
          </div>

          <!-- 商品名稱 (單行截斷) -->
          <h3 class="product-name mb-1.5" :title="product.name">
            {{ product.name }}
          </h3>
        </div>

        <!-- 價格區塊：特價商品顯示特價與原價；原價與售價相同時只顯示一個 -->
        <div class="price-row d-flex align-items-baseline flex-wrap gap-2 pt-0.5">
          <span class="sale-price font-monospace" :class="{ 'text-sale': isOnSale }">
            NT$ {{ displayPrice.toLocaleString() }}
          </span>
          <span
            v-if="isOnSale"
            class="original-price font-monospace text-muted text-decoration-line-through"
          >
            NT$ {{ displayOriginalPrice.toLocaleString() }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { Heart } from 'lucide-vue-next'
import { useAuthStore } from '../stores/authStore'
import { showToast } from '../composables/useToast'
import { openAuthModal } from '../composables/useAuthModal'

const props = defineProps({
  product: {
    type: Object,
    required: true
  }
})

const router = useRouter()
const authStore = useAuthStore()

const isHovered = ref(false)
const hasHoveredOnce = ref(false)
const mainImgLoaded = ref(false)

const onCardMouseEnter = () => {
  hasHoveredOnce.value = true
  isHovered.value = true
}

const hasSecondImage = computed(() => {
  return props.product.images && props.product.images.length > 1
})

const secondImage = computed(() => {
  return hasSecondImage.value ? props.product.images[1] : props.product.image
})

// 即時對應後台設定的 price（相容舊欄位 basePrice）
const displayPrice = computed(() => {
  return Number(props.product.price ?? props.product.basePrice ?? 0)
})

const displayOriginalPrice = computed(() => {
  return Number(props.product.originalPrice ?? displayPrice.value)
})

const isOnSale = computed(() => {
  return displayOriginalPrice.value > displayPrice.value
})

const isLowStock = computed(() => {
  if (!props.product.skus) return false
  return props.product.skus.some((s) => s.stock > 0 && s.stock < 2)
})

const goToDetail = () => {
  router.push(`/product/${props.product.id}`)
}

const handleWishlistToggle = () => {
  if (typeof authStore.toggleWishlist === 'function') {
    const res = authStore.toggleWishlist(props.product.id)
    if (!res?.message) return

    if (res.requiresLogin || res.success === false) {
      showToast(res.message, 'warning', '請先登入')
      openAuthModal()
      return
    }

    showToast(
      res.message,
      res.added ? 'success' : 'info',
      res.added ? '已加入收藏' : '已移除收藏'
    )
  }
}
</script>

<style scoped>
.product-item-wrap {
  width: 100%;
  content-visibility: auto;
  contain-intrinsic-size: 260px 360px;
}

.product-item {
  display: flex;
  flex-direction: column;
  background-color: #ffffff;
  border: 1px solid var(--md-border, #ede8e1);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgba(45, 38, 33, 0.04);
  transition: transform 0.25s cubic-bezier(0.2, 0, 0, 1), box-shadow 0.25s ease, border-color 0.25s ease;
}

.product-item:hover {
  transform: translateY(-3px);
  border-color: var(--md-border-dark, #ded6cb);
  box-shadow: 0 6px 18px rgba(45, 38, 33, 0.08);
}

.img-box {
  width: 100%;
  aspect-ratio: 1 / 1;
  background-color: var(--md-surface-subtle, #f5f2ed);
  border-bottom: 1px solid var(--md-border-light, #f3efe9);
}

.img-skeleton {
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, #f3efe9 25%, #faf8f5 50%, #f3efe9 75%);
  background-size: 200% 100%;
  animation: cardShimmer 1.3s ease-in-out infinite;
  z-index: 1;
}

@keyframes cardShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.main-img {
  opacity: 0;
  transition: transform 0.5s cubic-bezier(0.2, 0, 0, 1), opacity 0.28s ease;
}

.main-img.is-loaded {
  opacity: 1;
}

.main-img.is-loaded.opacity-0 {
  opacity: 0;
}

.sub-img {
  transition: transform 0.5s cubic-bezier(0.2, 0, 0, 1), opacity 0.35s ease;
}

.product-item:hover .main-img,
.product-item:hover .sub-img {
  transform: scale(1.04);
}

.tag-badge-wrap {
  top: 14px;
  left: 14px;
  z-index: 2;
}

.product-badge {
  background-color: rgba(30, 25, 22, 0.85);
  backdrop-filter: blur(4px);
  color: #ffffff;
  font-size: 8.5px;
  letter-spacing: 0.06em;
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.15);
}

.heart-btn {
  top: 14px;
  right: 14px;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.04);
  background-color: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(4px);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 3;
  padding: 0;
  transition: all 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.heart-btn:hover {
  background-color: #ffffff;
  transform: scale(1.08);
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.12);
}

.heart-icon {
  width: 15px;
  height: 15px;
  color: #9c9289;
  transition: color 0.2s ease;
}

.heart-btn.is-active .heart-icon {
  color: #a85858;
}

.stock-warning-badge {
  background: rgba(168, 88, 88, 0.88);
  backdrop-filter: blur(4px);
  color: #ffffff;
  font-size: 9.5px;
  letter-spacing: 0.04em;
  z-index: 2;
}

.info-box {
  padding: 0.75rem 0.9rem 0.85rem;
}

.category-name {
  font-size: 10px;
  letter-spacing: 0.05em;
  color: var(--md-primary, #9b7e68);
  font-weight: 600;
}

.product-name {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--md-text-primary, #2d2621);
  line-height: 1.35;
  letter-spacing: 0.015em;
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.15s ease;
}

.product-item:hover .product-name {
  color: var(--md-primary, #9b7e68);
}

.price-row {
  line-height: 1;
}

.sale-price {
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--md-text-primary, #2d2621);
}

.sale-price.text-sale {
  color: #a85858;
}

.original-price {
  font-size: 0.78rem;
}

.cursor-pointer {
  cursor: pointer;
}
</style>