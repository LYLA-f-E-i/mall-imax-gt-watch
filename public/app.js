const elements = {
  banner: document.querySelector('#mode-banner'),
  source: document.querySelector('#source-name'),
  observed: document.querySelector('#last-observed'),
  count: document.querySelector('#showtime-count'),
  policy: document.querySelector('#poll-policy'),
  showtimes: document.querySelector('#showtimes'),
  events: document.querySelector('#events'),
  poll: document.querySelector('#poll-now'),
  form: document.querySelector('#subscription-form'),
  formResult: document.querySelector('#form-result'),
  subscriptions: document.querySelector('#subscriptions'),
};

const statusLabels = {
  unknown: '状态未知',
  not_on_sale: '尚未开售',
  available: '有票',
  limited: '余票紧张',
  sold_out: '已售罄',
  cancelled: '已取消/下线',
  ended: '已结束',
};
const eventLabels = {
  showtime_added: '新增场次',
  sales_opened: '开始售票',
  availability_returned: '余票恢复',
  availability_increased: '可用余票增加',
  sold_out: '场次售罄',
  showtime_cancelled: '场次取消或下线',
};

function dateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function exactTime(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function exactDate(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(value));
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body;
}

function renderShowtimes(items) {
  elements.count.textContent = String(items.length);
  elements.showtimes.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前还没有场次数据。';
    elements.showtimes.append(empty);
    return;
  }
  for (const item of items) {
    const card = document.createElement('article');
    card.className = 'showtime-card';

    const time = document.createElement('div');
    const clock = document.createElement('div');
    clock.className = 'showtime-time';
    clock.textContent = exactTime(item.startsAt);
    const day = document.createElement('div');
    day.className = 'showtime-date';
    day.textContent = exactDate(item.startsAt);
    time.append(clock, day);

    const details = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'showtime-title';
    title.textContent = item.movieTitle;
    const meta = document.createElement('div');
    meta.className = 'showtime-meta';
    meta.textContent = `${item.auditorium} · ${item.format} · 余票区间 ${item.quantityBand}`;
    const badge = document.createElement('span');
    badge.className = `badge ${['available', 'limited'].includes(item.availability) ? 'available' : item.availability === 'sold_out' ? 'sold' : ''}`;
    badge.textContent = statusLabels[item.availability] ?? item.availability;
    details.append(title, meta, badge);

    const action = document.createElement(item.purchaseUrl ? 'a' : 'span');
    action.className = item.purchaseUrl ? 'booking-link' : 'badge';
    action.textContent = item.purchaseUrl ? '打开购票入口' : '暂无链接';
    if (item.purchaseUrl) {
      action.href = item.purchaseUrl;
      action.target = '_blank';
      action.rel = 'noopener noreferrer';
    }
    card.append(time, details, action);
    elements.showtimes.append(card);
  }
}

function renderEvents(items) {
  elements.events.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '尚无变化事件。首个快照只建立基线，不会制造通知风暴。';
    elements.events.append(empty);
    return;
  }
  for (const item of items) {
    const showtime = item.current ?? item.previous;
    const row = document.createElement('article');
    row.className = 'event';
    const title = document.createElement('strong');
    title.textContent = `${eventLabels[item.type] ?? item.type} · ${showtime.movieTitle}`;
    const meta = document.createElement('p');
    meta.textContent = `${dateTime(item.createdAt)} · ${showtime.auditorium} · ${showtime.quantityBand}`;
    row.append(title, meta);
    elements.events.append(row);
  }
}

function tokenHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function renderSubscriptions(items, authorizationRequired = false) {
  elements.subscriptions.replaceChildren();
  if (authorizationRequired) {
    const hint = document.createElement('p');
    hint.className = 'empty';
    hint.textContent = '输入管理令牌后可查看和管理提醒。';
    elements.subscriptions.append(hint);
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'subscription';
    const name = document.createElement('span');
    name.textContent = item.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '删除';
    remove.addEventListener('click', async () => {
      const input = elements.form.elements.namedItem('token');
      try {
        await api(`/api/subscriptions/${encodeURIComponent(item.id)}`, {
          method: 'DELETE',
          headers: tokenHeaders(input.value),
        });
        await refreshSubscriptions();
      } catch (error) {
        elements.formResult.textContent = error.message;
      }
    });
    row.append(name, remove);
    elements.subscriptions.append(row);
  }
}

async function refreshSubscriptions() {
  const input = elements.form.elements.namedItem('token');
  const data = await api('/api/subscriptions', { headers: tokenHeaders(input.value) });
  renderSubscriptions(data.items, data.authorizationRequired);
}

async function refresh() {
  try {
    const [info, showtimes, events] = await Promise.all([
      api('/api/info'),
      api('/api/showtimes'),
      api('/api/events?limit=30'),
    ]);
    elements.source.textContent = info.provider.displayName;
    elements.observed.textContent = dateTime(showtimes.observedAt);
    elements.policy.textContent = info.mode === 'push' ? '获授权推送' : `${info.pollIntervalSeconds} 秒共享轮询`;
    elements.poll.hidden = !['demo', 'file'].includes(info.mode) || !info.adminWrites;
    elements.form.querySelector('button[type="submit"]').disabled = !info.adminWrites;
    if (info.mode === 'demo') {
      elements.banner.textContent = '当前为完全离线的演示模式：每次轮询会依次模拟“未开售 → 有票 → 余票紧张 → 售罄 → 少量回票”，不会请求任何影院或票务平台。';
    } else if (info.status.sourceSuspended) {
      elements.banner.textContent = `数据源已自动暂停，等待人工审核。原因：${info.status.sourceSuspendedReason ?? '策略异常'}`;
    } else {
      elements.banner.textContent = '当前仅接收公开或已获授权的标准化数据；购票操作仍在官方渠道由用户手动完成。';
    }
    renderShowtimes(showtimes.items);
    renderEvents(events.items);
  } catch (error) {
    elements.banner.textContent = `读取服务状态失败：${error.message}`;
  }
}

elements.poll.addEventListener('click', async () => {
  elements.poll.disabled = true;
  try {
    const input = elements.form.elements.namedItem('token');
    await api('/api/poll', { method: 'POST', headers: tokenHeaders(input.value) });
    await refresh();
  } catch (error) {
    elements.banner.textContent = error.message;
  } finally {
    elements.poll.disabled = false;
  }
});

elements.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(elements.form);
  const token = String(data.get('token') ?? '');
  const payload = {
    name: String(data.get('name') ?? ''),
    movieKeywords: String(data.get('keywords') ?? '').split(',').map((item) => item.trim()).filter(Boolean),
    formats: data.get('format') ? [String(data.get('format'))] : [],
  };
  try {
    await api('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...tokenHeaders(token) },
      body: JSON.stringify(payload),
    });
    elements.formResult.textContent = '提醒已保存。';
    await refreshSubscriptions();
  } catch (error) {
    elements.formResult.textContent = error.message;
  }
});

await Promise.all([refresh(), refreshSubscriptions()]);
setInterval(refresh, 10_000);
