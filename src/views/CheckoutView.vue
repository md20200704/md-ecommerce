<template>
  <main class="container checkout-main py-4 py-md-5 px-3 px-md-4" style="max-width: 1120px; margin: 0 auto;">
    <div class="d-flex align-items-center justify-content-between flex-wrap gap-3 mb-4">
      <h1 class="h4 fw-bold text-dark font-serif mb-0">填寫訂單與結帳</h1>
      <button type="button" class="btn btn-link text-secondary small text-decoration-none p-0" @click="cartStore.openDrawer()">
        ← 返回購物車修改勾選
      </button>
    </div>

    <div
      v-if="route.query.canceled === '1'"
      class="alert alert-warning rounded-4 border-warning-subtle p-3 mb-4 small font-monospace"
    >
      ⚠️ 您已取消本次 LINE Pay 付款流程，購物車商品已為您保留，可重新確認後再次結帳。
    </div>

    <div
      v-if="route.query.cvsError === '1'"
      class="alert alert-warning rounded-4 border-warning-subtle p-3 mb-4 small font-monospace"
    >
      ⚠️ 尚未取得超商門市資料，請重新開啟電子地圖選擇取貨門市。
    </div>

    <div
      v-if="currentUser?.riskStatus === 'BLOCK_ORDER'"
      class="alert alert-danger rounded-4 border-danger-subtle p-3 mb-4 small"
    >
      <strong>⚠️ 帳號下單權限受限：</strong>您的帳號目前因多次未取貨或異常紀錄已被系統暫停下單權限，如有疑問請聯繫品牌客服。
    </div>

    <div class="row g-4 g-lg-5 align-items-start">
      <div class="col-12 col-lg-7">
        <div class="card-korean p-3 p-sm-4 bg-white rounded-4 border shadow-xs">
          <h2 class="fs-6 fw-bold text-dark mb-4 pb-3 border-bottom">收件人與配送資訊</h2>

          <form @submit.prevent="submitOrder" class="row g-3 g-md-4 small">
            <div class="col-12 col-sm-6">
              <label class="form-label text-secondary mb-1">收件人姓名 *</label>
              <input v-model="form.recipientName" required type="text" class="form-control form-control-sm" placeholder="請輸入真實姓名（超取需核對證件）" />
            </div>

            <div class="col-12 col-sm-6">
              <label class="form-label text-secondary mb-1">聯絡手機 *</label>
              <input v-model="form.phone" required type="tel" class="form-control form-control-sm font-monospace" placeholder="0912345678（接收簡訊通知）" />
            </div>

            <div class="col-12">
              <label class="form-label text-secondary mb-1">電子信箱 (接收訂單通知) *</label>
              <input v-model="form.email" required type="email" class="form-control form-control-sm font-monospace" placeholder="name@example.com" />
            </div>

            <div class="col-12">
              <label class="form-label text-secondary mb-1">配送方式 *</label>
              <select v-model="selectedShippingOption" class="form-select form-select-sm">
                <option value="CVS_711">7-ELEVEN 超商純取貨 (運費 NT$ 60)</option>
                <option value="CVS_FAMI">全家 FamilyMart 超商純取貨 (運費 NT$ 60)</option>
                <option value="HOME">黑貓宅急便宅配到府 (運費 NT$ 100)</option>
              </select>
            </div>

            <div v-if="form.shippingMethod === 'CVS'" class="col-12">
              <div class="p-3 p-sm-4 rounded-4 border bg-light d-flex flex-column gap-3">
                <div class="d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-between gap-3">
                  <div>
                    <div class="fw-bold text-dark font-monospace mb-1" style="font-size: 12px;">
                      🏪 {{ form.logisticsSubType === '全家' ? '全家 FamilyMart 綠界電子地圖選店 *' : '7-ELEVEN 官方電子地圖選店 *' }}
                    </div>
                    <div class="text-muted" style="font-size: 11px;">
                      點擊開啟 {{ form.logisticsSubType }} 地圖，選取門市後將自動跳回並帶入店號、店名與地址
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm rounded-pill px-4 py-2 font-monospace fw-bold cvs-map-btn flex-shrink-0"
                    :disabled="isOpeningMap"
                    @click="openCvsMap"
                  >
                    <span v-if="isOpeningMap">開啟地圖中...</span>
                    <span v-else>🗺️ {{ form.storeId ? `重新選擇 ${form.logisticsSubType} 門市` : `開啟 ${form.logisticsSubType} 電子地圖選店` }}</span>
                  </button>
                </div>

                <div class="p-3 rounded-3 border bg-white d-flex flex-column gap-3">
                  <div class="d-flex align-items-center justify-content-between flex-wrap gap-2">
                    <span class="font-monospace fw-bold" :class="form.storeId ? 'text-success' : 'text-secondary'" style="font-size: 11.5px;">
                      {{ form.storeId ? `✓ 已帶入 ${form.logisticsSubType} 門市：${form.storeName} (${form.storeId})` : '尚未選取門市（點擊上方按鈕選店後自動填入）' }}
                    </span>
                    <button
                      v-if="form.storeId || form.storeName"
                      type="button"
                      class="btn btn-link btn-sm text-muted p-0 text-decoration-none font-monospace"
                      style="font-size: 11px;"
                      @click="clearSelectedStore"
                    >
                      清除重選
                    </button>
                  </div>

                  <div class="row g-2 g-sm-3">
                    <div class="col-12 col-sm-4">
                      <label class="form-label text-secondary mb-1" style="font-size: 11px;">門市代號 *</label>
                      <input
                        v-model="form.storeId"
                        type="text"
                        class="form-control form-control-sm font-monospace"
                        placeholder="選店自動帶入"
                      />
                    </div>
                    <div class="col-12 col-sm-8">
                      <label class="form-label text-secondary mb-1" style="font-size: 11px;">門市名稱 *</label>
                      <input
                        v-model="form.storeName"
                        type="text"
                        class="form-control form-control-sm"
                        placeholder="選店自動帶入"
                      />
                    </div>
                    <div class="col-12">
                      <label class="form-label text-secondary mb-1" style="font-size: 11px;">門市地址</label>
                      <input
                        v-model="form.storeAddress"
                        type="text"
                        class="form-control form-control-sm"
                        placeholder="選店自動帶入地址"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div v-else class="col-12">
              <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2">
                <label class="form-label text-secondary mb-0">宅配收件地址 *</label>
                <button
                  type="button"
                  class="btn btn-outline-dark btn-sm rounded-pill px-3 py-1 font-monospace d-inline-flex align-items-center gap-1"
                  style="font-size: 11px;"
                  :disabled="isLoadingSavedAddresses"
                  @click="handleAutoFillAddress"
                >
                  <span>{{ isLoadingSavedAddresses ? '讀取中...' : '📍 自動填入常用地址' }}</span>
                </button>
              </div>
              <input
                v-model="form.shippingAddress"
                required
                type="text"
                class="form-control form-control-sm"
                placeholder="請輸入完整縣市、區、街道地址"
              />

              <div
                v-if="showSavedAddressPicker && savedAddresses.length > 0"
                class="mt-3 p-3 rounded-3 border bg-light d-flex flex-column gap-2"
              >
                <div class="d-flex align-items-center justify-content-between flex-wrap gap-2">
                  <span class="font-monospace fw-bold text-dark" style="font-size: 11.5px;">
                    會員中心已儲存地址（點擊套用）
                  </span>
                  <button
                    type="button"
                    class="btn btn-link btn-sm text-muted p-0 text-decoration-none font-monospace"
                    style="font-size: 11px;"
                    @click="showSavedAddressPicker = false"
                  >
                    收合
                  </button>
                </div>
                <button
                  v-for="addr in savedAddresses"
                  :key="addr.id"
                  type="button"
                  class="btn btn-sm text-start bg-white border rounded-3 p-3 d-flex flex-column gap-1 saved-address-option"
                  :class="{ 'border-dark': form.shippingAddress === formatSavedAddress(addr) }"
                  @click="selectSavedAddress(addr)"
                >
                  <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 w-100">
                    <span class="fw-bold text-dark" style="font-size: 12px;">
                      {{ addr.recipientName }}
                      <span class="font-monospace text-muted fw-normal ms-1">{{ addr.phone }}</span>
                    </span>
                    <span
                      v-if="addr.isDefault"
                      class="badge bg-dark text-white rounded-pill font-monospace"
                      style="font-size: 10px;"
                    >
                      預設
                    </span>
                  </div>
                  <div class="text-secondary" style="font-size: 12px;">
                    {{ addr.city }} {{ addr.district }} {{ addr.detail }}
                  </div>
                </button>
              </div>
            </div>

            <div class="col-12 pt-3 mt-2 border-top">
              <label class="form-label text-secondary mb-2">付款方式 *</label>
              <div class="d-flex flex-column gap-3">
                <label
                  v-for="opt in paymentOptions"
                  :key="opt.value"
                  class="p-3 rounded-3 border d-flex align-items-center justify-content-between flex-wrap gap-2 cursor-pointer saved-address-option"
                  :class="form.paymentMethod === opt.value ? 'border-dark bg-light' : 'bg-white'"
                  style="cursor: pointer;"
                >
                  <div class="d-flex align-items-center gap-3 flex-grow-1" style="min-width: 0;">
                    <input
                      v-model="form.paymentMethod"
                      type="radio"
                      name="paymentMethod"
                      :value="opt.value"
                      class="form-check-input mt-0 flex-shrink-0"
                    />
                    <div class="flex-grow-1" style="min-width: 0;">
                      <div class="font-monospace fw-bold text-dark" style="font-size: 13px;">{{ opt.label }}</div>
                      <div class="text-muted" style="font-size: 11px;">{{ opt.desc }}</div>
                    </div>
                  </div>
                  <span
                    class="badge font-monospace flex-shrink-0"
                    :class="opt.badgeClass"
                    style="font-size: 10px;"
                  >
                    {{ opt.badge }}
                  </span>
                </label>
              </div>
            </div>
          </form>
        </div>
      </div>

      <div class="col-12 col-lg-5">
        <div class="card-korean p-3 p-sm-4 bg-white rounded-4 border shadow-xs sticky-lg-top" style="top: 90px;">
          <h2 class="fs-6 fw-bold text-dark mb-4 pb-3 border-bottom">已選結帳商品 ({{ checkoutItems.length }} 項)</h2>

          <div v-if="checkoutItems.length > 0" class="d-flex flex-column gap-3 mb-4">
            <div
              v-for="item in checkoutItems"
              :key="item.cartItemId"
              class="d-flex align-items-center justify-content-between gap-3 pb-3 border-bottom small"
            >
              <div class="d-flex align-items-center gap-3 flex-grow-1" style="min-width: 0;">
                <div class="rounded-2 overflow-hidden border flex-shrink-0" style="width: 48px; height: 60px; background-color: #f5f2ed;">
                  <img :src="item.image" class="w-100 h-100 object-fit-cover" />
                </div>
                <div class="flex-grow-1" style="min-width: 0; overflow: hidden;">
                  <strong class="text-dark d-block text-truncate mb-1" :title="item.name">{{ item.name }}</strong>
                  <span class="text-muted font-monospace d-block text-truncate" style="font-size: 11px;">{{ item.color }} / {{ item.size }} × {{ item.quantity }}</span>
                </div>
              </div>

              <div class="d-flex align-items-center gap-2 flex-shrink-0">
                <span class="font-monospace fw-bold text-dark text-nowrap">
                  NT$ {{ (item.price * item.quantity).toLocaleString() }}
                </span>
                <button
                  type="button"
                  class="btn btn-outline-secondary btn-sm rounded-circle p-0 d-inline-flex align-items-center justify-content-center"
                  style="width: 24px; height: 24px; font-size: 13px; line-height: 1;"
                  title="從本次結帳移除"
                  @click="removeCheckoutItem(item.cartItemId)"
                >
                  ×
                </button>
              </div>
            </div>
          </div>

          <div v-else class="text-center py-4 text-muted small mb-4">
            尚未勾選任何結帳商品，請返回購物車重新勾選！
            <div class="mt-3">
              <router-link to="/category" class="btn btn-outline-dark btn-sm rounded-pill px-4">前往選購商品</router-link>
            </div>
          </div>

          <div v-if="checkoutItems.length > 0" class="p-3 p-sm-4 bg-light rounded-4 border mb-4 d-flex flex-column gap-3 small font-monospace">
            <div>
              <label class="form-label text-dark fw-bold mb-2" style="font-size: 11.5px;">選擇或輸入優惠券</label>
              <div class="d-flex gap-2 mb-2">
                <select v-model="selectedCouponId" class="form-select form-select-sm font-monospace" @change="applyCoupon">
                  <option value="">-- 請選擇可用優惠券 --</option>
                  <option
                    v-for="cpn in availableCoupons"
                    :key="cpn.instanceId"
                    :value="cpn.instanceId"
                    :disabled="cartStore.totalPrice < cpn.minSpend"
                  >
                    [{{ cpn.code }}] {{ cpn.title }} ({{ cpn.type === 'FIXED' ? `-$${cpn.value}` : `${Math.round(cpn.value * 100)}折` }})
                  </option>
                </select>
              </div>

              <div class="input-group input-group-sm">
                <input
                  v-model="inputCouponCode"
                  type="text"
                  class="form-control text-uppercase"
                  placeholder="輸入優惠碼 (如 WINTER88)..."
                  @keyup.enter="handleClaimAndApplyCode"
                />
                <button
                  type="button"
                  class="btn btn-dark px-3 text-nowrap font-monospace"
                  @click="handleClaimAndApplyCode"
                >
                  新增並套用
                </button>
              </div>

              <div v-if="appliedCoupon" class="text-success mt-2" style="font-size: 11px;">
                ✓ 已套用【{{ appliedCoupon.title }}】，折抵 NT$ {{ couponDiscountAmount.toLocaleString() }}
              </div>
            </div>

            <div class="pt-3 border-top">
              <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
                <label class="form-label text-dark fw-bold mb-0" style="font-size: 11.5px;">
                  紅利點數 (可用 {{ currentUserPoints }} 點 · 上限 {{ pointsMaxPercent }}%)
                </label>
                <button
                  type="button"
                  class="btn btn-link btn-sm p-0 text-decoration-none font-monospace"
                  style="font-size: 11px;"
                  :disabled="maxUsablePoints === 0"
                  @click="useMaxPoints"
                >
                  全部折抵 (最多 {{ maxUsablePoints }} 點)
                </button>
              </div>
              <div class="input-group input-group-sm">
                <input
                  v-model.number="pointsToUse"
                  type="number"
                  min="0"
                  step="100"
                  :max="maxUsablePoints"
                  :disabled="maxUsablePoints === 0"
                  class="form-control font-monospace"
                  placeholder="輸入 100 的倍數..."
                />
                <span class="input-group-text font-monospace bg-white">點 (100點折$10)</span>
              </div>
              <div v-if="pointsEligibleCategories !== null" class="text-muted mt-2" style="font-size: 11px;">
                <template v-if="pointsEligibleCategories.length === 0 || pointsMaxPercent === 0">
                  目前未開放紅利點數折抵
                </template>
                <template v-else-if="eligibleSubtotalForPoints === 0">
                  購物車內無符合折抵類別（{{ eligibleCategoryLabels }}）之商品
                </template>
                <template v-else>
                  適用類別：{{ eligibleCategoryLabels }}（本單可折抵上限 {{ maxUsablePoints }} 點）
                </template>
              </div>
            </div>
          </div>

          <div class="d-flex flex-column gap-2 small font-monospace pt-3 border-top">
            <div class="d-flex justify-content-between align-items-baseline gap-2">
              <span class="text-muted">已選商品小計</span>
              <span class="text-dark text-nowrap">NT$ {{ cartStore.totalPrice.toLocaleString() }}</span>
            </div>
            <div v-if="couponDiscountAmount > 0" class="d-flex justify-content-between align-items-baseline gap-2 text-success">
              <span>優惠券折抵</span>
              <span class="text-nowrap">- NT$ {{ couponDiscountAmount.toLocaleString() }}</span>
            </div>
            <div v-if="pointsDiscountAmount > 0" class="d-flex justify-content-between align-items-baseline gap-2 text-success">
              <span>紅利點數折抵 ({{ effectivePointsUsed.toLocaleString() }} 點)</span>
              <span class="text-nowrap">- NT$ {{ pointsDiscountAmount.toLocaleString() }}</span>
            </div>
            <div class="d-flex justify-content-between align-items-baseline flex-wrap gap-1">
              <span class="text-muted">物流運費 ({{ form.shippingMethod === 'CVS' ? `${form.logisticsSubType} 純取貨` : '黑貓宅配' }})</span>
              <span v-if="isFreeShippingQualified" class="text-success fw-bold text-end ms-auto">
                NT$ 0 (滿 ${{ freeShippingThreshold.toLocaleString() }} 免運)
              </span>
              <span v-else class="text-dark text-end ms-auto">NT$ {{ shippingFee }}</span>
            </div>
            <div v-if="freeShippingEnabled && !isFreeShippingQualified" class="text-end text-muted" style="font-size: 11px;">
              再消費 NT$ {{ freeShippingRemaining.toLocaleString() }} 即享免運優惠
            </div>
            <div class="d-flex justify-content-between align-items-baseline gap-2 fs-6 fw-bold text-dark pt-3 mt-1 border-top">
              <span>實付總金額</span>
              <span class="text-primary fs-5 text-nowrap">NT$ {{ finalTotalAmount.toLocaleString() }}</span>
            </div>
          </div>

          <div class="mt-4">
            <button
              type="button"
              class="btn btn-dark w-100 rounded-pill py-3 fw-bold shadow-2xs"
              :disabled="isSubmitting || checkoutItems.length === 0 || currentUser?.riskStatus === 'BLOCK_ORDER'"
              @click="submitOrder"
            >
              <span v-if="isSubmitting">正在連線至 {{ form.paymentMethod }} 付款頁面...</span>
              <span v-else>前往 {{ form.paymentMethod }} 線上付款 (NT$ {{ finalTotalAmount.toLocaleString() }})</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </main>
