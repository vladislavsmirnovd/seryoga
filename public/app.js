// Веб-панель seryoga: библиотека, плейлисты, загрузка и управление плеером.
// Без фреймворков; данные вставляются только через textContent.
'use strict';

const $ = (id) => document.getElementById(id);

/** Создаёт элемент: h('button', { class: 'icon', onclick }, 'текст', child…). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const state = {
  tracks: [],
  byId: new Map(),
  playlists: [],
  selectedPlaylist: null,
  shown: 200,
  player: null,
  playerAt: 0,
  limits: { mp3Mb: 50, zipMb: 500 },
};

// --- API ---

class ApiError extends Error {}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      'X-Seryoga': '1',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // пустой ответ
  }
  if (res.status === 401) {
    showLogin();
    throw new ApiError(data.error || 'нужно войти');
  }
  if (!res.ok) throw new ApiError(data.error || `ошибка ${res.status}`);
  return data;
}

function toast(text, isError = false) {
  const el = h('div', { class: `toast${isError ? ' err' : ''}` }, text);
  $('toasts').append(el);
  setTimeout(() => el.remove(), isError ? 7000 : 3500);
}

/** Выполняет действие и показывает ошибку, если она случилась. */
async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), true);
    return undefined;
  }
}

// --- Форматирование ---

function duration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function label(t) {
  return t.artist ? `${t.artist} — ${t.title}` : t.title;
}

// --- Вход ---

function showLogin(message) {
  $('app').hidden = true;
  $('login').hidden = false;
  if (message) {
    $('login-error').textContent = message;
    $('login-error').hidden = false;
  }
}

async function start() {
  let me;
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    if (res.status === 401) return showLogin();
    me = await res.json();
    if (!res.ok) return showLogin(me.error);
  } catch {
    return showLogin('Сервер недоступен.');
  }
  $('login').hidden = true;
  $('app').hidden = false;
  $('username').textContent = me.name;
  if (me.avatar) {
    $('avatar').src = me.avatar;
    $('avatar').hidden = false;
  }
  state.limits = me.limits;
  $('limits').textContent =
    `MP3 до ${me.limits.mp3Mb} МБ, ZIP до ${me.limits.zipMb} МБ. Файлы попадут в папку uploads.`;
  await Promise.all([loadTracks(), loadPlaylists(), refreshPlayer()]);
  setInterval(() => {
    if (!document.hidden) void refreshPlayer();
  }, 3000);
  setInterval(tickProgress, 1000);
}

$('logout').addEventListener('click', async () => {
  await attempt(() => api('/logout', { method: 'POST' }));
  showLogin();
});

// --- Вкладки ---

for (const btn of document.querySelectorAll('.tabs button')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.tabs button'))
      b.classList.toggle('active', b === btn);
    for (const s of document.querySelectorAll('.tab')) s.hidden = s.id !== `tab-${btn.dataset.tab}`;
    if (btn.dataset.tab === 'playlists') renderPlaylists();
  });
}

// --- Библиотека ---

async function loadTracks() {
  const data = await attempt(() => api('/tracks'));
  if (!data) return;
  state.tracks = data.tracks;
  state.byId = new Map(data.tracks.map((t) => [t.id, t]));
  renderTracks();
  if (data.scanning) setTimeout(loadTracks, 3000);
}

function searchTracks(query, onlyUploads = false) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.tracks.filter((t) => {
    if (onlyUploads && !t.editable) return false;
    const key = `${t.title} ${t.artist ?? ''} ${t.folder} ${t.file}`.toLowerCase();
    return words.every((w) => key.includes(w));
  });
}

function renderTracks() {
  const found = searchTracks($('search').value, $('only-uploads').checked);
  $('lib-count').textContent = `${found.length} из ${state.tracks.length}`;
  const list = $('tracks');
  list.replaceChildren(...found.slice(0, state.shown).map(trackRow));
  $('more').hidden = found.length <= state.shown;
}

let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.shown = 200;
    renderTracks();
  }, 150);
});
$('only-uploads').addEventListener('change', () => renderTracks());
$('more').addEventListener('click', () => {
  state.shown += 200;
  renderTracks();
});

