<template>
  <div class="md-birthday-picker" :class="{ 'is-disabled': disabled }">
    <div class="md-birthday-grid">
      <!-- 年份 -->
      <div class="md-select-wrap">
        <select
          v-model="selectedYear"
          :disabled="disabled"
          aria-label="出生西元年"
          class="md-select font-monospace"
          :class="{ 'is-placeholder': !selectedYear, 'is-invalid': invalid }"
          @change="handlePartChange('year')"
          @blur="emit('blur')"
        >
          <option value="">西元年</option>
          <option v-for="y in yearOptions" :key="y" :value="String(y)">
            {{ y }} 年
          </option>
        </select>
        <span class="md-select-arrow" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </div>

      <!-- 月份 -->
      <div class="md-select-wrap">
        <select
          v-model="selectedMonth"
          :disabled="disabled"
          aria-label="出生月份"
          class="md-select font-monospace"
          :class="{ 'is-placeholder': !selectedMonth, 'is-invalid': invalid }"
          @change="handlePartChange('month')"
          @blur="emit('blur')"
        >
          <option value="">月份</option>
          <option v-for="m in 12" :key="m" :value="String(m)">
            {{ m }} 月
          </option>
        </select>
        <span class="md-select-arrow" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </div>

      <!-- 日期 -->
      <div class="md-select-wrap">
        <select
          v-model="selectedDay"
          :disabled="disabled"
          aria-label="出生日期"
          class="md-select font-monospace"
          :class="{ 'is-placeholder': !selectedDay, 'is-invalid': invalid }"
          @change="handlePartChange('day')"
          @blur="emit('blur')"
        >
          <option value="">日期</option>
          <option v-for="d in maxDaysInMonth" :key="d" :value="String(d)">
            {{ d }} 日
          </option>
        </select>
        <span class="md-select-arrow" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </div>
    </div>

    <!-- 已完整選擇時僅顯示幾月壽星 -->
    <div v-if="formattedPreview" class="md-birthday-badge-row">
      <span class="md-birthday-month-tag font-monospace">
        <span>🎂</span>
        <span>{{ Number(selectedMonth) }} 月壽星</span>
      </span>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'

const props = defineProps({
  modelValue: {
    type: String,
    default: ''
  },
  invalid: {
    type: Boolean,
    default: false
  },
  disabled: {
    type: Boolean,
    default: false
  },
  minYear: {
    type: Number,
    default: 1925
  },
  maxYear: {
    type: Number,
    default: () => new Date().getFullYear()
  }
})

const emit = defineEmits(['update:modelValue', 'blur', 'change'])

const selectedYear = ref('')
const selectedMonth = ref('')
const selectedDay = ref('')

const yearOptions = computed(() => {
  const list = []
  for (let y = props.maxYear; y >= props.minYear; y -= 1) {
    list.push(y)
  }
  return list
})

const maxDaysInMonth = computed(() => {
  const m = Number(selectedMonth.value)
  if (!m) return 31
  const y = Number(selectedYear.value) || 2000
  return new Date(y, m, 0).getDate()
})

const pad2 = (val) => String(val).padStart(2, '0')

const formattedPreview = computed(() => {
  if (!selectedYear.value || !selectedMonth.value || !selectedDay.value) return ''
  return `${selectedYear.value} 年 ${pad2(selectedMonth.value)} 月 ${pad2(selectedDay.value)} 日`
})

const syncFromModel = (val) => {
  const str = String(val || '').trim()
  const match = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!match) {
    if (!str) {
      selectedYear.value = ''
      selectedMonth.value = ''
      selectedDay.value = ''
    }
    return
  }
  selectedYear.value = String(Number(match[1]))
  selectedMonth.value = String(Number(match[2]))
  selectedDay.value = String(Number(match[3]))
}

watch(
  () => props.modelValue,
  (val) => {
    syncFromModel(val)
  },
  { immediate: true }
)

const handlePartChange = (part) => {
  if ((part === 'year' || part === 'month') && selectedDay.value) {
    const maxD = maxDaysInMonth.value
    if (Number(selectedDay.value) > maxD) {
      selectedDay.value = String(maxD)
    }
  }

  if (selectedYear.value && selectedMonth.value && selectedDay.value) {
    const nextVal = `${selectedYear.value}-${pad2(selectedMonth.value)}-${pad2(selectedDay.value)}`
    emit('update:modelValue', nextVal)
    emit('change', nextVal)
  } else {
    emit('update:modelValue', '')
    emit('change', '')
  }
}
</script>

<style scoped>
.md-birthday-picker {
  width: 100%;
}

.md-birthday-grid {
  display: grid;
  grid-template-columns: 1.35fr 1fr 1fr;
  gap: 8px;
}

.md-select-wrap {
  position: relative;
  width: 100%;
}

.md-select {
  width: 100%;
  appearance: none;
  -webkit-appearance: none;
  background-color: #ffffff;
  border: 1px solid #dfd7cc;
  border-radius: 12px;
  padding: 7px 26px 7px 11px;
  font-size: 13px;
  font-weight: 600;
  color: #2d2621;
  line-height: 1.45;
  cursor: pointer;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background-color 0.16s ease;
}

.md-select.is-placeholder {
  color: #9a9086;
  font-weight: 400;
}

.md-select:hover:not(:disabled) {
  border-color: #bcae9d;
}

.md-select:focus {
  outline: none;
  border-color: #8c735b;
  box-shadow: 0 0 0 3px rgba(140, 115, 91, 0.14);
}

.md-select.is-invalid {
  border-color: #dc3545;
}

.md-select.is-invalid:focus {
  box-shadow: 0 0 0 3px rgba(220, 53, 69, 0.14);
}

.md-select:disabled {
  background-color: #f6f3ee;
  color: #9a9086;
  cursor: not-allowed;
}

.md-select-arrow {
  position: absolute;
  right: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: #8c735b;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.md-birthday-preview {
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 10px;
  background: #f6f1ea;
  border: 1px solid #e7dfd4;
  color: #5c4c3d;
  font-size: 11px;
}

.md-birthday-badge-row {
  margin-top: 10px;
  margin-bottom: 4px;
  display: flex;
  align-items: center;
}

.md-birthday-month-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #f6f1ea;
  color: #6b5642;
  border: 1px solid #e2d6c5;
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 12px;
  border-radius: 999px;
  letter-spacing: 0.04em;
  line-height: 1.3;
  white-space: nowrap;
}
</style>