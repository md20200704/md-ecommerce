import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useAuthStore } from './authStore'
import { useProductStore } from './productStore'
import { apiRequest, getAuthToken } from '../services/apiClient'

export const useAdminStore = defineStore('admin', () => {
  const authStore = useAuthStore()
  const productStore = useProductStore()

  const currentAdmin = ref({
    username: 'user@md-korea.com',
    name: '系統管理者'
  })

  const maskPhone = (phone) => phone || ''
  const maskName = (name) => name || ''

  const orders = ref([])
  const stockLogs = ref([])
  const auditLogs = ref([])

  const fetchOrders = async () => {
    if (!getAuthToken()) return
    try {
      const res = await apiRequest('/api/orders')
      if (res.success) orders.value = res.orders || []
    } catch (err) {
      console.warn('[adminStore] 載入訂單失敗:', err.message)
    }
  }

  const fetchLogs = async () => {
    if (!getAuthToken() || !authStore.isAdmin) return
    try {
      const res = await apiRequest('/api/orders?action=logs')
      if (res.success) {
        auditLogs.value = res.auditLogs || []
        stockLogs.value = res.stockLogs || []
      }
    } catch (err) {
      console.warn('[adminStore] 載入稽核與庫存日誌失敗:', err.message)
    }
  }

  const getOrderPaidAmount = (ord) => {
    if (!ord) return 0
    if (typeof ord.totalAmount === 'number' && ord.totalAmount > 0) return ord.totalAmount
    if (typeof ord.amount === 'number' && ord.amount > 0) return ord.amount
    const itemsSum = (ord.items || []).reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1), 0)
    const discount = Number(ord.couponDiscount || 0) + Math.floor(Number(ord.pointsUsed || 0) / 10)
    const ship = Number(ord.shippingFee || 0)
    return Math.max(0, itemsSum - discount) + ship
  }

  const requestCancelOrder = async (orderId, reason = '顧客改變心意申請取消') => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'request-cancel', orderId, reason })
      })
      await fetchOrders()
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const approveCancelOrder = async (orderId) => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'approve-cancel', orderId })
      })
      await Promise.all([fetchOrders(), productStore.fetchProducts(), authStore.initSession(true), fetchLogs()])
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const rejectCancelOrder = async (orderId) => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'reject-cancel', orderId })
      })
      await fetchOrders()
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const updateOrderStatus = async (orderId, status, trackingNumber = '') => {
    if (status === '配送中') {
      await apiRequest('/api/orders', {
        method: 'PUT',
        body: JSON.stringify({ action: 'ship', orderId, trackingNumber })
      })
      await Promise.all([fetchOrders(), fetchLogs()])
    } else if (status === '已完成') {
      await completeOrder(orderId)
    }
  }

  const updateShippingStatus = async (orderId, shippingStatus, trackingNumber = '') => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'update-shipping-status', orderId, shippingStatus, trackingNumber })
      })
      await Promise.all([fetchOrders(), authStore.initSession(true), fetchLogs(), authStore.fetchMemberList()])
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const completeOrder = async (orderId) => {
    const res = await apiRequest('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ action: 'complete', orderId })
    })
    if (res?.updatedUserSummary && authStore.user?.id === res.updatedUserSummary.id) {
      Object.assign(authStore.user, res.updatedUserSummary)
      try {
        localStorage.setItem('md_select_user_cache_v1', JSON.stringify(authStore.user))
      } catch {
        // 忽略儲存限制
      }
    }
    const targetOrder = orders.value.find(o => (o.orderId || o.id) === orderId)
    if (targetOrder) {
      targetOrder.status = '已完成'
      targetOrder.rewardsSettled = true
      if (res?.earnedPoints !== undefined) targetOrder.earnedPoints = Number(res.earnedPoints || 0)
    }
    // 背景同步，不阻塞完成訂單提示與畫面更新
    if (authStore.isAdmin) {
      Promise.allSettled([fetchOrders(), fetchLogs(), authStore.fetchMemberList()])
    }
    return res
  }

  const submitReturnRequest = async (orderId, { reasonType, detailReason, images = [] }) => {
    const res = await apiRequest('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ action: 'request-return', orderId, reasonType, detailReason, images })
    })
    await fetchOrders()
    return res
  }

  const approveReturnOrder = async (orderId) => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'approve-return', orderId })
      })
      await Promise.all([fetchOrders(), fetchLogs()])
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const confirmReturnRefundOrder = async (orderId) => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'confirm-return-refund', orderId })
      })
      await Promise.all([fetchOrders(), productStore.fetchProducts(), authStore.initSession(true), fetchLogs(), authStore.fetchMemberList()])
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const rejectReturnOrder = async (orderId) => {
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'reject-return', orderId })
      })
      await Promise.all([fetchOrders(), fetchLogs()])
      return res
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  const addAuditLog = (action, detail) => {
    auditLogs.value.unshift({
      id: 'AUD-' + Date.now().toString().slice(-6),
      operator: authStore.user?.name || currentAdmin.value.name,
      ip: 'client',
      action,
      detail,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ')
    })
  }

  return {
    currentAdmin,
    maskPhone,
    maskName,
    orders,
    stockLogs,
    auditLogs,
    fetchOrders,
    fetchLogs,
    getOrderPaidAmount,
    requestCancelOrder,
    approveCancelOrder,
    rejectCancelOrder,
    updateOrderStatus,
    updateShippingStatus,
    completeOrder,
    submitReturnRequest,
    approveReturnOrder,
    confirmReturnRefundOrder,
    rejectReturnOrder,
    addAuditLog
  }
})