</template>
<script setup>
import { reactive, ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCartStore } from '../stores/cartStore'
import { useAuthStore } from '../stores/authStore'
import { useMarketingStore } from '../stores/marketingStore'
import { useProductStore } from '../stores/productStore'
import { getAuthToken } from '../services/apiClient'
import { submitEcpayForm } from '../services/ecpay'
import { showToast } from '../composables/useToast'
import { openAuthModal } from '../composables/useAuthModal'

const CHECKOUT_DRAFT_KEY = 'md_checkout_form_draft_v1'

const route = useRoute()
const router = useRouter()
const cartStore = useCartStore()
const authStore = useAuthStore()
const marketingStore = useMarketingStore()
const productStore = useProductStore()

const isSubmitting = ref(false)
const isOpeningMap = ref(false)
const isLoadingSavedAddresses = ref(false)
const showSavedAddressPicker = ref(false)
const checkoutItems = computed(() => cartStore.selectedItems)
const pendingSelectedIds = ref(null)
const hasAppliedSnapshot = ref(false)
const isReturningFromMap = ref(route.query.cvsSelected === '1')

const savedAddresses = computed(() =>
  Array.isArray(authStore.user?.savedAddresses) ? authStore.user.savedAddresses : []
)

const removeCheckoutItem = (cartItemId) => {
  cartStore.removeItem(cartItemId)
  if (Array.isArray(pendingSelectedIds.value)) {
    pendingSelectedIds.value = pendingSelectedIds.value.filter(id => id !== cartItemId)
    saveCheckoutDraft()
  }
}

