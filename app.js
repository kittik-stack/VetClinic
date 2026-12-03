const path = require('path');
require('dotenv').config();

const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const pool = require('./db');

const app = express();
const PORT = 3000;
const SPECIES = ['dog', 'cat', 'rodent', 'bird', 'other'];
const MAX_ACTIVE_APPOINTMENTS = 3;

const { HttpError } = require('./errors');
const registrationChain = require('./validation/registrationChain');
const loginChain = require('./validation/loginChain');

const APPT_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled'];
const STATUS_RU = { pending: 'Ожидает', confirmed: 'Подтверждена', completed: 'Проведён', cancelled: 'Отменена' };
const FROM_STATUSES = {
  confirmed: ['pending'],
  completed: ['confirmed'],
  cancelled: ['pending', 'confirmed']
};


if (!process.env.SECRET) {
  throw new Error('SECRET не задан в .env');
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax'
  }
}));

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Необходимо войти в систему' });
  }
  next();
}
async function requireAdmin(req, res, next) {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ error: 'Необходимо войти в систему' });   // не вошёл
    }
    const result = await pool.query('SELECT role FROM users WHERE id = $1', [req.session.userId]);
    if (result.rows[0]?.role !== 'admin') {
      return res.status(403).json({ error: 'Недостаточно прав' });             // вошёл, но не админ
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
}
app.use('/api/admin', requireAdmin);

function sendError(res, err, fallback) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: fallback });
}

async function checkDb() {
  try {
    await pool.query('SELECT 1');
    console.log('База данных подключена');
  } catch (err) {
    console.error('Ошибка подключения к БД:', err.message);
  }
}
checkDb();

function startSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      resolve();
    });
  });
}

app.get('/api/services', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, price, description, duration_min
         FROM services
        WHERE is_active = TRUE
        ORDER BY id`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Не удалось получить услуги' });
  }
});

app.get('/api/specialists', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, full_name, specialization, photo_url
         FROM specialists
        WHERE is_active = TRUE
        ORDER BY id`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Не удалось получить врачей' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { full_name, phone, email, password } = await registrationChain.handle(req.body);

    const passwordHash = await bcrypt.hash(String(password), 10);

    const result = await pool.query(
      `INSERT INTO users (full_name, phone, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, full_name, role`,
      [String(full_name).trim(), phone, email, passwordHash]
    );

    const newUser = result.rows[0];
    await startSession(req, newUser.id);
    res.status(201).json({ message: 'Регистрация успешна', user: newUser });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Этот телефон или email уже зарегистрирован' });
    }
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { phone, password } = await loginChain.handle(req.body);

    const result = await pool.query('SELECT * FROM users WHERE phone = $1', [phone]);
    const user = result.rows[0];

    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
      return res.status(401).json({ error: 'Неверный телефон или пароль' });
    }

    await startSession(req, user.id);
    res.json({
      message: 'Вход выполнен',
      user: { id: user.id, full_name: user.full_name, role: user.role }
    });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера при входе' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Не удалось выйти' });
    }
    res.clearCookie('connect.sid');
    res.json({ message: 'Вы вышли из системы' });
  });
});

