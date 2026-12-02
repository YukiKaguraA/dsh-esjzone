// ESJ Zone scraper — 用 puppeteer 过 Cloudflare，cheerio 解析 HTML
import puppeteer from 'puppeteer-core'
import * as cheerio from 'cheerio'

const BASE = 'https://www.esjzone.cc'

/**
 * 启动浏览器、设置 Cookie、返回 page 对象
 */
async function openPage(chromePath, cookies) {
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  })
  const page = await browser.newPage()
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')

  // 先访问一次首页让 Cloudflare 放行
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await new Promise(r => setTimeout(r, 2000))

  // 设 Cookie
  if (cookies.ews_key && cookies.ews_token) {
    await page.setCookie(
      { name: 'ews_key', value: cookies.ews_key, domain: '.esjzone.cc', path: '/' },
      { name: 'ews_token', value: cookies.ews_token, domain: '.esjzone.cc', path: '/' }
    )
  }

  return { browser, page }
}

/**
 * 抓取收藏列表 /my/favorite?page=N
 */
export async function fetchFavorites(config, pageNum = 1) {
  const { chromePath, ews_key, ews_token } = config
  const { browser, page } = await openPage(chromePath, { ews_key, ews_token })

  try {
    const url = pageNum > 1 ? `${BASE}/my/favorite?page=${pageNum}` : `${BASE}/my/favorite`
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await new Promise(r => setTimeout(r, 1500))

    const html = await page.content()
    const $ = cheerio.load(html)

    // 检测是否登录成功
    if (html.includes('登入') && html.includes('會員登入') && !html.includes('我的收藏')) {
      return { ok: false, message: 'Cookie 失效，请重新提供 ews_key / ews_token' }
    }

    const items = []
    // ESJ 收藏页常见结构：每个条目通常是 .book-list 或 table 或卡片式
    // 尝试多种选择器
    const rows = $('table tr, .book-item, .novel-item, .favorite-item, [class*="book"]').toArray()
    
    for (const row of rows) {
      const $row = $(row)
      const titleEl = $row.find('a[href*="/detail/"], a[href*="/book/"], a[href*="/novel/"]').first()
      if (!titleEl.length) continue

      const title = titleEl.text().trim()
      const href = titleEl.attr('href')
      const id = href ? href.split('/').filter(Boolean).pop() : ''
      const url = href ? (href.startsWith('http') ? href : BASE + href) : ''
      
      // 尝试提取作者、分类等
      const authorEl = $row.find('[class*="author"], td:nth-child(2), td:nth-child(3)').first()
      const author = authorEl ? authorEl.text().trim() : ''
      
      if (title && title.length > 0 && title.length < 200) {
        items.push({ title, id, url, author: author || undefined })
      }
    }

    // 检测分页
    const lastPage = $('.pagination a, .page-link, [class*="page"]').toArray()
      .map(el => parseInt($(el).text()))
      .filter(n => !isNaN(n))
    const totalPages = lastPage.length ? Math.max(...lastPage) : 1

    return {
      ok: true,
      page: pageNum,
      totalPages,
      count: items.length,
      items
    }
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
    await page.goto(`${BASE}/my/record`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await new Promise(r => setTimeout(r, 1500))

    const html = await page.content()
    const $ = cheerio.load(html)

    if (html.includes('登入') && !html.includes('閱讀記錄')) {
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
      const url = href ? (href.startsWith('http') ? href : BASE + href) : ''
      const id = href ? href.split('/').filter(Boolean).pop() : ''

      // 尝试提取最后阅读时间
      const timeEl = $row.find('[class*="time"], [class*="date"], td:last-child').first()
      const lastRead = timeEl ? timeEl.text().trim() : ''

      if (title && title.length > 0 && title.length < 200) {
        items.push({ title, id, url, lastRead: lastRead || undefined })
      }
    }

    return { ok: true, count: items.length, items }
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
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await new Promise(r => setTimeout(r, 1500))

    const html = await page.content()
    const $ = cheerio.load(html)

    const items = []
    // ESJ 评论常见结构：每个评论是一个 .comment-item 或类似结构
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
  } finally {
    await browser.close()
  }
}