const form = reactive({
  recipientName: authStore.user?.name || '',
  phone: authStore.user?.phone || '',
  email: authStore.user?.email || '',
  shippingMethod: 'CVS',
  logisticsSubType: '7-11',
  storeId: '',
  storeName: '',
  storeAddress: '',
  shippingAddress: '',
  paymentMethod: 'LINE Pay'
})

const selectedShippingOption = computed({
  get: () => {
    if (form.shippingMethod === 'HOME') return 'HOME'
    return form.logisticsSubType === '全家' ? 'CVS_FAMI' : 'CVS_711'
  },
  set: (val) => {
    if (val === 'HOME') {
      form.shippingMethod = 'HOME'
      return
    }
    const nextBrand = val === 'CVS_FAMI' ? '全家' : '7-11'
    if (form.logisticsSubType !== nextBrand) {
      clearSelectedStore()
    }
    form.shippingMethod = 'CVS'
    form.logisticsSubType = nextBrand
  }
})

const paymentOptions = [
  {
    value: 'LINE Pay',
    label: 'LINE Pay 線上支付 (API v3)',
    desc: '支援 LINE Pay 餘額與綁定信用卡付款',
    badge: 'LINE Pay 沙盒/正式',
    badgeClass: 'bg-success-subtle text-success border border-success-subtle'
  },
  {
    value: '信用卡一次付清',
    label: '綠界 ECPay 信用卡一次付清',
    desc: '測試卡號：4311-9522-2222-2222（3D 簡訊碼 1234）',
    badge: '綠界測試環境',
    badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle'
  },
  {
    value: '超商代碼繳費',
    label: '綠界 ECPay 超商代碼繳費',
    desc: '取得超商繳費代碼後至四大超商機台繳費',
    badge: '綠界測試環境',
    badgeClass: 'bg-primary-subtle text-primary border border-primary-subtle'
  }
]