app.get('/api/auth/me', async (req, res) => {
  try {
    if (!req.session.userId) {
      return res.json({ user: null });
    }
    const result = await pool.query(
      'SELECT id, full_name, role FROM users WHERE id = $1',
      [req.session.userId]
    );
    res.json({ user: result.rows[0] || null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.delete('/api/me/pets/:id', requireAuth, async (req, res) => {
  try {
    const petId = Number(req.params.id);
    if (!Number.isInteger(petId) || petId <= 0) {
      throw new HttpError(400, 'Некорректный id питомца');
    }

    const result = await pool.query(
      `DELETE FROM pets WHERE id = $1 AND owner_id = $2`,
      [petId, req.session.userId]
    );
    if (result.rowCount === 0) {
      throw new HttpError(404, 'Питомец не найден');
    }

    res.json({ message: 'Питомец удалён' });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err.code === '23503') {
      return res.status(409).json({ error: 'У питомца есть история записей, удалить нельзя' });
    } else {
      console.error(err);
      res.status(500).json({ error: 'Не удалось удалить питомца' });
    }
  }
});

// isRealDate и CLINIC_TZ объявлены ниже по файлу: это нормально, функция вызывается уже при запросе.
function parsePetBody(body) {
  const b = body ?? {};

  const name = String(b.name ?? '').trim();
  if (!name) throw new HttpError(400, 'Укажите кличку питомца');
  if (name.length > 50) throw new HttpError(400, 'Кличка: не больше 50 символов');
  if (!SPECIES.includes(b.species)) throw new HttpError(400, 'Выберите вид питомца');

  const breed = String(b.breed ?? '').trim();
  if (breed.length > 100) throw new HttpError(400, 'Порода: не больше 100 символов');

  const notes = String(b.notes ?? '').trim();
  if (notes.length > 1000) throw new HttpError(400, 'Заметки: не больше 1000 символов');

  let birthDate = null;
  const raw = String(b.birth_date ?? '').trim();
  if (raw) {
    if (!isRealDate(raw)) throw new HttpError(400, 'Дата рождения: формат ГГГГ-ММ-ДД');
    // Строки ГГГГ-ММ-ДД сравниваются как обычный текст, как в генераторе слотов.
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: CLINIC_TZ });
    if (raw > today) throw new HttpError(400, 'Дата рождения не может быть в будущем');
    if (raw < '1990-01-01') throw new HttpError(400, 'Проверьте дату рождения');
    birthDate = raw;
  }

  // '' → null: «не указано» хранится как NULL, а не как пустая строка.
  return { name, species: b.species, breed: breed || null, birthDate, notes: notes || null };
}

app.get('/api/me/pets', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, species, breed,
              to_char(birth_date, 'YYYY-MM-DD') AS birth_date,   -- строкой, без сюрпризов с часовыми поясами
              notes
         FROM pets
        WHERE owner_id = $1
        ORDER BY id`,
      [req.session.userId]
    );
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, 'Ошибка при получении питомцев');
  }
});

app.post('/api/me/pets', requireAuth, async (req, res) => {
  try {
    const p = parsePetBody(req.body);
    const result = await pool.query(
      `INSERT INTO pets (owner_id, name, species, breed, birth_date, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, species, breed,
                 to_char(birth_date, 'YYYY-MM-DD') AS birth_date, notes`,
      [req.session.userId, p.name, p.species, p.breed, p.birthDate, p.notes]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    sendError(res, err, 'Ошибка при добавлении питомца');
  }
});

app.get('/api/me/appointments', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.id AS appointment_id,
              a.status,
              p.name AS pet_name,
              d.full_name AS doctor_name,
              sl.starts_at,
              sl.ends_at,
              COALESCE(string_agg(s.name, ', ' ORDER BY s.name), '') AS services,
              COALESCE(sum(aps.price_at_booking), 0) AS total
         FROM appointments a
         JOIN pets p ON p.id = a.pet_id
         JOIN slots sl ON sl.id = a.slot_id
         JOIN specialists d ON d.id = sl.specialist_id
         LEFT JOIN appointment_services aps ON aps.appointment_id = a.id
         LEFT JOIN services s ON s.id = aps.service_id
        WHERE a.client_id = $1
        GROUP BY a.id, p.name, d.full_name, sl.starts_at, sl.ends_at
        ORDER BY sl.starts_at DESC`,
      [req.session.userId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ошибка при загрузке истории' });
  }
});

app.post('/api/me/appointments', requireAuth, async (req, res) => {
  const { pet_id, slot_id, service_id } = req.body;
  if (!pet_id || !slot_id || !service_id) {
    return res.status(400).json({ error: 'Укажите питомца, время и услугу' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.session.userId]);

    const active = await client.query(
      `SELECT count(*)::int AS n
         FROM appointments a
         JOIN slots sl ON sl.id = a.slot_id
        WHERE a.client_id = $1
          AND a.status IN ('pending', 'confirmed')
          AND sl.starts_at > now()`,
      [req.session.userId]
    );

    if (active.rows[0].n >= MAX_ACTIVE_APPOINTMENTS) {
      throw new HttpError(409, 'Достигнут лимит активных записей. Чтобы изменить или отменить, позвоните в клинику');
    }

    const pet = await client.query(
      'SELECT 1 FROM pets WHERE id = $1 AND owner_id = $2',
      [pet_id, req.session.userId]
    );
    if (!pet.rowCount) throw new HttpError(400, 'Питомец не найден');

    const slot = await client.query(
      `SELECT sl.id, sl.specialist_id
         FROM slots sl
        WHERE sl.id = $1
          AND NOT sl.is_blocked
          AND sl.starts_at > now()
          AND NOT EXISTS (SELECT 1 FROM appointments a
                           WHERE a.slot_id = sl.id AND a.status <> 'cancelled')
          FOR UPDATE`,
      [slot_id]
    );
    if (!slot.rowCount) throw new HttpError(409, 'Это время уже занято или недоступно');

    const service = await client.query(
      `SELECT s.price
         FROM services s
         JOIN specialist_services ss ON ss.service_id = s.id
        WHERE s.id = $1 AND s.is_active AND ss.specialist_id = $2`,
      [service_id, slot.rows[0].specialist_id]
    );
    if (!service.rowCount) throw new HttpError(400, 'Этот врач не оказывает выбранную услугу');

    const appointment = await client.query(
      `INSERT INTO appointments (client_id, pet_id, slot_id, status)
       VALUES ($1, $2, $3, 'pending')
       RETURNING id`,
      [req.session.userId, pet_id, slot_id]
    );
    const appointmentId = appointment.rows[0].id;

    await client.query(
      `INSERT INTO appointment_services (appointment_id, service_id, price_at_booking)
       VALUES ($1, $2, $3)`,
      [appointmentId, service_id, service.rows[0].price]
    );

    await client.query('COMMIT');
    res.status(201).json({ message: 'Вы успешно записаны', appointment_id: appointmentId });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => { });
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Это время уже занято' });
    }
    console.error(err);
    res.status(500).json({ error: 'Не удалось записаться' });
  } finally {
    if (client) client.release();
  }
});

