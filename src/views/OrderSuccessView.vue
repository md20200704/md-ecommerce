<template>
  <main class="container py-5 px-3" style="max-width: 640px; margin: 0 auto;">
    <div class="bg-white rounded-4 border p-4 p-md-5 text-center shadow-xs" style="border-color: #e8e2da !important;">
      
      <!-- 1. 正在向金流伺服器確認扣款中 -->
      <div v-if="status === 'CONFIRMING'" class="py-4">
        <div class="spinner-border text-dark mb-3" role="status"></div>
        <h1 class="h5 fw-bold text-dark font-serif mb-2">
          {{ isEcpay ? '正在核對綠界金流付款結果...' : '正在確認 LINE Pay 付款狀態...' }}
        </h1>
        <p class="small text-muted font-monospace mb-0">
          正在與金流伺服器進行安全交易核對，請勿關閉視窗
        </p>
      </div>

      <!-- 2. 付款與訂單成立成功 -->
      <div v-else-if="status === 'SUCCESS'" class="py-2">
        <div class="d-inline-flex align-items-center justify-content-center rounded-circle bg-success-subtle text-success mb-3" style="width: 64px; height: 64px; font-size: 28px;">
          ✓
        </div>
        <div class="text-muted font-monospace mb-1" style="font-size: 11px; letter-spacing: 0.1em;">
          {{ isEcpay ? 'ECPAY PAYMENT CONFIRMED' : 'LINE PAY PAYMENT CONFIRMED' }}
        </div>
        <h1 class="h4 fw-bold text-dark font-serif mb-2">感謝您的訂購，付款已完成！</h1>
        <p class="small text-muted mb-4">
          我們已收到您的{{ isEcpay ? '綠界金流' : ' LINE Pay ' }}款項，倉庫人員將盡快為您安排出貨。
        </p>

        <div class="bg-light rounded-4 border p-3.5 text-start font-monospace small mb-4 d-flex flex-column gap-2" style="border-color: #ede8e1 !important; padding: 16px 20px;">
          <div class="d-flex justify-content-between">
            <span class="text-muted">訂單編號：</span>
            <strong class="text-dark">#{{ orderInfo.orderId }}</strong>
          </div>
          <div v-if="transactionId" class="d-flex justify-content-between">
            <span class="text-muted">{{ isEcpay ? '綠界交易編號：' : 'LINE Pay 交易序號：' }}</span>
            <span class="text-dark">{{ transactionId }}</span>
          </div>
          <div class="d-flex justify-content-between">
            <span class="text-muted">付款方式：</span>
            <span class="badge bg-success-subtle text-success border border-success-subtle">
              {{ orderInfo.paymentMethod || (isEcpay ? '綠界 ECPay' : 'LINE Pay') }} 已付款
            </span>
          </div>
          <div class="d-flex justify-content-between pt-2 border-top">
            <span class="text-muted">實付總金額：</span>
            <strong class="text-dark fs-6">NT$ {{ Number(orderInfo.amount || 0).toLocaleString() }}</strong>
          </div>
        </div>

        <div class="d-flex flex-column flex-sm-row justify-content-center gap-2.5">
          <router-link to="/profile" class="btn btn-dark rounded-pill px-4 py-2.5 fw-bold font-monospace" style="font-size: 12.5px;">
            前往會員中心查看訂單
          </router-link>
          <router-link to="/" class="btn btn-outline-dark rounded-pill px-4 py-2.5 font-monospace" style="font-size: 12.5px;">
            繼續逛逛選品
          </router-link>
        </div>
      </div>

      <!-- 3. 超商代碼 / ATM 取號完成（待繳費） -->
      <div v-else-if="status === 'CODE_ISSUED'" class="py-3">
        <div class="d-inline-flex align-items-center justify-content-center rounded-circle bg-warning-subtle text-warning-emphasis mb-3" style="width: 64px; height: 64px; font-size: 28px;">
          ⏳
        </div>
        <h1 class="h5 fw-bold text-dark font-serif mb-2">已取得繳費資訊，請盡快完成繳費</h1>
        <p class="small text-muted mb-4">
          訂單 <strong>#{{ orderInfo.orderId }}</strong> 目前為「待付款」，完成超商代碼或 ATM 轉帳後系統將自動為您安排出貨。
        </p>
        <div class="d-flex flex-column flex-sm-row justify-content-center gap-2.5">
          <router-link to="/profile" class="btn btn-dark rounded-pill px-4 py-2.5 fw-bold font-monospace" style="font-size: 12.5px;">
            前往會員中心查看訂單
          </router-link>
          <router-link to="/" class="btn btn-outline-dark rounded-pill px-4 py-2.5 font-monospace" style="font-size: 12.5px;">
            繼續逛逛選品
          </router-link>
        </div>
      </div>

      <!-- 4. 付款確認失敗 -->
      <div v-else class="py-3">
        <div class="d-inline-flex align-items-center justify-content-center rounded-circle bg-danger-subtle text-danger mb-3" style="width: 64px; height: 64px; font-size: 28px;">
          ✕
        </div>
        <h1 class="h5 fw-bold text-dark font-serif mb-2">
          {{ isEcpay ? '綠界付款未完成或失敗' : 'LINE Pay 付款確認失敗' }}
        </h1>
        <p class="small text-danger font-monospace mb-4">{{ errorMessage }}</p>
        <div class="d-flex flex-column flex-sm-row justify-content-center gap-2.5">
          <button
            v-if="orderInfo.orderId && canRetryPayment"
            type="button"
            class="btn btn-dark rounded-pill px-4 py-2.5 fw-bold font-monospace"
            style="font-size: 12.5px;"
            :disabled="isRetrying"
            @click="retryOrderPayment"
          >
            {{ isRetrying ? '正在開啟付款頁面...' : '重新發起付款' }}
          </button>
          <router-link to="/profile" class="btn btn-outline-dark rounded-pill px-4 py-2.5 font-monospace" style="font-size: 12.5px;">
            前往會員中心查看訂單
          </router-link>
        </div>
      </div>

    </div>
  </main>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useCartStore } from '../stores/cartStore'
