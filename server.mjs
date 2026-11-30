import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './src/auth.mjs';
import { checkOrigin, createRateLimiter, HttpError, readJson, sendJson } from './src/http.mjs';
import { createStore, id } from './src/store.mjs';

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('Set PORT to a valid port number.');
const secureCookies = process.env.NODE_ENV === 'production';
let appOrigin;
if (process.env.APP_ORIGIN) {
  const url = new URL(process.env.APP_ORIGIN);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set APP_ORIGIN to the public site origin, including http:// or https://.');
  }
  appOrigin = url.origin;
}

const store = createStore(process.env.DB_PATH || fileURLToPath(new URL('./data/rock.sqlite', import.meta.url)));
const auth = createAuth(store.db, { secureCookies });
await auth.bootstrapAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
const rateLimit = createRateLimiter();

async function api(request, response, url) {
  const { method } = request;
  const path = url.pathname;
  if (method === 'POST') checkOrigin(request, appOrigin, secureCookies);

  switch (`${method} ${path}`) {
    case 'GET /api/me':
      return sendJson(response, 200, { user: auth.getUser(request) });
    case 'POST /api/register': {
      rateLimit(request, 'register', 25);
      const user = await auth.register(await readJson(request), response);
      return sendJson(response, 201, { user });
    }
    case 'POST /api/login': {
      rateLimit(request, 'login', 40);
      const user = await auth.login(await readJson(request), response);
      return sendJson(response, 200, { user });
    }
    case 'POST /api/logout':
      auth.logout(request, response);
      return sendJson(response, 200, {});
    case 'GET /api/salons':
      return sendJson(response, 200, { salons: store.salons() });
    case 'POST /api/bookings': {
      rateLimit(request, 'book', 50);
      const booking = store.book(await readJson(request));
      return sendJson(response, 201, { booking });
    }
    case 'GET /api/owner': {
      const user = auth.requireRole(request, 'owner');
      return sendJson(response, 200, store.owner(user.id));
    }
    case 'POST /api/owner/services': {
      const user = auth.requireRole(request, 'owner');
      const service = store.addService(user.id, await readJson(request));
      return sendJson(response, 201, { service });
    }
    case 'GET /api/admin/salons':
      auth.requireRole(request, 'admin');
      return sendJson(response, 200, { salons: store.adminSalons() });
    default:
      break;
  }

  const ownerAction = /^\/api\/owner\/(services|bookings)\/(\d+)$/.exec(path);
  if (method === 'POST' && ownerAction) {
    const user = auth.requireRole(request, 'owner');
    const body = await readJson(request);
    const target = id(ownerAction[2], 'record');
    if (ownerAction[1] === 'services') store.updateService(user.id, target, body);
    else store.updateBooking(user.id, target, body);
    return sendJson(response, 200, {});
  }

  const slotRoute = /^\/api\/salons\/(\d+)\/slots$/.exec(path);
  if (method === 'GET' && slotRoute) {
    const salonId = id(slotRoute[1], 'salon');
    const serviceId = id(url.searchParams.get('serviceId'), 'service');
    const slots = store.slots(salonId, serviceId, url.searchParams.get('date'));
    return sendJson(response, 200, { slots });
  }

  const approvalRoute = /^\/api\/admin\/salons\/(\d+)\/approve$/.exec(path);
  if (method === 'POST' && approvalRoute) {
    auth.requireRole(request, 'admin');
    store.approve(id(approvalRoute[1], 'salon'));
    return sendJson(response, 200, {});
  }
  throw new HttpError(404, 'Page not found.');
}

const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'], ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);
async function staticFile(request, response, path) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
  const file = path === '/' ? 'index.html' : path.slice(1);
  const type = mimeTypes.get(extname(file));
  if (!type || !/^(?:[\w-]+\/)*[\w-]+\.[a-z0-9]+$/i.test(file)) throw new HttpError(404, 'Page not found.');

  let content;
  try {
    content = await readFile(new URL(`./public/${file}`, import.meta.url));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new HttpError(404, 'Page not found.');
    throw error;
  }
  response.writeHead(200, {
    'Cache-Control': 'no-cache',
    'Content-Type': type,
    'Content-Length': content.length,
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

const server = createServer({ requestTimeout: 30_000 }, async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(request, response, url);
    else await staticFile(request, response, url.pathname);
  } catch (error) {
    if (error.status) {
      sendJson(response, error.status, { error: error.message });
    } else {
      console.error(error);
      sendJson(response, 500, { error: 'Something went wrong. Please try again.' });
    }
  }
});
server.listen(port, host, () => console.log(`Rock Salon Booking listening on ${host}:${server.address().port}`));
