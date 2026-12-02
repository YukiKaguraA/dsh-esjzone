// ESJ Zone scraper — 用 puppeteer 过 Cloudflare，cheerio 解析 HTML
import puppeteer from 'puppeteer-core'
import * as cheerio from 'cheerio'

const BASE = 'https://www.esjzone.cc'

/**
 * 启动浏览器、设置 Cookie、返回 page 对象。
 * 关键：先设 Cookie 再访问任何页面，避免先访问首页导致 session 冲突。
 */
async function openPage(chromePath, cookies) {
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  })
  const page = await browser.newPage()
  await page.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  )

  // 先开一个空白页设 Cookie（setCookie 需要页面已加载）
  await page.goto('about:blank')

  if (cookies.ews_key && cookies.ews_token) {
    await page.setCookie(
      { name: 'ews_key',  value: cookies.ews_key,  domain: '.esjzone.cc', path: '/' },
      { name: 'ews_token', value: cookies.ews_token, domain: '.esjzone.cc', path: '/' }
    )
  }

  return { browser, page }
}

/**
 * 判断是否已登录：看页面是否包含用户信息（头像/昵称/EXP）或收藏相关内容
 */
function isLoggedIn(html) {
  // 已登录的特征：有 EXP 显示、有用户菜单、「我的收藏」标题
  if (html.includes('EXP') && (html.includes('/my/profile') || html.includes('我的收藏'))) return true
  if (html.includes('我的收藏') || html.includes('我的書架') || html.includes('收藏列表')) return true
  // 未登录：导航栏只有「登入 / 註冊」链接
  return false
}

/**
 * 抓取收藏列表 /my/favorite?page=N
 */
export async function fetchFavorites(config, pageNum = 1) {
  const { chromePath, ews_key, ews_token } = config
  const { browser, page } = await openPage(chromePath, { ews_key, ews_token })

  try {
    const url = pageNum > 1 ? `${BASE}/my/favorite?page=${pageNum}` : `${BASE}/my/favorite`
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 })
    // 额外等一会让 Cloudflare JS challenge 跑完
    await new Promise(r => setTimeout(r, 2500))

    const html = await page.content()
    const $ = cheerio.load(html)

    if (!isLoggedIn(html)) {
      // 保存页面用于调试
      const title = html.match(/<title>([^<]*)<\/title>/)?.[1] || 'N/A'
      return {
        ok: false,
        message: `Cookie 失效（页面标题: "${title}"），请重新提供 ews_key / ews_token。提示：在浏览器登录 ESJ 后按 F12 → Application → Cookies 复制这两个值。`
      }
    }

    const items = []
    // ESJ 收藏页常见结构：表格行或卡片
    const rows = $('table tr, .book-item, .novel-item, .favorite-item, [class*="book"]').toArray()

    for (const row of rows) {
      const $row = $(row)
      const titleEl = $row.find('a[href*="/detail/"], a[href*="/book/"], a[href*="/novel/"]').first()
      if (!titleEl.length) continue

      const title = titleEl.text().trim()
      const href = titleEl.attr('href')
      const id = href ? href.split('/').filter(Boolean).pop() : ''
      const itemUrl = href ? (href.startsWith('http') ? href : BASE + href) : ''

      const authorEl = $row.find('[class*="author"], td:nth-child(2), td:nth-child(3)').first()
      const author = authorEl ? authorEl.text().trim() : ''

      if (title && title.length > 0 && title.length < 200) {
        items.push({ title, id, url: itemUrl, author: author || undefined })
      }
    }

    // 分页
    const pageNums = $('.pagination a, .page-link, [class*="page"]').toArray()
      .map(el => parseInt($(el).text()))
      .filter(n => !isNaN(n))
    const totalPages = pageNums.length ? Math.max(...pageNums) : 1

    return { ok: true, page: pageNum, totalPages, count: items.length, items }
  } catch (err) {
    return { ok: false, message: `抓取失败: ${err.message}` }
  } finally {
    await browser.close()
  }
}

/**
 * 抓取阅读记录 /my/record
 */
export async function fetchRecords(config) {
  const { chromePath, ews_key, ews_token } = config
  const { browser, page } = await openPage(chromePath, { ews_key, ews_token })

  try {
    await page.goto(`${BASE}/my/record`, { waitUntil: 'networkidle2', timeout: 45000 })
    await new Promise(r => setTimeout(r, 2500))

    const html = await page.content()
    const $ = cheerio.load(html)

    if (!isLoggedIn(html)) {
      return { ok: false, message: 'Cookie 失效，请重新提供 ews_key / ews_token' }
    }

    const items = []
    const rows = $('table tr, .record-item, [class*="record"]').toArray()

    for (const row of rows) {
      const $row = $(row)
      const titleEl = $row.find('a[href*="/detail/"], a[href*="/book/"]').first()
      if (!titleEl.length) continue

      const title = titleEl.text().trim()
      const href = titleEl.attr('href')
      const itemUrl = href ? (href.startsWith('http') ? href : BASE + href) : ''
      const id = href ? href.split('/').filter(Boolean).pop() : ''

      const timeEl = $row.find('[class*="time"], [class*="date"], td:last-child').first()
      const lastRead = timeEl ? timeEl.text().trim() : ''

      if (title && title.length > 0 && title.length < 200) {
        items.push({ title, id, url: itemUrl, lastRead: lastRead || undefined })
      }
    }

    return { ok: true, count: items.length, items }
  } catch (err) {
    return { ok: false, message: `抓取失败: ${err.message}` }
  } finally {
    await browser.close()
  }
}

/**
 * 抓取指定小说的评论列表
 */
export async function fetchComments(config, novelId, pageNum = 1) {
  const { chromePath, ews_key, ews_token } = config
  const { browser, page } = await openPage(chromePath, { ews_key, ews_token })

  try {
    const url = `${BASE}/detail/${novelId}/comment?page=${pageNum}`
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 })
    await new Promise(r => setTimeout(r, 2500))

    const html = await page.content()
    const $ = cheerio.load(html)

    const items = []
    $('.comment-item, .comment, [class*="comment"]').each((i, el) => {
      const $el = $(el)
      const user = $el.find('[class*="user"], [class*="author"], [class*="name"]').first().text().trim()
      const content = $el.find('[class*="content"], [class*="body"], [class*="text"], p').first().text().trim()
      const time = $el.find('[class*="time"], [class*="date"]').first().text().trim()

      if (content && content.length > 0) {
        items.push({
          user: user || '匿名',
          content: content.substring(0, 2000),
          time: time || undefined
        })
      }
    })

    return { ok: true, novelId, page: pageNum, count: items.length, items }
  } catch (err) {
    return { ok: false, message: `抓取失败: ${err.message}` }
  } finally {
    await browser.close()
  }
}