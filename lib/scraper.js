// ESJ Zone scraper — 用 Puppeteer 读取页面，Cheerio 解析 HTML
import os from 'node:os'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import * as cheerio from 'cheerio'
import { discussionError, parseComments, parseMyReplies } from './discussions.js'

const BASE = 'https://www.esjzone.cc'
const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const DEFAULT_PROFILE_DIR = path.join(DSH_HOME, 'plugins-data', 'esjzone', 'chrome-profile')

// 同一个 Chrome profile 不能被两个实例同时占用；抓取和登录统一串行执行。
let browserQueue = Promise.resolve()
function withBrowserSlot(task) {
  const run = browserQueue.then(task, task)
  browserQueue = run.then(() => undefined, () => undefined)
  return run
}

/**
 * ESJ 会给无头 Chrome 返回 Cloudflare 验证页，因此默认使用「屏外 headful」：
 * 浏览器真实渲染但窗口移到屏幕外，同时持久化 profile 以复用 cf_clearance。
 * `visible: true` 用于登录，窗口正常显示，方便手动处理站点验证。
 */
export function launchOptions(config = {}, { visible = false } = {}) {
  const headless = !visible && config.browserMode === 'headless'
  const args = [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--mute-audio',
  ]
  if (!headless && !visible) {
    args.push('--window-position=-32000,-32000', '--window-size=900,700')
  }
  return {
    executablePath: config.chromePath || DEFAULT_CHROME,
    headless,
    userDataDir: config.profileDir || DEFAULT_PROFILE_DIR,
    args,
  }
}

/**
 * 启动浏览器、设置 Cookie、返回 page 对象。
 * 关键：先设 Cookie 再访问任何页面，避免先访问首页导致 session 冲突。
 */
