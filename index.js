// dsh-esjzone — ESJ Zone 数据抓取插件
import { fetchFavorites, fetchRecords, fetchComments, fetchMyReplies, login } from './lib/scraper.js'

export const inject = ['tools', 'connection']

/**
 * @param {import('cordis').Context} ctx
 * @param {{ ews_key?: string, ews_token?: string, chromePath?: string, login_email?: string, login_password?: string }} config
 */
export function apply(ctx, config) {
  const cfg = { ...config }

  // ── 登录工具（Agent 调用）──
  ctx.tools.register({
    name: 'esj_login',
    description: '用 ESJ Zone 账号密码自动登录，获取并保存 Cookie。如果已配置 login_email 和 login_password，无需传参；也可以手动传 email 和 password。登录成功后自动保存 ews_key / ews_token 到插件配置，login_password 会被清除。',
    parameters: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'ESJ 登录邮箱（可选，优先用插件配置中的 login_email）' },
        password: { type: 'string', description: 'ESJ 登录密码（可选，优先用插件配置中的 login_password）' }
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
        return [{ type: 'text', text: '✅ ESJ 登录成功！Cookie 已自动保存。' }]
      }
    },
    async execute(args) {
      try {
        const email = args.email || cfg.login_email
        const password = args.password || cfg.login_password

        if (!email || !password) {
          return { ok: false, message: '未提供邮箱或密码。请在插件配置中设置 login_email 和 login_password，或传参给本工具。' }
        }

        const chromePath = cfg.chromePath || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
        const result = await login(chromePath, email, password)

        if (result.ok) {
          // 写入 Cookie + 清除密码
          const entry = ctx.fiber.entry
          const editor = ctx.get('configEditor')
          if (entry && editor) {
            await editor.edit(entry, current => {
              const next = { ...current, ews_key: result.ews_key, ews_token: result.ews_token }
              // 登录成功后清除密码。不能用 login_password: undefined —— undefined 键会导致
              // configEditor 的 isDeepStrictEqual 校验失败（YAML 会丢弃 undefined，但对象里仍有该键）。
              delete next.login_password
              return next
            })
          }
          cfg.ews_key = result.ews_key
          cfg.ews_token = result.ews_token
          delete cfg.login_password
        }

        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `登录异常: ${err.message}` }
      }
    }
  })

  // ── 收藏列表 ──
  ctx.tools.register({
    name: 'esj_fetch_favorites',
    description: '抓取 ESJ Zone (esjzone.cc) 用户的收藏列表。需要先在插件配置中设置 ews_key 和 ews_token Cookie。',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: '页码，从 1 开始，默认 1。每页约 18 条。' }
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
    async execute(args) {
      try {
        if (!cfg.ews_key || !cfg.ews_token) {
          return { ok: false, message: '未配置 ESJ Cookie。请用 esj_login 工具登录，或在插件配置中手动设置 ews_key / ews_token。' }
        }
        const result = await fetchFavorites(cfg, args.page || 1)
        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `抓取异常: ${err.message}` }
      }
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
        return [{ type: 'text', text: `💬 ESJ 我的回复（第 ${value.page}/${value.totalPages} 页，本页 ${value.count} 条）\n\n${lines.join('\n\n')}` }]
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
        const email = body.email
        const password = body.password
        if (!email || !password) {
          return sendJson(res, 400, { ok: false, error: '缺少邮箱或密码' })
        }

        try {
          const chromePath = cfg.chromePath || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
          const result = await login(chromePath, email, password)
          if (!result.ok) {
            return sendJson(res, 401, { ok: false, error: result.message || '登录失败' })
          }

          // 保存 Cookie，清除密码
          const entry = webCtx.fiber.entry
          const editor = webCtx.get('configEditor')
          if (entry && editor) {
            await editor.edit(entry, current => {
              const next = { ...current, ews_key: result.ews_key, ews_token: result.ews_token, login_email: email }
              delete next.login_password
              return next
            })
          }
          cfg.ews_key = result.ews_key
          cfg.ews_token = result.ews_token
          cfg.login_email = email
          delete cfg.login_password

          sendJson(res, 200, { ok: true, loggedIn: true, email })
        } catch (err) {
          sendJson(res, 500, { ok: false, error: `登录异常: ${err.message}` })
        }
      }
    }), 'esjzone: POST /esjzone/login')
  })
}
