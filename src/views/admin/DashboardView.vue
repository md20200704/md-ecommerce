<template>
  <div class="dashboard-container d-flex flex-column gap-4 w-100" style="min-width: 0; overflow-x: hidden;">
    <!-- ==================== 1. 頁面標題與操作列 ==================== -->
    <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
      <div>
        <h1 class="h4 fw-bold text-dark font-serif mb-1">營運數據總覽</h1>
        <p class="small text-muted mb-0">
          目前顯示：<strong>{{ appliedPeriodSummary }}</strong>（預設為本月數據，調整條件後請點選「查詢」）
        </p>
      </div>
      <div class="d-flex align-items-center gap-2 flex-wrap">
        <button
          type="button"
          class="btn btn-light border btn-sm rounded-pill px-3 shadow-2xs d-flex align-items-center gap-1.5"
          :disabled="isRefreshing"
          @click="refreshData"
        >
          <RefreshCw style="width: 14px; height: 14px;" :class="{ 'spin-anim': isRefreshing }" />
          <span>{{ isRefreshing ? '更新中...' : '重新整理' }}</span>
        </button>
        <button
          type="button"
          class="btn btn-outline-secondary btn-sm rounded-pill px-3 shadow-2xs d-flex align-items-center gap-1.5"
          @click="exportFilteredReport"
        >
          <Download style="width: 14px; height: 14px;" />
          <span>匯出詳細訂單報表 (CSV)</span>
        </button>
      </div>
    </div>

    <!-- ==================== 待處理訂單提醒列（僅在有待辦時顯示） ==================== -->
    <div
      v-if="pendingSummary.totalActionNeeded > 0"
      class="alert alert-warning border-warning-subtle rounded-4 mb-0 py-2.5 px-3.5 d-flex justify-content-between align-items-center flex-wrap gap-2 shadow-2xs"
    >
      <div class="small text-dark d-flex align-items-center flex-wrap gap-2">
        <span class="badge bg-warning text-dark rounded-pill">待處理提醒</span>
        <span>
          目前全店共有
          <strong v-if="pendingSummary.toShip > 0">{{ pendingSummary.toShip }} 筆待出貨</strong>
          <span v-if="pendingSummary.toShip > 0 && pendingSummary.toReview > 0">、</span>
          <strong v-if="pendingSummary.toReview > 0" class="text-danger">{{ pendingSummary.toReview }} 筆取消／退貨待審核</strong>
          ，建議優先前往處理。
        </span>
      </div>
      <router-link to="/admin/orders" class="btn btn-warning btn-sm rounded-pill px-3 fw-bold">
        前往訂單管理 →
      </router-link>
    </div>

    <!-- ==================== 2. 篩選工具列 ==================== -->
    <div class="card-korean p-3.5 bg-white shadow-xs">
      <div class="d-flex flex-column gap-3">
        <!-- 上排：快速時間切換與自訂日期 -->
        <div class="d-flex align-items-center justify-content-between flex-wrap gap-2">
          <div class="d-flex align-items-center gap-2 flex-wrap">
            <div class="d-flex align-items-center gap-1.5 text-muted">
              <Calendar style="width: 15px; height: 15px; color: var(--md-primary, #9b7e68);" />
              <span class="small fw-semibold text-dark" style="font-size: 12.5px;">查詢期間：</span>
            </div>
            <div class="btn-group btn-group-sm rounded-pill border p-0.5 bg-light flex-wrap" role="group">
              <button
                v-for="preset in datePresets"
                :key="preset.key"
                type="button"
                class="btn btn-sm rounded-pill py-1 px-3 border-0"
                :class="draftFilter.period === preset.key ? 'btn-white bg-white text-dark shadow-2xs fw-bold' : 'text-muted'"
                @click="selectDatePreset(preset.key)"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>

          <!-- 自訂日期區間 -->
          <div class="d-flex align-items-center gap-2 flex-wrap">
            <input
              v-model="draftFilter.startDate"
              type="date"
              class="form-control form-control-sm font-monospace rounded-pill px-3"
              style="width: 140px; font-size: 12px;"
              @change="draftFilter.period = 'custom'"
            />
            <span class="text-muted small">到</span>
            <input
              v-model="draftFilter.endDate"
              type="date"
              class="form-control form-control-sm font-monospace rounded-pill px-3"
              style="width: 140px; font-size: 12px;"
              @change="draftFilter.period = 'custom'"
            />
          </div>
        </div>

        <!-- 下排：狀態、付款、配送篩選與查詢按鈕 -->
        <div class="d-flex align-items-center flex-wrap gap-3 pt-2 border-top small">
          <div class="d-flex align-items-center gap-2">
            <span class="text-muted">訂單進度：</span>
            <select v-model="draftFilter.shippingStatus" class="form-select form-select-sm rounded-pill" style="width: 145px; font-size: 12px;">
              <option value="ALL">全部進度</option>
              <option value="PENDING">待出貨</option>
              <option value="SHIPPED">配送中</option>
              <option value="ARRIVED_OR_PICKED">已送達 / 已取貨</option>
              <option value="DELIVERED">已完成</option>
              <option value="RETURN">退貨 / 售後</option>
              <option value="CANCELLED">已取消</option>
            </select>
          </div>

          <div class="d-flex align-items-center gap-2">
            <span class="text-muted">付款方式：</span>
            <select v-model="draftFilter.paymentMethod" class="form-select form-select-sm rounded-pill" style="width: 145px; font-size: 12px;">
              <option value="ALL">全部付款方式</option>
              <option value="LINE Pay">LINE Pay</option>
              <option value="信用卡一次付清">信用卡一次付清</option>
              <option value="超商代碼繳費">超商代碼繳費</option>
              <option value="貨到付款">貨到付款</option>
            </select>
          </div>

          <div class="d-flex align-items-center gap-2">
            <span class="text-muted">配送方式：</span>
            <select v-model="draftFilter.shippingType" class="form-select form-select-sm rounded-pill" style="width: 135px; font-size: 12px;">
              <option value="ALL">全部配送</option>
              <option value="CVS">超商取貨</option>
              <option value="HOME">宅配到府</option>
            </select>
          </div>

          <div class="ms-auto d-flex align-items-center gap-2 flex-wrap">
            <span
              v-if="hasPendingFilterChanges"
              class="badge bg-warning-subtle text-dark border border-warning-subtle rounded-pill px-2.5 py-1"
              style="font-size: 11px;"
            >
              條件已調整，請點選查詢
            </span>
            <button
              type="button"
              class="btn btn-outline-dark btn-sm rounded-pill px-3"
              style="font-size: 12px;"
              @click="resetFilter"
            >
              重設條件
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm rounded-pill px-3.5 fw-bold d-flex align-items-center gap-1.5 shadow-2xs"
              style="font-size: 12px;"
              @click="applyFilter"
            >
              <Search style="width: 13px; height: 13px;" />
              <span>查詢</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== 3. 4 個核心直白指標卡 ==================== -->
    <div class="row g-3">
      <!-- 卡片 1：實際收款總額 -->
      <div class="col-12 col-sm-6 col-xl-3">
        <div class="card-korean bg-white shadow-xs h-100 d-flex flex-column justify-content-between p-4">
          <div class="d-flex justify-content-between align-items-start gap-2">
            <div>
              <div class="text-muted small mb-1">買家實付總額</div>
              <div class="h3 fw-bold font-monospace text-dark mb-0">NT$ {{ computedMetrics.gmv.toLocaleString() }}</div>
            </div>
            <span class="badge bg-primary-subtle text-primary border border-primary-subtle px-2.5 py-1" style="font-size: 11px;">
              {{ computedMetrics.validOrderCount }} 筆成交
            </span>
          </div>
          <div class="mt-3 pt-2 border-top text-muted small" style="font-size: 12px;">
            已排除取消與退貨（共篩選 {{ computedMetrics.totalMatchedCount }} 筆）
          </div>
        </div>
      </div>

      <!-- 卡片 2：扣費後實收淨額 -->
      <div class="col-12 col-sm-6 col-xl-3">
        <div class="card-korean bg-white shadow-xs h-100 d-flex flex-column justify-content-between p-4">
          <div class="d-flex justify-content-between align-items-start gap-2">
            <div>
              <div class="text-muted small mb-1">扣除手續費與運費後淨收</div>
              <div class="h3 fw-bold font-monospace text-success mb-0">NT$ {{ totalNetRevenue.toLocaleString() }}</div>
            </div>
            <span class="badge bg-success-subtle text-success border border-success-subtle px-2.5 py-1" style="font-size: 11px;">
              實際入帳估算
            </span>
          </div>
          <div class="mt-3 pt-2 border-top text-muted small" style="font-size: 12px;">
            金流費 NT$ {{ totalPaymentFee.toLocaleString() }} · 運費成本 NT$ {{ totalShippingCost.toLocaleString() }}
          </div>
        </div>
      </div>

      <!-- 卡片 3：平均每筆消費 -->
      <div class="col-12 col-sm-6 col-xl-3">
        <div class="card-korean bg-white shadow-xs h-100 d-flex flex-column justify-content-between p-4">
          <div class="d-flex justify-content-between align-items-start gap-2">
            <div>
              <div class="text-muted small mb-1">平均每筆消費金額</div>
              <div class="h3 fw-bold font-monospace text-dark mb-0">NT$ {{ computedMetrics.aov.toLocaleString() }}</div>
            </div>
            <span class="badge bg-light text-dark border px-2.5 py-1" style="font-size: 11px;">
              共 {{ computedMetrics.totalSoldItems }} 件
            </span>
          </div>
          <div class="mt-3 pt-2 border-top text-muted small" style="font-size: 12px;">
            平均每筆購買 {{ computedMetrics.avgItemsPerOrder }} 件商品
          </div>
        </div>
      </div>

      <!-- 卡片 4：淨利潤 -->
      <div class="col-12 col-sm-6 col-xl-3">
        <div class="card-korean bg-white shadow-xs h-100 d-flex flex-column justify-content-between p-4">
          <div class="d-flex justify-content-between align-items-start gap-2">
            <div>
              <div class="text-muted small mb-1">淨利潤</div>
              <div
                class="h3 fw-bold font-monospace mb-0"
                :class="totalNetProfit < 0 ? 'text-danger' : 'text-primary'"
              >
                NT$ {{ totalNetProfit.toLocaleString() }}
              </div>
            </div>
            <span
              class="badge px-2.5 py-1"
              :class="totalNetProfit < 0 ? 'bg-danger-subtle text-danger border border-danger-subtle' : 'bg-success-subtle text-success border border-success-subtle'"
              style="font-size: 11px;"
            >
              淨利率 {{ netProfitMargin }}%
            </span>
          </div>
          <div class="mt-3 pt-2 border-top text-muted small" style="font-size: 12px;">
            已扣商品成本 NT$ {{ totalProductCost.toLocaleString() }}、手續費與運費
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== 4. 熱銷商品排行與金物流對帳明細 ==================== -->
    <div class="row g-4">
      <!-- 左側：熱銷商品排行 TOP 5 -->
      <div class="col-12 col-xl-6">
        <div class="card-korean bg-white shadow-xs h-100 p-4">
          <div class="d-flex justify-content-between align-items-center mb-3">
            <h2 class="fs-6 fw-bold text-dark mb-0">🔥 賣得最好的商品 (前 5 名)</h2>
            <span class="text-muted small" style="font-size: 12px;">依實際成交件數排序</span>
          </div>

          <div v-if="topSellingProducts.length === 0" class="text-center py-5 text-muted small bg-light rounded-3">
            此查詢條件下尚無成交商品紀錄
          </div>

          <div v-else class="table-responsive">
            <table class="table table-hover align-middle small mb-0">
              <thead class="table-light">
                <tr class="text-secondary" style="font-size: 11.5px;">
                  <th style="width: 52px;">名次</th>
                  <th>商品名稱</th>
                  <th class="text-end">單價</th>
                  <th class="text-end">賣出件數</th>
                  <th class="text-end">銷售總額</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(item, idx) in topSellingProducts" :key="item.id">
                  <td>
                    <span
                      class="badge rounded-circle font-monospace d-inline-flex align-items-center justify-content-center"
                      :class="idx === 0 ? 'bg-dark text-white' : idx === 1 ? 'bg-secondary text-white' : idx === 2 ? 'bg-light text-dark border' : 'bg-light text-muted'"
                      style="width: 24px; height: 24px; font-size: 11px;"
                    >
                      {{ idx + 1 }}
                    </span>
                  </td>
                  <td>
                    <div class="d-flex align-items-center gap-2">
                      <img
                        v-if="item.image"
                        :src="item.image"
                        class="rounded-3 object-fit-cover border"
                        style="width: 36px; height: 44px;"
                      />
                      <div class="fw-bold text-dark text-truncate" style="max-width: 190px;">{{ item.name }}</div>
                    </div>
                  </td>
                  <td class="text-end font-monospace">NT$ {{ Number(item.price).toLocaleString() }}</td>
                  <td class="text-end font-monospace fw-bold text-primary">{{ item.soldQty }} 件</td>
                  <td class="text-end font-monospace fw-bold">NT$ {{ item.salesAmount.toLocaleString() }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 右側：各付款方式收支對帳表 -->
      <div class="col-12 col-xl-6">
        <div class="card-korean bg-white shadow-xs h-100 p-4">
          <div class="d-flex justify-content-between align-items-center mb-3">
            <h2 class="fs-6 fw-bold text-dark mb-0">💰 各付款方式收支對帳</h2>
            <span class="text-muted small" style="font-size: 12px;">含金流手續費、物流與商品成本</span>
          </div>

          <div v-if="financialReportRows.length === 0" class="text-center py-5 text-muted small bg-light rounded-3">
            此查詢條件下尚無收款對帳紀錄
          </div>

          <div v-else class="table-responsive">
            <table class="table table-hover align-middle small mb-0">
              <thead class="table-light">
                <tr class="text-secondary" style="font-size: 11.5px;">
                  <th>付款方式</th>
                  <th class="text-center">成交筆數</th>
                  <th class="text-end">買家實付</th>
                  <th class="text-end">金流扣費</th>
                  <th class="text-end">物流成本</th>
                  <th class="text-end">商品成本</th>
                  <th class="text-end">淨利潤</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in financialReportRows" :key="row.channel">
                  <td class="fw-bold text-dark">{{ row.channel }}</td>
                  <td class="text-center font-monospace">{{ row.count }} 筆</td>
                  <td class="text-end font-monospace">NT$ {{ row.gross.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ row.fee.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ row.shippingCost.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ row.productCost.toLocaleString() }}</td>
                  <td class="text-end font-monospace fw-bold" :class="row.netProfit < 0 ? 'text-danger' : 'text-success'">
                    NT$ {{ row.netProfit.toLocaleString() }}
                  </td>
                </tr>
              </tbody>
              <tfoot class="table-group-divider">
                <tr class="fw-bold">
                  <td>總計</td>
                  <td class="text-center font-monospace">{{ computedMetrics.validOrderCount }} 筆</td>
                  <td class="text-end font-monospace">NT$ {{ computedMetrics.gmv.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ totalPaymentFee.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ totalShippingCost.toLocaleString() }}</td>
                  <td class="text-end font-monospace text-danger">- NT$ {{ totalProductCost.toLocaleString() }}</td>
                  <td class="text-end font-monospace" :class="totalNetProfit < 0 ? 'text-danger' : 'text-success'">
                    NT$ {{ totalNetProfit.toLocaleString() }}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed } from 'vue'
