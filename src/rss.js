function xml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const LABELS = {
  showtime_added: '新增场次',
  sales_opened: '已开售',
  availability_returned: '余票恢复',
  availability_increased: '可用余票增加',
  sold_out: '已售罄',
  showtime_cancelled: '场次取消或下线',
};

export function renderRss(events, origin) {
  const items = events
    .slice(-50)
    .reverse()
    .map((event) => {
      const showtime = event.current ?? event.previous;
      const title = `${LABELS[event.type] ?? event.type}：${showtime.movieTitle}`;
      const description = `${showtime.auditorium} · ${showtime.format} · ${showtime.startsAt} · ${showtime.availability}`;
      const link = showtime.purchaseUrl ?? `${origin}/`;
      return `<item><guid isPermaLink="false">${xml(event.id)}</guid><title>${xml(title)}</title><description>${xml(description)}</description><pubDate>${xml(new Date(event.createdAt).toUTCString())}</pubDate><link>${xml(link)}</link></item>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>华南MALL IMAX GT 公平购票提醒</title><link>${xml(origin)}</link><description>只读场次与余票状态提醒；请在官方渠道手动购票。</description>${items}</channel></rss>`;
}
