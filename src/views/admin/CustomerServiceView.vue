<template>
  <div class="cs-admin-page d-flex flex-column gap-4 w-100 px-3 px-sm-4 px-md-0 pb-4" style="min-width: 0;">
    <div class="d-flex justify-content-between align-items-end flex-wrap gap-3 py-2">
      <div>
        <h1 class="h4 fw-bold text-dark font-serif mb-1">客服訊息與即時對話管理</h1>
        <p class="small text-muted mb-0">即時回覆消費者諮詢、傳送商品實拍圖及檢視客戶歷史訂單資訊</p>
      </div>
      <div class="cs-unread-summary font-monospace">
        未回覆諮詢：<strong class="text-danger ms-1">{{ chatStore.adminUnreadCount }}</strong> 則
      </div>
    </div>

    <div class="cs-workbench bg-white rounded-4 overflow-hidden">
      <div class="row h-100 g-0">
        <!-- 左側：諮詢對話執行緒列表 -->
        <div class="col-12 col-md-4 col-xl-3 cs-sidebar-col d-flex flex-column h-100">
          <div class="cs-sidebar-search bg-white">
            <input
              v-model="searchQuery"
              type="text"
              class="form-control cs-search-input rounded-pill"
              placeholder="🔍 搜尋客戶姓名或訊息內容..."
            />
          </div>

          <div class="cs-thread-list flex-grow-1 overflow-auto">
            <div
              v-for="thread in filteredThreads"
              :key="thread.userId"
              class="cs-thread-item"
              :class="{ 'is-active': chatStore.activeThread.userId === thread.userId }"
              @click="selectThread(thread.userId)"
            >
              <div class="cs-thread-inner">
                <div class="cs-thread-content">
                  <div class="cs-thread-top-row">
                    <span class="cs-thread-name" :title="thread.userName">
                      {{ thread.userName }}
                    </span>
                    <span class="cs-thread-time font-monospace">
                      {{ thread.lastTime }}
                    </span>
                  </div>

                  <div class="cs-thread-msg font-monospace" :title="thread.lastMessage">
                    {{ thread.lastMessage }}
                  </div>

                  <div class="cs-thread-bottom-row">
                    <span
                      class="cs-status-tag font-monospace"
                      :class="`status-${String(thread.status || 'PENDING').toLowerCase()}`"
                    >
                      {{ statusLabel(thread.status) }}
                    </span>
                    <span
                      v-if="Number(thread.unreadCount || 0) > 0"
                      class="cs-thread-unread font-monospace"
                    >
                      {{ thread.unreadCount }} 則未讀
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 中間：即時聊天室主視窗 -->
        <div class="col-12 col-md-8 col-xl-6 d-flex flex-column h-100 bg-white" style="min-width: 0;">
          <div class="cs-main-header d-flex align-items-center justify-content-between bg-white flex-wrap gap-2">
            <div class="d-flex align-items-center gap-3" style="min-width: 0;">
              <div style="min-width: 0;">
                <div class="fw-bold text-dark text-truncate mb-1" style="font-size: 14.5px; line-height: 1.2;">
                  {{ chatStore.activeThread.userName || '尚未選擇對話' }}
                </div>
                <div class="text-muted font-monospace text-truncate" style="font-size: 11.5px; line-height: 1.2;">
                  {{ chatStore.activeThread.userEmail || '—' }}
                </div>
              </div>
            </div>
            <div class="flex-shrink-0">
              <select
                :value="chatStore.activeThread.status"
                class="form-select cs-status-select font-monospace rounded-pill"
                :disabled="!chatStore.activeThread.userId"
                @change="(e) => chatStore.updateThreadStatus(chatStore.activeThread.userId, e.target.value)"
              >
                <option value="PENDING">🔴 待處理</option>
                <option value="PROCESSING">🟡 處理中</option>
                <option value="RESOLVED">🟢 已結案</option>
              </select>
            </div>
          </div>

          <div ref="adminScrollRef" class="cs-main-messages flex-grow-1 overflow-auto d-flex flex-column">
            <div
              v-for="msg in chatStore.activeThread.messages"
              :key="msg.id"
              class="d-flex flex-column"
              :class="msg.sender === 'admin' ? 'align-items-end' : 'align-items-start'"
            >
              <div class="cs-msg-meta font-monospace mb-1">
                {{ msg.sender === 'admin' ? '客服專員' : chatStore.activeThread.userName }} · {{ msg.time }}
              </div>
              <div
                class="cs-msg-bubble"
                :class="msg.sender === 'admin' ? 'is-admin' : 'is-customer'"
              >
                <div v-if="msg.image" class="mb-2">
                  <img
                    :src="msg.image"
                    class="cs-msg-image"
                    alt="attached-image"
                    @click="previewLightboxImage = msg.image"
                  />
                </div>
                <div v-if="msg.text" style="white-space: pre-wrap;">{{ msg.text }}</div>
              </div>
            </div>
          </div>

          <div class="cs-main-footer bg-white">
            <div v-if="pendingImage" class="mb-2 d-flex align-items-center gap-3 p-2 bg-light rounded-3 border">
              <img :src="pendingImage" class="rounded-2 object-fit-cover" style="width: 48px; height: 48px;" />
              <span class="small font-monospace text-muted flex-grow-1">準備發送的商品實拍 / 說明圖片</span>
              <button type="button" class="btn-close" style="font-size: 11px;" @click="clearPendingImage"></button>
            </div>

            <div class="d-flex flex-wrap gap-2 mb-3">
              <button
                type="button"
                class="cs-quick-reply-btn font-monospace"
                @click="inputText = '您好，這邊立即為您查詢訂單最新處理進度，請稍候。'"
              >
                + 查詢訂單進度
              </button>
              <button
                type="button"
                class="cs-quick-reply-btn font-monospace"
                @click="inputText = '此款版型正常，建議您可依照平常穿著尺碼選擇即可唷！'"
              >
                + 尺碼建議回覆
              </button>
              <button
                type="button"
                class="cs-quick-reply-btn font-monospace"
                @click="inputText = '商品皆已於 24 小時內完成品檢並安排出貨，感謝您的耐心等候。'"
              >
                + 出貨說明安撫
              </button>
            </div>

            <form class="d-flex align-items-center gap-2" @submit.prevent="handleAdminSend">
              <input
                ref="adminFileInputRef"
                type="file"
                accept="image/*"
                class="d-none"
                @change="handleAdminImageSelect"
              />
              <button
                type="button"
                class="btn cs-upload-btn flex-shrink-0"
                title="傳送實拍圖片"
                @click="triggerAdminFileSelect"
              >
                <svg xmlns="[http://www.w3.org/2000/svg](http://www.w3.org/2000/svg)" width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </button>
              <input
                v-model="inputText"
                type="text"
                class="form-control rounded-pill cs-reply-input font-monospace"
                placeholder="輸入回覆給顧客的訊息..."
                :disabled="!chatStore.activeThread.userId"
              />
              <button
                type="submit"
                class="btn btn-dark rounded-pill cs-reply-btn font-monospace fw-bold flex-shrink-0"
                :disabled="!chatStore.activeThread.userId || (!inputText.trim() && !pendingImage)"
              >
                發送回覆
              </button>
            </form>
          </div>
        </div>

        <!-- 右側：客戶畫布與歷史訂單摘要 -->
        <div class="d-none d-xl-flex col-xl-3 cs-profile-col flex-column h-100 bg-white font-sans overflow-auto">
          <div class="fw-bold text-dark pb-3 mb-3 border-bottom" style="font-size: 14px; border-color: #ede8e1 !important;">
            客戶檔案與歷史訂單
          </div>

          <div class="d-flex flex-column gap-3 font-monospace">
            <div class="cs-info-card">
              <span class="text-muted d-block mb-1" style="font-size: 11px;">會員姓名</span>
              <strong class="text-dark" style="font-size: 13.5px;">
                {{ activeCustomer?.name || chatStore.activeThread.userName || '—' }}
              </strong>
            </div>

            <div class="cs-info-card">
              <span class="text-muted d-block mb-1" style="font-size: 11px;">電子信箱</span>
              <strong class="text-dark text-break" style="font-size: 12.5px;">
                {{ activeCustomer?.email || chatStore.activeThread.userEmail || '—' }}
              </strong>
            </div>

            <div class="cs-info-card">
              <span class="text-muted d-block mb-1" style="font-size: 11px;">VIP 階級與風控管制狀態</span>
              <div v-if="chatStore.activeThread.userId" class="d-flex flex-column gap-2 mt-1">
                <div class="d-flex flex-wrap align-items-center gap-2">
                  <span
                    v-if="activeCustomer"
                    class="badge rounded-pill px-2 py-1 fw-bold"
                    :style="vipBadgeStyle"
                  >
                    {{ activeVipTier.name }}
                  </span>
                  <span
                    v-else
                    class="badge rounded-pill bg-secondary text-white px-2 py-1 fw-bold"
                    style="font-size: 10.5px;"
                  >
                    非註冊 / 訪客
                  </span>

                  <span
                    v-if="activeCustomer"
                    class="badge rounded-pill px-2 py-1"
                    :class="activeRiskInfo.className"
                    style="font-size: 10.5px;"
                  >
                    {{ activeRiskInfo.label }}
                  </span>
                </div>

                <div
                  v-if="activeCustomer && Number(activeCustomer.abandonCount || 0) > 0"
                  class="text-danger fw-bold"
                  style="font-size: 11px;"
                >
                  ⚠ 未取 {{ activeCustomer.abandonCount }} 次
                </div>

                <div
                  v-if="activeCustomer?.notes && String(activeCustomer.notes).trim()"
                  class="text-muted"
                  style="font-size: 11px; line-height: 1.4;"
                >
                  備註：{{ String(activeCustomer.notes).trim() }}
                </div>
              </div>
              <div v-else class="text-muted mt-1" style="font-size: 12px;">—</div>
            </div>

            <div class="cs-info-card">
              <span class="text-muted d-block mb-1" style="font-size: 11px;">累積消費</span>
              <template v-if="chatStore.activeThread.userId || chatStore.activeThread.userEmail">
                <strong class="text-dark d-block" style="font-size: 14px;">
                  NT$ {{ completedTotalSpent.toLocaleString() }}
                </strong>
                <div class="text-muted mt-1" style="font-size: 11px;">
                  已完成 {{ completedOrderCount }} 筆
                </div>
              </template>
              <div v-else class="text-muted" style="font-size: 12px;">—</div>
            </div>

            <div class="cs-info-card">
              <span class="text-muted d-block mb-2" style="font-size: 11px;">最近消費訂單</span>
              <template v-if="customerOrders.length > 0">
                <div
                  v-for="(ord, idx) in customerOrders"
                  :key="ord.orderId || ord.id"
                  class="p-2 bg-white rounded-3 border"
                  :class="{ 'mb-2': idx < customerOrders.length - 1 }"
                  style="border-color: #ede8e1 !important;"
                >
                  <div class="fw-bold text-dark" style="font-size: 12.5px;">#{{ ord.orderId || ord.id }}</div>
                  <div class="text-secondary mt-1" style="font-size: 11.5px;">
                    NT$ {{ Number(ord.totalAmount ?? ord.amount ?? 0).toLocaleString() }} · {{ ord.status }}
                  </div>
                  <div v-if="ord.createdAt" class="text-muted mt-1" style="font-size: 10.5px;">
                    {{ ord.createdAt }}
                  </div>
                </div>
              </template>
              <div v-else class="text-muted" style="font-size: 12px;">
                {{ chatStore.activeThread.userId ? '尚無消費訂單紀錄' : '—' }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="previewLightboxImage"
        class="cs-lightbox-backdrop"
        @click="previewLightboxImage = null"
      >
        <img :src="previewLightboxImage" class="cs-lightbox-img" @click.stop />
        <button
          type="button"
          class="btn btn-light rounded-pill px-3 py-1 font-monospace fw-bold position-fixed top-0 end-0 m-4"
          style="font-size: 12px;"
          @click="previewLightboxImage = null"
        >
          ✕ 關閉預覽
        </button>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, nextTick, watch, onMounted } from 'vue'
