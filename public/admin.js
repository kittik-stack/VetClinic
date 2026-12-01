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

let nav = 0;          // номер текущего экрана: устаревший ответ сервера не перетрёт новый раздел
let apptFilter = '';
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
  clients: { title: 'Клиенты', render: renderClients }
};

function go(name) {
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

async function changeStatus(btn, id, to) {
  if (to === 'cancelled' && !confirm('Отменить запись? Время снова станет доступным для записи.')) return;
  btn.disabled = true;                                   // защита от двойного клика
  try {
    await api(`/api/admin/appointments/${id}/status`, 'PATCH', { status: to });
  } catch (err) {
    alert(err.message);                                  // например, 409: статус уже изменил другой админ
  }
  loadAppointments(nav);                                 // всегда перечитываем: показываем правду сервера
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
    case 'status': changeStatus(t, id, t.dataset.to); break;
case 'edit': { const s = services.find((x) => x.id === id); if (s) openServiceForm(s); break; }    case 'toggle': toggleService(id); break;
    case 'history': showHistory(id); break;
    case 'site': location.href = '/'; break;
    case 'logout':
      try { await api('/api/auth/logout', 'POST'); } catch (err) { /* всё равно уходим */ }
      location.href = '/';
      break;
  }
});

$('#dlg').addEventListener('click', (e) => { if (e.target === $('#dlg')) $('#dlg').close(); });
$('#add').addEventListener('click', () => openServiceForm(null));

document.addEventListener('change', (e) => {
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