import { Calendar, Download, RefreshCw, Search } from 'lucide-vue-next'
import { useAdminStore } from '../../stores/adminStore'
import { useProductStore } from '../../stores/productStore'
import { showToast } from '../../composables/useToast'

const adminStore = useAdminStore()
const productStore = useProductStore()

const isRefreshing = ref(false)

const refreshData = async () => {
  if (isRefreshing.value) return
  isRefreshing.value = true
  try {
    await adminStore.fetchOrders()
    showToast('已同步最新訂單與營運數據。', 'success', '更新完成')
  } finally {
    isRefreshing.value = false
  }
}

const getTaipeiTodayYmd = () => {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
}

const toTaipeiYmd = (rawDate) => {
  if (!rawDate) return ''
  const str = String(rawDate).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str
  const d = new Date(str)
  if (Number.isNaN(d.getTime())) return str.slice(0, 10)
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
}

const datePresets = [
  { key: 'today', label: '今天' },
  { key: '7days', label: '最近 7 天' },
  { key: '30days', label: '最近 30 天' },
  { key: 'month', label: '這個月' },
  { key: 'all', label: '全部時間' }
]

const todayYmd = getTaipeiTodayYmd()
const monthStartYmd = `${todayYmd.slice(0, 7)}-01`

// 預設呈現本月數據
const draftFilter = reactive({
  period: 'month',
  startDate: monthStartYmd,
  endDate: todayYmd,
  shippingStatus: 'ALL',
  paymentMethod: 'ALL',
  shippingType: 'ALL'
})

