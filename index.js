// dsh-esjzone — ESJ Zone 数据抓取插件
import { fetchFavorites, fetchRecords, fetchComments, fetchMyReplies, login } from './lib/scraper.js'

export const inject = ['tools', 'connection']

/**
 * @param {import('cordis').Context} ctx
 * @param {{ ews_key?: string, ews_token?: string, chromePath?: string, login_email?: string, login_password?: string }} config
 */
export function apply(ctx, config) {
  const cfg = { ...config }

  async function loginAndSave(email, password) {
    email = typeof email === 'string' ? email.trim() : ''
    if (!email || typeof password !== 'string' || !password) {
      return { ok: false, status: 400, message: '缺少邮箱或密码。请在 DSH 设置的 ESJ Zone 面板登录。' }
    }

    let result
    try {
      result = await login(cfg.chromePath, email, password)
    } catch {
      return { ok: false, status: 500, message: '无法启动 ESJ 登录，请检查浏览器配置后重试。' }
    }
    if (!result.ok) return { ok: false, status: 401, message: result.message || '登录失败' }

    const session = { login_email: email, ews_key: result.ews_key, ews_token: result.ews_token }
    try {
      const entry = ctx.fiber?.entry
      const editor = ctx.get('configEditor')
      if (!entry || !editor) throw new Error('ESJ configuration entry or editor unavailable')
      await editor.edit(entry, current => {
        const next = { ...current, ...session }
        // 删除键以保证 YAML 往返一致。
        delete next.login_password
        return next
      })
    } catch {
      return { ok: false, status: 500, message: 'ESJ 已验证登录，但保存账号和会话失败。请检查当前 DSH 配置是否可写后重试。' }
    }

    Object.assign(cfg, session)
    delete cfg.login_password
    return { ok: true, email, message: 'ESJ 登录成功，账号和会话已保存。' }
  }

  // ── 登录工具（Agent 调用）──
  ctx.tools.register({
    name: 'esj_login',
    description: '登录 ESJ Zone 并保存账号和会话。可使用已有插件配置，或传入 email 和 password。成功保存后会清除配置里的旧密码。日常登录可在 DSH 设置的 ESJ Zone 面板完成。',
    parameters: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'ESJ 登录邮箱（省略时使用插件配置中的 login_email）' },
        password: { type: 'string', description: 'ESJ 登录密码（省略时使用插件配置中的 login_password）' }
      },
      required: [],
      additionalProperties: false
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '登录失败') }]
        }
        return [{ type: 'text', text: `✅ ${value.message}` }]
      }
    },
    async execute(args = {}) {
      const { ok, message } = await loginAndSave(args.email ?? cfg.login_email, args.password ?? cfg.login_password)
      return { ok, message }
    }
  })

  // ── 收藏列表 ──
  ctx.tools.register({
    name: 'esj_fetch_favorites',
    description: '抓取 ESJ Zone (esjzone.cc) 用户的收藏列表。需要先在插件配置中设置 ews_key 和 ews_token Cookie。',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: '站点收藏页码，从 1 开始，默认 1。' }
      },
      required: [],
      additionalProperties: false
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        const items = value.items || []
        const lines = items.map((it, i) =>
          `${i + 1}. **${it.title}**` + (it.author ? ` — ${it.author}` : '') + `\n   ${it.url}`
        )
        return [{ type: 'text', text: `📚 ESJ 收藏（第 ${value.page}/${value.totalPages} 页，共 ${value.count} 条）\n\n${lines.join('\n')}` }]
      }
    },
    async execute(args = {}) {
      return fetchFavorites(cfg, args.page)
    }
  })

  // ── 阅读记录 ──
  ctx.tools.register({
    name: 'esj_fetch_records',
    description: '抓取 ESJ Zone (esjzone.cc) 用户的阅读记录/历史。需要先在插件配置中设置 Cookie。',
    parameters: {
      type: 'object', properties: {}, required: [], additionalProperties: false
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        const items = value.items || []
        const lines = items.map((it, i) =>
          `${i + 1}. **${it.title}**` + (it.lastRead ? ` — 最后阅读: ${it.lastRead}` : '') + `\n   ${it.url}`
        )
        return [{ type: 'text', text: `📖 ESJ 阅读记录（共 ${value.count} 条）\n\n${lines.join('\n')}` }]
      }
    },
    async execute(_args) {
      try {
        if (!cfg.ews_key || !cfg.ews_token) {
          return { ok: false, message: '未配置 ESJ Cookie。请用 esj_login 工具登录，或在插件配置中手动设置 ews_key / ews_token。' }
        }
        const result = await fetchRecords(cfg)
        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `抓取异常: ${err.message}` }
      }
    }
  })

  // ── 评论 ──
  ctx.tools.register({
    name: 'esj_fetch_comments',
    description: '读取 ESJ Zone 指定小说详情页的评论。需要小说 ID 和已配置的 ESJ 登录会话。',
    parameters: {
      type: 'object',
      properties: {
        novelId: { type: 'string', description: '小说 ID，如 /detail/12345.html 中的 12345。也接受 12345.html。' },
        page: { type: 'integer', description: '站点评论页码，从 1 开始，默认 1。' }
      },
      required: ['novelId'],
      additionalProperties: false
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        if (!value.count) return [{ type: 'text', text: '这本小说暂无评论。' }]
        const lines = value.items.map(it => [
          [it.floor, `**${it.user}**`, it.time].filter(Boolean).join(' · '),
          it.quote && `引用：${it.quote.slice(0, 200)}`,
          it.content.slice(0, 300),
          it.url,
        ].filter(Boolean).join('\n'))
        return [{ type: 'text', text: `💬 ESJ 评论（小说 ${value.novelId}，第 ${value.page}/${value.totalPages} 页，本页 ${value.count} 条）\n\n${lines.join('\n\n')}` }]
      }
    },
    async execute(args) {
      return fetchComments(cfg, args.novelId, args.page)
    }
  })

  ctx.tools.register({
    name: 'esj_fetch_my_replies',
    description: '读取当前 ESJ Zone 账号的「我的回复」历史。按页返回作品或主题、自己的回复、时间和原链接。',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: '站点回复页码，从 1 开始，默认 1。' },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '读取失败') }]
        }
        if (!value.count) return [{ type: 'text', text: 'ESJ 我的回复暂无记录。' }]
        const lines = value.items.map(it => [
          [`**${it.title}**`, it.time].filter(Boolean).join(' · '),
          it.content.slice(0, 300),
          it.url,
        ].filter(Boolean).join('\n'))
        const skipped = value.skippedCount ? `，跳过 ${value.skippedCount} 条无法读取的回复` : ''
        return [{ type: 'text', text: `💬 ESJ 我的回复（第 ${value.page}/${value.totalPages} 页，本页 ${value.count} 条${skipped}）\n\n${lines.join('\n\n')}` }]
      },
    },
    async execute(args = {}) {
      return fetchMyReplies(cfg, args.page)
    }
  })

  // ── 客户端 API 路由（设置面板用）──
  // 不走 connection.rpc（会报 HTTP 405），直接用 webServer.register 注册原生路由。
  // client.js 用 fetch() 发请求。
  ctx.inject(['webServer'], (webCtx) => {
    // 公共工具函数
    const sendJson = (res, status, body) => {
      const json = JSON.stringify(body)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(json)
    }
    const readBody = (req) => new Promise((resolve) => {
      let data = ''
      req.on('data', chunk => { data += chunk })
      req.on('end', () => {
        try { resolve(JSON.parse(data || '{}')) }
        catch (_) { resolve({}) }
      })
    })

    // GET /esjzone/status
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/esjzone/status',
      handler: (_req, res) => {
        sendJson(res, 200, {
          loggedIn: !!(cfg.ews_key && cfg.ews_token),
          email: cfg.login_email || ''
        })
      }
    }), 'esjzone: GET /esjzone/status')

    // POST /esjzone/login
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/esjzone/login',
      handler: async (req, res) => {
        const body = await readBody(req)
        const result = await loginAndSave(body?.email, body?.password)
        if (!result.ok) {
          return sendJson(res, result.status, { ok: false, error: result.message })
        }
        sendJson(res, 200, { ok: true, loggedIn: true, email: result.email })
      }
    }), 'esjzone: POST /esjzone/login')
  })
}