const formatSavedAddress = (addr) => {
  if (!addr) return ''
  return [addr.city, addr.district, addr.detail].map(v => String(v || '').trim()).filter(Boolean).join('')
}

const applySavedAddressToForm = (addr, { closePicker = false } = {}) => {
  if (!addr) return
  const fullAddr = formatSavedAddress(addr)
  if (fullAddr) form.shippingAddress = fullAddr
  if (!form.recipientName.trim() && addr.recipientName) {
    form.recipientName = String(addr.recipientName).trim()
  }
  if (!form.phone.trim() && addr.phone) {
    form.phone = String(addr.phone).trim()
  }
  if (closePicker) {
    showSavedAddressPicker.value = false
  }
  showToast('已自動填入會員中心常用收件地址！', 'success', '已帶入地址')
}

const selectSavedAddress = (addr) => {
  applySavedAddressToForm(addr, { closePicker: true })
}

const handleAutoFillAddress = async () => {
  if (!authStore.isLoggedIn) {
    showToast('請先登入會員帳號，即可自動填入常用收件地址！', 'warning', '尚未登入')
    openAuthModal()
    return
  }

  if (savedAddresses.value.length === 0) {
    isLoadingSavedAddresses.value = true
    try {
      await authStore.initSession(true)
    } finally {
      isLoadingSavedAddresses.value = false
    }
  }

  const list = savedAddresses.value
  if (list.length === 0) {
    showToast('會員中心尚未儲存常用收件地址，請先至會員中心新增！', 'info', '尚無常用地址')
    return
  }

  if (list.length === 1) {
    applySavedAddressToForm(list[0], { closePicker: true })
    return
  }

  const defaultAddr = list.find(a => a.isDefault) || list[0]
  applySavedAddressToForm(defaultAddr, { closePicker: false })
  showSavedAddressPicker.value = true
}