const appliedFilter = reactive({
  period: 'month',
  startDate: monthStartYmd,
  endDate: todayYmd,
  shippingStatus: 'ALL',
  paymentMethod: 'ALL',
  shippingType: 'ALL'
})

const hasPendingFilterChanges = computed(() => {
  return (
    draftFilter.period !== appliedFilter.period ||
    draftFilter.startDate !== appliedFilter.startDate ||
    draftFilter.endDate !== appliedFilter.endDate ||
    draftFilter.shippingStatus !== appliedFilter.shippingStatus ||
    draftFilter.paymentMethod !== appliedFilter.paymentMethod ||
    draftFilter.shippingType !== appliedFilter.shippingType
  )
})

const statusLabelMap = {
  ALL: '全部進度',
  PENDING: '待出貨',
  SHIPPED: '配送中',
  ARRIVED_OR_PICKED: '已送達 / 已取貨',
  DELIVERED: '已完成',
  RETURN: '退貨 / 售後',
  CANCELLED: '已取消'
}

const shippingLabelMap = {
  ALL: '全部配送',
  CVS: '超商取貨',
  HOME: '宅配到府'
}

const appliedPeriodSummary = computed(() => {
  return `${appliedFilter.startDate} ~ ${appliedFilter.endDate} · ${statusLabelMap[appliedFilter.shippingStatus] || '全部進度'}`
})

