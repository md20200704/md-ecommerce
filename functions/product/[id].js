import { dispatchNodeHandler } from '../../_lib/adapter.js'
import productHtmlHandler from '../../api/product-html.js'

export async function onRequestGet(context) {
  const id = context.params?.id
  return await dispatchNodeHandler(productHtmlHandler, context, { id })
}