function previewButton(t) {
  return h(
    'button',
    {
      class: 'icon',
      title: 'Прослушать в браузере',
      onclick: (e) => togglePreview(t, e.currentTarget),
    },
    '🎧',
  );
}

function trackRow(t) {
  return h(
    'li',
    { class: 'item' },
    previewButton(t),
    h(
      'div',
      { class: 'main' },
      h('div', { class: 'name', title: label(t) }, label(t)),
      h(
        'div',
        { class: 'sub', title: `${t.folder ? `${t.folder}/` : ''}${t.file}` },
        `${t.folder ? `${t.folder}/` : ''}${t.file}`,
      ),
    ),
    h('span', { class: 'dur' }, duration(t.durationSec)),
    h(
      'div',
      { class: 'acts' },
      h(
        'button',
        { class: 'icon', title: 'Играть сейчас', onclick: () => enqueue([t.id], 'now') },
        '▶',
      ),
      h(
        'button',
        { class: 'icon', title: 'Следующим', onclick: () => enqueue([t.id], 'next') },
        '⤴',
      ),
      h(
        'button',
        { class: 'icon', title: 'В конец очереди', onclick: () => enqueue([t.id], 'add') },
        '＋',
      ),
      h(
        'button',
        {
          class: 'icon',
          title: 'В плейлист',
          onclick: (e) => addToPlaylistMenu(t, e.currentTarget),
        },
        '≡',
      ),
      t.editable &&
        h(
          'button',
          { class: 'icon', title: 'Переименовать файл', onclick: () => renameTrack(t) },
          '✎',
        ),
      t.editable &&
        h(
          'button',
          { class: 'icon danger', title: 'Удалить файл', onclick: () => deleteTrack(t) },
          '🗑',
        ),
    ),
  );
}

async function renameTrack(t) {
  const name = prompt('Новое имя файла (без .mp3):', t.file.replace(/\.mp3$/i, ''));
  if (name === null || !name.trim()) return;
  const data = await attempt(() => api(`/tracks/${t.id}`, { method: 'PATCH', body: { name } }));
  if (!data) return;
  toast(`Переименовано: ${data.track.file}`);
  await Promise.all([loadTracks(), loadPlaylists()]);
}

async function deleteTrack(t) {
  if (!confirm(`Удалить файл «${t.file}» с сервера? Это нельзя отменить.`)) return;
  const data = await attempt(() => api(`/tracks/${t.id}`, { method: 'DELETE' }));
  if (!data) return;
  toast(`Удалено: ${t.file}`);
  await Promise.all([loadTracks(), loadPlaylists()]);
}

// --- Прослушивание в браузере ---

let previewId = null;
function togglePreview(t, btn) {
  const audio = $('preview');
  for (const b of document.querySelectorAll('.icon.on')) b.classList.remove('on');
  if (previewId === t.id && !audio.paused) {
    audio.pause();
    previewId = null;
    return;
  }
  previewId = t.id;
  audio.src = `/api/tracks/${t.id}/audio`;
  btn.classList.add('on');
  audio.play().catch(() => toast('Не удалось воспроизвести в браузере', true));
}
$('preview').addEventListener('ended', () => {
  previewId = null;
  for (const b of document.querySelectorAll('.icon.on')) b.classList.remove('on');
});

// --- Всплывающее меню «В плейлист» ---

function closePopover() {
  document.querySelector('.popover')?.remove();
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.popover') && !e.target.closest('[data-popover]')) closePopover();
});

function popover(anchor, items) {
  closePopover();
  const r = anchor.getBoundingClientRect();
  const el = h(
    'div',
    { class: 'popover' },
    items.map(([text, fn]) =>
      h(
        'button',
        {
          onclick: () => {
            closePopover();
            fn();
          },
        },
        text,
      ),
    ),
  );
  el.style.top = `${window.scrollY + r.bottom + 4}px`;
  el.style.left = `${Math.max(8, window.scrollX + r.right - 240)}px`;
  document.body.append(el);
}