import { useChatStore } from '../../stores/chatStore'
import { useAuthStore } from '../../stores/authStore'
import { useAdminStore } from '../../stores/adminStore'
import { useMarketingStore } from '../../stores/marketingStore'

const chatStore = useChatStore()
const authStore = useAuthStore()
const adminStore = useAdminStore()
const marketingStore = useMarketingStore()

const inputText = ref('')
const pendingImage = ref(null)
const previewLightboxImage = ref(null)
const adminFileInputRef = ref(null)
const searchQuery = ref('')
const adminScrollRef = ref(null)

const filteredThreads = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return chatStore.threads
  return chatStore.threads.filter(t =>
    String(t.userName || '').toLowerCase().includes(q) ||
    String(t.lastMessage || '').toLowerCase().includes(q) ||
    String(t.userEmail || '').toLowerCase().includes(q)
  )
})

const activeCustomer = computed(() => {
  const thread = chatStore.activeThread
  if (!thread?.userId && !thread?.userEmail) return null
  const targetId = String(thread.userId || '').trim()
  const targetEmail = String(thread.userEmail || '').trim().toLowerCase()
  return (authStore.memberList || []).find(m =>
    (targetId && String(m.id || '').trim() === targetId) ||
    (targetEmail && String(m.email || '').trim().toLowerCase() === targetEmail)
  ) || null
})