const selectDatePreset = (key) => {
  draftFilter.period = key
  const nowStr = getTaipeiTodayYmd()
  const now = new Date(`${nowStr}T00:00:00+08:00`)

  if (key === 'today') {
    draftFilter.startDate = nowStr
    draftFilter.endDate = nowStr
    return
  }
  if (key === '7days') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    draftFilter.startDate = start.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
    draftFilter.endDate = nowStr
    return
  }
  if (key === '30days') {
    const start = new Date(now)
    start.setDate(start.getDate() - 29)
    draftFilter.startDate = start.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
    draftFilter.endDate = nowStr
    return
  }
  if (key === 'month') {
    draftFilter.startDate = `${nowStr.slice(0, 7)}-01`
    draftFilter.endDate = nowStr
    return
  }

  draftFilter.startDate = `${nowStr.slice(0, 4)}-01-01`
  draftFilter.endDate = nowStr
}

const applyFilter = () => {
  if (draftFilter.startDate && draftFilter.endDate && draftFilter.startDate > draftFilter.endDate) {
    showToast('起始日期不能晚於結束日期，請重新選擇。', 'warning', '日期區間不正確')
    return
  }
  Object.assign(appliedFilter, {
    period: draftFilter.period,
    startDate: draftFilter.startDate,
    endDate: draftFilter.endDate,
    shippingStatus: draftFilter.shippingStatus,
    paymentMethod: draftFilter.paymentMethod,
    shippingType: draftFilter.shippingType
  })
}

