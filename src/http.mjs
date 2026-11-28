export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readJson(request) {
  const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new HttpError(415, 'Send the request as JSON.');
  }

  const limit = 16 * 1024;
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw new HttpError(413, 'The request is too large.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new HttpError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Send the same error for malformed JSON and values other than objects.
  }
  throw new HttpError(400, 'Send a valid JSON object.');
}

export function sendJson(response, status, body) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(body));
}

export function checkOrigin(request, appOrigin, secureCookies) {
  const origin = request.headers.origin;
  const protocol = secureCookies || request.socket.encrypted ? 'https' : 'http';
  const expectedOrigin = appOrigin || `${protocol}://${request.headers.host}`;
  if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== expectedOrigin)) {
    throw new HttpError(403, 'This action must come from the booking website.');
  }
}

export function createRateLimiter() {
  const windowMs = 10 * 60 * 1000;
  const attempts = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of attempts) {
      if (entry.until <= now) attempts.delete(key);
    }
  }, windowMs).unref();

  return (request, category, limit) => {
    const key = `${category}:${request.socket.remoteAddress}`;
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      if (attempts.size >= 10_000 && !entry) {
        throw new HttpError(429, 'Too many requests. Please try again later.');
      }
      entry = { count: 0, until: now + windowMs };
      attempts.set(key, entry);
    }
    if (++entry.count > limit) throw new HttpError(429, 'Too many requests. Please try again later.');
  };
}