import { useAdminStore } from '../stores/adminStore'
import { useAuthStore } from '../stores/authStore'
import { useProductStore } from '../stores/productStore'
import { getAuthToken } from '../services/apiClient'
import { submitEcpayForm } from '../services/ecpay'
import { showToast } from '../composables/useToast'

const route = useRoute()
const cartStore = useCartStore()
const adminStore = useAdminStore()
const authStore = useAuthStore()
const productStore = useProductStore()

const isEcpay = computed(() => String(route.query.provider || '').toLowerCase() === 'ecpay')
const status = ref('CONFIRMING')
const errorMessage = ref('')
const isRetrying = ref(false)
const canRetryPayment = computed(() => Boolean(getAuthToken()))
const transactionId = ref(String(route.query.tradeNo || route.query.transactionId || ''))
const orderInfo = reactive({
  orderId: String(route.query.orderId || ''),
  amount: Number(route.query.amount || 0),
  paymentMethod: ''
})

const refreshAfterPayment = async () => {
  await Promise.all([
    productStore.fetchProducts(),
    adminStore.fetchOrders(),
    cartStore.fetchCart(),
    authStore.initSession(true)
  ])
  const matched = (adminStore.orders || []).find(
    (o) => String(o.orderId || o.id) === String(orderInfo.orderId)
  )
  if (matched) {
    orderInfo.paymentMethod = matched.paymentMethod || orderInfo.paymentMethod
    if (!orderInfo.amount) orderInfo.amount = Number(matched.totalAmount || 0)
  }
}

const retryOrderPayment = async () => {
  if (!orderInfo.orderId || isRetrying.value) return
  isRetrying.value = true
  try {
    const token = getAuthToken()
    const useEcpayEndpoint = isEcpay.value || ['信用卡一次付清', '超商代碼繳費', 'ATM 虛擬帳號'].includes(orderInfo.paymentMethod)
    const endpoint = useEcpayEndpoint ? '/api/ecpay-request' : '/api/linepay-request'

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        retryOrderId: orderInfo.orderId,
        returnTo: 'profile',
        originUrl: window.location.origin
      })
    })
    const data = await res.json()
    if (!useEcpayEndpoint && data.success && data.paymentUrl) {
      window.location.href = data.paymentUrl
    } else if (useEcpayEndpoint && data.success && data.actionUrl && data.formFields) {
      submitEcpayForm(data.actionUrl, data.formFields)
    } else if (data.outOfStock) {
      await Promise.all([cartStore.fetchCart(), adminStore.fetchOrders()])
      showToast(data.message, 'warning', '商品已無庫存，訂單已取消')
    } else {
      showToast(data.message || '無法重新發起付款，請前往會員中心確認訂單狀態', 'error', '重新付款失敗')
    }
  } catch (err) {
    showToast('連線至付款服務失敗：' + err.message, 'error', '連線異常')
  } finally {
    isRetrying.value = false
  }
}

onMounted(async () => {
  if (isEcpay.value) {
    const rtnCode = String(route.query.rtnCode || '')
    const rtnMsg = String(route.query.rtnMsg || '')

    if (rtnCode === '1') {
      await refreshAfterPayment()
      status.value = 'SUCCESS'
      return
    }
    if (rtnCode === '2' || rtnCode === '10100073') {
      await refreshAfterPayment()
      status.value = 'CODE_ISSUED'
      return
    }

    // 若使用者從 ClientBackURL 返回（未帶 rtnCode），先向後端查一次訂單最新狀態
    if (!rtnCode && orderInfo.orderId && getAuthToken()) {
      await refreshAfterPayment()
      const matched = (adminStore.orders || []).find(
        (o) => String(o.orderId || o.id) === String(orderInfo.orderId)
      )
      if (matched && String(matched.paymentStatus || '').toUpperCase() === 'PAID') {
        status.value = 'SUCCESS'
        return
      }
    }

    status.value = 'ERROR'
    errorMessage.value = rtnMsg || (rtnCode ? `錯誤代碼：${rtnCode}` : '尚未完成綠界付款，可點擊下方按鈕重新發起付款')
    return
  }

  const txId = String(route.query.transactionId || '')
  const amt = Number(route.query.amount || 0)
  const ordId = String(route.query.orderId || '')

  if (!txId || !amt) {
    status.value = 'SUCCESS'
    return
  }

  try {
    const res = await fetch('/api/linepay-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transactionId: txId, amount: amt, orderId: ordId })
    })
    const data = await res.json()

    if (data.success) {
      sessionStorage.removeItem('md_pending_linepay_order')
      await refreshAfterPayment()
      status.value = 'SUCCESS'
    } else {
      status.value = 'ERROR'
      errorMessage.value = `${data.returnCode || ''} ${data.message || '確認扣款失敗'}`
    }
  } catch (err) {
    status.value = 'ERROR'
    errorMessage.value = err.message
  }
})
</script>