// ESJ Zone scraper — 用 puppeteer 过 Cloudflare，cheerio 解析 HTML
import puppeteer from 'puppeteer-core'
import * as cheerio from 'cheerio'

const BASE = 'https://www.esjzone.cc'
const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

/**
 * 启动浏览器、设置 Cookie、返回 page 对象。
 * 关键：先设 Cookie 再访问任何页面，避免先访问首页导致 session 冲突。
 */
async function openPage(chromePath, cookies) {
  const browser = await puppeteer.launch({
    executablePath: chromePath || DEFAULT_CHROME,
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--ignore-certificate-errors', '--ignore-certificate-errors-spki-list'
    ]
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
 * 抓取阅读记录 /my/view（观看记录）
 */
export async function fetchRecords(config) {
  const { chromePath, ews_key, ews_token } = config
  const { browser, page } = await openPage(chromePath, { ews_key, ews_token })

  try {
    await page.goto(`${BASE}/my/view`, { waitUntil: 'networkidle2', timeout: 45000 })
    await new Promise(r => setTimeout(r, 2500))

    const html = await page.content()
    const $ = cheerio.load(html)

    if (!isLoggedIn(html)) {
      return { ok: false, message: 'Cookie 失效，请重新提供 ews_key / ews_token' }
    }

    const items = []
    // 观看记录结构：<table class="table"> 里每个 <tr id="view_XXX">，标题在 h5.product-title a，
    // 最后观看章节在 .book-ep span 里的「最後觀看：<a>章节名</a>」
    const rows = $('table.table tbody tr[id^="view_"]').toArray()

    for (const row of rows) {
      const $row = $(row)
      const titleEl = $row.find('h5.product-title a[href*="/detail/"]').first()
      if (!titleEl.length) continue

      const title = titleEl.text().trim()
      const href = titleEl.attr('href')
      const itemUrl = href ? (href.startsWith('http') ? href : BASE + href) : ''
      const id = href ? href.split('/').filter(Boolean).pop() : ''

      const epEl = $row.find('.book-ep a').first()
      const lastRead = epEl.length ? epEl.text().trim() : ''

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

/**
 * 自动登录 ESJ：打开登录页 → 填邮箱密码 → 提交 → 提取 Cookie
 */
export async function login(chromePath, email, password) {
  const browser = await puppeteer.launch({
    executablePath: chromePath || DEFAULT_CHROME,
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--ignore-certificate-errors', '--ignore-certificate-errors-spki-list'
    ]
  })

  try {
    const page = await browser.newPage()
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    )

    // 1. 打开登录页（正确路径是 /my/login，带 SSL 重试）
    let navOk = false
    for (let attempt = 1; attempt <= 3 && !navOk; attempt++) {
      try {
        await page.goto(`${BASE}/my/login`, { waitUntil: 'networkidle2', timeout: 45000 })
        navOk = true
      } catch (e) {
        await new Promise(r => setTimeout(r, 3000))
      }
    }
    if (!navOk) {
      await browser.close()
      return { ok: false, message: '无法打开登录页（SSL/网络问题）。' }
    }
    await new Promise(r => setTimeout(r, 2500))

    // 2. 找表单（ESJ 结构：login-box 表单内 email + pwd，提交是 a.btn-send）
    const emailSel = 'form.login-box input[name="email"]'
    const passSel = 'form.login-box input[name="pwd"]'
    const submitSel = 'a.btn-send[data-form="login-box"]'

    const emailInput = await page.$(emailSel)
    const passInput = await page.$(passSel)
    const submitBtn = await page.$(submitSel)

    if (!emailInput || !passInput || !submitBtn) {
      await browser.close()
      return {
        ok: false,
        message: `未找到登录表单（email: ${!!emailInput}, pwd: ${!!passInput}, submit: ${!!submitBtn}）。ESJ 页面结构可能已变更。`
      }
    }

    // 3. 清空并填入
    await emailInput.click({ clickCount: 3 })
    await emailInput.type(email)
    await passInput.click({ clickCount: 3 })
    await passInput.type(password)

    // 4. 点「登入」按钮（走 AJAX POST /inc/mem_login.php）
    await submitBtn.click()
    await new Promise(r => setTimeout(r, 4000))

    // 5. 检查登录结果
    const cookies = await page.cookies()
    const ews_key = cookies.find(c => c.name === 'ews_key')
    const ews_token = cookies.find(c => c.name === 'ews_token')

    // 用首页验证是否登录成功
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await new Promise(r => setTimeout(r, 1500))
    const homeHtml = await page.content()
    const loggedIn = isLoggedIn(homeHtml)

    await browser.close()

    if (!loggedIn || !ews_key || !ews_token) {
      const errorHint = homeHtml.includes('驗證') || homeHtml.includes('验证码') ? ' ESJ 可能需要验证码。'
        : homeHtml.includes('密碼') || homeHtml.includes('密码') || homeHtml.includes('錯誤') || homeHtml.includes('错误') ? ' 邮箱或密码错误。'
        : !ews_key && !ews_token ? ' 未获取到 Cookie。' : ''
      return {
        ok: false,
        message: `登录失败。${errorHint}`,
        ews_key: ews_key?.value || null,
        ews_token: ews_token?.value || null
      }
    }

    return {
      ok: true,
      ews_key: ews_key.value,
      ews_token: ews_token.value
    }
  } catch (err) {
    await browser.close().catch(() => {})
    return { ok: false, message: `登录异常: ${err.message}` }
  }
}