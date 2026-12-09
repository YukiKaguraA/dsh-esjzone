import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import puppeteer from 'puppeteer-core'
import { apply } from '../index.js'
import { launchOptions } from '../lib/scraper.js'

const site = 'https://www.esjzone.cc'
const detail = '/detail/12345.html'
const auth = { ews_key: 'fixture-key', ews_token: 'fixture-token', login_email: 'reader@example.test' }
const logout = '<a href="/my/logout">登出</a>'
const comment = (id, floor = '#1') => `
  <div class="comment" id="comment-${id}"><div class="comment-body">
    <span class="comment-title"><a>讀者</a></span>
    <span class="comment-meta comment-floor">${floor}</span><span class="comment-meta">2026-11-30</span>
    <blockquote><p>引用另一則留言</p></blockquote><p class="comment-text">第一行<br>第二行</p>
  </div></div>`
const comments = (page, rows) => `<section class="comments-section comments-page-${page}">${rows}</section>`
const reply = (id, path, body) => `<tr><td><div class="product-item"><div class="product-info">
  <h5 class="product-title"><a href="${path}#comment-${id}">原討論串</a></h5>
  <div class="book-ep">${body}</div><div class="book-update"><a href="/my/profile?uid=9">讀者</a></div>
  <div class="book-update">回覆日期：2026-11-30 12:00:00</div>
</div></div></td></tr>`
const replies = (page, rows) => `<section class="reply-section reply-page-${page}">
  <div class="table-responsive"><table class="table"><tbody>${rows}</tbody></table></div>
</section>`
const replyPage = (content) => `<title>我的回覆 - ESJ Zone</title>${logout}<div class="member-info">${content}</div>`
const emptyPager = `<script>$('#page-selection-top, #page-selection-bottom').bootpag({ total: 0, page: 1 })</script>`

function host(config = auth, { entry, editor } = {}) {
  const tools = new Map()
  const routes = new Map()
  apply({
    fiber: { entry },
    get: name => name === 'configEditor' ? editor : undefined,
    tools: { register: tool => tools.set(tool.name, tool) },
    inject: (_deps, callback) => callback({
      fiber: {},
      get: () => editor,
      effect: callback => callback(),
      webServer: { register: route => routes.set(route.path, route.handler) },
    }),
  }, config)
  return { tools, routes }
}

function request(routes, path, body) {
  return new Promise(resolve => {
    let status
    const req = Readable.from(body ? [JSON.stringify(body)] : [])
    req.method = body ? 'POST' : 'GET'
    routes.get(path)(req, {
      writeHead: code => { status = code },
      end: value => resolve({ status, body: JSON.parse(value) }),
    })
  })
}

test('browser launch defaults to an offscreen headful window with a persistent profile', () => {
  const offscreen = launchOptions({})
  assert.equal(offscreen.headless, false)
  assert.ok(offscreen.args.includes('--window-position=-32000,-32000'))
  assert.match(offscreen.userDataDir, /plugins-data[\\/]esjzone[\\/]chrome-profile$/)

  const headless = launchOptions({ browserMode: 'headless' })
  assert.equal(headless.headless, true)
  assert.ok(!headless.args.includes('--window-position=-32000,-32000'))

  const custom = launchOptions({ profileDir: 'D:/tmp/esj-profile' })
  assert.equal(custom.userDataDir, 'D:/tmp/esj-profile')

  const visible = launchOptions({}, { visible: true })
  assert.equal(visible.headless, false)
  assert.ok(!visible.args.includes('--window-position=-32000,-32000'))
})