const activeVipTier = computed(() => {
  const tierId = activeCustomer.value?.vipTierId || 'GENERAL'
  return marketingStore.getTierById(tierId) || { id: 'GENERAL', name: '一般會員', minSpend: 0 }
})

const vipBadgeStyle = computed(() => {
  const isPaidTier = Number(activeVipTier.value?.minSpend || 0) > 0 ||
    (activeVipTier.value?.id && activeVipTier.value.id !== 'GENERAL')
  return {
    fontSize: '10.5px',
    backgroundColor: isPaidTier ? '#2d2621' : '#5c544e',
    color: isPaidTier ? '#fde68a' : '#ffffff'
  }
})

const activeRiskInfo = computed(() => {
  const member = activeCustomer.value
  if (!member) {
    return {
      label: '非註冊 / 訪客',
      className: 'bg-light text-secondary border'
    }
  }
  const status = member.riskStatus || 'NORMAL'
  const labelMap = {
    NORMAL: '正常',
    WARNING: '黃燈觀察',
    RESTRICT_COD: '限制取到付',
    RESTRICT_PROMO: '限制優惠',
    BLOCK_ORDER: '禁止下單',
    BANNED: '永久黑名單'
  }
  const classMap = {
    NORMAL: 'bg-success-subtle text-success border border-success-subtle',
    WARNING: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    RESTRICT_COD: 'bg-danger-subtle text-danger border border-danger-subtle',
    RESTRICT_PROMO: 'bg-secondary-subtle text-secondary border border-secondary-subtle',
    BLOCK_ORDER: 'bg-danger text-white',
    BANNED: 'bg-dark text-white'
  }
  return {
    label: labelMap[status] || status,
    className: classMap[status] || 'bg-light text-dark border'
  }
})