const resetFilter = () => {
  selectDatePreset('month')
  draftFilter.shippingStatus = 'ALL'
  draftFilter.paymentMethod = 'ALL'
  draftFilter.shippingType = 'ALL'
  applyFilter()
}

// 全店目前待辦提醒（不受日期篩選影響）
const pendingSummary = computed(() => {
  const all = adminStore.orders || []
  let toShip = 0
  let toReview = 0
  all.forEach((o) => {
    if (['待出貨', '處理中', '已付款'].includes(o.status)) toShip++
    if (['申請取消中', '退貨審核中'].includes(o.status)) toReview++
  })
  return {
    toShip,
    toReview,
    totalActionNeeded: toShip + toReview
  }
})

const isCancelledOrReturned = (o) => {
  return ['已取消', '申請取消中', '已退貨'].includes(o.status)
}

const normalizeShippingType = (o) => {
  const raw = String(o.shippingMethod || o.shippingType || '').toUpperCase()
  if (raw.includes('CVS') || raw.includes('超商')) return 'CVS'
  if (raw.includes('HOME') || raw.includes('宅配')) return 'HOME'
  return raw
}

const estimateOrderCosts = (o) => {
  if (isCancelledOrReturned(o)) {
    return { paid: 0, fee: 0, shippingCost: 0, productCost: 0, net: 0, netProfit: 0 }
  }
  const amt = adminStore.getOrderPaidAmount(o)
  const ch = o.paymentMethod || 'LINE Pay'
  let fee = 0
  if (ch === 'LINE Pay') fee = Math.round(amt * 0.02)
  else if (ch === '信用卡一次付清') fee = Math.round(amt * 0.022)
  else if (ch === '超商代碼繳費') fee = 30
  else fee = Math.round(amt * 0.01)

  const shipCost = normalizeShippingType(o) === 'CVS' ? 60 : 100

  const items = Array.isArray(o.items) ? o.items : []
  const productCost = items.reduce((sum, it) => {
    const qty = Math.max(1, Number(it.quantity || 1))
    const rawCost = Number(it.cost || 0)
    const fallbackCost = Number(productStore.getProductById(it.id)?.cost || 0)
    const unitCost = rawCost > 0 ? rawCost : fallbackCost
    return sum + unitCost * qty
  }, 0)

  const net = amt - fee - shipCost
  const netProfit = net - productCost

  return {
    paid: amt,
    fee,
    shippingCost: shipCost,
    productCost,
    net,
    netProfit
  }
}