function stubSignIn(t, { cookies, html = '<a href="/my/logout">登出</a>我的收藏', challenge = false, form = true, clearFails = false, profileNavFails = false, profileResponse } = {}) {
  const delays = new Set([1500, 2500, 4000, 3000])
  const schedule = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => schedule(fn, delays.has(delay) ? 0 : delay, ...args))
  let attempt = 0
  t.mock.method(puppeteer, 'launch', async () => {
    attempt += 1
    let currentUrl
    return {
      newPage: async () => ({
        setUserAgent: async () => {},
        goto: async url => {
          const profile = new URL(url).pathname === '/my/profile'
          if (profile && profileNavFails) throw new Error('net::ERR_ABORTED')
          const response = profile ? profileResponse : undefined
          const responseUrl = response?.url ?? url
          const status = response?.status ?? 200
          currentUrl = response?.currentUrl ?? responseUrl
          return { url: () => responseUrl, status: () => status }
        },
        url: () => currentUrl,
        $: async () => form ? ({ click: async () => {}, type: async () => {} }) : null,
        cookies: async () => cookies
          ? cookies(attempt)
          : [{ name: 'ews_key', value: `new-key-${attempt}` }, { name: 'ews_token', value: `new-token-${attempt}` }],
        content: async () => html,
        evaluate: async () => challenge,
      }),
      deleteMatchingCookies: async () => {
        if (clearFails) throw new Error('Storage quota exceeded')
      },
      close: async () => {},
    }
  })
}

function browserFixture(t, { html, finalUrl, status = 200, headers = {} }) {
  let visited
  const browser = {
    newPage: async () => ({
      goto: async url => {
        visited = url
        return { status: () => status, headers: () => headers }
      },
      url: () => finalUrl || visited,
      content: async () => html,
    }),
    setCookie: async () => {},
    close: async () => {},
  }
  t.mock.method(puppeteer, 'launch', async () => browser)
  return () => visited
}

test('novel comments select the actual page, authors, dates, multiline body and quote', async t => {
  const requested = browserFixture(t, {
    html: comments(1, comment(10) + comment(10)) + comments(2, comment(20, '#2')),
  })
  const { tools } = host()
  const tool = tools.get('esj_fetch_comments')
  const result = await tool.execute({ novelId: '12345.html', page: 2 })
  assert.equal(requested(), site + detail)
  assert.deepEqual(result, {
    ok: true, novelId: '12345', page: 2, totalPages: 2, count: 1,
    items: [{ id: 'comment-20', user: '讀者', content: '第一行\n第二行', quote: '引用另一則留言',
      time: '2026-11-30', floor: '#2', url: site + detail + '#comment-20' }],
  })
  assert.match(tool.output.render({}, result)[0].text, /第一行\n/)
  const first = await tool.execute({ novelId: '12345' })
  assert.deepEqual(first.items.map(item => item.id), ['comment-10'])
})

test('novel comments reject invalid IDs and invalid page numbers', async t => {
  const requested = browserFixture(t, { html: '' })
  const tool = host().tools.get('esj_fetch_comments')
  assert.equal((await tool.execute({ novelId: '../my/reply' })).code, 'invalid_novel_id')
  assert.equal((await tool.execute({ novelId: '12345', page: 0 })).code, 'invalid_page')
  assert.equal(requested(), undefined)
})