const allCustomerOrders = computed(() => {
  const thread = chatStore.activeThread
  if (!thread?.userId && !thread?.userEmail && !thread?.userName) return []

  const targetUserId = String(activeCustomer.value?.id || thread.userId || '').trim()
  const targetEmails = new Set(
    [thread.userEmail, activeCustomer.value?.email]
      .map(e => String(e || '').trim().toLowerCase())
      .filter(Boolean)
  )
  const targetPhone = String(activeCustomer.value?.phone || '').trim()
  const targetNames = new Set(
    [activeCustomer.value?.name, thread.userName]
      .map(n => String(n || '').trim())
      .filter(n => n && n !== '會員' && n !== '線上客服')
  )

  return (adminStore.orders || []).filter(o => {
    const orderUserId = String(o.userId || '').trim()
    const orderEmail = String(o.email || '').trim().toLowerCase()
    const orderPhone = String(o.phone || '').trim()
    const orderCustomerName = String(o.customerName || '').trim()
    const orderRecipientName = String(o.recipientName || '').trim()

    if (targetUserId && orderUserId && orderUserId === targetUserId) return true
    if (targetEmails.size > 0 && orderEmail && targetEmails.has(orderEmail)) return true
    if (targetPhone && orderPhone && orderPhone === targetPhone) return true
    if (targetNames.size > 0 && (targetNames.has(orderCustomerName) || targetNames.has(orderRecipientName))) return true
    return false
  })
})

const completedCustomerOrders = computed(() =>
  allCustomerOrders.value.filter(o => String(o.status || '').trim() === '已完成')
)