// 依「已套用的查詢條件 (appliedFilter)」篩選訂單
const filteredOrders = computed(() => {
  const all = adminStore.orders || []
  return all.filter((o) => {
    const d = toTaipeiYmd(o.createdAt || o.date)
    if (d && (d < appliedFilter.startDate || d > appliedFilter.endDate)) return false

    if (appliedFilter.shippingStatus !== 'ALL') {
      if (appliedFilter.shippingStatus === 'PENDING' && !['待出貨', '處理中', '已付款'].includes(o.status)) return false
      if (appliedFilter.shippingStatus === 'SHIPPED' && o.status !== '配送中') return false
      if (appliedFilter.shippingStatus === 'ARRIVED_OR_PICKED' && !['已送達', '已取貨'].includes(o.status)) return false
      if (appliedFilter.shippingStatus === 'DELIVERED' && o.status !== '已完成') return false
      if (appliedFilter.shippingStatus === 'RETURN' && !['退貨審核中', '退貨處理中', '已退貨'].includes(o.status) && !o.returnRequest) return false
      if (appliedFilter.shippingStatus === 'CANCELLED' && !['已取消', '申請取消中'].includes(o.status)) return false
    }

    if (appliedFilter.paymentMethod !== 'ALL' && o.paymentMethod !== appliedFilter.paymentMethod) return false
    if (appliedFilter.shippingType !== 'ALL' && normalizeShippingType(o) !== appliedFilter.shippingType) return false
    return true
  })
})

const validFilteredOrders = computed(() => {
  return filteredOrders.value.filter(o => !isCancelledOrReturned(o))
})

// 計算核心指標
const computedMetrics = computed(() => {
  const allMatched = filteredOrders.value
  const validOrders = validFilteredOrders.value

  let gmv = 0
  let totalSoldItems = 0

  validOrders.forEach((o) => {
    gmv += adminStore.getOrderPaidAmount(o)
    ;(o.items || []).forEach((item) => {
      totalSoldItems += Math.max(1, Number(item.quantity || 1))
    })
  })

  const validOrderCount = validOrders.length
  const totalMatchedCount = allMatched.length
  const aov = validOrderCount > 0 ? Math.round(gmv / validOrderCount) : 0
  const avgItemsPerOrder = validOrderCount > 0 ? (totalSoldItems / validOrderCount).toFixed(1) : '0.0'

  return {
    totalMatchedCount,
    validOrderCount,
    gmv,
    aov,
    totalSoldItems,
    avgItemsPerOrder
  }
})

