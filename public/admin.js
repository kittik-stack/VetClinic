'use strict';

const STATUS = { pending: 'Ожидает', confirmed: 'Подтверждена', completed: 'Проведён', cancelled: 'Отменена' };
const SPECIES = { dog: 'собака', cat: 'кошка', rodent: 'грызун', bird: 'птица', other: 'другое' };

// Какие кнопки показывать для текущего статуса. Это только удобство интерфейса.
// Реально переходы проверяет сервер (FROM_STATUSES в app.js).
const ACTIONS = {
  pending: [['confirmed', 'Подтвердить'], ['cancelled', 'Отменить']],
  confirmed: [['completed', 'Провести'], ['cancelled', 'Отменить']],
  completed: [],
  cancelled: []
};

/* ===== ПОМОЩНИКИ ===== */
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n).toLocaleString('ru-RU') + ' BYN';
const fmtDate = (d) => new Date(d).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const fmtPhone = (p) => String(p).replace(/^\+375(\d{2})(\d{3})(\d{2})(\d{2})$/, '+375 ($1) $2-$3-$4');
const initials = (n) => String(n).split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

let nav = 0;
let current = '';                 // какой раздел сейчас открыт
let schedReq = 0;                 // номер запроса расписания: устаревший ответ не перетрёт новый
// 'sv-SE' даёт ГГГГ-ММ-ДД по ЛОКАЛЬНОМУ времени. toISOString() считал бы по UTC,
// и после полуночи вернул бы вчерашнюю дату.
const ymd = (d) => d.toLocaleDateString('sv-SE');
let schedDate = ymd(new Date());
const hm = (d) => new Date(d).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const shiftDay = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); }; let apptFilter = '';
let services = [];
let clients = [];

async function api(url, method = 'GET', body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    location.href = 'account.html';
    throw new Error(data.error || 'Необходимо войти');
  }
  if (res.status === 403) {
    showDenied();
    throw new Error(data.error || 'Недостаточно прав');
  }
  if (!res.ok) throw new Error(data.error || 'Что-то пошло не так');
  return data;
}

function showDenied() {
  nav++;
  $('#menu').style.display = 'none';
  $('#title').textContent = 'Нет доступа';
  $('#view').innerHTML = '<div class="empty">Эта страница только для администраторов.</div>';
}

/* ===== РАЗДЕЛЫ ===== */
const VIEWS = {
  appointments: { title: 'Записи', render: renderAppointments },
  services: { title: 'Управление услугами', render: renderServices },
  schedule: { title: 'Расписание', render: renderSchedule },
  clients: { title: 'Клиенты', render: renderClients }
};

function go(name) {
  current = name;
  $('#title').textContent = VIEWS[name].title;
  $('#add').style.display = name === 'services' ? '' : 'none';
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
  VIEWS[name].render();
}

/* --- Записи --- */
function renderAppointments() {
  const t = ++nav;
  $('#view').innerHTML = `
    <div class="toolbar">
      <label class="row muted">Показать:
        <select class="sm" id="appt-filter">
          <option value="">Все записи</option>
          ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${apptFilter === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </label>
    </div>
    <div id="appt-table"><p class="muted">Загрузка…</p></div>`;
  loadAppointments(t);
}

function actionsHtml(a) {
  const list = ACTIONS[a.status] || [];
  if (!list.length) return '<span class="muted">—</span>';
  return `<div class="row" style="justify-content:flex-end">${list.map(([to, label]) =>
    `<button class="link${to === 'cancelled' ? ' danger' : ''}" data-act="status" data-id="${a.appointment_id}" data-to="${to}">${label}</button>`
  ).join('')}</div>`;
}

