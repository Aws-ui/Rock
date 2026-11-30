import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpError } from './http.mjs';

const opening = 9 * 60;
const closing = 18 * 60;
const slotInterval = 30;
const durations = [30, 60, 90];
const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function indiaNow() {
  const { year, month, day, hour, minute } = Object.fromEntries(
    ist.formatToParts().map(({ type, value }) => [type, value]),
  );
  return { date: `${year}-${month}-${day}`, minutes: Number(hour) * 60 + Number(minute) };
}

function bookingDay(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) {
      if (value >= indiaNow().date) return value;
      throw new HttpError(400, 'Choose today or a future date.');
    }
  }
  throw new HttpError(400, 'Choose a valid appointment date.');
}

function appointmentStart(time, duration) {
  if (typeof time === 'string' && /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(time)) {
    const [hour, minute] = time.split(':').map(Number);
    const start = hour * 60 + minute;
    if (start >= opening && start + duration <= closing) return start;
  }
  throw new HttpError(400, 'Choose a slot within salon hours.');
}

function displayTime(minutes) {
  const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
  const minute = String(minutes % 60).padStart(2, '0');
  return `${hour}:${minute}`;
}

function isFuture(date, start, now = indiaNow()) {
  return date > now.date || (date === now.date && start > now.minutes);
}

function text(value, label, min, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length < min || clean.length > max || /[\u0000-\u001f\u007f]/u.test(clean)) {
    throw new HttpError(400, `Enter ${label} (${min}–${max} characters).`);
  }
  return clean;
}

export function id(value, label) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new HttpError(400, `Choose a valid ${label}.`);
  }
  return number;
}

