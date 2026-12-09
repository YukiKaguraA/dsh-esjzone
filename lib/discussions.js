export function discussionError(code, message) {
  return { ok: false, code, message }
}

function unexpectedPage() {
  return discussionError('unexpected_page', '无法识别 ESJ 的列表结构，请在浏览器打开对应页面核对。')
}

function pageOutOfRange(totalPages) {
  return discussionError('page_out_of_range', `请求的页码超出范围（共 ${totalPages} 页）。`)
}

function textOf($, element) {
  const copy = element.clone()
  copy.find('script, style').remove()
  copy.find('br').replaceWith('\n')
  copy.find('p, div, li').append('\n')
  copy.find('img').each((_, image) => {
    const element = $(image)
    element.replaceWith($('<span>').text(element.attr('alt')?.trim() || '[图片]'))
  })
  return copy.text().replace(/[ \t]+\n/g, '\n').trim().slice(0, 2000)
}

function pagerTotal($) {
  const init = /\$\(\s*['"]#page-selection-top,\s*#page-selection-bottom['"]\s*\)\s*\.bootpag\(\{\s*total:\s*(\d+)\b/
  for (const script of $('script:not([src])').toArray()) {
    const total = $(script).html()?.match(init)?.[1]
    if (total !== undefined) return Number(total)
  }
}

function commentKey(item) {
  return item.id ?? (/#comment-\d+$/.test(item.url) ? item.url : undefined)
}

function pageSignature(items) {
  return JSON.stringify(items.map(item => commentKey(item) ?? JSON.stringify(item)).sort())
}

// ESJ sends every page as a separate section in the same document. Its pager only toggles visibility.
function readList($, page, { section, prefix, rows, emptyPage, parseRow, skipInvalidRows = false }) {
  const total = pagerTotal($)
  const sections = $(section)
  if (sections.length === 0 && emptyPage && total === 0) {
    return page === 1 ? { ok: true, page, totalPages: 0, count: 0, items: [] } : pageOutOfRange(0)
  }

  const totalPages = sections.length
  if (!totalPages || (total !== undefined && total !== totalPages)) return unexpectedPage()

  const pageSections = Array.from({ length: totalPages }, (_, i) => sections.filter(`.${prefix}-${i + 1}`))
  if (pageSections.some(matching => matching.length !== 1)) return unexpectedPage()
  if (page > totalPages) return pageOutOfRange(totalPages)

  const readRows = section => {
    const items = []
    const seen = new Set()
    let skippedCount = 0
    for (const row of section.find(rows).toArray()) {
      const item = parseRow($(row))
      if (!item) {
        if (!skipInvalidRows) return undefined
        skippedCount++
        continue
      }
      const key = commentKey(item)
      if (key && seen.has(key)) continue
      if (key) seen.add(key)
      items.push(item)
    }
    return { items, skippedCount }
  }

  const current = readRows(pageSections[page - 1])
  if (!current?.items.length) return unexpectedPage()
  const { items, skippedCount } = current

  if (!skippedCount && page > 1) {
    const signature = pageSignature(items)
    for (const earlier of pageSections.slice(0, page - 1)) {
      const prior = readRows(earlier)
      if (prior?.skippedCount === 0 && prior.items.length === items.length && pageSignature(prior.items) === signature) {
        return discussionError('duplicate_page', 'ESJ 返回了与较早页面相同的条目。')
      }
    }
  }

  return { ok: true, page, totalPages, count: items.length, items, ...(skippedCount && { skippedCount }) }
}

export function parseComments($, url, page) {
  return readList($, page, {
    section: 'section.comments-section',
    prefix: 'comments-page',
    rows: '> div.comment',
    emptyPage: $('.book-detail h2').length > 0 && $('form.commentEditor').length > 0,
    parseRow(row) {
      const id = row.attr('id')
      const body = row.find('p.comment-text').first()
      if (!/^comment-\d+$/.test(id || '') || !body.length) return undefined

      const user = row.find('span.comment-title').first().text().trim() || '匿名'
      const floor = row.find('span.comment-floor').first().text().trim()
      const time = row.find('span.comment-meta:not(.comment-floor)').first().text().trim()
      const quote = textOf($, row.find('.comment-body blockquote').first())
      const link = new URL(`#${id}`, url).href
      return {
        id, user, content: textOf($, body), url: link,
        ...(quote && { quote }), ...(time && { time }), ...(floor && { floor }),
      }
    },
  })
}

export function parseMyReplies($, url, page) {
  if (!/^我的回[覆复]\s*[-–]\s*ESJ Zone$/.test($('title').text().trim())) return unexpectedPage()

  return readList($, page, {
    section: '.member-info section.reply-section',
    prefix: 'reply-page',
    rows: '> .table-responsive > table.table > tbody > tr',
    emptyPage: $('.member-info').length > 0,
    skipInvalidRows: true,
    parseRow(row) {
      const info = row.find('.product-info').first()
      const source = info.find('h5.product-title > a[href]').first()
      const body = info.children('.book-ep').first()
      const title = source.text().trim()
      if (!title || !body.length) return undefined

      const link = URL.parse(source.attr('href'), url)
      if (link?.origin !== url.origin || !/^\/(detail|forum)\//.test(link.pathname)) return undefined

      const dates = info.children('.book-update').map((_, cell) => $(cell).text().trim()).get()
      const time = dates.find(text => /^回[覆复]日期\s*[:：]/.test(text))?.replace(/^回[覆复]日期\s*[:：]\s*/, '')
      return { title, content: textOf($, body), url: link.href, ...(time && { time }) }
    },
  })
}