const selectedCouponId = ref('')
const appliedCoupon = ref(null)
const inputCouponCode = ref('')
const currentUser = computed(() => authStore.user || {})
const getTaipeiYmd = (dateInput = new Date()) => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(dateInput))
  } catch {
    return ''
  }
}

const usedLifetimeCouponCodes = computed(() => {
  const codes = new Set()
  for (const c of currentUser.value.myCoupons || []) {
    if (c.isUsed && c.code) {
      codes.add(c.code)
    }
  }
  return codes
})

const availableCoupons = computed(() => {
  const todayYmd = getTaipeiYmd()
  return (authStore.availableUserCoupons || currentUser.value.myCoupons || []).filter(c => {
    if (c.isUsed) return false
    if (c.expiryDate && c.expiryDate < todayYmd) return false
    return true
  })
})
const currentUserPoints = computed(() => Number(currentUser.value.points || 0))
const pointsToUse = ref(0)

const saveCheckoutDraft = () => {
  try {
    const idsToSave = Array.isArray(pendingSelectedIds.value)
      ? pendingSelectedIds.value
      : checkoutItems.value.map(i => i.cartItemId)

    sessionStorage.setItem(
      CHECKOUT_DRAFT_KEY,
      JSON.stringify({
        recipientName: form.recipientName,
        phone: form.phone,
        email: form.email,
        shippingMethod: form.shippingMethod,
        logisticsSubType: form.logisticsSubType,
        paymentMethod: form.paymentMethod,
        storeId: form.storeId,
        storeName: form.storeName,
        storeAddress: form.storeAddress,
        shippingAddress: form.shippingAddress,
        selectedCouponId: selectedCouponId.value,
        pointsToUse: pointsToUse.value,
        selectedItemIds: idsToSave
      })
    )
  } catch {
    // ignore storage error
  }
}

const open711OfficialMap = () => {
  pendingSelectedIds.value = checkoutItems.value.map(i => i.cartItemId)
  saveCheckoutDraft()
  const callbackUrl = `${window.location.origin}/api/cvs-map-callback?brand=7-11`
  const mapUrl = `https://emap.presco.com.tw/c2cemap.ashx?eshopid=870&&servicetype=1&url=${encodeURIComponent(callbackUrl)}`
  window.location.href = mapUrl
}