async function loadAppointments(t) {
  try {
    const url = '/api/admin/appointments' + (apptFilter ? `?status=${encodeURIComponent(apptFilter)}` : '');
    const list = await api(url);
    const box = $('#appt-table');
    if (t !== nav || !box) return;
    box.innerHTML = list.length ? `<div class="tbl"><table>
      <tr><th>Дата и время</th><th>Клиент</th><th>Питомец</th><th>Услуги</th><th>Врач</th><th>Статус</th><th></th></tr>
      ${list.map((a) => `<tr>
        <td>${fmtDate(a.starts_at)}</td>
        <td>${esc(a.client_name)}<span class="sub">${esc(fmtPhone(a.client_phone))}</span></td>
        <td>${esc(a.pet_name)}</td>
        <td>${esc(a.services || '—')}<span class="sub">${money(a.total)}</span></td>
        <td>${esc(a.doctor_name)}</td>
        <td><span class="tag ${esc(a.status)}">${esc(STATUS[a.status] || a.status)}</span></td>
        <td class="act">${actionsHtml(a)}</td>
      </tr>`).join('')}
    </table></div>` : '<div class="empty">Записей нет</div>';
  } catch (err) {
    const box = $('#appt-table');
    if (t === nav && box) box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function refreshView() {
  if (current === 'schedule') loadSchedule(nav);
  else if (current === 'appointments') loadAppointments(nav);
}

async function changeStatus(btn, id, to) {
  if (to === 'cancelled' && !confirm('Отменить запись? Время снова станет доступным для записи.')) return;
  btn.disabled = true;                                   // защита от двойного клика
  try {
    await api(`/api/admin/appointments/${id}/status`, 'PATCH', { status: to });
  } catch (err) {
    alert(err.message);                                  // например, 409: статус уже изменил другой админ
  }
  refreshView();                                 // всегда перечитываем: показываем правду сервера
}

/* --- Медкарта --- */
const recordHtml = (r) => `
  <dl>
    <dt>Жалобы</dt><dd>${esc(r.complaint)}</dd>
    <dt>Диагноз</dt><dd>${esc(r.diagnosis)}</dd>
    <dt>Лечение</dt><dd>${esc(r.treatment)}</dd>
    <dt>Вес</dt><dd>${esc(Number(r.weight))} кг</dd>
  </dl>`;

function openRecordForm(id) {
  $('#dlg-body').innerHTML = `
    <h3>Медкарта приёма</h3>
    <form class="form" id="rec-form" novalidate>
      <label>Жалобы <textarea name="complaint" rows="2"></textarea></label>
      <label>Диагноз <textarea name="diagnosis" rows="2"></textarea></label>
      <label>Лечение <textarea name="treatment" rows="3"></textarea></label>
      <label>Вес, кг <input name="weight" type="number" min="0.1" step="0.1"></label>
      <p class="err"></p>
      <div class="row"><button class="btn">Провести приём</button><button type="button" class="link" data-close>Отмена</button></div>
    </form>`;
  $('#dlg').showModal();

  $('#rec-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const err = e.target.querySelector('.err');
    const btn = e.target.querySelector('.btn');
    btn.disabled = true;                                  // защита от двойного клика
    try {
      // Правила проверяет сервер; здесь только собираем данные.
      await api(`/api/admin/appointments/${id}/complete`, 'POST', {
        complaint: f.complaint.value,
        diagnosis: f.diagnosis.value,
        treatment: f.treatment.value,
        weight: f.weight.value
      });
      $('#dlg').close();
      refreshView();                                      // перечитываем: статус уже completed
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}

async function toggleRecord(btn, id) {
  const box = $(`#rec-${id}`);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; return; }
  if (!box.dataset.loaded) {                              // грузим один раз, потом из DOM
    btn.disabled = true;
    try {
      box.innerHTML = recordHtml(await api(`/api/admin/appointments/${id}/record`));
      box.dataset.loaded = '1';
    } catch (err) {
      box.innerHTML = `<p class="err">${esc(err.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  }
  box.hidden = false;
}

/* --- Расписание --- */
function renderSchedule() {
  const t = ++nav;
  $('#view').innerHTML = `
    <div class="toolbar">
      <button class="btn btn--line" data-act="day" data-n="-1" aria-label="Предыдущий день">‹</button>
      <input type="date" id="sched-date" value="${schedDate}" style="width:auto">
      <button class="btn btn--line" data-act="day" data-n="1" aria-label="Следующий день">›</button>
      <button class="link" data-act="today">Сегодня</button>
      <button class="btn" data-act="gen" style="margin-left:auto">Создать расписание</button>
    </div>
    <div id="sched-body"><p class="muted">Загрузка…</p></div>`;
  loadSchedule(t);
}

async function setSlotBlocked(btn, id, block) {
  btn.disabled = true;
  try {
    await api(`/api/admin/slots/${id}`, 'PATCH', { is_blocked: block });
  } catch (err) {
    alert(err.message);                       // например, 409: на слот уже есть запись
  }
  loadSchedule(nav);                          // всегда перечитываем: показываем правду сервера
}

async function openGenerateForm() {
  let opts;
  try {
    opts = await api('/api/admin/service-options');   // тот же справочник врачей, что и в форме услуги
  } catch (err) {
    alert(err.message);
    return;
  }
  const doctors = opts.specialists.filter((d) => d.is_active);

  $('#dlg-body').innerHTML = `
    <h3>Создать расписание</h3>
    <form class="form" id="gen-form" novalidate>
      <label>Врач
        <select name="specialist_id">
          <option value="">Выберите…</option>
          ${doctors.map((d) => `<option value="${d.id}">${esc(d.full_name)} — ${esc(d.specialization)}</option>`).join('')}
        </select>
      </label>
      <div class="two">
        <label>С даты <input type="date" name="date_from" value="${schedDate}"></label>
        <label>По дату <input type="date" name="date_to" value="${shiftDay(schedDate, 6)}"></label>
      </div>
      <div class="two">
        <label>Начало работы <input type="time" name="time_from" value="09:00"></label>
        <label>Конец работы <input type="time" name="time_to" value="18:00"></label>
      </div>
      <label>Длина слота, мин <input type="number" name="slot_minutes" min="5" max="240" step="5" value="30"></label>
      <label class="chk"><input type="checkbox" name="weekdays_only" checked> Только будни (пн–пт)</label>
      <p class="err"></p>
      <div class="row"><button class="btn">Создать</button><button type="button" class="link" data-close>Отмена</button></div>
    </form>`;
  $('#dlg').showModal();

  $('#gen-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const err = e.target.querySelector('.err');
    const btn = e.target.querySelector('.btn');
    btn.disabled = true;
    try {
      const from = f.date_from.value;
      // Границы и формат проверяет сервер; здесь только собираем данные.
      const r = await api('/api/admin/slots/generate', 'POST', {
        specialist_id: f.specialist_id.value,
        date_from: from,
        date_to: f.date_to.value,
        time_from: f.time_from.value,
        time_to: f.time_to.value,
        slot_minutes: f.slot_minutes.value,
        weekdays_only: f.weekdays_only.checked
      });
      $('#dlg').close();
      setSchedDate(from);                      // прыгаем на первый день, чтобы сразу увидеть результат
      alert(r.created ? `Создано слотов: ${r.created}` : 'Новых слотов нет: все уже существуют');
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}

function setSchedDate(s) {
  schedDate = s;
  const input = $('#sched-date');
  if (input) input.value = s;
  loadSchedule(nav);
}

function slotHtml(s) {
  const time = `${hm(s.starts_at)}–${hm(s.ends_at)}`;
  if (s.appointment_id) {
    // actionsHtml берёт a.status и a.appointment_id: строка слота подходит без изменений
    return `<div class="slot slot--${esc(s.status)}">
      <div class="slot__top"><b>${time}</b><span class="tag ${esc(s.status)}">${esc(STATUS[s.status] || s.status)}</span></div>
      <div>${esc(s.client_name)} · ${esc(s.pet_name)}</div>
      <span class="sub">${esc(s.services || 'без услуг')} · ${esc(fmtPhone(s.client_phone))}</span>
      ${ACTIONS[s.status]?.length ? actionsHtml(s) : ''}
    </div>`;
  }
  if (s.is_blocked) {
    return `<div class="slot slot--blocked">
      <div class="slot__top"><b>${time}</b><span class="tag">Заблокировано</span></div>
      <div class="row" style="justify-content:flex-end"><button class="link" data-act="block" data-id="${s.slot_id}" data-to="0">Разблокировать</button></div>
    </div>`;
  }
  return `<div class="slot slot--free">
    <div class="slot__top"><b>${time}</b><span>Свободно</span></div>
    <div class="row" style="justify-content:flex-end"><button class="link" data-act="block" data-id="${s.slot_id}" data-to="1">Заблокировать</button></div>
  </div>`;
}

async function loadSchedule(t) {
  const req = ++schedReq;
  try {
    const slots = await api(`/api/admin/schedule?date=${encodeURIComponent(schedDate)}`);
    const box = $('#sched-body');
    if (t !== nav || req !== schedReq || !box) return;     // ушли в другой раздел или есть более новый запрос

    if (!slots.length) {
      box.innerHTML = '<div class="empty">На этот день расписания нет.</div>';
      return;
    }

    const booked = slots.filter((s) => s.appointment_id).length;
    const free = slots.filter((s) => !s.appointment_id && !s.is_blocked).length;

    const byDoctor = new Map();
    for (const s of slots) {
      if (!byDoctor.has(s.specialist_id)) byDoctor.set(s.specialist_id, { name: s.doctor_name, spec: s.specialization, slots: [] });
      byDoctor.get(s.specialist_id).slots.push(s);
    }

    box.innerHTML = `
      <p class="muted summary">Записей: ${booked} · Свободно: ${free} · Всего слотов: ${slots.length}</p>
      <div class="sched">${[...byDoctor.values()].map((d) => `
        <section class="sched__col">
          <h3>${esc(d.name)}<span class="sub">${esc(d.spec)}</span></h3>
          ${d.slots.map(slotHtml).join('')}
        </section>`).join('')}
      </div>`;
  } catch (err) {
    const box = $('#sched-body');
    if (t === nav && req === schedReq && box) box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}



/* --- Услуги --- */
let options = { categories: [], specialists: [] };

async function renderServices() {
  const t = ++nav;
  $('#view').innerHTML = '<p class="muted">Загрузка…</p>';
  try {
    const list = await api('/api/admin/services');
    if (t !== nav) return;
    services = list;
    $('#view').innerHTML = list.length ? `<div class="cards">${list.map((s) => `
      <article class="card ${s.is_active ? '' : 'is-hidden'}">
        <h3>${esc(s.name)}
          ${s.is_active ? '' : '<span class="tag">Скрыта</span>'}
          ${s.specialist_ids.length ? '' : '<span class="tag">Нет врачей</span>'}</h3>
        <p>${esc(s.description)}</p>
        <div class="card__meta"><span>${esc(s.category_name)}</span><span>${money(s.price)}</span><span>${s.duration_min} мин</span></div>
        <div class="card__act">
          <button class="link" data-act="edit" data-id="${s.id}">Ред.</button>
          <button class="link" data-act="toggle" data-id="${s.id}">${s.is_active ? 'Скрыть' : 'Показать'}</button>
        </div>
      </article>`).join('')}</div>` : '<div class="empty">Услуг пока нет. Добавьте первую.</div>';
  } catch (err) {
    if (t === nav) $('#view').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

// Справочники (категории, врачи) подгружаем при каждом открытии формы, чтобы они были свежими.
async function openServiceForm(s) {
  try {
    options = await api('/api/admin/service-options');
  } catch (err) {
    alert(err.message);
    return;
  }
  serviceForm(s);
}

function serviceForm(s) {
  const v = s || { name: '', description: '', category_id: '', price: '', duration_min: 30, specialist_ids: [] };
  $('#dlg-body').innerHTML = `
    <h3>${s ? 'Редактирование услуги' : 'Новая услуга'}</h3>
    <form class="form" id="svc-form" novalidate>
      <label>Название <input name="name" value="${esc(v.name)}"></label>
      <label>Категория
        <select name="category_id">
          <option value="">Выберите…</option>
          ${options.categories.map((c) => `<option value="${c.id}" ${c.id === v.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
      </label>
      <label>Описание <textarea name="description" rows="3">${esc(v.description)}</textarea></label>
      <div class="two">
        <label>Цена, BYN <input name="price" type="number" min="0" step="0.5" value="${esc(v.price)}"></label>
        <label>Длительность, мин <input name="duration_min" type="number" min="5" step="5" value="${esc(v.duration_min)}"></label>
      </div>
      <div>
        <span class="lbl">Врачи, которые оказывают услугу</span>
        <div class="checks">
          ${options.specialists.map((d) => `
            <label class="chk"><input type="checkbox" name="specialist" value="${d.id}" ${v.specialist_ids.includes(d.id) ? 'checked' : ''}>
              ${esc(d.full_name)} — ${esc(d.specialization)}${d.is_active ? '' : ' (неактивен)'}</label>`).join('') || '<span class="muted">Врачей пока нет</span>'}
        </div>
        <span class="muted">Без врача услугу нельзя забронировать.</span>
      </div>
      <p class="err"></p>
      <div class="row"><button class="btn">Сохранить</button><button type="button" class="link" data-close>Отмена</button></div>
    </form>`;
  $('#dlg').showModal();

  $('#svc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = e.target.querySelector('.err');
    const btn = e.target.querySelector('.btn');
    btn.disabled = true;
    try {
      // Границы значений проверяет сервер; здесь только собираем данные.
      const body = {
        name: fd.get('name'),
        description: fd.get('description'),
        category_id: fd.get('category_id'),
        price: fd.get('price'),
        duration_min: fd.get('duration_min'),
        specialist_ids: fd.getAll('specialist').map(Number)
      };
      if (s) await api(`/api/admin/services/${s.id}`, 'PATCH', body);
      else await api('/api/admin/services', 'POST', body);
      $('#dlg').close();
      renderServices();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}

async function toggleService(id) {
  const s = services.find((x) => x.id === id);
  if (!s) return;
  try {
    await api(`/api/admin/services/${id}`, 'PATCH', { is_active: !s.is_active });
  } catch (err) {
    alert(err.message);
  }
  renderServices();
}


/* --- Клиенты --- */
async function renderClients() {
  const t = ++nav;
  $('#view').innerHTML = '<p class="muted">Загрузка…</p>';
  try {
    const list = await api('/api/admin/clients');
    if (t !== nav) return;
    clients = list;
    $('#view').innerHTML = list.length ? `<div class="tbl"><table>
      <tr><th>Клиент</th><th>Телефон</th><th>Email</th><th>Питомцы</th><th>Визитов</th><th></th></tr>
      ${list.map((c) => `<tr>
        <td><b>${esc(c.full_name)}</b></td>
        <td>${esc(fmtPhone(c.phone))}</td>
        <td>${esc(c.email)}</td>
        <td>${esc(c.pets.map((p) => `${p.name} (${SPECIES[p.species] || p.species})`).join(', ') || '—')}</td>
        <td>${c.visits}</td>
        <td class="act"><button class="link" data-act="history" data-id="${c.id}">История</button></td>
      </tr>`).join('')}
    </table></div>` : '<div class="empty">Клиентов пока нет.</div>';
  } catch (err) {
    if (t === nav) $('#view').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

async function showHistory(id) {
  const c = clients.find((x) => x.id === id);
  if (!c) return;
  $('#dlg-body').innerHTML = `<h3>${esc(c.full_name)}</h3><p class="muted">Загрузка…</p>`;
  $('#dlg').showModal();
  try {
    const visits = await api(`/api/admin/appointments?client_id=${id}`);
    $('#dlg-body').innerHTML = `
      <h3>${esc(c.full_name)}</h3>
      <p class="muted" style="margin-bottom:12px">${esc(fmtPhone(c.phone))} · ${esc(c.email)}</p>
      ${visits.map((a) => `
        <div class="visit">
          <div class="visit__top"><span>${fmtDate(a.starts_at)}</span><span class="tag ${esc(a.status)}">${esc(STATUS[a.status] || a.status)}</span></div>
          <span>${esc(a.pet_name)} · ${esc(a.services || '—')}</span>
          <span class="muted">${esc(a.doctor_name)} · ${money(a.total)}</span>
                    <span class="muted">${esc(a.doctor_name)} · ${money(a.total)}</span>
          ${a.status === 'completed' ? `
            <div><button class="link" data-act="record" data-id="${a.appointment_id}">Медкарта</button></div>
            <div class="record" id="rec-${a.appointment_id}" hidden></div>` : ''}
        </div>`).join('') || '<p class="muted">Посещений пока не было.</p>'}
      <div class="row" style="margin-top:16px"><button class="btn btn--line" data-close>Закрыть</button></div>`;
  } catch (err) {
    $('#dlg-body').innerHTML = `<h3>${esc(c.full_name)}</h3><p class="err">${esc(err.message)}</p>
      <div class="row"><button class="btn btn--line" data-close>Закрыть</button></div>`;
  }
}

/* ===== СОБЫТИЯ ===== */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.view) return go(t.dataset.view);
  if (t.hasAttribute('data-close')) return $('#dlg').close();

  const id = Number(t.dataset.id);
  switch (t.dataset.act) {
        case 'status':
      if (t.dataset.to === 'completed') openRecordForm(id);   // «Провести» теперь открывает форму
      else changeStatus(t, id, t.dataset.to);
      break;
    case 'record': toggleRecord(t, id); break;
    case 'edit': { const s = services.find((x) => x.id === id); if (s) openServiceForm(s); break; } case 'toggle': toggleService(id); break;
    case 'history': showHistory(id); break;
    case 'site': location.href = '/'; break;
    case 'day': setSchedDate(shiftDay(schedDate, Number(t.dataset.n))); break;
    case 'today': setSchedDate(ymd(new Date())); break;
    case 'block': setSlotBlocked(t, id, t.dataset.to === '1'); break;
    case 'gen': openGenerateForm(); break;
    case 'logout':
      try { await api('/api/auth/logout', 'POST'); } catch (err) { /* всё равно уходим */ }
      location.href = '/';
      break;
  }
});

$('#dlg').addEventListener('click', (e) => { if (e.target === $('#dlg')) $('#dlg').close(); });
$('#add').addEventListener('click', () => openServiceForm(null));

document.addEventListener('change', (e) => {
  if (e.target.id === 'sched-date' && e.target.value) setSchedDate(e.target.value);
  if (e.target.id === 'appt-filter') {
    apptFilter = e.target.value;
    loadAppointments(nav);
  }
});

async function init() {
  try {
    const { user } = await api('/api/auth/me');
    if (!user) { location.href = 'account.html'; return; }
    if (user.role !== 'admin') return showDenied();
    $('#me-name').textContent = user.full_name;
    $('#me-ava').textContent = initials(user.full_name);
    go('appointments');
  } catch (err) {
    $('#view').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

init();