const completedTotalSpent = computed(() =>
  completedCustomerOrders.value.reduce(
    (sum, o) => sum + Number(adminStore.getOrderPaidAmount(o) || 0),
    0
  )
)

const completedOrderCount = computed(() => completedCustomerOrders.value.length)

const customerOrders = computed(() => allCustomerOrders.value.slice(0, 5))

const statusLabel = (status) => {
  if (status === 'PENDING') return '待處理'
  if (status === 'PROCESSING') return '處理中'
  return '已結案'
}

const scrollToBottom = () => {
  nextTick(() => {
    if (adminScrollRef.value) {
      adminScrollRef.value.scrollTop = adminScrollRef.value.scrollHeight
    }
  })
}

onMounted(async () => {
  await Promise.all([
    chatStore.fetchThreads(),
    authStore.fetchMemberList(),
    adminStore.fetchOrders(),
    marketingStore.isLoaded ? Promise.resolve() : marketingStore.fetchMarketingConfig()
  ])
  scrollToBottom()
})

watch(
  () => chatStore.activeThread.messages?.length,
  () => {
    scrollToBottom()
  }
)

const selectThread = async (userId) => {
  chatStore.activeUserId = userId
  await chatStore.markAsRead(userId)
  scrollToBottom()
}

const triggerAdminFileSelect = () => {
  if (adminFileInputRef.value) {
    adminFileInputRef.value.click()
  }
}

