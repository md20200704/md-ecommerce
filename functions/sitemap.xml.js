import { dispatchNodeHandler } from '../_lib/adapter.js'
import sitemapHandler from '../api/sitemap.js'

export async function onRequestGet(context) {
  return await dispatchNodeHandler(sitemapHandler, context)
}