function addToPlaylistMenu(t, anchor) {
  anchor.dataset.popover = '1';
  popover(anchor, [
    ['＋ Новый плейлист…', () => createPlaylist([t.id])],
    ...state.playlists.map((p) => [p.name, () => addTracksToPlaylist(p, [t.id])]),
  ]);
}

// --- Плейлисты ---

async function loadPlaylists() {
  const data = await attempt(() => api('/playlists'));
  if (!data) return;
  state.playlists = data.playlists;
  if (state.selectedPlaylist && !state.playlists.some((p) => p.id === state.selectedPlaylist)) {
    state.selectedPlaylist = null;
  }
  renderPlaylists();
}

async function createPlaylist(trackIds = []) {
  const name = prompt('Название плейлиста:');
  if (name === null || !name.trim()) return;
  const data = await attempt(() => api('/playlists', { method: 'POST', body: { name, trackIds } }));
  if (!data) return;
  toast(`Плейлист «${data.playlist.name}» создан`);
  state.selectedPlaylist = data.playlist.id;
  await loadPlaylists();
}
$('pl-new').addEventListener('click', () => createPlaylist());

async function savePlaylist(p, patch) {
  const data = await attempt(() => api(`/playlists/${p.id}`, { method: 'PUT', body: patch }));
  if (!data) return false;
  Object.assign(p, data.playlist);
  renderPlaylists();
  return true;
}

async function addTracksToPlaylist(p, ids) {
  if (await savePlaylist(p, { trackIds: [...p.trackIds, ...ids] }))
    toast(`Добавлено в «${p.name}»`);
}

function renderPlaylists() {
  $('pl-list').replaceChildren(
    ...state.playlists.map((p) =>
      h(
        'li',
        {
          class: `item${p.id === state.selectedPlaylist ? ' selected' : ''}`,
          onclick: () => {
            state.selectedPlaylist = p.id;
            renderPlaylists();
          },
        },
        h('div', { class: 'main' }, h('div', { class: 'name' }, p.name)),
        h('span', { class: 'dur' }, String(p.trackIds.length)),
      ),
    ),
  );
  const p = state.playlists.find((x) => x.id === state.selectedPlaylist);
  const view = $('pl-view');
  if (!p) {
    view.replaceChildren(
      h(
        'p',
        { class: 'muted' },
        state.playlists.length
          ? 'Выберите плейлист слева.'
          : 'Плейлистов пока нет — создайте первый.',
      ),
    );
    return;
  }
  const total = p.trackIds.reduce((s, id) => s + (state.byId.get(id)?.durationSec ?? 0), 0);
  const rows = p.trackIds.map((id, index) => {
    const t = state.byId.get(id);
    const move = (delta) => {
      const ids = [...p.trackIds];
      const [x] = ids.splice(index, 1);
      ids.splice(index + delta, 0, x);
      void savePlaylist(p, { trackIds: ids });
    };
    return h(
      'li',
      { class: 'item' },
      t ? previewButton(t) : h('span', { class: 'icon' }),
      h(
        'div',
        { class: 'main' },
        h('div', { class: 'name' }, t ? label(t) : '(файл удалён или перемещён)'),
      ),
      h('span', { class: 'dur' }, t ? duration(t.durationSec) : ''),
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          { class: 'icon', title: 'Выше', disabled: index === 0, onclick: () => move(-1) },
          '↑',
        ),
        h(
          'button',
          {
            class: 'icon',
            title: 'Ниже',
            disabled: index === p.trackIds.length - 1,
            onclick: () => move(1),
          },
          '↓',
        ),
        h(
          'button',
          {
            class: 'icon danger',
            title: 'Убрать из плейлиста',
            onclick: () => savePlaylist(p, { trackIds: p.trackIds.filter((_, i) => i !== index) }),
          },
          '✕',
        ),
      ),
    );
  });

  const addSearch = h('input', {
    type: 'search',
    placeholder: 'Найти трек, чтобы добавить…',
    autocomplete: 'off',
  });
  const addResults = h('ul', { class: 'list' });
  addSearch.addEventListener('input', () => {
    const q = addSearch.value.trim();
    addResults.replaceChildren(
      ...(q
        ? searchTracks(q)
            .slice(0, 30)
            .map((t) =>
              h(
                'li',
                { class: 'item' },
                h('div', { class: 'main' }, h('div', { class: 'name' }, label(t))),
                h('span', { class: 'dur' }, duration(t.durationSec)),
                h(
                  'button',
                  {
                    class: 'icon',
                    title: 'Добавить',
                    onclick: () => addTracksToPlaylist(p, [t.id]),
                  },
                  '＋',
                ),
              ),
            )
        : []),
    );
  });

  view.replaceChildren(
    h(
      'div',
      { class: 'pl-head' },
      h('h2', {}, p.name),
      h('span', { class: 'muted' }, `${p.trackIds.length} треков · ${duration(total)}`),
    ),
    h(
      'div',
      { class: 'pl-head' },
      h(
        'button',
        {
          class: 'btn primary',
          disabled: !p.trackIds.length,
          onclick: () => enqueuePlaylist(p, 'replace'),
        },
        '▶ Играть (заменить очередь)',
      ),
      h(
        'button',
        { class: 'btn', disabled: !p.trackIds.length, onclick: () => enqueuePlaylist(p, 'add') },
        '＋ В конец очереди',
      ),
      h(
        'button',
        {
          class: 'btn',
          onclick: async () => {
            const name = prompt('Новое название:', p.name);
            if (name !== null && name.trim()) await savePlaylist(p, { name });
          },
        },
        'Переименовать',
      ),
      h(
        'button',
        {
          class: 'btn danger',
          onclick: async () => {
            if (!confirm(`Удалить плейлист «${p.name}»? Сами треки останутся.`)) return;
            if (await attempt(() => api(`/playlists/${p.id}`, { method: 'DELETE' }))) {
              state.selectedPlaylist = null;
              await loadPlaylists();
            }
          },
        },
        'Удалить',
      ),
    ),
    h('ul', { class: 'list' }, rows),
    h('div', { class: 'pl-add' }, addSearch, addResults),
  );
}