const openEcpayCvsMap = async (brand = '全家') => {
  if (isOpeningMap.value) return
  pendingSelectedIds.value = checkoutItems.value.map(i => i.cartItemId)
  saveCheckoutDraft()
  isOpeningMap.value = true
  try {
    const res = await fetch('/api/ecpay-cvs-map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brand,
        isCollection: 'N',
        device: typeof window !== 'undefined' && window.innerWidth < 768 ? '1' : '0',
        originUrl: window.location.origin
      })
    })
    const data = await res.json()
    if (data.success && data.actionUrl && data.formFields) {
      submitEcpayForm(data.actionUrl, data.formFields)
    } else {
      isOpeningMap.value = false
      showToast(data.message || '無法開啟綠界超商電子地圖', 'error', '開啟地圖失敗')
    }
  } catch (err) {
    isOpeningMap.value = false
    showToast('連線至超商電子地圖失敗：' + err.message, 'error', '連線異常')
  }
}

const openCvsMap = () => {
  if (form.logisticsSubType === '全家') {
    openEcpayCvsMap('全家')
  } else {
    open711OfficialMap()
  }
}

const tryRestoreSelectedSnapshot = () => {
  if (!isReturningFromMap.value || hasAppliedSnapshot.value) return
  if (!Array.isArray(pendingSelectedIds.value)) return
  if (!Array.isArray(cartStore.items) || cartStore.items.length === 0) return

  cartStore.applySelectedSnapshot(pendingSelectedIds.value)
  hasAppliedSnapshot.value = true
}

watch(
  () => cartStore.items,
  () => {
    tryRestoreSelectedSnapshot()
  },
  { deep: true, immediate: true }
)

onMounted(() => {
  marketingStore.fetchMarketingConfig()
  if (!Array.isArray(productStore.products) || productStore.products.length === 0) {
    productStore.fetchProducts()
  }

  if (isReturningFromMap.value) {
    try {
      const rawDraft = sessionStorage.getItem(CHECKOUT_DRAFT_KEY)
      if (rawDraft) {
        const draft = JSON.parse(rawDraft)
        if (draft.recipientName) form.recipientName = draft.recipientName
        if (draft.phone) form.phone = draft.phone
        if (draft.email) form.email = draft.email
        if (draft.shippingMethod) form.shippingMethod = draft.shippingMethod
        if (draft.logisticsSubType) form.logisticsSubType = draft.logisticsSubType
        if (draft.paymentMethod) form.paymentMethod = draft.paymentMethod
        if (draft.storeId) form.storeId = draft.storeId
        if (draft.storeName) form.storeName = draft.storeName
        if (draft.storeAddress) form.storeAddress = draft.storeAddress
        if (draft.shippingAddress) form.shippingAddress = draft.shippingAddress
        if (draft.selectedCouponId) selectedCouponId.value = draft.selectedCouponId
        if (Number.isFinite(Number(draft.pointsToUse))) pointsToUse.value = Number(draft.pointsToUse)
        if (Array.isArray(draft.selectedItemIds)) {
          pendingSelectedIds.value = draft.selectedItemIds
          tryRestoreSelectedSnapshot()
        }
      }
    } catch {
      // ignore
    }

    if (route.query.storeId) {
      const returnedBrand = String(route.query.brand || '').trim() === '全家' ? '全家' : '7-11'
      form.shippingMethod = 'CVS'
      form.logisticsSubType = returnedBrand
      form.storeId = String(route.query.storeId || '')
      form.storeName = String(route.query.storeName || '')
      form.storeAddress = String(route.query.storeAddress || '')
      saveCheckoutDraft()
      showToast(`已自動帶入 ${returnedBrand} 門市：${form.storeName} (${form.storeId})`, 'success', `${returnedBrand} 門市已選取`)
    }
    router.replace({ path: '/checkout' })
  } else {
    try {
      sessionStorage.removeItem(CHECKOUT_DRAFT_KEY)
    } catch {
      // ignore
    }
  }
})

const clearSelectedStore = () => {
  form.storeId = ''
  form.storeName = ''
  form.storeAddress = ''
}

watch(
  () => authStore.user,
  (u) => {
    if (!u) return
    if (!form.recipientName && u.name) form.recipientName = u.name
    if (!form.phone && u.phone) form.phone = u.phone
    if (!form.email && u.email) form.email = u.email
  },
  { immediate: true, deep: true }
)

const handleClaimAndApplyCode = async () => {
  const code = inputCouponCode.value.trim().toUpperCase()
  if (!code) {
    showToast('請先輸入優惠碼再進行領取！', 'warning', '提示')
    return
  }

  if (!authStore.isLoggedIn) {
    showToast('請先登入會員帳號再領取優惠券！', 'warning', '請先登入')
    openAuthModal()
    return
  }

  if (authStore.claimCouponByCode) {
    const res = await authStore.claimCouponByCode(code, '結帳頁面手動輸入領取')
    if (res?.success) {
      showToast(res.message || `已領取並套用優惠碼 ${code}！`, 'success', '領取成功')
      inputCouponCode.value = ''
      const newlyAdded = availableCoupons.value.find(c => c.code === code) || availableCoupons.value[0]
      if (newlyAdded) {
        selectedCouponId.value = newlyAdded.instanceId
        applyCoupon()
      }
    } else {
      showToast(res?.message || `${code} 優惠碼無效、已過期或不符合領取條件。`, 'error', '領取失敗')
    }
  } else {
    showToast('請先登入會員以使用優惠碼功能！', 'error', '領取失敗')
  }
}

