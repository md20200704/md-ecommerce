import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'

// 載入 Bootstrap 5 樣式（互動元件皆由 Vue 原生實作，無需載入 bootstrap.bundle.min.js）
import 'bootstrap/dist/css/bootstrap.min.css'

// 載入韓系專用客製樣式
import './style.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')