test('nested comment markup inside a row does not become another result', async t => {
  const row = comment(10).replace('<blockquote>', '<aside><div class="comment">页面装饰</div></aside><blockquote>')
  browserFixture(t, { html: comments(1, row) })
  const result = await host().tools.get('esj_fetch_comments').execute({ novelId: '12345' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.items.map(item => item.id), ['comment-10'])
})

test('verification terms in a comment body are treated as comment text', async t => {
  browserFixture(t, { html: comments(1, comment(10).replace('第二行', '_cf_chl_opt')) })
  const result = await host().tools.get('esj_fetch_comments').execute({ novelId: '12345' })
  assert.equal(result.ok, true)
  assert.equal(result.items[0].content, '第一行\n_cf_chl_opt')
})

test('novel comments distinguish a login redirect, site challenge and unexpected markup', async t => {
  const tool = host().tools.get('esj_fetch_comments')
  for (const fixture of [
    { html: '<form class="login-box"></form>', finalUrl: `${site}/my/login`, code: 'auth_required' },
    { html: '<form id="challenge-form"></form>', status: 403,
      headers: { 'cf-mitigated': 'challenge' }, code: 'site_verification' },
    { html: '<main>unrelated page</main>', code: 'unexpected_page' },
  ]) {
    await t.test(fixture.code, async t => {
      browserFixture(t, fixture)
      const result = await tool.execute({ novelId: '12345' })
      assert.equal(result.ok, false)
      assert.equal(result.code, fixture.code)
    })
  }
})

test('novel comments accept the site pager zero state and reject out-of-range pages', async t => {
  browserFixture(t, { html: `<div class="book-detail"><h2>示例作品</h2></div>
    <form class="row commentEditor"></form>${emptyPager}` })
  const tool = host().tools.get('esj_fetch_comments')
  assert.deepEqual(await tool.execute({ novelId: '12345' }), {
    ok: true, novelId: '12345', page: 1, totalPages: 0, count: 0, items: [],
  })
  assert.equal((await tool.execute({ novelId: '12345', page: 2 })).code, 'page_out_of_range')
})

test('novel comments reject a site page that repeats an earlier page', async t => {
  browserFixture(t, { html: comments(1, comment(10) + comment(20)) + comments(2, comment(20) + comment(10)) })
  const result = await host().tools.get('esj_fetch_comments').execute({ novelId: '12345', page: 2 })
  assert.equal(result.code, 'duplicate_page')
})

test('my replies read the signed-in account page without a novel ID', async t => {
  const requested = browserFixture(t, { html: replyPage(
    replies(1, reply(11, '/forum/12345/777.html', '第一頁')) +
    replies(2, reply(12, detail, '我寫的<br>第二行')),
  ) })
  const tool = host().tools.get('esj_fetch_my_replies')
  assert.ok(tool)
  const result = await tool.execute({ page: 2 })
  assert.equal(requested(), `${site}/my/reply`)
  assert.deepEqual(result, { ok: true, page: 2, totalPages: 2, count: 1, items: [{
    title: '原討論串', content: '我寫的\n第二行', time: '2026-11-30 12:00:00', url: `${site}${detail}#comment-12`,
  }] })
  assert.match(tool.output.render({}, result)[0].text, /我寫的/)
  const first = await tool.execute({})
  assert.equal(first.items[0].url, `${site}/forum/12345/777.html#comment-11`)
  const beyondLast = await tool.execute({ page: 3 })
  assert.equal(beyondLast.code, 'page_out_of_range')
})

test('replies without a comment permalink remain distinct on the same thread', async t => {
  const unanchored = body => reply(11, '/forum/12345/777.html', body).replace('#comment-11', '')
  browserFixture(t, { html: replyPage(
    replies(1, unanchored('甲') + unanchored('乙')) + replies(2, unanchored('丙') + unanchored('丁')),
  ) })
  const tool = host().tools.get('esj_fetch_my_replies')
  const first = await tool.execute({})
  const second = await tool.execute({ page: 2 })
  assert.deepEqual(first.items?.map(item => item.content), ['甲', '乙'])
  assert.deepEqual(second.items?.map(item => item.content), ['丙', '丁'])
})

test('a partial reply page preserves valid rows and reports skipped rows without claiming a repeat', async t => {
  const first = reply(11, detail, '甲') + reply(12, detail, '乙')
  const removed = '<tr><td>回覆已刪除</td></tr>'
  browserFixture(t, { html: replyPage(replies(1, first) + replies(2, first + removed) + replies(3, removed)) })
  const tool = host().tools.get('esj_fetch_my_replies')
  const partial = await tool.execute({ page: 2 })
  assert.equal(partial.ok, true)
  assert.equal(partial.count, 2)
  assert.equal(partial.skippedCount, 1)
  assert.deepEqual(partial.items.map(item => item.content), ['甲', '乙'])
  assert.match(tool.output.render({}, partial)[0].text, /跳过 1 条/)
  assert.equal((await tool.execute({ page: 3 })).code, 'unexpected_page')
})

test('identical complete reply pages still report a repeat', async t => {
  const row = reply(11, detail, '甲')
  browserFixture(t, { html: replyPage(replies(1, row) + replies(2, row)) })
  const result = await host().tools.get('esj_fetch_my_replies').execute({ page: 2 })
  assert.equal(result.code, 'duplicate_page')
})

test('a 429 response is rate limiting even when the page shows a guest menu', async t => {
  browserFixture(t, { html: '<a href="/my/login">登入 / 註冊</a>', status: 429 })
  const result = await host().tools.get('esj_fetch_my_replies').execute({})
  assert.equal(result.code, 'rate_limited')
})

test('my replies distinguish a missing session from the authenticated empty state', async t => {
  const guest = host({}).tools.get('esj_fetch_my_replies')
  assert.ok(guest)
  assert.equal((await guest.execute({})).code, 'auth_required')
  const tool = host().tools.get('esj_fetch_my_replies')
  await t.test('guest HTML', async t => {
    browserFixture(t, { html: '<a href="/my/login">登入 / 註冊</a>' })
    assert.equal((await tool.execute({})).code, 'auth_required')
  })
  await t.test('authenticated empty HTML', async t => {
    browserFixture(t, { html: replyPage(emptyPager) })
    assert.deepEqual(await tool.execute({}), { ok: true, page: 1, totalPages: 0, count: 0, items: [] })
  })
})

test('favorites and viewing history still work through the registered tools', async t => {
  const { tools } = host()
  await t.test('favorites', async t => {
    browserFixture(t, { html: `${logout}<a href="/my/favorite">我的收藏</a>
      <table><tr><td><a href="${detail}">示例作品</a></td><td>作者</td></tr></table>` })
    const result = await tools.get('esj_fetch_favorites').execute({})
    assert.equal(result.ok, true)
    assert.equal(result.items[0].title, '示例作品')
  })
  await t.test('history', async t => {
    browserFixture(t, { html: `${logout}<a href="/my/favorite">我的收藏</a><table class="table">
      <tr id="view_12345"><td><h5 class="product-title"><a href="${detail}">示例作品</a></h5>
      <div class="book-ep"><a href="/forum/12345/99.html">第九章</a></div></td></tr></table>` })
    const result = await tools.get('esj_fetch_records').execute({})
    assert.equal(result.ok, true)
    assert.equal(result.items[0].lastRead, '第九章')
  })
})

const favoritePage = (page) => `<title>我的收藏 - ESJ Zone</title>${logout}
  <table class="table"><tr><td><a href="/detail/${100 + page}.html">示例 ${page}</a></td></tr></table>
  <div class="book-page-caption">999 本作品</div>
  <ul class="pagination"><li class="active"><span>${page}</span></li>
    <li><a href="/my/favorite/3">3</a></li><li><a rel="last" href="/my/favorite/13/">末頁</a></li>
  </ul>`

test('browser launches serialize on the shared profile', async t => {
  let active = 0
  let peak = 0
  t.mock.method(puppeteer, 'launch', async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 30))
    let visited = ''
    return {
      newPage: async () => ({
        goto: async url => { visited = url; return { status: () => 200, headers: () => ({}) } },
        url: () => visited,
        content: async () => favoritePage(visited.endsWith('/my/favorite/2') ? 2 : 1),
      }),
      setCookie: async () => {},
      close: async () => { active -= 1 },
    }
  })
  const tool = host().tools.get('esj_fetch_favorites')
  const [first, second] = await Promise.all([tool.execute({}), tool.execute({ page: 2 })])
  assert.equal(peak, 1)
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
})