const handleAdminImageSelect = (event) => {
  const file = event.target.files && event.target.files[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = (e) => {
    if (e.target && e.target.result) {
      pendingImage.value = e.target.result
    }
  }
  reader.readAsDataURL(file)
}

const clearPendingImage = () => {
  pendingImage.value = null
  if (adminFileInputRef.value) {
    adminFileInputRef.value.value = ''
  }
}

const handleAdminSend = async () => {
  const userId = chatStore.activeThread.userId
  if (!userId || (!inputText.value.trim() && !pendingImage.value)) return

  const textToSend = inputText.value.trim()
  const imgToSend = pendingImage.value

  inputText.value = ''
  clearPendingImage()
  scrollToBottom()

  const created = await chatStore.sendMessage(userId, textToSend, 'admin', imgToSend)
  if (!created) {
    if (!inputText.value) inputText.value = textToSend
    if (!pendingImage.value && imgToSend) pendingImage.value = imgToSend
    return
  }

  await chatStore.markAsRead(userId)
  scrollToBottom()
}
</script>

<style scoped>
.cs-unread-summary {
  background-color: #ffffff;
  border: 1px solid #e8e2da;
  border-radius: 999px;
  padding: 8px 18px;
  font-size: 12.5px;
  color: #2d2621;
  box-shadow: 0 2px 6px rgba(45, 38, 33, 0.03);
}

.cs-workbench {
  height: 720px;
  border: 1px solid #e8e2da;
  box-shadow: 0 6px 24px rgba(45, 38, 33, 0.04);
}

@media (max-width: 767.98px) {
  .cs-workbench {
    height: auto;
  }
}

.cs-sidebar-col {
  background-color: #faf8f5;
  border-right: 1px solid #e8e2da;
  min-width: 0;
}

.cs-sidebar-search {
  padding: 16px 16px;
  border-bottom: 1px solid #ede8e1;
}

.cs-search-input {
  font-size: 12.5px;
  padding: 9px 16px;
  border-color: #dcd6cd;
  background-color: #faf8f5;
}

.cs-search-input:focus {
  background-color: #ffffff;
  border-color: #2d2621;
  box-shadow: none;
}

.cs-thread-list {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cs-thread-item {
  width: 100%;
  box-sizing: border-box;
  cursor: pointer;
  padding: 13px 14px;
  border-radius: 14px;
  background-color: #ffffff;
  border: 1px solid #ede8e1;
  transition: all 0.18s ease;
}

.cs-thread-item:hover {
  border-color: #cbbba8;
  box-shadow: 0 3px 10px rgba(45, 38, 33, 0.04);
}

.cs-thread-item.is-active {
  background-color: #f3ede4;
  border-color: #2d2621;
  box-shadow: 0 4px 12px rgba(45, 38, 33, 0.06);
}

.cs-thread-inner {
  display: flex;
  align-items: flex-start;
  width: 100%;
  min-width: 0;
}

.cs-thread-content {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cs-thread-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.cs-thread-name {
  font-size: 13.5px;
  font-weight: 700;
  color: #2d2621;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.cs-thread-time {
  font-size: 10.5px;
  color: #8c8279;
  flex-shrink: 0;
  white-space: nowrap;
}

.cs-thread-msg {
  font-size: 12px;
  color: #70665f;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}

.cs-thread-bottom-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.cs-status-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  white-space: nowrap;
}

.cs-status-tag.status-pending {
  background-color: #fdf2f2;
  color: #b42318;
  border: 1px solid #f9d7d4;
}

.cs-status-tag.status-processing {
  background-color: #fef9ec;
  color: #b54708;
  border: 1px solid #fbe6b2;
}

.cs-status-tag.status-resolved {
  background-color: #effaf3;
  color: #067647;
  border: 1px solid #ccebd8;
}

.cs-thread-unread {
  background-color: #b42318;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
  flex-shrink: 0;
}

.cs-main-header {
  padding: 16px 22px;
  border-bottom: 1px solid #ede8e1;
}

.cs-status-select {
  font-size: 12px;
  padding: 6px 28px 6px 14px;
  border-color: #dcd6cd;
  background-color: #faf8f5;
  color: #2d2621;
  width: auto;
}

.cs-main-messages {
  padding: 22px;
  gap: 16px;
  background-color: #fcfaf7;
}

.cs-msg-meta {
  font-size: 10.5px;
  color: #8c8279;
}

.cs-msg-bubble {
  max-width: 75%;
  padding: 12px 16px;
  font-size: 13.5px;
  line-height: 1.55;
  border-radius: 16px;
  word-break: break-word;
}

.cs-msg-bubble.is-customer {
  background-color: #ffffff;
  color: #2d2621;
  border: 1px solid #e6dfd5;
  border-top-left-radius: 4px;
  box-shadow: 0 2px 6px rgba(45, 38, 33, 0.03);
}

.cs-msg-bubble.is-admin {
  background-color: #2d2621;
  color: #ffffff;
  border-top-right-radius: 4px;
  box-shadow: 0 3px 8px rgba(45, 38, 33, 0.12);
}

.cs-msg-image {
  max-width: 220px;
  max-height: 220px;
  border-radius: 10px;
  object-fit: cover;
  cursor: zoom-in;
  display: block;
}

.cs-main-footer {
  padding: 16px 22px 20px;
  border-top: 1px solid #ede8e1;
}

.cs-upload-btn {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background-color: #faf8f5;
  border: 1px solid #dcd6cd;
  color: #2d2621;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.cs-upload-btn:hover {
  background-color: #f0ebe3;
  border-color: #9b7e68;
}

.cs-quick-reply-btn {
  background-color: #faf8f5;
  border: 1px solid #ded6cb;
  color: #70665f;
  border-radius: 999px;
  padding: 5px 13px;
  font-size: 11.5px;
  transition: all 0.15s ease;
}

.cs-quick-reply-btn:hover {
  background-color: #f0ebe3;
  color: #2d2621;
  border-color: #9b7e68;
}

.cs-reply-input {
  font-size: 13px;
  padding: 11px 18px;
  border-color: #dcd6cd;
  background-color: #faf8f5;
}

.cs-reply-input:focus {
  background-color: #ffffff;
  border-color: #2d2621;
  box-shadow: none;
}

.cs-reply-btn {
  font-size: 12.5px;
  padding: 11px 24px;
}

.cs-profile-col {
  padding: 22px 20px;
  border-left: 1px solid #ede8e1;
  background-color: #fcfaf7 !important;
}

.cs-info-card {
  padding: 14px 16px;
  border-radius: 14px;
  background-color: #ffffff;
  border: 1px solid #ede8e1;
  box-shadow: 0 2px 6px rgba(45, 38, 33, 0.02);
}

.cs-lightbox-backdrop {
  position: fixed;
  inset: 0;
  background-color: rgba(20, 17, 15, 0.82);
  backdrop-filter: blur(4px);
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.cs-lightbox-img {
  max-width: 90vw;
  max-height: 86vh;
  border-radius: 14px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35);
}
</style>