// 熱銷商品排行 TOP 5
const topSellingProducts = computed(() => {
  const map = {}
  validFilteredOrders.value.forEach((o) => {
    ;(o.items || []).forEach((item) => {
      const pid = item.id || item.name
      if (!pid) return
      if (!map[pid]) {
        const pObj = productStore.getProductById(pid) || item
        map[pid] = {
          id: pid,
          name: item.name || pObj.name || '未命名商品',
          price: Number(item.price || pObj.price || 0),
          image: item.image || pObj.image || (pObj.images && pObj.images[0]) || '',
          soldQty: 0,
          salesAmount: 0
        }
      }
      const qty = Math.max(1, Number(item.quantity || 1))
      const unitPrice = Number(item.price || map[pid].price || 0)
      map[pid].soldQty += qty
      map[pid].salesAmount += unitPrice * qty
    })
  })

  return Object.values(map)
    .sort((a, b) => b.soldQty - a.soldQty)
    .slice(0, 5)
})

// 各付款方式收支對帳明細
const financialReportRows = computed(() => {
  const channels = ['LINE Pay', '信用卡一次付清', '超商代碼繳費', '貨到付款']
  const map = {}
  channels.forEach((ch) => {
    map[ch] = { channel: ch, count: 0, gross: 0, fee: 0, shippingCost: 0, productCost: 0, net: 0, netProfit: 0 }
  })

  validFilteredOrders.value.forEach((o) => {
    const ch = o.paymentMethod || 'LINE Pay'
    if (!map[ch]) {
      map[ch] = { channel: ch, count: 0, gross: 0, fee: 0, shippingCost: 0, productCost: 0, net: 0, netProfit: 0 }
    }
    const { paid, fee, shippingCost, productCost, net, netProfit } = estimateOrderCosts(o)
    map[ch].count++
    map[ch].gross += paid
    map[ch].fee += fee
    map[ch].shippingCost += shippingCost
    map[ch].productCost += productCost
    map[ch].net += net
    map[ch].netProfit += netProfit
  })

  return Object.values(map).filter(r => r.count > 0 || r.gross > 0)
})

const totalPaymentFee = computed(() => financialReportRows.value.reduce((s, r) => s + r.fee, 0))
const totalShippingCost = computed(() => financialReportRows.value.reduce((s, r) => s + r.shippingCost, 0))
const totalProductCost = computed(() => financialReportRows.value.reduce((s, r) => s + r.productCost, 0))
const totalNetRevenue = computed(() => financialReportRows.value.reduce((s, r) => s + r.net, 0))
const totalNetProfit = computed(() => financialReportRows.value.reduce((s, r) => s + r.netProfit, 0))
const netProfitMargin = computed(() => {
  if (computedMetrics.value.gmv <= 0) return '0.0'
  return ((totalNetProfit.value / computedMetrics.value.gmv) * 100).toFixed(1)
})