app.get('/api/slots', async (req, res) => {
  try {
    const serviceId = Number(req.query.service_id);

    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      throw new HttpError(400, 'Укажите услугу');
    }

    const result = await pool.query(
      `SELECT v.slot_id, v.specialist_id, v.doctor, v.starts_at, v.ends_at
         FROM v_free_slots v
         JOIN specialist_services ss ON ss.specialist_id = v.specialist_id
        WHERE ss.service_id = $1                              
        ORDER BY v.starts_at`,
      [serviceId]
    );
    res.json(result.rows);
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'Не удалось получить расписание' });
  }
});

app.get('/api/admin/appointments', async (req, res) => {
  try {
    const { status } = req.query;
    if (status !== undefined && !APPT_STATUSES.includes(status)) {
      throw new HttpError(400, 'Недопустимый статус');
    }

    let clientId = null;                                // нужен для истории клиента
    if (req.query.client_id !== undefined) {
      clientId = Number(req.query.client_id);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        throw new HttpError(400, 'Некорректный client_id');
      }
    }

    const result = await pool.query(
      `SELECT a.id AS appointment_id,
              a.status,
              u.id AS client_id,
              u.full_name AS client_name,
              u.phone AS client_phone,
              p.name AS pet_name,
              d.full_name AS doctor_name,
              sl.starts_at,
              sl.ends_at,
              COALESCE(string_agg(s.name, ', ' ORDER BY s.name), '') AS services,
              COALESCE(sum(aps.price_at_booking), 0) AS total
         FROM appointments a
         JOIN users u ON u.id = a.client_id
         JOIN pets p ON p.id = a.pet_id
         JOIN slots sl ON sl.id = a.slot_id
         JOIN specialists d ON d.id = sl.specialist_id
         LEFT JOIN appointment_services aps ON aps.appointment_id = a.id
         LEFT JOIN services s ON s.id = aps.service_id
        WHERE a.status = COALESCE($1, a.status)
          AND a.client_id = COALESCE($2, a.client_id)
        GROUP BY a.id, u.id, p.name, d.full_name, sl.starts_at, sl.ends_at
        ORDER BY sl.starts_at DESC`,
      [status ?? null, clientId]
    );
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, 'Не удалось получить записи');
  }
});