test('favorites route to actual path pages and read the last page from its link', async t => {
  const tool = host().tools.get('esj_fetch_favorites')
  for (const page of [1, 2, 3, 13]) {
    await t.test(`page ${page}`, async t => {
      const requested = browserFixture(t, { html: favoritePage(page) })
      const result = await tool.execute(page === 1 ? {} : { page })
      assert.equal(requested(), `${site}/my/favorite${page > 1 ? `/${page}` : ''}`)
      assert.equal(result.ok, true)
      assert.equal(result.page, page)
      assert.equal(result.totalPages, 13)
      assert.equal(result.items[0].id, `${100 + page}.html`)
    })
  }
})

test('favorites reject invalid, redirected, mismatched and unavailable pages', async t => {
  const tool = host().tools.get('esj_fetch_favorites')
  for (const [page, fixture, code] of [
    [0, { html: favoritePage(1) }, 'invalid_page'],
    [2, { html: favoritePage(1), finalUrl: `${site}/my/favorite` }, 'page_mismatch'],
    [2, { html: favoritePage(1) }, 'page_mismatch'],
    [2, { html: favoritePage(1).split('<ul class="pagination">')[0] }, 'unexpected_page'],
    [14, { html: favoritePage(1), finalUrl: `${site}/my/favorite` }, 'page_out_of_range'],
    [14, { html: '', status: 404 }, 'page_out_of_range'],
    [2, { html: '<form id="challenge-form"></form>', status: 403 }, 'site_verification'],
  ]) {
    await t.test(`${page} ${code}`, async t => {
      const requested = browserFixture(t, fixture)
      assert.equal((await tool.execute({ page })).code, code)
      if (page === 0) assert.equal(requested(), undefined)
    })
  }
})

