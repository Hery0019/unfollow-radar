// Unfollow Radar: everything runs in the browser. The only server contacted is api.github.com.
(() => {
  'use strict';

  const API = 'https://api.github.com';
  const UNFOLLOW_DELAY_MS = 1500;
  const MAX_EVENTS = 500;

  const $ = (id) => document.getElementById(id);
  const el = {
    form: $('lookup'), username: $('username'), token: $('token'), analyze: $('analyze'),
    status: $('status'), results: $('results'), stats: $('stats'),
    tabs: document.querySelectorAll('[data-tab]'), tabHint: $('tabHint'),
    toolbar: $('toolbar'), selectAll: $('selectAll'), filter: $('filter'), unfollowBtn: $('unfollowBtn'),
    list: $('list'), empty: $('empty'),
    confirm: $('confirm'), confirmCount: $('confirmCount'),
    progress: $('progress'), progressText: $('progressText'), stopBtn: $('stopBtn'),
  };

  // ---------- storage helpers (storage can be unavailable, never let it break the page) ----------
  const store = {
    get(area, key, fallback) {
      try { const v = window[area].getItem(key); return v == null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(area, key, value) {
      try { window[area].setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
    },
    remove(area, key) {
      try { window[area].removeItem(key); } catch { /* ignore */ }
    },
  };

  // ---------- state ----------
  const state = {
    login: '',            // canonical login of the analyzed account
    token: '',
    tokenOwner: '',       // login the token belongs to
    followers: [],        // [{login, avatar_url}]
    following: [],
    events: [],           // [{at, type: 'followed'|'unfollowed', login}]
    keep: new Set(),      // whitelisted logins (never selectable for unfollow)
    unfollowedNow: new Set(),
    failed: new Set(),
    selected: new Set(),
    tab: 'notBack',
    busy: false,
    stop: false,
  };

  // ---------- GitHub API ----------
  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function gh(path, { method = 'GET', token = state.token } = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API + path, { method, headers });

    if (res.ok) return res;

    const remaining = res.headers.get('x-ratelimit-remaining');
    if ((res.status === 403 || res.status === 429) && remaining === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const when = reset ? new Date(reset).toLocaleTimeString() : 'later';
      const tip = token ? '' : ' Adding a token raises the limit from 60 to 5,000 requests per hour.';
      throw new ApiError(`GitHub rate limit reached. Try again after ${when}.${tip}`, res.status);
    }
    if (res.status === 403 || res.status === 429) {
      const retry = res.headers.get('retry-after');
      throw new ApiError(`GitHub is slowing us down${retry ? ` (retry in ${retry}s)` : ''}. Wait a bit before trying again.`, res.status);
    }
    if (res.status === 401) throw new ApiError('This token is invalid or expired.', 401);
    if (res.status === 404) throw new ApiError('User not found.', 404);
    let msg = `GitHub answered ${res.status}.`;
    try { const body = await res.json(); if (body.message) msg += ` ${body.message}`; } catch { /* ignore */ }
    throw new ApiError(msg, res.status);
  }

  async function listAll(path, label) {
    const out = [];
    for (let page = 1; ; page++) {
      setStatus(`Loading ${label}… ${out.length}`);
      const res = await gh(`${path}?per_page=100&page=${page}`);
      const items = await res.json();
      for (const u of items) out.push({ login: u.login, avatar_url: u.avatar_url });
      const link = res.headers.get('link') || '';
      if (items.length < 100 || !link.includes('rel="next"')) break;
    }
    return out;
  }

  // ---------- history (browser snapshots + optional data/history.json from the daily Action) ----------
  const histKey = (login) => `ur:hist:${login.toLowerCase()}`;
  const keepKey = (login) => `ur:keep:${login.toLowerCase()}`;

  function updateHistory(login, followers) {
    const now = new Date().toISOString();
    const current = followers.map((u) => u.login);
    const prev = store.get('localStorage', histKey(login), null);
    let events = prev?.events || [];
    if (prev?.followers) {
      const before = new Set(prev.followers);
      const after = new Set(current);
      for (const l of before) if (!after.has(l)) events.push({ at: now, type: 'unfollowed', login: l });
      for (const l of after) if (!before.has(l)) events.push({ at: now, type: 'followed', login: l });
    }
    events = events.slice(-MAX_EVENTS);
    store.set('localStorage', histKey(login), { at: now, followers: current, events });
    return { events, firstScan: !prev, lastScan: prev?.at };
  }

  async function loadRepoHistory(login) {
    // Present only when the site is served from a repo running the daily snapshot Action.
    try {
      const res = await fetch('data/history.json', { cache: 'no-store' });
      if (!res.ok) return [];
      const data = await res.json();
      if (!data?.user || data.user.toLowerCase() !== login.toLowerCase()) return [];
      return Array.isArray(data.events) ? data.events : [];
    } catch {
      return [];
    }
  }

  function mergeEvents(a, b) {
    const seen = new Set();
    return [...a, ...b]
      .filter((e) => {
        const k = `${e.type}|${e.login}|${e.at.slice(0, 10)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((x, y) => x.at.localeCompare(y.at));
  }

  // ---------- derived lists ----------
  function views() {
    const followerSet = new Set(state.followers.map((u) => u.login));
    const followingSet = new Set(state.following.map((u) => u.login));

    const notBack = state.following.filter((u) => !followerSet.has(u.login));
    const fans = state.followers.filter((u) => !followingSet.has(u.login));

    // Latest event per login; keep those whose latest event is an unfollow and who still don't follow.
    const latest = new Map();
    for (const e of state.events) latest.set(e.login, e);
    const unfollowed = [...latest.values()]
      .filter((e) => e.type === 'unfollowed' && !followerSet.has(e.login))
      .sort((x, y) => y.at.localeCompare(x.at))
      .map((e) => {
        const followedAt = state.events.find((f) => f.login === e.login && f.type === 'followed' && f.at < e.at)?.at;
        return {
          login: e.login,
          avatar_url: `https://github.com/${encodeURIComponent(e.login)}.png?size=80`,
          unfollowedAt: e.at,
          followedAt,
          youFollow: followingSet.has(e.login),
        };
      });

    return { notBack, unfollowed, fans };
  }

  // ---------- rendering ----------
  const TAB_HINTS = {
    notBack: 'You follow them, they don\'t follow you. Star (★) the accounts you want to keep following no matter what.',
    unfollowed: '',
    fans: 'They follow you, you don\'t follow them back.',
  };

  function fmtDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function canUnfollow(u) {
    if (state.tab === 'fans') return false;
    if (state.tab === 'unfollowed' && !u.youFollow) return false;
    return !state.keep.has(u.login) && !state.unfollowedNow.has(u.login);
  }

  function render() {
    const v = views();
    $('c-notBack').textContent = v.notBack.length;
    $('c-unfollowed').textContent = v.unfollowed.length;
    $('c-fans').textContent = v.fans.length;

    el.stats.replaceChildren(
      stat(state.followers.length, 'followers'),
      stat(state.following.length, 'following'),
      stat(v.notBack.length, 'don\'t follow back'),
      stat(v.unfollowed.length, 'unfollowed you'),
    );

    for (const t of el.tabs) t.setAttribute('aria-selected', String(t.dataset.tab === state.tab));
    el.tabHint.textContent = state.tab === 'unfollowed' ? unfollowedHint() : TAB_HINTS[state.tab];

    const q = el.filter.value.trim().toLowerCase();
    const items = v[state.tab].filter((u) => !q || u.login.toLowerCase().includes(q));

    // Drop selections that are no longer visible/selectable.
    const selectable = items.filter(canUnfollow);
    const selectableSet = new Set(selectable.map((u) => u.login));
    for (const l of state.selected) if (!selectableSet.has(l)) state.selected.delete(l);

    el.toolbar.hidden = state.tab === 'fans';
    el.selectAll.disabled = selectable.length === 0 || state.busy;
    el.selectAll.checked = selectable.length > 0 && selectable.every((u) => state.selected.has(u.login));
    el.unfollowBtn.disabled = state.selected.size === 0 || state.busy;
    el.unfollowBtn.textContent = state.selected.size ? `Unfollow selected (${state.selected.size})` : 'Unfollow selected';

    el.list.replaceChildren(...items.map(row));
    el.empty.hidden = items.length > 0;
    el.empty.textContent = q ? 'No match.' : emptyText();
  }

  function unfollowedHint() {
    const base = 'People who followed you and then left, detected by comparing scans. ';
    return state.firstScan
      ? base + 'This was your first scan on this browser: come back in a few days to see changes, or set up the daily Action for a full history.'
      : base + (state.lastScan ? `Previous scan: ${fmtDate(state.lastScan)}.` : '');
  }

  function emptyText() {
    if (state.tab === 'notBack') return 'Everyone you follow follows you back. 🎉';
    if (state.tab === 'fans') return 'You follow back all your followers.';
    return 'Nobody unfollowed you since your first scan.';
  }

  function stat(n, label) {
    const d = document.createElement('div');
    d.className = 'stat';
    const b = document.createElement('b');
    b.textContent = n.toLocaleString();
    const s = document.createElement('span');
    s.textContent = label;
    d.append(b, s);
    return d;
  }

  function row(u) {
    const li = document.createElement('li');
    li.className = 'row';
    li.dataset.login = u.login;
    const done = state.unfollowedNow.has(u.login);
    if (done) li.classList.add('done');

    if (state.tab !== 'fans') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('aria-label', `Select ${u.login}`);
      cb.checked = state.selected.has(u.login);
      cb.disabled = !canUnfollow(u) || state.busy;
      cb.addEventListener('change', () => {
        cb.checked ? state.selected.add(u.login) : state.selected.delete(u.login);
        render();
      });
      li.append(cb);
    }

    const img = document.createElement('img');
    img.src = u.avatar_url.includes('?') ? `${u.avatar_url}&s=72` : `${u.avatar_url}?s=72`;
    img.alt = '';
    img.loading = 'lazy';

    const who = document.createElement('div');
    who.className = 'who';
    const a = document.createElement('a');
    a.href = `https://github.com/${encodeURIComponent(u.login)}`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = u.login;
    who.append(a);
    if (u.unfollowedAt) {
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = (u.followedAt ? `Followed ${fmtDate(u.followedAt)} · ` : '')
        + `Unfollowed ${fmtDate(u.unfollowedAt)}`
        + (u.youFollow ? ' · you still follow them' : '');
      who.append(meta);
    }

    li.append(img, who);

    if (done) li.append(tag('unfollowed', 'ok'));
    else if (state.failed.has(u.login)) li.append(tag('failed', 'err'));

    if (state.tab !== 'fans') {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pin';
      pin.textContent = '★';
      const kept = state.keep.has(u.login);
      pin.setAttribute('aria-pressed', String(kept));
      pin.title = kept ? 'Kept: will never be unfollowed. Click to remove.' : 'Keep: never unfollow this account';
      pin.setAttribute('aria-label', pin.title);
      pin.addEventListener('click', () => {
        kept ? state.keep.delete(u.login) : state.keep.add(u.login);
        state.selected.delete(u.login);
        store.set('localStorage', keepKey(state.login), [...state.keep]);
        render();
      });
      li.append(pin);
    }
    return li;
  }

  function tag(text, kind) {
    const s = document.createElement('span');
    s.className = `tag ${kind}`;
    s.textContent = text;
    return s;
  }

  function setStatus(msg, isError = false) {
    el.status.textContent = msg;
    el.status.classList.toggle('error', isError);
  }

  // ---------- actions ----------
  async function analyze(e) {
    e.preventDefault();
    if (state.busy) return;
    const username = el.username.value.trim().replace(/^@/, '');
    const token = el.token.value.trim();
    if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(username)) {
      setStatus('That doesn\'t look like a GitHub username.', true);
      return;
    }

    state.busy = true;
    el.analyze.disabled = true;
    try {
      state.token = token;
      state.tokenOwner = '';
      if (token) {
        setStatus('Checking token…');
        const me = await (await gh('/user')).json();
        state.tokenOwner = me.login;
        store.set('sessionStorage', 'ur:token', token);
      } else {
        store.remove('sessionStorage', 'ur:token');
      }

      const user = await (await gh(`/users/${encodeURIComponent(username)}`)).json();
      state.login = user.login;
      store.set('localStorage', 'ur:lastUser', user.login);

      state.followers = await listAll(`/users/${encodeURIComponent(user.login)}/followers`, 'followers');
      state.following = await listAll(`/users/${encodeURIComponent(user.login)}/following`, 'following');

      const local = updateHistory(user.login, state.followers);
      const repoEvents = await loadRepoHistory(user.login);
      state.events = mergeEvents(local.events, repoEvents);
      state.firstScan = local.firstScan && repoEvents.length === 0;
      state.lastScan = local.lastScan;

      state.keep = new Set(store.get('localStorage', keepKey(user.login), []));
      state.unfollowedNow = new Set();
      state.failed = new Set();
      state.selected = new Set();
      el.filter.value = '';

      let msg = `Analyzed @${user.login}.`;
      if (!token) msg += ' Add a token to unfollow from here.';
      else if (state.tokenOwner.toLowerCase() !== user.login.toLowerCase()) {
        msg += ` The token belongs to @${state.tokenOwner}, so unfollowing is disabled for this account.`;
      }
      setStatus(msg);
      el.results.hidden = false;
    } catch (err) {
      setStatus(err.message || 'Something went wrong.', true);
    } finally {
      state.busy = false;
      el.analyze.disabled = false;
      if (!el.results.hidden) render();
    }
  }

  function canAct() {
    return state.token && state.tokenOwner.toLowerCase() === state.login.toLowerCase();
  }

  function askUnfollow() {
    if (!state.selected.size) return;
    if (!canAct()) {
      setStatus(state.token
        ? `Your token belongs to @${state.tokenOwner}. You can only unfollow from your own account.`
        : 'Paste a token with the Followers permission, then click Analyze again.', true);
      el.token.focus();
      return;
    }
    el.confirmCount.textContent = `${state.selected.size} account${state.selected.size > 1 ? 's' : ''}`;
    el.confirm.returnValue = '';
    el.confirm.showModal();
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function runUnfollow() {
    const queue = [...state.selected];
    state.busy = true;
    state.stop = false;
    el.progress.hidden = false;
    render();

    let done = 0;
    let failed = 0;
    try {
      for (const login of queue) {
        if (state.stop) break;
        el.progressText.textContent = `Unfollowing @${login}… (${done + failed + 1}/${queue.length})`;
        try {
          await gh(`/user/following/${encodeURIComponent(login)}`, { method: 'DELETE' });
          state.unfollowedNow.add(login);
          state.following = state.following.filter((u) => u.login !== login);
          done++;
        } catch (err) {
          failed++;
          state.failed.add(login);
          if (err.status === 401 || err.status === 403 || err.status === 429) {
            setStatus(`Stopped: ${err.message}`, true);
            break;
          }
        }
        state.selected.delete(login);
        render();
        if (!state.stop) await sleep(UNFOLLOW_DELAY_MS);
      }
    } finally {
      state.busy = false;
      el.progress.hidden = true;
      render();
      if (!el.status.classList.contains('error')) {
        setStatus(`Unfollowed ${done} account${done === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}${state.stop ? ' (stopped)' : ''}.`);
      }
    }
  }

  // ---------- wiring ----------
  el.form.addEventListener('submit', analyze);
  for (const t of el.tabs) {
    t.addEventListener('click', () => {
      if (state.busy) return;
      state.tab = t.dataset.tab;
      state.selected.clear();
      render();
    });
  }
  el.filter.addEventListener('input', render);
  el.selectAll.addEventListener('change', () => {
    const v = views()[state.tab];
    const q = el.filter.value.trim().toLowerCase();
    for (const u of v) {
      if (q && !u.login.toLowerCase().includes(q)) continue;
      if (!canUnfollow(u)) continue;
      el.selectAll.checked ? state.selected.add(u.login) : state.selected.delete(u.login);
    }
    render();
  });
  el.unfollowBtn.addEventListener('click', askUnfollow);
  el.confirm.addEventListener('close', () => { if (el.confirm.returnValue === 'ok') runUnfollow(); });
  el.stopBtn.addEventListener('click', () => { state.stop = true; el.progressText.textContent = 'Stopping…'; });

  // Prefill from ?user=, then last user, and the session token.
  const params = new URLSearchParams(location.search);
  el.username.value = params.get('user') || store.get('localStorage', 'ur:lastUser', '');
  el.token.value = store.get('sessionStorage', 'ur:token', '');
})();