async function openPage(config, cookies = config) {
  const browser = await puppeteer.launch(launchOptions(config))

  try {
    if (cookies.ews_key && cookies.ews_token) {
      const attributes = { domain: new URL(BASE).hostname, path: '/', secure: true, httpOnly: true }
      await browser.setCookie(
        { name: 'ews_key', value: cookies.ews_key, ...attributes },
        { name: 'ews_token', value: cookies.ews_token, ...attributes },
      )
    }
    return { browser, page: await browser.newPage() }
  } catch (err) {
    await browser.close().catch(() => {})
    throw err
  }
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

function isProfileBusy(err) {
  return /user data directory is already in use|SingletonLock|ProcessSingleton|already running for/i.test(err?.message || '')
}

function isChallengeHtml($) {
  return $('script:not([src])').toArray().some(script => /\b_cf_chl_opt\s*=/.test($(script).html())) ||
    $('#challenge-form, #cf-challenge-running, input[name="cf-turnstile-response"]').length > 0 ||
    /^(?:Just a moment|请稍候|請稍候)/i.test($('title').text().trim())
}

async function pageShowsChallenge(page) {
  return page.evaluate(() => {
    const title = (document.title || '').trim()
    return /^(?:Just a moment|请稍候|請稍候)/i.test(title) ||
      !!document.querySelector('#challenge-form, #cf-challenge-running, input[name="cf-turnstile-response"]') ||
      Array.from(document.scripts).some(script => !script.src && /\b_cf_chl_opt\s*=/.test(script.textContent || ''))
  }).catch(() => false)
}

const LOGIN_DEFAULT_TIMEOUT = 120000
const LOGIN_POLL_MS = 500
const LOGIN_SETTLE_MS = 4000
const LOGIN_SELECTORS = {
  email: 'form.login-box input[name="email"]',
  password: 'form.login-box input[name="pwd"]',
  submit: 'a.btn-send[data-form="login-box"]',
}

function loginTimeoutOf(config) {
  const value = Number(config.loginTimeoutMs)
  if (!Number.isFinite(value) || value <= 0) return LOGIN_DEFAULT_TIMEOUT
  return Math.min(value, 600000)
}

async function loginForm(page) {
  const [email, password, submit] = await Promise.all(
    Object.values(LOGIN_SELECTORS).map(selector => page.$(selector)),
  )
  return email && password && submit ? { email, password, submit } : null
}

async function verifyLoggedIn(page, timeoutMs) {
  const profile = new URL('/my/profile', BASE)
  const isProfileUrl = value => {
    const url = URL.parse(value)
    return url?.origin === profile.origin && url.pathname.replace(/\/$/, '') === profile.pathname
  }
  const deadline = Date.now() + Math.min(timeoutMs, 30000)
  while (Date.now() < deadline) {
    const response = await page.goto(profile.href, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => null)
    if (!response) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      continue
    }
    if (URL.parse(page.url())?.origin !== profile.origin) return false

    const $ = cheerio.load(await page.content())
    if (!isChallengeHtml($)) {
      const status = response.status()
      return status >= 200 && status < 300 && isProfileUrl(response.url()) && isProfileUrl(page.url()) &&
        $('a[href="/my/logout"]').length > 0 && $('form.login-box').length === 0
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return false
}

function favoritePageNumber(path) {
  const match = /^\/my\/favorite(?:\/([1-9]\d*))?\/?$/.exec(path)
  const page = match ? Number(match[1] ?? 1) : undefined
  return Number.isSafeInteger(page) ? page : undefined
}

function parseFavorites($, url, page) {
  const pageAtUrl = favoritePageNumber(url.pathname)
  if (!pageAtUrl) return discussionError('unexpected_page', 'ESJ 返回了其他页面，请核对收藏入口。')

  const currentPages = $('.pagination .active, .pagination [aria-current="page"]')
    .map((_, el) => $(el).text().trim()).get()
    .filter(label => /^[1-9]\d*$/.test(label)).map(Number).filter(Number.isSafeInteger)
  const links = $('.pagination a[href], a.page-link[href]').toArray().flatMap(el => {
    const anchor = $(el)
    const target = URL.parse(anchor.attr('href'), url)
    const number = target?.origin === url.origin ? favoritePageNumber(target.pathname) : undefined
    if (!number) return []
    const labels = [anchor.attr('aria-label'), anchor.attr('title'), anchor.text()]
    const last = anchor.is('[rel~="last"], .last') || anchor.parent().is('.last') ||
      labels.some(label => /^(?:末[頁页]|最後一?[頁页]|最后一?[頁页]|last(?: page)?)$/i.test(label?.trim()))
    return [{ number, last }]
  })
  const lastPage = Math.max(0, ...links.filter(link => link.last).map(link => link.number))
  const totalPages = lastPage || Math.max(pageAtUrl, ...currentPages, ...links.map(link => link.number))
  if (lastPage && page > lastPage) {
    return discussionError('page_out_of_range', `收藏页码超出范围（共 ${lastPage} 页）。`)
  }
  if (pageAtUrl !== page || currentPages.some(current => current !== page)) {
    return discussionError('page_mismatch', `请求收藏第 ${page} 页，ESJ 返回的分页与请求不符。`)
  }
  if (page > 1 && !currentPages.length && !links.length) {
    return discussionError('unexpected_page', '收藏页面缺少可识别的分页控件，无法确认当前页。')
  }

  const items = []
  const rows = $('table tr, .book-item, .novel-item, .favorite-item, [class*="book"]').toArray()
  for (const row of rows) {
    const $row = $(row)
    const link = $row.find('a[href*="/detail/"], a[href*="/book/"], a[href*="/novel/"]').first()
    const title = link.text().trim()
    if (!title || title.length >= 200) continue

    const target = URL.parse(link.attr('href'), url)
    if (target?.origin !== url.origin) continue
    const id = target.pathname.split('/').filter(Boolean).pop()
    const author = $row.find('[class*="author"], td:nth-child(2), td:nth-child(3)').first().text().trim()
    items.push({ title, id, url: target.href, ...(author && { author }) })
  }

  if (!items.length) {
    const accountTable = $('.member-info table.table > tbody')
    const emptyPage = page === 1 && totalPages === 1 && /^我的收藏\s*[-–]\s*ESJ Zone$/.test($('title').text().trim()) &&
      accountTable.length === 1 && !accountTable.children('tr').length
    if (!emptyPage) return discussionError('unexpected_page', '无法识别 ESJ 的收藏列表，请在浏览器打开对应页面核对。')
  }
  return { ok: true, page, totalPages, count: items.length, items }
}

export function fetchFavorites(config, pageNum = 1) {
  const path = pageNum > 1 ? `/my/favorite/${pageNum}` : '/my/favorite'
  return readEsjPage(config, path, pageNum, parseFavorites, { serverPagination: true })
}

/**
 * 抓取阅读记录 /my/view（观看记录）
 */
export function fetchRecords(config) {
  return withBrowserSlot(async () => {
    let browser
    try {
      const opened = await openPage(config)
      browser = opened.browser
      const page = opened.page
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
      if (isProfileBusy(err)) {
        return { ok: false, code: 'profile_busy', message: 'ESJ 抓取用的浏览器配置目录正被另一个进程占用，请稍后重试。' }
      }
      return { ok: false, message: `抓取失败: ${err.message}` }
    } finally {
      await browser?.close().catch(() => {})
    }
  })
}

async function readEsjPage(config, path, pageNum, parse, { serverPagination = false } = {}) {
  if (!Number.isSafeInteger(pageNum) || pageNum < 1) {
    return discussionError('invalid_page', '页码必须是从 1 开始的整数。')
  }
  const authRequired = () => discussionError('auth_required', '请在 DSH 设置的 ESJ Zone 面板登录或重新登录。')
  if (!config.ews_key || !config.ews_token) return authRequired()

  return withBrowserSlot(async () => {
    let browser
    try {
      const opened = await openPage(config)
      browser = opened.browser
      const requested = new URL(path, BASE)
      const response = await opened.page.goto(requested.href, { waitUntil: 'domcontentloaded', timeout: 45000 })
      const final = new URL(opened.page.url())
      const html = await opened.page.content()
      const $ = cheerio.load(html)
      const status = response?.status()

      if (final.origin !== requested.origin) {
        return discussionError('unexpected_page', 'ESJ 导航到了其他站点，请在浏览器核对对应页面。')
      }
      if (status === 429) return discussionError('rate_limited', 'ESJ 请求过于频繁，请稍后重试。')
      if (response?.headers()['cf-mitigated'] === 'challenge' || isChallengeHtml($)) {
        return discussionError('site_verification', 'ESJ 要求站点验证。请在设置面板重新登录，在打开的 Chrome 窗口完成验证后再重试。')
      }

      if (status === 401 || /^\/my\/login(?:[./]|$)/.test(final.pathname) || $('form.login-box').length) {
        return authRequired()
      }
      if (serverPagination && pageNum > 1 && status === 404 && favoritePageNumber(final.pathname) === pageNum) {
        return discussionError('page_out_of_range', `ESJ 没有收藏第 ${pageNum} 页。`)
      }
      if (!status || status >= 400) {
        return discussionError('http_error', `ESJ 页面请求失败（HTTP ${status || '未知'}）。`)
      }
      const guest = $('a[href="/my/login"]').length > 0 && $('a[href="/my/logout"]').length === 0
      if (path.startsWith('/my/') && guest) return authRequired()
      if (!serverPagination && final.pathname.replace(/\/$/, '') !== requested.pathname) {
        return discussionError('unexpected_page', 'ESJ 返回了其他页面，请核对入口或作品 ID。')
      }
      return parse($, final, pageNum)
    } catch (err) {
      if (isProfileBusy(err)) {
        return discussionError('profile_busy', 'ESJ 抓取用的浏览器配置目录正被另一个进程占用，请稍后重试。')
      }
      return err.name === 'TimeoutError'
        ? discussionError('timeout', '打开 ESJ 页面超时，请稍后重试。')
        : discussionError('request_failed', `打开 ESJ 页面失败：${err.message}`)
    } finally {
      await browser?.close().catch(() => {})
    }
  })
}

export async function fetchComments(config, novelId, pageNum = 1) {
  const id = typeof novelId === 'string' && /^(\d+)(?:\.html)?$/.exec(novelId.trim())?.[1]
  if (!id) return discussionError('invalid_novel_id', '请提供 ESJ 小说 ID，例如 12345。')

  const result = await readEsjPage(config, `/detail/${id}.html`, pageNum, parseComments)
  return result.ok ? { ...result, novelId: id } : result
}

export function fetchMyReplies(config, pageNum = 1) {
  return readEsjPage(config, '/my/reply', pageNum, parseMyReplies)
}

/**
 * 自动登录 ESJ：打开登录页 → 填邮箱密码 → 提交 → 提取 Cookie
 * 登录窗口正常显示，便于在站点验证出现时手动完成。
 */
export function login(config, email, password) {
  return withBrowserSlot(() => performLogin(config, email, password))
}

async function performLogin(config, email, password) {
  const options = launchOptions(config, { visible: true })
  options.args.push(
    '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
    '--ignore-certificate-errors', '--ignore-certificate-errors-spki-list'
  )
  const timeout = loginTimeoutOf(config)
  let browser

  try {
    browser = await puppeteer.launch(options)
    const page = await browser.newPage()
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    )

    // 1. 先清掉旧会话。否则登录提交失败时，下面会读到旧 Cookie 并误判成功。
    if (typeof browser.deleteMatchingCookies === 'function') {
      try {
        await browser.deleteMatchingCookies(
          { name: 'ews_key', url: BASE },
          { name: 'ews_token', url: BASE },
        )
      } catch (err) {
        return { ok: false, code: 'cookie_clear_failed', message: `无法清除旧会话（${err.message || '浏览器配置目录可能被占用'}），请稍后重试。` }
      }
    }

    // 2. 打开登录页（SSL 重试）；站点验证交给下一步轮询等待
    let navOk = false
    for (let attempt = 1; attempt <= 3 && !navOk; attempt++) {
      try {
        await page.goto(`${BASE}/my/login`, { waitUntil: 'domcontentloaded', timeout: 45000 })
        navOk = true
      } catch {
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
    }
    if (!navOk) {
      return { ok: false, code: 'login_navigation', message: '无法打开登录页（SSL/网络问题）。' }
    }

    // 3. 等表单出现，给站点验证留出有上限的时间；超时区分「验证未完成」和「找不到表单」
    const deadline = Date.now() + timeout
    let challengeSeen = false
    let form = null
    while (Date.now() < deadline) {
      form = await loginForm(page)
      if (form) break
      if (!challengeSeen && await pageShowsChallenge(page)) challengeSeen = true
      await new Promise(resolve => setTimeout(resolve, LOGIN_POLL_MS))
    }
    if (!form) {
      return challengeSeen
        ? { ok: false, code: 'login_timeout', message: `站点验证未在 ${Math.round(timeout / 1000)} 秒内完成，登录窗口已关闭。请重试。` }
        : { ok: false, code: 'login_form_missing', message: '未找到登录表单，ESJ 页面结构可能已变更。' }
    }

    // 4. 清空并填入
    await form.email.click({ clickCount: 3 })
    await form.email.type(email)
    await form.password.click({ clickCount: 3 })
    await form.password.type(password)

    // 5. 提交后必须拿到新会话。旧 Cookie 原值回归说明这次登录没有真的建立会话。
    await form.submit.click()
    await new Promise(resolve => setTimeout(resolve, LOGIN_SETTLE_MS))
    const cookies = await page.cookies()
    const ewsKey = cookies.find(cookie => cookie.name === 'ews_key')
    const ewsToken = cookies.find(cookie => cookie.name === 'ews_token')
    if (!ewsKey || !ewsToken) {
      return { ok: false, code: 'login_failed', message: '登录失败：未获取到新会话，请检查邮箱或密码。' }
    }
    if (config.ews_key && ewsKey.value === config.ews_key) {
      return { ok: false, code: 'login_stale_session', message: '登录没有产生新会话，已取消保存。请重试。' }
    }

    // 6. 访问个人资料页确认这个会话真的已登录；验证页期间继续等，直到上限
    if (!await verifyLoggedIn(page, timeout)) {
      return { ok: false, code: 'login_unverified', message: '登录后无法确认账号状态，已取消保存。请重试。' }
    }

    return { ok: true, ews_key: ewsKey.value, ews_token: ewsToken.value }
  } catch (err) {
    if (isProfileBusy(err)) {
      return { ok: false, code: 'profile_busy', message: 'ESJ 登录用的浏览器配置目录正被另一个进程占用，请稍后重试。' }
    }
    return { ok: false, message: `登录异常: ${err.message}` }
  } finally {
    await browser?.close().catch(() => {})
  }
}