app.patch('/api/admin/appointments/:id/status', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;

    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id записи');
    if (!Object.hasOwn(FROM_STATUSES, status)) throw new HttpError(400, 'Недопустимый статус');
if (status === 'completed') throw new HttpError(400, 'Чтобы провести приём, заполните медкарту');

    const result = await pool.query(
      `UPDATE appointments
          SET status = $2
        WHERE id = $1 AND status = ANY($3)
        RETURNING id AS appointment_id, status`,
      [id, status, FROM_STATUSES[status]]
    );
    if (result.rowCount === 0) {
      const current = await pool.query('SELECT status FROM appointments WHERE id = $1', [id]);
      if (!current.rowCount) throw new HttpError(404, 'Запись не найдена');
      const from = STATUS_RU[current.rows[0].status] || current.rows[0].status;
      throw new HttpError(409, `Нельзя перевести запись из статуса «${from}» в «${STATUS_RU[status]}»`);
    }
    res.json(result.rows[0]);
  } catch (err) {
    sendError(res, err, 'Не удалось изменить статус');
  }
});



// --- Услуги ---
const toNum = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean') ? NaN : Number(v);

// Проверяет и приводит тело запроса. partial = true для PATCH: проверяются только присланные поля.
// Фронтенд тоже проверяет форму, но это лишь удобство: запрос можно отправить и мимо страницы.
function parseServiceBody(body, partial) {
  const b = body ?? {};
  const out = {};
  const want = (k) => !partial || Object.hasOwn(b, k);

  if (want('name')) {
    out.name = String(b.name ?? '').trim();
    if (!out.name) throw new HttpError(400, 'Введите название услуги');
  }
  if (want('description')) out.description = String(b.description ?? '').trim();
  if (want('category_id')) {
    out.category_id = toNum(b.category_id);
    if (!Number.isInteger(out.category_id) || out.category_id <= 0) throw new HttpError(400, 'Выберите категорию');
  }
  if (want('price')) {
    out.price = toNum(b.price);
    if (!Number.isFinite(out.price) || out.price < 0 || out.price > 1000000) {
      throw new HttpError(400, 'Цена: число от 0 до 1 000 000');
    }
  }
  if (want('duration_min')) {
    out.duration_min = toNum(b.duration_min);
    if (!Number.isInteger(out.duration_min) || out.duration_min <= 0 || out.duration_min > 1440) {
      throw new HttpError(400, 'Длительность: целое число минут от 1 до 1440');
    }
  }
  if (Object.hasOwn(b, 'is_active')) {
    if (typeof b.is_active !== 'boolean') throw new HttpError(400, 'is_active должен быть true или false');
    out.is_active = b.is_active;
  }
  if (Object.hasOwn(b, 'specialist_ids')) {
    const ids = Array.isArray(b.specialist_ids) ? b.specialist_ids.map(toNum) : null;
    if (!ids || !ids.every((n) => Number.isInteger(n) && n > 0)) {
      throw new HttpError(400, 'Некорректный список врачей');
    }
    out.specialist_ids = [...new Set(ids)];   // без дублей: иначе нарушится PK (specialist_id, service_id)
  }
  return out;
}