const applyCoupon = () => {
  if (!selectedCouponId.value) {
    appliedCoupon.value = null
    return
  }
  const found = availableCoupons.value.find(c => c.instanceId === selectedCouponId.value)
  if (!found) {
    selectedCouponId.value = ''
    appliedCoupon.value = null
    return
  }
  if (usedLifetimeCouponCodes.value.has(found.code)) {
    showToast(`優惠券【${found.title}】每個帳號限使用一次，您已使用過此優惠券！`, 'warning', '無法套用優惠券')
    selectedCouponId.value = ''
    appliedCoupon.value = null
    return
  }
  if (cartStore.totalPrice >= found.minSpend) {
    appliedCoupon.value = found
  } else {
    showToast('未達此優惠券之低消門檻！', 'warning', '無法套用優惠券')
    selectedCouponId.value = ''
    appliedCoupon.value = null
  }
}

const couponDiscountAmount = computed(() => {
  if (!appliedCoupon.value) return 0
  const cpn = appliedCoupon.value
  if (cpn.type === 'FIXED') {
    return Math.min(cartStore.totalPrice, cpn.value)
  } else if (cpn.type === 'PERCENT') {
    const rawDiscount = Math.round(cartStore.totalPrice * (1 - cpn.value))
    if (cpn.maxDiscount && cpn.maxDiscount > 0) {
      return Math.min(rawDiscount, cpn.maxDiscount)
    }
    return rawDiscount
  }
  return 0
})

const storeSettings = computed(() => marketingStore.storeSettings || {
  freeShippingEnabled: true,
  freeShippingThreshold: 1500,
  pointsMaxDiscountPercent: 50,
  pointsEligibleCategories: null
})

const freeShippingEnabled = computed(() => storeSettings.value.freeShippingEnabled !== false)
const freeShippingThreshold = computed(() => Math.max(0, Number(storeSettings.value.freeShippingThreshold ?? 1500)))
const isFreeShippingQualified = computed(() => freeShippingEnabled.value && cartStore.totalPrice >= freeShippingThreshold.value)
const freeShippingRemaining = computed(() => Math.max(0, freeShippingThreshold.value - cartStore.totalPrice))

const pointsMaxPercent = computed(() => Math.min(100, Math.max(0, Number(storeSettings.value.pointsMaxDiscountPercent ?? 50))))
const pointsEligibleCategories = computed(() =>
  Array.isArray(storeSettings.value.pointsEligibleCategories) ? storeSettings.value.pointsEligibleCategories : null
)

const SEASON_CATEGORY_LABELS = {
  NEW: '新品',
  OFF_SEASON: '過季商品'
}

const eligibleCategoryLabels = computed(() => {
  if (!pointsEligibleCategories.value) return '全類別'
  return pointsEligibleCategories.value.map(v => SEASON_CATEGORY_LABELS[v] || v).join('、')
})

const getItemSeasonType = (item) => {
  const prod = (productStore.products || []).find(p => Number(p.id) === Number(item.id))
  return prod?.seasonType || item.seasonType || 'NEW'
}

const eligibleSubtotalForPoints = computed(() => {
  const cats = pointsEligibleCategories.value
  if (!cats) return cartStore.totalPrice
  const set = new Set(cats)
  return checkoutItems.value.reduce((sum, item) => {
    if (set.has(getItemSeasonType(item))) {
      return sum + cartStore.getLiveUnitPrice(item) * (Number(item.quantity) || 0)
    }
    return sum
  }, 0)
})

const maxUsablePoints = computed(() => {
  const subtotalAfterCoupon = Math.max(0, cartStore.totalPrice - couponDiscountAmount.value)
  const categoryCapTwd = Math.floor(eligibleSubtotalForPoints.value * (pointsMaxPercent.value / 100))
  const maxDiscountTwd = Math.min(subtotalAfterCoupon, categoryCapTwd)
  return Math.min(Math.floor(currentUserPoints.value / 100) * 100, Math.floor(maxDiscountTwd / 10) * 100)
})

const effectivePointsUsed = computed(() =>
  Math.min(maxUsablePoints.value, Math.max(0, Math.floor((Number(pointsToUse.value) || 0) / 100) * 100))
)

const pointsDiscountAmount = computed(() => Math.floor(effectivePointsUsed.value / 10))

watch(maxUsablePoints, (maxVal) => {
  if (Number(pointsToUse.value) > maxVal) {
    pointsToUse.value = maxVal
  }
})

const useMaxPoints = () => {
  pointsToUse.value = maxUsablePoints.value
}

const shippingFee = computed(() => {
  if (isFreeShippingQualified.value) return 0
  return form.shippingMethod === 'HOME' ? 100 : 60
})

const finalTotalAmount = computed(() => {
  const subtotal = cartStore.totalPrice
  const discount = couponDiscountAmount.value
  return Math.max(0, subtotal - discount - pointsDiscountAmount.value) + shippingFee.value
})

