import { ref } from 'vue'

export const isAuthModalOpen = ref(false)

export const openAuthModal = () => {
  isAuthModalOpen.value = true
}

export const closeAuthModal = () => {
  isAuthModalOpen.value = false
}