// COMMIT при успехе, ROLLBACK при любой ошибке, соединение всегда возвращается в пул.
async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { });
    throw err;
  } finally {
    client.release();
  }
}

// Полностью заменяет список врачей услуги. Уже созданные записи не затрагиваются:
// appointment_services ссылается на услугу, а не на связь «врач ↔ услуга».
async function setServiceSpecialists(client, serviceId, ids) {
  await client.query('DELETE FROM specialist_services WHERE service_id = $1', [serviceId]);
  if (ids.length) {
    await client.query(
      `INSERT INTO specialist_services (specialist_id, service_id)
       SELECT unnest($1::int[]), $2::int`,
      [ids, serviceId]
    );
  }
}

function serviceError(res, err, fallback) {
  if (err.code === '23505') return res.status(409).json({ error: 'Услуга с таким названием уже есть' });
  if (err.code === '23503') return res.status(400).json({ error: 'Категория или врач не найдены' });
  sendError(res, err, fallback);
}

app.get('/api/admin/services', async (req, res) => {
  try {
    // В отличие от публичного /api/services, здесь и скрытые услуги (is_active = false).
    const result = await pool.query(
      `SELECT s.id, s.name, s.description, s.price, s.duration_min, s.is_active,
              s.category_id, c.name AS category_name,
              COALESCE((SELECT array_agg(ss.specialist_id ORDER BY ss.specialist_id)
                          FROM specialist_services ss
                         WHERE ss.service_id = s.id), '{}') AS specialist_ids
         FROM services s
         JOIN service_categories c ON c.id = s.category_id
        ORDER BY s.id`
    );
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, 'Не удалось получить услуги');
  }
});

// Справочники для выпадающих списков формы. Отдельный путь, чтобы не пересекаться с /services/:id.
app.get('/api/admin/service-options', async (req, res) => {
  try {
    const [categories, specialists] = await Promise.all([
      pool.query('SELECT id, name FROM service_categories ORDER BY name'),
      pool.query('SELECT id, full_name, specialization, is_active FROM specialists ORDER BY full_name')
    ]);
    res.json({ categories: categories.rows, specialists: specialists.rows });
  } catch (err) {
    sendError(res, err, 'Не удалось получить справочники');
  }
});