test('favorites distinguish an empty account table from missing list markup', async t => {
  const tool = host().tools.get('esj_fetch_favorites')
  const header = `<title>我的收藏 - ESJ Zone</title>${logout}`
  await t.test('missing markup', async t => {
    browserFixture(t, { html: header })
    assert.equal((await tool.execute({})).code, 'unexpected_page')
  })
  await t.test('recognized empty table', async t => {
    browserFixture(t, { html: header + '<div class="member-info"><table class="table"><tbody></tbody></table></div>' })
    const result = await tool.execute({})
    assert.equal(result.ok, true)
    assert.equal(result.count, 0)
  })
})

test('both login entrances save the selected account on the owning entry and survive a fresh host', async t => {
  stubSignIn(t)
  const entry = { id: 'esjzone' }
  let persisted = { ...auth, login_password: 'old-password', chromePath: 'fixture-chrome' }
  const editor = { async edit(target, update) {
    assert.equal(target, entry)
    persisted = update(persisted)
  } }
  const { tools, routes } = host(persisted, { entry, editor })
  const agent = await tools.get('esj_login').execute({ email: 'agent@example.test', password: 'new-password' })
  assert.equal(agent.ok, true)
  assert.deepEqual(Object.keys(agent).sort(), ['message', 'ok'])
  assert.equal(persisted.login_email, 'agent@example.test')
  const panel = await request(routes, '/esjzone/login', { email: 'panel@example.test', password: 'second-password' })
  assert.equal(panel.status, 200)
  assert.deepEqual(persisted, { ews_key: 'new-key-2', ews_token: 'new-token-2', login_email: 'panel@example.test', chromePath: 'fixture-chrome' })
  const fresh = await request(host(persisted).routes, '/esjzone/status')
  assert.deepEqual(fresh.body, { loggedIn: true, email: 'panel@example.test' })
})

test('login reports save failure and retains the last account with missing or failing config editors', async t => {
  stubSignIn(t)
  for (const editor of [undefined, { async edit() { throw new Error('write rejected') } }]) {
    const { tools, routes } = host(auth, { entry: { id: 'esjzone' }, editor })
    const credentials = { email: 'new@example.test', password: 'new-password' }
    const agent = await tools.get('esj_login').execute(credentials)
    assert.equal(agent.ok, false)
    assert.match(agent.message, /保存/)
    const panel = await request(routes, '/esjzone/login', credentials)
    assert.equal(panel.status, 500)
    assert.match(panel.body.error, /保存/)
    const saved = await request(routes, '/esjzone/status')
    assert.deepEqual(saved.body, { loggedIn: true, email: auth.login_email })
  }
})

test('login refuses to save a session that is still the old one', async t => {
  stubSignIn(t, {
    cookies: () => [{ name: 'ews_key', value: 'fixture-key' }, { name: 'ews_token', value: 'fixture-token' }],
  })
  let edits = 0
  const editor = { async edit() { edits += 1 } }
  const { tools } = host(auth, { entry: { id: 'esjzone' }, editor })
  const result = await tools.get('esj_login').execute({ email: 'new@example.test', password: 'new-password' })
  assert.equal(result.ok, false)
  assert.match(result.message, /新会话/)
  assert.equal(edits, 0)
})

test('login waits for site verification and distinguishes timeout from a missing form', async t => {
  for (const [challenge, pattern] of [
    [true, /站点验证/],
    [false, /未找到登录表单/],
  ]) {
    await t.test(challenge ? 'timeout' : 'missing form', async t => {
      stubSignIn(t, { form: false, challenge })
      const { tools } = host({ ...auth, loginTimeoutMs: 1200 })
      const result = await tools.get('esj_login').execute({ email: 'new@example.test', password: 'new-password' })
      assert.equal(result.ok, false)
      assert.match(result.message, pattern)
    })
  }
})

