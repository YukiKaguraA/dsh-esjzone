// dsh-esjzone — ESJ Zone 数据抓取插件
import { fetchFavorites, fetchRecords, fetchComments } from './lib/scraper.js'

export const inject = ['tools']

/**
 * @param {import('cordis').Context} ctx
 * @param {{ ews_key?: string, ews_token?: string, chromePath?: string }} config
 */
export function apply(ctx, config) {
  const cfg = { ...config }

  ctx.tools.register({
    name: 'esj_fetch_favorites',
    description: '抓取 ESJ Zone (esjzone.cc) 用户的收藏列表。需要先在插件配置中设置 ews_key 和 ews_token Cookie。',
    parameters: {
      type: 'object',
      properties: {
        page: {
          type: 'integer',
          description: '页码，从 1 开始，默认 1。每页约 18 条。'
        }
      },
      required: [],
      additionalProperties: false
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {}
      },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        const items = value.items || []
        const lines = items.map((it, i) =>
          `${i + 1}. **${it.title}**` + (it.author ? ` — ${it.author}` : '') + `\n   ${it.url}`
        )
        return [{
          type: 'text',
          text: `📚 ESJ 收藏（第 ${value.page}/${value.totalPages} 页，共 ${value.count} 条）\n\n${lines.join('\n')}`
        }]
      }
    },
    async execute(args) {
      try {
        if (!cfg.ews_key || !cfg.ews_token) {
          return { ok: false, message: '未配置 ESJ Cookie，请在插件配置中设置 ews_key 和 ews_token' }
        }
        const result = await fetchFavorites(cfg, args.page || 1)
        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `抓取异常: ${err.message}` }
      }
    }
  })

  ctx.tools.register({
    name: 'esj_fetch_records',
    description: '抓取 ESJ Zone (esjzone.cc) 用户的阅读记录/历史。需要先在插件配置中设置 Cookie。',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {}
      },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        const items = value.items || []
        const lines = items.map((it, i) =>
          `${i + 1}. **${it.title}**` + (it.lastRead ? ` — 最后阅读: ${it.lastRead}` : '') + `\n   ${it.url}`
        )
        return [{
          type: 'text',
          text: `📖 ESJ 阅读记录（共 ${value.count} 条）\n\n${lines.join('\n')}`
        }]
      }
    },
    async execute(_args) {
      try {
        if (!cfg.ews_key || !cfg.ews_token) {
          return { ok: false, message: '未配置 ESJ Cookie，请在插件配置中设置 ews_key 和 ews_token' }
        }
        const result = await fetchRecords(cfg)
        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `抓取异常: ${err.message}` }
      }
    }
  })

  ctx.tools.register({
    name: 'esj_fetch_comments',
    description: '抓取 ESJ Zone 某本小说的评论区。需要小说 ID（从收藏或地址栏获取）和 Cookie 配置。',
    parameters: {
      type: 'object',
      properties: {
        novelId: {
          type: 'string',
          description: '小说 ID，如地址栏 /detail/12345 中的 12345。'
        },
        page: {
          type: 'integer',
          description: '评论页码，默认 1。'
        }
      },
      required: ['novelId'],
      additionalProperties: false
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {}
      },
      render: (_args, value) => {
        if (!value || !value.ok) {
          return [{ type: 'text', text: '✗ ' + ((value && value.message) || '抓取失败') }]
        }
        const items = value.items || []
        const lines = items.map((it, i) =>
          `${i + 1}. **${it.user}** (${it.time || '未知时间'})\n   ${it.content.substring(0, 300)}`
        )
        return [{
          type: 'text',
          text: `💬 ESJ 评论（小说 ${value.novelId}，第 ${value.page} 页，共 ${value.count} 条）\n\n${lines.join('\n\n')}`
        }]
      }
    },
    async execute(args) {
      try {
        if (!cfg.ews_key || !cfg.ews_token) {
          return { ok: false, message: '未配置 ESJ Cookie，请在插件配置中设置 ews_key 和 ews_token' }
        }
        const result = await fetchComments(cfg, args.novelId, args.page || 1)
        return JSON.parse(JSON.stringify(result))
      } catch (err) {
        return { ok: false, message: `抓取异常: ${err.message}` }
      }
    }
  })
}