app.post('/api/admin/services', async (req, res) => {
  try {
    const d = parseServiceBody(req.body, false);

    const id = await inTransaction(async (client) => {
      const created = await client.query(
        `INSERT INTO services (category_id, name, description, duration_min, price, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [d.category_id, d.name, d.description, d.duration_min, d.price, d.is_active ?? true]
      );
      const serviceId = created.rows[0].id;
      await setServiceSpecialists(client, serviceId, d.specialist_ids ?? []);
      return serviceId;
    });

    res.status(201).json({ id });
  } catch (err) {
    serviceError(res, err, 'Не удалось создать услугу');
  }
});

app.patch('/api/admin/services/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id услуги');

    const d = parseServiceBody(req.body, true);
    if (Object.keys(d).length === 0) throw new HttpError(400, 'Нет данных для изменения');

    await inTransaction(async (client) => {
      // COALESCE($n, колонка): null значит «поле не меняем».
      const upd = await client.query(
        `UPDATE services
            SET name         = COALESCE($2, name),
                description  = COALESCE($3, description),
                category_id  = COALESCE($4, category_id),
                price        = COALESCE($5, price),
                duration_min = COALESCE($6, duration_min),
                is_active    = COALESCE($7, is_active)
          WHERE id = $1
          RETURNING id`,
        [id, d.name ?? null, d.description ?? null, d.category_id ?? null,
          d.price ?? null, d.duration_min ?? null, d.is_active ?? null]
      );
      if (!upd.rowCount) throw new HttpError(404, 'Услуга не найдена');
      if (d.specialist_ids) await setServiceSpecialists(client, id, d.specialist_ids);
    });

    res.json({ id });
  } catch (err) {
    serviceError(res, err, 'Не удалось сохранить услугу');
  }
});

// --- Медицинская карта ---
const RECORD_TEXT_MAX = 2000;

function parseRecordBody(body) {
  const b = body ?? {};
  const text = (key, label) => {
    const v = String(b[key] ?? '').trim();
    if (!v) throw new HttpError(400, `Заполните поле «${label}»`);
    if (v.length > RECORD_TEXT_MAX) throw new HttpError(400, `«${label}»: не больше ${RECORD_TEXT_MAX} символов`);
    return v;
  };
  const complaint = text('complaint', 'Жалобы');
  const diagnosis = text('diagnosis', 'Диагноз');
  const treatment = text('treatment', 'Лечение');

  const weight = toNum(b.weight);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 500) {
    throw new HttpError(400, 'Вес: число больше 0 и не больше 500 кг');
  }
  return { complaint, diagnosis, treatment, weight };
}

app.post('/api/admin/appointments/:id/complete', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id записи');

    // Валидируем ДО транзакции: незачем занимать соединение и держать блокировку из-за кривой формы.
    const rec = parseRecordBody(req.body);

    await inTransaction(async (client) => {
      // Тот же атомарный UPDATE, что и в PATCH: при двойном клике второй запрос дождётся
      // первого, увидит status = 'completed' и получит 0 строк, а значит 409, а не дубль карты.
      const upd = await client.query(
        `UPDATE appointments
            SET status = 'completed'
          WHERE id = $1 AND status = ANY($2)
          RETURNING id`,
        [id, FROM_STATUSES.completed]
      );
      if (!upd.rowCount) {
        const cur = await client.query('SELECT status FROM appointments WHERE id = $1', [id]);
        if (!cur.rowCount) throw new HttpError(404, 'Запись не найдена');
        const from = STATUS_RU[cur.rows[0].status] || cur.rows[0].status;
        throw new HttpError(409, `Нельзя провести запись в статусе «${from}»`);
      }

      // Если этот INSERT упадёт, ROLLBACK откатит и UPDATE выше.
      await client.query(
        `INSERT INTO medical_records (appointment_id, complaint, diagnosis, treatment, weight)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, rec.complaint, rec.diagnosis, rec.treatment, rec.weight]
      );
    });

    res.status(201).json({ appointment_id: id, status: 'completed' });
  } catch (err) {
    if (err.code === '23505') {   // PK (appointment_id): карта уже есть
      return res.status(409).json({ error: 'Медкарта для этой записи уже существует' });
    }
    sendError(res, err, 'Не удалось провести приём');
  }
});

// clientId = null: админ видит любую карту. Число: клиент видит только карту своей записи.
// Тот же приём COALESCE, что и в GET /api/admin/appointments.
async function findRecord(appointmentId, clientId = null) {
  const result = await pool.query(
    `SELECT mr.complaint, mr.diagnosis, mr.treatment, mr.weight, mr.created_at
       FROM medical_records mr
       JOIN appointments a ON a.id = mr.appointment_id
      WHERE mr.appointment_id = $1
        AND a.client_id = COALESCE($2, a.client_id)`,
    [appointmentId, clientId]
  );
  return result.rows[0] ?? null;
}

app.get('/api/admin/appointments/:id/record', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id записи');
    const record = await findRecord(id);
    if (!record) throw new HttpError(404, 'Медкарта не найдена');
    res.json(record);
  } catch (err) {
    sendError(res, err, 'Не удалось получить медкарту');
  }
});

app.get('/api/me/appointments/:id/record', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id записи');
    // Чужая запись и несуществующая дают одинаковый 404: не подсказываем, что id занят.
    const record = await findRecord(id, req.session.userId);
    if (!record) throw new HttpError(404, 'Медкарта не найдена');
    res.json(record);
  } catch (err) {
    sendError(res, err, 'Не удалось получить медкарту');
  }
});

