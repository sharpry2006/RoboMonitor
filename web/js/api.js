export class ApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function request(method, path, body, options = {}) {
  const headers = { Accept: 'application/json' };
  const init = {
    method,
    credentials: 'same-origin',
    headers,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const timeout = options.timeout ?? 25000;
  let timer;
  if (timeout > 0) {
    const controller = new AbortController();
    timer = window.setTimeout(() => controller.abort(), timeout);
    init.signal = controller.signal;
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError('请求超时，请稍后再试', 0, null);
    }
    throw new ApiError('无法连接本地服务，请确认 RoboMonitor 正在运行', 0, null);
  } finally {
    if (timer) window.clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') || '';
  let payload = null;
  try {
    if (contentType.includes('application/json')) {
      payload = await res.json();
    } else if (options.asText) {
      payload = await res.text();
    } else {
      const text = await res.text();
      payload = text ? { message: text } : null;
    }
  } catch (_) {
    payload = null;
  }

  if (!res.ok) {
    const message = payload?.error || payload?.message || `请求失败（HTTP ${res.status}）`;
    throw new ApiError(message, res.status, payload);
  }
  return payload;
}

export const api = {
  get(path, options) {
    return request('GET', path, undefined, options);
  },
  post(path, body = {}, options) {
    return request('POST', path, body, options);
  },
  put(path, body = {}, options) {
    return request('PUT', path, body, options);
  },
  patch(path, body = {}, options) {
    return request('PATCH', path, body, options);
  },
  del(path, options) {
    return request('DELETE', path, undefined, options);
  },
};
