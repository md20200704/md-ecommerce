export function submitEcpayForm(actionUrl, formFields) {
  if (!actionUrl || !formFields || typeof document === 'undefined') {
    throw new Error('缺少綠界表單跳轉參數')
  }

  const form = document.createElement('form')
  form.method = 'POST'
  form.action = actionUrl
  form.style.display = 'none'

  Object.entries(formFields).forEach(([key, value]) => {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = String(value ?? '')
    form.appendChild(input)
  })

  document.body.appendChild(form)
  form.submit()
}