// --- Очередь и плеер ---

async function enqueue(trackIds, mode) {
  const data = await attempt(() =>
    api('/player/enqueue', { method: 'POST', body: { trackIds, mode } }),
  );
  if (data) {
    toast(data.message);
    setPlayer(data.player);
  }
}

async function enqueuePlaylist(p, mode) {
  const data = await attempt(() =>
    api('/player/enqueue', { method: 'POST', body: { playlistId: p.id, mode } }),
  );
  if (data) {
    toast(data.message);
    setPlayer(data.player);
  }
}

async function refreshPlayer() {
  try {
    const data = await api('/player');
    setPlayer(data.player);
  } catch {
    // Тихо: следующая попытка через 3 секунды.
  }
}

const REPEAT_TITLES = { off: 'Повтор выключен', track: 'Повтор трека', queue: 'Повтор очереди' };
const REPEAT_ICONS = { off: '🔁', track: '🔂', queue: '🔁' };

function setPlayer(p) {
  state.player = p;
  state.playerAt = Date.now();
  const buttons = document.querySelectorAll('.controls button[data-act]');
  for (const b of buttons) b.disabled = !p;
  if (!p) {
    $('np-title').textContent = 'Бот не в голосовом канале';
    $('np-sub').textContent =
      'Зайдите в голосовой канал в Discord и напишите /join — тогда отсюда можно управлять музыкой.';
    $('np-bar').style.width = '0';
    $('queue').replaceChildren();
    $('np-queue').textContent = 'Очередь';
    return;
  }
  const t = p.current;
  $('np-title').textContent = t ? label(t) : 'Ничего не играет';
  $('np-toggle').textContent = p.status === 'playing' ? '⏸' : '▶';
  $('np-repeat').textContent = REPEAT_ICONS[p.repeat] ?? '🔁';
  $('np-repeat').title = REPEAT_TITLES[p.repeat] ?? 'Повтор';
  $('np-repeat').classList.toggle('on', p.repeat !== 'off');
  $('np-queue').textContent = `Очередь (${p.queueLength})`;
  $('queue').replaceChildren(
    ...(t ? [h('li', { class: 'cur', value: p.position }, label(t))] : []),
    ...p.upcoming.map((u, i) =>
      h('li', { value: p.position + i + 1 }, `${label(u)} · ${duration(u.durationSec)}`),
    ),
  );
  tickProgress();
}