test('profile lock errors are classified as profile_busy', async t => {
  t.mock.method(puppeteer, 'launch', async () => {
    throw new Error('The browser is already running for C:\\Users\\example\\chrome-profile. Please close all instances.')
  })
  const result = await host().tools.get('esj_fetch_favorites').execute({})
  assert.equal(result.code, 'profile_busy')
})

test('history and login also report a busy profile distinctly', async t => {
  t.mock.method(puppeteer, 'launch', async () => {
    throw new Error('The browser is already running for C:\\Users\\example\\chrome-profile. Please close all instances.')
  })
  const history = await host().tools.get('esj_fetch_records').execute({})
  assert.equal(history.code, 'profile_busy')

  const login = await host(auth).tools.get('esj_login').execute({ email: 'new@example.test', password: 'new-password' })
  assert.equal(login.ok, false)
  assert.match(login.message, /占用/)
})

test('login aborts when the previous session cannot be cleared', async t => {
  stubSignIn(t, {
    clearFails: true,
    cookies: () => [{ name: 'ews_key', value: 'other-account-key' }, { name: 'ews_token', value: 'other-account-token' }],
  })
  let edits = 0
  const editor = { async edit() { edits += 1 } }
  const { tools } = host(auth, { entry: { id: 'esjzone' }, editor })
  const result = await tools.get('esj_login').execute({ email: 'new@example.test', password: 'new-password' })
  assert.equal(result.ok, false)
  assert.match(result.message, /清除旧会话/)
  assert.equal(edits, 0)
})

test('login does not trust the profile check when its navigation fails', async t => {
  stubSignIn(t, { profileNavFails: true })
  let edits = 0
  const editor = { async edit() { edits += 1 } }
  const { tools } = host({ ...auth, loginTimeoutMs: 1000 }, { entry: { id: 'esjzone' }, editor })
  const result = await tools.get('esj_login').execute({ email: 'new@example.test', password: 'new-password' })
  assert.equal(result.ok, false)
  assert.match(result.message, /无法确认账号状态/)
  assert.equal(edits, 0)
})

test('login only saves an account after a successful ESJ profile response', async t => {
  for (const [name, profileResponse] of [
    ['HTTP error with an authenticated header', { status: 503 }],
    ['redirect to the ESJ homepage', { url: `${site}/` }],
    ['redirect to another origin', { url: 'https://other.example.test/my/profile' }],
    ['document changes after a successful profile response', { currentUrl: `${site}/` }],
  ]) {
    await t.test(name, async t => {
      stubSignIn(t, { profileResponse })
      let edits = 0
      const editor = { async edit() { edits += 1 } }
      const { tools, routes } = host(auth, { entry: { id: 'esjzone' }, editor })
      const credentials = { email: 'new@example.test', password: 'fixture-password' }
      const agent = await tools.get('esj_login').execute(credentials)
      assert.equal(agent.ok, false)
      assert.match(agent.message, /无法确认账号状态/)
      const panel = await request(routes, '/esjzone/login', credentials)
      assert.equal(panel.body.ok, false)
      assert.equal(edits, 0)
      const saved = await request(routes, '/esjzone/status')
      assert.equal(saved.body.email, auth.login_email)
    })
  }
})

test('settings hydrate login state from the actual host status response', async () => {
  const { routes } = host()
  let response
  routes.get('/esjzone/status')({ method: 'GET' }, {
    writeHead() {},
    end: body => { response = JSON.parse(body) },
  })
  let factory, Section, properties
  let hook = 0
  const updates = new Map()
  const effects = []
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: module => { factory = module.factory } } },
    fetch: async () => new Response(JSON.stringify(response)),
  })
  factory(() => ({
    createElement() {},
    useState: value => { const index = hook++; return [value, next => updates.set(index, next)] },
    useEffect: effect => effects.push(effect),
    useCallback: callback => callback,
  })).apply({
    effect() {},
    slots: {
      inject: (_name, register) => register(),
      register: (options, section) => { Section = section; properties = options.inject() },
    },
  })
  Section({ ...properties, t: key => key })
  effects[0]()
  await setImmediate()
  assert.equal(updates.get(0), auth.login_email)
  assert.equal(updates.get(3), true)
})
