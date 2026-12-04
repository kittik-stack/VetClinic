'use strict';

const $ = (sel) => document.querySelector(sel);

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const FALLBACK_IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="100%" height="100%" fill="#dfe6f3"/><text x="50%" y="52%" font-size="96" text-anchor="middle">🐾</text></svg>'
);
const initials = (name) =>
  name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

const avatarHtml = (letters) => `
  <div class="doctor__ph"><span class="doctor__avatar" aria-hidden="true">${esc(letters)}</span></div>`;

async function getServices() {
  try{
    const res = await fetch('/api/services');
    if(!res.ok){ throw new Error(`Ошибка http: ${res.status}`);}

    const services = await res.json();
    return services;
  }catch(error){
    console.error('Не удалось загрузить услуги:', error);
    return [];
  }
}

async function getDoctors() {
  try{
    const res = await fetch('/api/specialists');
    if(!res.ok){ throw new Error(`Ошибка http: ${res.status}`);}

    const doctors = await res.json();
    return doctors;
  }catch(error){
    console.error('Не удалось загрузить врачей:', error);
    return [];
  }
}

const reviews = [
  { id: 1, author: 'Екатерина, хозяйка корги', rating: 5, text: 'Врачи очень внимательные. Пёс совсем не нервничал, всё объяснили простым языком.' },
  { id: 2, author: 'Андрей, владелец кота Бориса', rating: 5, text: 'Записались онлайн, приняли без очереди. Диагноз поставили быстро, лечение помогло.' },
  { id: 3, author: 'Ольга, хозяйка шпица', rating: 4, text: 'Чисто, уютно, адекватные цены. Теперь наблюдаемся только здесь.' }
];

function attachImageFallback() {
  document.querySelectorAll('img').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.src !== FALLBACK_IMG) img.src = FALLBACK_IMG;
    }, { once: true });
  });
}

function renderServices(services) {
  const list = $('#services-list');
  if (!list) return;

  if (services.length === 0) {
    list.innerHTML = '<p>Услуги временно недоступны.</p>';
    return;
  }

  const groups = new Map();
  for (const s of services) {
    if (!groups.has(s.category_name)) groups.set(s.category_name, []);
    groups.get(s.category_name).push(s);
  }

  list.innerHTML = [...groups].map(([category, items]) => `
    <div class="cat">
      <h3 class="cat__title">${esc(category)}</h3>
      <div class="cards">${items.map((s) => `
        <article class="card">
          <h4 class="card__title">${esc(s.name)}</h4>
          <p class="card__text">${esc(s.description)}</p>
          <p class="card__price">${Number(s.price)} BYN · ${Number(s.duration_min)} мин</p>
        </article>`).join('')}
      </div>
    </div>`).join('');
}

function renderDoctors(doctors) {
  const list = $('#doctors-list');
  if (!list) return;

  if (doctors.length === 0) {
    list.innerHTML = '<p>Информация о врачах временно недоступна.</p>';
    return;
  }

  list.innerHTML = doctors.map((d) => `
    <article class="card">
      ${d.photo_url
        ? `<img class="doctor__photo" src="${esc(d.photo_url)}" alt="${esc(d.full_name)}"
                data-initials="${esc(initials(d.full_name))}" loading="lazy">`
        : avatarHtml(initials(d.full_name))}
      <p class="doctor__role">${esc(d.specialization)}</p>
      <h3 class="card__title">${esc(d.full_name)}</h3>
      ${d.qualification ? `<p class="card__text">${esc(d.qualification)}</p>` : ''}
    </article>`).join('');

    list.querySelectorAll('.doctor__photo').forEach((img) => {
    img.addEventListener('error', () => {
      img.outerHTML = avatarHtml(img.dataset.initials);
    }, { once: true });
  });
}

function renderReviews() {
  $('#reviews-list').innerHTML = reviews.map((r) => `
    <article class="card">
      <div class="review__stars" aria-label="Оценка ${r.rating} из 5">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</div>
      <p class="card__text">${r.text}</p>
      <p class="review__author">${r.author}</p>
    </article>`).join('');
}

async function checkAuth() {
  const authNav = $('#auth-nav');
  if (!authNav) return;

  try {
    const res = await fetch('/api/auth/me');
    const { user } = await res.json();
    if (!user) return;

authNav.innerHTML = `
  <a href="${user.role === 'admin' ? 'admin.html' : 'account.html'}" class="nav__user" title="${esc(user.full_name)}">${esc(user.full_name)}</a>
  <button id="logout-btn-main" class="btn btn--outline">Выйти</button>`;

    $('#logout-btn-main').addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
      window.location.reload();
    });
  } catch (error) {
    console.error('Ошибка проверки авторизации:', error);
  }
}

function initBurger() {
  const burger = $('#burger');
  const nav = $('#nav');

  const toggle = (open) => {
    nav.classList.toggle('is-open', open);
    burger.classList.toggle('is-open', open);
    burger.setAttribute('aria-expanded', String(open));
  };

  burger.addEventListener('click', () => toggle(!nav.classList.contains('is-open')));
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => toggle(false)));
}

function initSmoothScroll() {
  const offset = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header-h'), 10) || 72;

  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      const target = document.querySelector(link.getAttribute('href'));
      if (!target) return;
      e.preventDefault();
      const top = target.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top, behavior: 'smooth' });
    });
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  renderReviews();
  initBurger();
  initSmoothScroll();
  attachImageFallback();
  checkAuth();

  const [servicesData, doctorsData] = await Promise.all([getServices(), getDoctors()]);
  renderServices(servicesData);
  renderDoctors(doctorsData);
});