const submitOrder = async () => {
  if (currentUser.value?.riskStatus === 'BLOCK_ORDER') {
    showToast('您的帳號目前受風控管制，無法建立新訂單。', 'error', '下單權限受限')
    return
  }
  if (checkoutItems.value.length === 0) {
    showToast('購物車中沒有勾選任何結帳商品！', 'warning', '尚未勾選商品')
    return
  }
  if (!form.recipientName || !form.phone) {
    showToast('請完整填寫收件人姓名與聯絡手機！', 'warning', '資料未完整')
    return
  }
  const cvsBrand = form.logisticsSubType === '全家' ? '全家' : '7-11'
  if (form.shippingMethod === 'CVS' && (!form.storeId.trim() || !form.storeName.trim())) {
    showToast(`請先開啟 ${cvsBrand} 電子地圖選擇取貨門市！`, 'warning', `尚未選擇 ${cvsBrand} 門市`)
    return
  }
  if (form.shippingMethod === 'HOME' && !form.shippingAddress.trim()) {
    showToast('請完整填寫宅配收件地址！', 'warning', '資料未完整')
    return
  }

  isSubmitting.value = true

  const cleanPointsUsed = effectivePointsUsed.value
  const totalDiscount = couponDiscountAmount.value + pointsDiscountAmount.value
  const orderId = 'MD-' + Date.now()

  const lineProducts = checkoutItems.value.map(item => ({
    id: String(item.id),
    name: `${item.name} (${item.color}/${item.size})`,
    quantity: Number(item.quantity),
    price: Math.round(Number(item.price))
  }))

  if (shippingFee.value > 0) {
    lineProducts.push({
      id: 'SHIPPING',
      name: form.shippingMethod === 'HOME' ? '黑貓宅急便運費' : `${cvsBrand} 純取貨運費`,
      quantity: 1,
      price: Math.round(shippingFee.value)
    })
  }

  if (totalDiscount > 0) {
    lineProducts.push({
      id: 'DISCOUNT',
      name: '優惠券與紅利點數折抵',
      quantity: 1,
      price: -Math.round(totalDiscount)
    })
  }

  const packages = [
    {
      id: 'PKG-' + orderId,
      amount: Math.round(finalTotalAmount.value),
      name: 'M&D SELECT 韓系選品訂單',
      products: lineProducts
    }
  ]

  const resolvedAddress =
    form.shippingMethod === 'CVS'
      ? `[${cvsBrand}] ${form.storeName.trim()} (${form.storeId.trim()})${form.storeAddress.trim() ? ` - ${form.storeAddress.trim()}` : ''}`
      : form.shippingAddress.trim()

  const pendingOrderDraft = {
    orderId,
    createdAt: new Date().toISOString().replace('T', ' ').substring(0, 16),
    status: '待付款',
    items: JSON.parse(JSON.stringify(checkoutItems.value)),
    totalAmount: Math.round(finalTotalAmount.value),
    subtotal: cartStore.totalPrice,
    couponDiscount: couponDiscountAmount.value,
    pointsUsed: cleanPointsUsed,
    appliedCouponInstanceId: appliedCoupon.value?.instanceId || null,
    shippingFee: shippingFee.value,
    shippingMethod: form.shippingMethod,
    logisticsSubType: form.shippingMethod === 'CVS' ? cvsBrand : null,
    storeId: form.shippingMethod === 'CVS' ? form.storeId.trim() : null,
    storeName: form.shippingMethod === 'CVS' ? form.storeName.trim() : null,
    storeAddress: form.shippingMethod === 'CVS' ? form.storeAddress.trim() : null,
    shippingAddress: resolvedAddress,
    paymentMethod: form.paymentMethod || 'LINE Pay',
    recipientName: form.recipientName,
    phone: form.phone,
    email: form.email,
    rewardsSettled: false
  }
  sessionStorage.setItem('md_pending_linepay_order', JSON.stringify(pendingOrderDraft))

  try {
    const token = getAuthToken()
    const isLinePay = form.paymentMethod === 'LINE Pay'
    const endpoint = isLinePay ? '/api/linepay-request' : '/api/ecpay-request'
    const payload = isLinePay
      ? {
          orderId,
          amount: Math.round(finalTotalAmount.value),
          packages,
          originUrl: window.location.origin,
          orderDraft: pendingOrderDraft
        }
      : {
          orderId,
          paymentMethod: form.paymentMethod,
          originUrl: window.location.origin,
          orderDraft: pendingOrderDraft
        }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    })

    const data = await res.json()

    if (isLinePay && data.success && data.paymentUrl) {
      cartStore.items = cartStore.items.filter(i => !i.selected)
      sessionStorage.removeItem(CHECKOUT_DRAFT_KEY)
      window.location.href = data.paymentUrl
    } else if (!isLinePay && data.success && data.actionUrl && data.formFields) {
      cartStore.items = cartStore.items.filter(i => !i.selected)
      sessionStorage.removeItem(CHECKOUT_DRAFT_KEY)
      submitEcpayForm(data.actionUrl, data.formFields)
    } else {
      isSubmitting.value = false
      showToast(`${form.paymentMethod} 請求失敗 (${data.returnCode || 'ERROR'})：${data.message || '請檢查環境變數或庫存狀態'}`, 'error', '金流請求失敗')
    }
  } catch (err) {
    isSubmitting.value = false
    showToast('連線至後端 API 失敗：' + err.message, 'error', '連線異常')
  }
}
</script>

<style scoped>
.saved-address-option {
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.saved-address-option:hover {
  border-color: #2d2621 !important;
  background-color: #fcfaf7 !important;
}
@media (max-width: 575.98px) {
  .cvs-map-btn {
    width: 100%;
  }
}
@media (max-width: 991.98px) {
  .checkout-main {
    padding-bottom: 5.5rem !important;
  }
}
</style>