// --- Клиенты ---
app.get('/api/admin/clients', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.phone, u.email,
              (SELECT count(*)::int FROM appointments a
                WHERE a.client_id = u.id AND a.status <> 'cancelled') AS visits,
              COALESCE((SELECT json_agg(json_build_object('name', p.name, 'species', p.species) ORDER BY p.id)
                          FROM pets p WHERE p.owner_id = u.id), '[]'::json) AS pets
         FROM users u
        WHERE u.role = 'client'
        ORDER BY u.full_name`
    );
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, 'Не удалось получить клиентов');
  }
});

// --- Расписание дня ---
const CLINIC_TZ = 'Europe/Minsk';

app.get('/api/admin/schedule', async (req, res) => {
  try {
    const date = String(req.query.date ?? '');
    // Формат ГГГГ-ММ-ДД плюс проверка, что дата существует: 2026-02-31 JS «докрутит» до марта,
    // строки перестанут совпадать, и мы вернём 400, а не 500 от Postgres.
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date) {
      throw new HttpError(400, 'Укажите дату в формате ГГГГ-ММ-ДД');
    }

    // Врачей не фильтруем по is_active: у отключённого врача на этот день могут быть
    // живые записи, и админ должен их видеть.
    const result = await pool.query(
      `SELECT sl.id AS slot_id, sl.specialist_id,
              d.full_name AS doctor_name, d.specialization,
              sl.starts_at, sl.ends_at, sl.is_blocked,
              a.id AS appointment_id, a.status,
              u.full_name AS client_name, u.phone AS client_phone,
              p.name AS pet_name,
              COALESCE(sv.services, '') AS services
         FROM slots sl
         JOIN specialists d ON d.id = sl.specialist_id
         LEFT JOIN appointments a ON a.slot_id = sl.id AND a.status <> 'cancelled'
         LEFT JOIN users u ON u.id = a.client_id
         LEFT JOIN pets p ON p.id = a.pet_id
         LEFT JOIN LATERAL (
              SELECT string_agg(s.name, ', ' ORDER BY s.name) AS services
                FROM appointment_services aps
                JOIN services s ON s.id = aps.service_id
               WHERE aps.appointment_id = a.id
         ) sv ON TRUE
        WHERE sl.starts_at >= (($1::date)::timestamp AT TIME ZONE '${CLINIC_TZ}')
          AND sl.starts_at <  ((($1::date + 1))::timestamp AT TIME ZONE '${CLINIC_TZ}')
        ORDER BY d.full_name, d.id, sl.starts_at`,
      [date]
    );
    res.json(result.rows);
  } catch (err) {
    sendError(res, err, 'Не удалось получить расписание');
  }
});

// --- Слоты: блокировка и генерация ---
const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;   // 2026-02-31 → false
};
const toMinutes = (s) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
const MAX_GENERATE_DAYS = 31;
const MAX_GENERATE_SLOTS = 2000;

app.patch('/api/admin/slots/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Некорректный id слота');
    const block = req.body?.is_blocked;
    if (typeof block !== 'boolean') throw new HttpError(400, 'is_blocked должен быть true или false');

    await inTransaction(async (client) => {
      // Шаг 1: блокируем строку слота. Бронирование берёт ту же блокировку,
      // поэтому две операции над одним слотом идут строго по очереди.
      const slot = await client.query('SELECT id FROM slots WHERE id = $1 FOR UPDATE', [id]);
      if (!slot.rowCount) throw new HttpError(404, 'Слот не найден');

      // Шаг 2: проверка отдельным запросом ПОСЛЕ блокировки. Он получит свежий снимок данных
      // и увидит запись, которую успели закоммитить, пока мы ждали блокировку.
      if (block) {
        const busy = await client.query(
          `SELECT 1 FROM appointments WHERE slot_id = $1 AND status <> 'cancelled'`,
          [id]
        );
        if (busy.rowCount) throw new HttpError(409, 'На этот слот есть активная запись. Сначала отмените её');
      }
      await client.query('UPDATE slots SET is_blocked = $2 WHERE id = $1', [id, block]);
    });

    res.json({ id, is_blocked: block });
  } catch (err) {
    sendError(res, err, 'Не удалось изменить слот');
  }
});

app.post('/api/admin/slots/generate', async (req, res) => {
  try {
    const b = req.body ?? {};

    const specialistId = toNum(b.specialist_id);
    if (!Number.isInteger(specialistId) || specialistId <= 0) throw new HttpError(400, 'Выберите врача');

    const from = String(b.date_from ?? '');
    const to = String(b.date_to ?? '');
    if (!isRealDate(from) || !isRealDate(to)) throw new HttpError(400, 'Укажите даты начала и конца');

    // «Сегодня» по времени клиники. Даты в формате ГГГГ-ММ-ДД сравниваются как обычные строки.
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: CLINIC_TZ });
    if (from < today) throw new HttpError(400, 'Нельзя создавать расписание на прошедшие дни');

    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 + 1;
    if (days < 1) throw new HttpError(400, 'Дата окончания раньше даты начала');
    if (days > MAX_GENERATE_DAYS) throw new HttpError(400, `За один раз не больше ${MAX_GENERATE_DAYS} дней`);

    const startMin = toMinutes(b.time_from);
    const endMin = toMinutes(b.time_to);
    if (Number.isNaN(startMin) || Number.isNaN(endMin)) throw new HttpError(400, 'Укажите время работы');
    if (endMin <= startMin) throw new HttpError(400, 'Конец рабочего дня должен быть позже начала');

    const step = toNum(b.slot_minutes);
    if (!Number.isInteger(step) || step < 5 || step > 240) {
      throw new HttpError(400, 'Длина слота: целое число минут от 5 до 240');
    }

    const perDay = Math.floor((endMin - startMin) / step);
    if (perDay < 1) throw new HttpError(400, 'Рабочее время короче одного слота');
    if (perDay * days > MAX_GENERATE_SLOTS) {
      throw new HttpError(400, `Слишком много слотов за раз (максимум ${MAX_GENERATE_SLOTS}). Сократите период`);
    }
    const weekdaysOnly = b.weekdays_only === true;

    const doctor = await pool.query('SELECT is_active FROM specialists WHERE id = $1', [specialistId]);
    if (!doctor.rowCount) throw new HttpError(404, 'Врач не найден');
    if (!doctor.rows[0].is_active) throw new HttpError(409, 'Врач отключён');

    // Все дни и все слоты внутри дня строит БД: generate_series(0, n) даёт числа 0..n,
    // от них считаем сдвиг. Время собирается как «местное» (timestamp без пояса),
    // а AT TIME ZONE превращает его в момент времени по часам клиники.
    // ON CONFLICT ... DO NOTHING пропускает уже существующие слоты, поэтому повтор безопасен.
    const result = await pool.query(
      `INSERT INTO slots (specialist_id, starts_at, ends_at)
       SELECT $1::int,
              t.local_start AT TIME ZONE '${CLINIC_TZ}',
              (t.local_start + make_interval(mins => $6::int)) AT TIME ZONE '${CLINIC_TZ}'
         FROM (
              SELECT ($2::date + d.n) AS day,
                     ($2::date + d.n)::timestamp
                       + make_interval(mins => $5::int + k.i * $6::int) AS local_start
                FROM generate_series(0, $3::date - $2::date) AS d(n)
               CROSS JOIN generate_series(0, $4::int - 1) AS k(i)
         ) t
        WHERE NOT $7::boolean OR EXTRACT(ISODOW FROM t.day) < 6
       ON CONFLICT (specialist_id, starts_at) DO NOTHING
       RETURNING id`,
      [specialistId, from, to, perDay, startMin, step, weekdaysOnly]
    );

    res.status(201).json({ created: result.rowCount });
  } catch (err) {
    sendError(res, err, 'Не удалось создать расписание');
  }
});

app.listen(PORT, () => console.log(`http://localhost:${PORT}`));