// 匯出詳細訂單報表（依目前查詢條件 appliedFilter，含 UTF-8 BOM）
const exportFilteredReport = () => {
  if (hasPendingFilterChanges.value) {
    showToast('偵測到查詢條件尚未套用，已先依目前畫面顯示的條件匯出報表；若需匯出新條件請先點選「查詢」。', 'info', '提醒')
  }

  if (filteredOrders.value.length === 0) {
    showToast('目前查詢條件下沒有訂單資料可匯出。', 'warning', '無可匯出資料')
    return
  }

  const rows = [
    ['查詢期間', `${appliedFilter.startDate} ~ ${appliedFilter.endDate}`, '訂單進度', statusLabelMap[appliedFilter.shippingStatus] || '全部進度', '付款方式', appliedFilter.paymentMethod === 'ALL' ? '全部付款方式' : appliedFilter.paymentMethod, '配送方式', shippingLabelMap[appliedFilter.shippingType] || '全部配送'],
    [],
    [
      '訂單編號',
      '下單時間',
      '訂單狀態',
      '購買會員',
      '收件人',
      '聯絡電話',
      '電子信箱',
      '付款方式',
      '付款狀態',
      '配送方式',
      '物流追蹤碼',
      '收件門市/地址',
      '商品明細',
      '商品總件數',
      '商品小計',
      '優惠券折抵',
      '紅利點數折抵(點)',
      '紅利折抵金額',
      '運費',
      '買家實付總額',
      '預估金流手續費',
      '預估物流成本',
      '預估商品成本',
      '預估實際淨收',
      '預估淨利潤',
      '回饋點數',
      '取消/退貨原因'
    ]
  ]

  let sumQty = 0
  let sumSubtotal = 0
  let sumCoupon = 0
  let sumPointsDiscount = 0
  let sumShippingFee = 0

  filteredOrders.value.forEach((o) => {
    const items = Array.isArray(o.items) ? o.items : []
    const itemQty = items.reduce((s, it) => s + Math.max(1, Number(it.quantity || 1)), 0)
    const itemDesc = items
      .map((it) => {
        const spec = [it.color, it.size].filter(Boolean).join('/')
        return `${it.name || '商品'}${spec ? `(${spec})` : ''} x${Math.max(1, Number(it.quantity || 1))} ($${Number(it.price || 0)})`
      })
      .join('；')

    const subtotal = Number(o.subtotal || items.reduce((s, it) => s + Number(it.price || 0) * Math.max(1, Number(it.quantity || 1)), 0))
    const couponDiscount = Number(o.couponDiscount || 0)
    const pointsUsed = Number(o.pointsUsed || 0)
    const pointsDiscount = Math.floor(pointsUsed / 10)
    const shippingFee = Number(o.shippingFee || 0)
    const { paid, fee, shippingCost, productCost, net, netProfit } = estimateOrderCosts(o)

    if (!isCancelledOrReturned(o)) {
      sumQty += itemQty
      sumSubtotal += subtotal
      sumCoupon += couponDiscount
      sumPointsDiscount += pointsDiscount
      sumShippingFee += shippingFee
    }

    const shipType = normalizeShippingType(o)
    const shipLabel = shipType === 'CVS' ? '超商取貨' : shipType === 'HOME' ? '宅配到府' : (o.shippingMethod || '')
    const addressOrStore = shipType === 'CVS'
      ? [o.storeName, o.storeAddress || o.shippingAddress].filter(Boolean).join(' ')
      : (o.shippingAddress || '')
    const reasonText = o.returnRequest?.detailReason || o.returnRequest?.reasonType || o.cancelReason || ''

    rows.push([
      o.orderId || o.id || '',
      o.createdAt || o.date || '',
      o.status || '',
      o.customerName || '',
      o.recipientName || o.customerName || '',
      o.phone || '',
      o.email || '',
      o.paymentMethod || '',
      o.paymentStatus || '',
      shipLabel,
      o.trackingNumber || '',
      addressOrStore,
      itemDesc,
      itemQty,
      subtotal,
      couponDiscount,
      pointsUsed,
      pointsDiscount,
      shippingFee,
      paid,
      fee,
      shippingCost,
      productCost,
      net,
      netProfit,
      Number(o.earnedPoints || 0),
      reasonText
    ])
  })

  rows.push([])
  rows.push([
    '合計 (僅計有效成交單)',
    `有效 ${computedMetrics.value.validOrderCount} 筆 / 篩選共 ${computedMetrics.value.totalMatchedCount} 筆`,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    sumQty,
    sumSubtotal,
    sumCoupon,
    '',
    sumPointsDiscount,
    sumShippingFee,
    computedMetrics.value.gmv,
    totalPaymentFee.value,
    totalShippingCost.value,
    totalProductCost.value,
    totalNetRevenue.value,
    totalNetProfit.value,
    '',
    ''
  ])

  const csvContent = '\uFEFF' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `MD_Orders_Report_${appliedFilter.startDate}_${appliedFilter.endDate}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
</script>

<style scoped>
.dashboard-container {
  min-width: 0;
  max-width: 100%;
}

.shadow-2xs {
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}

.btn-white {
  background-color: #ffffff !important;
}

.spin-anim {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>