function tickProgress() {
  const p = state.player;
  if (!p || !p.current) return;
  const elapsed =
    p.elapsedSec + (p.status === 'playing' ? (Date.now() - state.playerAt) / 1000 : 0);
  const total = p.current.durationSec;
  const status = { playing: 'Играет', paused: 'Пауза', stopped: 'Остановлено' }[p.status] ?? '';
  $('np-sub').textContent =
    `${status} · ${duration(Math.min(elapsed, total ?? elapsed))} / ${duration(total)} · трек ${p.position} из ${p.queueLength}`;
  $('np-bar').style.width = total ? `${Math.min(100, (elapsed / total) * 100)}%` : '0';
}

for (const b of document.querySelectorAll('.controls button[data-act]')) {
  b.addEventListener('click', async () => {
    const data = await attempt(() => api(`/player/${b.dataset.act}`, { method: 'POST' }));
    if (data) setPlayer(data.player);
  });
}
$('np-queue').addEventListener('click', () => {
  $('queue').hidden = !$('queue').hidden;
});

// --- Загрузка ---

const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  void uploadFiles([...e.dataTransfer.files]);
});
$('files').addEventListener('change', (e) => {
  void uploadFiles([...e.target.files]);
  e.target.value = '';
});

let uploading = Promise.resolve();
function uploadFiles(files) {
  const jobs = files.map((file) => {
    const bar = h('div');
    const status = h('div', { class: 'sub' }, 'в очереди…');
    const row = h(
      'li',
      { class: 'item job' },
      h(
        'div',
        { class: 'main' },
        h('div', { class: 'name' }, file.name),
        status,
        h('div', { class: 'bar' }, bar),
      ),
    );
    $('jobs').prepend(row);
    return { file, bar, status, row };
  });
  for (const job of jobs) uploading = uploading.then(() => uploadOne(job));
  uploading = uploading.then(() => Promise.all([loadTracks(), loadPlaylists()]));
  return uploading;
}

function uploadOne({ file, bar, status, row }) {
  const isZip = /\.zip$/i.test(file.name);
  const limit = (isZip ? state.limits.zipMb : state.limits.mp3Mb) * 1024 * 1024;
  if (!/\.(mp3|zip)$/i.test(file.name))
    return finish(row, status, false, 'нужен файл .mp3 или .zip');
  if (file.size > limit)
    return finish(row, status, false, `больше ${Math.round(limit / 1024 / 1024)} МБ`);
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('X-Seryoga', '1');
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.round((e.loaded / e.total) * 100);
      bar.style.width = `${pct}%`;
      status.textContent =
        pct < 100 ? `загружаю… ${pct}%` : isZip ? 'распаковываю и проверяю…' : 'проверяю…';
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // не JSON
      }
      if (xhr.status === 401) showLogin();
      if (xhr.status !== 200) {
        finish(row, status, false, data.error || `ошибка ${xhr.status}`);
        return resolve();
      }
      const ok = data.outcomes.filter((o) => o.ok);
      const bad = data.outcomes.filter((o) => !o.ok);
      const lines = [];
      if (ok.length)
        lines.push(isZip ? `добавлено треков: ${ok.length}` : `готово: ${label(ok[0].track)}`);
      for (const b of bad.slice(0, 5)) lines.push(`${b.name}: ${b.reason}`);
      if (bad.length > 5) lines.push(`…и ещё ошибок: ${bad.length - 5}`);
      lines.push(...data.notes);
      finish(row, status, ok.length > 0, lines.join(' · '));
      resolve();
    };
    xhr.onerror = () => {
      finish(row, status, false, 'соединение прервалось');
      resolve();
    };
    xhr.send(file);
  });
}

function finish(row, status, ok, text) {
  row.classList.add(ok ? 'ok' : 'fail');
  row.querySelector('.bar div').style.width = '100%';
  status.textContent = `${ok ? '✓' : '✕'} ${text}`;
}

void start();