export function createStore(filename) {
  if (filename !== ':memory:') {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    closeSync(openSync(filename, 'a', 0o600));
  }

  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      owner_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner', 'admin')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_admin ON users(role) WHERE role = 'admin';

    CREATE TABLE IF NOT EXISTS salons (
      id INTEGER PRIMARY KEY,
      owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      approved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      name TEXT NOT NULL COLLATE NOCASE,
      duration INTEGER NOT NULL CHECK(duration IN (30, 60, 90)),
      price INTEGER NOT NULL CHECK(price BETWEEN 0 AND 1000000),
      UNIQUE(salon_id, name),
      UNIQUE(salon_id, id)
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY,
      salon_id INTEGER NOT NULL REFERENCES salons(id),
      service_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      end_minute INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (salon_id, service_id) REFERENCES services(salon_id, id)
    );

    CREATE INDEX IF NOT EXISTS bookings_by_salon_date ON bookings(salon_id, date, start_minute);
  `);

  if (!db.prepare("PRAGMA table_info(bookings)").all().some(c => c.name === "status")) {
    db.exec("ALTER TABLE bookings ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','cancelled','completed'))");
  }
  if (!db.prepare("PRAGMA table_info(services)").all().some(c => c.name === "active")) {
    db.exec("ALTER TABLE services ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))");
  }
  const serviceList = db.prepare('SELECT id, name, duration, price FROM services WHERE salon_id = ? AND active = 1 ORDER BY id');
  const ownedSalon = db.prepare('SELECT id, name, location, phone, status FROM salons WHERE owner_id = ?');
  const approvedService = db.prepare(`
    SELECT services.id, services.name, services.duration, salons.name AS salonName
    FROM services JOIN salons ON salons.id = services.salon_id
    WHERE salons.status = 'approved' AND salons.id = ? AND services.id = ? AND services.active = 1
  `);
  const bookingsForDay = db.prepare("SELECT start_minute, end_minute FROM bookings WHERE salon_id = ? AND date = ? AND status != 'cancelled'");

  function getService(salonId, serviceId) {
    const service = approvedService.get(salonId, serviceId);
    if (!service) throw new HttpError(404, 'That salon or service is unavailable.');
    return service;
  }

  function getOwnedSalon(userId) {
    const salon = ownedSalon.get(userId);
    if (!salon) throw new HttpError(404, 'Salon registration not found.');
    return salon;
  }

  function salons() {
    const approved = db.prepare(`
      SELECT id, name, location FROM salons WHERE status = 'approved' ORDER BY name COLLATE NOCASE, id
    `).all();
    const services = db.prepare(`
      SELECT services.salon_id AS salonId, services.id, services.name, services.duration, services.price
      FROM services JOIN salons ON salons.id = services.salon_id WHERE salons.status = 'approved' AND services.active = 1 ORDER BY services.id
    `).all();
    const bySalon = new Map(approved.map(salon => [salon.id, []]));
    for (const { salonId, ...service } of services) bySalon.get(salonId)?.push(service);
    return approved.map(salon => ({ ...salon, services: bySalon.get(salon.id) }));
  }

  function slots(salonId, serviceId, value) {
    const date = bookingDay(value);
    const { duration } = getService(salonId, serviceId);
    const reserved = bookingsForDay.all(salonId, date);
    const now = indiaNow();
    const available = [];
    for (let start = opening; start + duration <= closing; start += slotInterval) {
      const overlaps = reserved.some(booking => booking.start_minute < start + duration && booking.end_minute > start);
      if (!overlaps && isFuture(date, start, now)) available.push(displayTime(start));
    }
    return available;
  }

  function book(body) {
    const salonId = id(body.salonId, 'salon');
    const serviceId = id(body.serviceId, 'service');
    const date = bookingDay(body.date);
    const name = text(body.customerName, 'your name', 2, 100);
    const phone = text(body.customerPhone, 'a phone number', 7, 30);
    const digits = phone.replace(/[^0-9]/g, '');
    if (!/^\+?[0-9\s().-]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
      throw new HttpError(400, 'Enter a valid phone number.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const service = getService(salonId, serviceId);
      const start = appointmentStart(body.time, service.duration);
      if (!isFuture(date, start)) throw new HttpError(409, 'That time has passed. Choose another slot.');
      const end = start + service.duration;
      const existing = db.prepare(`
        SELECT 1 FROM bookings WHERE salon_id = ? AND date = ? AND status != 'cancelled' AND start_minute < ? AND end_minute > ? LIMIT 1
      `).get(salonId, date, end, start);
      if (existing) throw new HttpError(409, 'That slot is already booked. Choose another time.');
      const result = db.prepare(`
        INSERT INTO bookings (salon_id, service_id, date, start_minute, end_minute, customer_name, customer_phone)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(salonId, serviceId, date, start, end, name, phone);
      db.exec('COMMIT');
      return { id: result.lastInsertRowid, date, time: displayTime(start), salonName: service.salonName, serviceName: service.name };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function owner(userId) {
    const salon = getOwnedSalon(userId);
    const bookings = db.prepare(`
      SELECT bookings.id, bookings.date, bookings.status, bookings.start_minute, bookings.customer_name AS customerName,
        bookings.customer_phone AS customerPhone, services.name AS serviceName
      FROM bookings JOIN services ON services.id = bookings.service_id
      WHERE bookings.salon_id = ? ORDER BY bookings.date DESC, bookings.start_minute DESC, bookings.id DESC
    `).all(salon.id).map(({ start_minute, ...booking }) => ({ ...booking, time: displayTime(start_minute) }));
    return { salon, services: serviceList.all(salon.id), bookings };
  }

  function addService(userId, body) {
    const salon = getOwnedSalon(userId);
    if (salon.status !== 'approved') throw new HttpError(403, 'Wait for the admin to approve your salon.');
    const name = text(body.name, 'a service name', 2, 80);
    const { duration, price } = body;
    if (!durations.includes(duration)) throw new HttpError(400, 'Choose 30, 60, or 90 minutes.');
    if (!Number.isInteger(price) || price < 0 || price > 1000000) {
      throw new HttpError(400, 'Enter a whole rupee price between ₹0 and ₹10,00,000.');
    }
    const result = db.prepare(`
      INSERT INTO services (salon_id, name, duration, price) VALUES (?, ?, ?, ?)
      ON CONFLICT(salon_id, name) DO NOTHING
    `).run(salon.id, name, duration, price);
    if (!result.changes) throw new HttpError(409, 'This salon already has a service with that name.');
    return { id: result.lastInsertRowid, name, duration, price };
  }

  function adminSalons() {
    return db.prepare(`
      SELECT salons.id, salons.name, salons.location, salons.phone, salons.status, users.owner_name AS ownerName, users.email
      FROM salons JOIN users ON users.id = salons.owner_id
      ORDER BY salons.status = 'pending' DESC, salons.id DESC
    `).all();
  }

  function approve(salonId) {
    const result = db.prepare(`
      UPDATE salons SET status = 'approved', approved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'
    `).run(salonId);
    if (!result.changes && !db.prepare('SELECT 1 FROM salons WHERE id = ?').get(salonId)) {
      throw new HttpError(404, 'Salon registration not found.');
    }
  }

  function updateService(userId, serviceId, body) {
    const salon = getOwnedSalon(userId);
    if (salon.status !== 'approved') throw new HttpError(403, 'Salon not approved.');
    if (!db.prepare('SELECT id FROM services WHERE id = ? AND salon_id = ? AND active = 1').get(serviceId, salon.id)) throw new HttpError(404, 'Service not found.');
    if (body.active === false) {
      db.prepare('UPDATE services SET active = 0 WHERE id = ? AND salon_id = ?').run(serviceId, salon.id);
      return;
    }
    const name = text(body.name, 'a service name', 2, 80);
    const { duration, price } = body;
    if (!durations.includes(duration) || !Number.isInteger(price) || price < 0 || price > 1000000) throw new HttpError(400, 'Invalid duration or price.');
    if (db.prepare('SELECT 1 FROM services WHERE salon_id = ? AND name = ? AND id != ?').get(salon.id, name, serviceId)) throw new HttpError(409, 'Service name already exists.');
    db.prepare('UPDATE services SET name = ?, duration = ?, price = ? WHERE id = ? AND salon_id = ?').run(name, duration, price, serviceId, salon.id);
  }
  function updateBooking(userId, bookingId, body) {
    const salon = getOwnedSalon(userId);
    if (!['cancelled','completed'].includes(body.status)) throw new HttpError(400, 'Invalid booking status.');
    const result = db.prepare("UPDATE bookings SET status = ? WHERE id = ? AND salon_id = ? AND status = 'confirmed'").run(body.status, bookingId, salon.id);
    if (!result.changes) throw new HttpError(409, 'Booking unavailable or already closed.');
  }
  return { db, salons, slots, book, owner, addService, adminSalons, approve, updateService, updateBooking };
}
