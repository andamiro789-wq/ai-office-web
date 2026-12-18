/* AI 비서실 웹 대시보드
 * - 세션 토큰은 sessionStorage 에만 저장한다.
 * - 401 을 받으면 세션을 지우고 로그인 화면으로 돌아간다.
 * - 비밀값은 이 파일/config.js 어디에도 없다. (Google 클라이언트 ID 와 릴레이 주소만)
 */
(() => {
  'use strict';

  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(cfg.RELAY_BASE_URL || '').trim().replace(/\/+$/, '');
  const CLIENT_ID = String(cfg.GOOGLE_CLIENT_ID || '').trim();

  const OFFICE_POLL_MS = 25000; // 비서실 지시: 25초 폴링
  const CHAT_POLL_MS = 28000;   // 2인 자동 회의: 28초 피드 동기화
  const ROOM_POLL_MS = 8000;    // 셋톡형 그룹 채팅방: 8초 증분 동기화

  const SESSION_KEY = 'ai-office.session';
  const OFFICE_TARGET_KEY = 'ai-office.office-target';
  const CHAT_MODE_KEY = 'ai-office.chat-mode';
  const MEETING_TURNS_KEY = 'ai-office.meeting-turns';
  const HIDDEN_IDS_KEY = 'ai-office.hidden-ids';
  const TURN_OPTIONS = [4, 6, 8];

  // 참여자 이름별 색 테마 (who 자동 구분 · 모르는 이름은 파스텔 해시)
  const ME_THEME = { emoji: '🙂', bg: '#FEE500', ink: '#191919', text: '#191919', solid: '#e6c800', avatar: '#ffe55c' };
  const WHO_ALIASES = { '피클 ai': '피클', '피클ai': '피클', '피클_ai': '피클', '메타 뮤즈': '뮤즈', '메타뮤즈': '뮤즈' };
  const WHO_THEMES = [
    { name: '피클', emoji: '🥒', bg: '#e3f6ee', ink: '#0b6b4f', text: '#123c30', solid: '#14b885', avatar: '#bdebd9' },
    { name: '뮤즈', emoji: '🎭', bg: '#efe9fb', ink: '#55389f', text: '#32265c', solid: '#7c5cd6', avatar: '#dacdf7' },
    { name: '키링', emoji: '🔑', bg: '#e3f3fd', ink: '#0b5e8a', text: '#0f3b52', solid: '#38a4e8', avatar: '#bfe3fa' },
    { name: '부이', emoji: '🎈', bg: '#ffeede', ink: '#9a4a0c', text: '#5a2f08', solid: '#f08a3c', avatar: '#ffd9b8' }
  ];
  const PASTEL_PALETTE = [
    { bg: '#ffe4e6', ink: '#9f1d3b', text: '#5c1226', solid: '#e8608a', avatar: '#ffc9d4' },
    { bg: '#dcfce7', ink: '#166534', text: '#0f3d22', solid: '#34b36b', avatar: '#b6f0cb' },
    { bg: '#fef3c7', ink: '#854d0e', text: '#4d2f08', solid: '#d9a514', avatar: '#fde68a' },
    { bg: '#e0f2fe', ink: '#075985', text: '#0c3a52', solid: '#2f9fe0', avatar: '#bae6fd' },
    { bg: '#f3e8ff', ink: '#6b21a8', text: '#3b1160', solid: '#a855f7', avatar: '#e9d5ff' },
    { bg: '#ccfbf1', ink: '#115e59', text: '#0b3d39', solid: '#14b8a6', avatar: '#99f6e4' }
  ];
  const DEFAULT_ROOM_PARTICIPANTS = ['피클', '뮤즈', '키링', '부이'];
  const ROOM_PLACEHOLDER = '메시지 입력 · 말풍선 탭=인용 답장';

  const state = {
    tab: 'room',
    target: 'pickle',
    chatMode: 'single', // 'single' | 'meeting'
    meetingTurns: 4,
    officeItems: [],
    officeSignature: '',
    ackingIds: new Set(),
    chatItems: [],
    chatSignature: '',
    hiddenIds: new Set(),
    loadingOffice: false,
    loadingChat: false,
    forceScroll: false,
    // 셋톡형 그룹 채팅방
    roomMsgs: [],
    roomRenderedIds: new Set(),
    roomLastId: 0,
    roomParticipants: null,
    roomQuote: null, // { id, who, text }
    roomLoading: false,
    roomEmptyShown: false
  };

  const timers = { room: null, office: null, chat: null };
  let gsiPromise = null;
  let gsiClientReady = false;

  // ---------- 작은 도우미 ----------
  const $ = (id) => document.getElementById(id);
  const isPlaceholder = (value) => !value || /YOUR|PLACEHOLDER/i.test(value);

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  function clockLabel(date = new Date()) {
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function timeLabel(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function speakerOf(source) {
    return source === 'pickle'
      ? { key: 'pickle', name: '피클 AI', avatar: '🥒' }
      : { key: 'muse', name: '메타 뮤즈', avatar: '🎭' };
  }

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  function scrollToBottom(el) {
    el.scrollTop = el.scrollHeight;
  }

  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    const border = textarea.offsetHeight - textarea.clientHeight; // 위아래 테두리 두께
    textarea.style.height = Math.min(textarea.scrollHeight + border, 140) + 'px';
  }

  // ---------- 세션 (sessionStorage 전용) ----------
  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      if (!session || !session.token || !session.expiresAt || Date.now() >= session.expiresAt) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return session;
    } catch (err) {
      return null;
    }
  }

  function writeSession(token, email, expiresIn) {
    sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        token: token,
        email: email || '',
        expiresAt: Date.now() + (Number(expiresIn) || 86400) * 1000
      })
    );
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
  }

  // ---------- API 호출 ----------
  async function api(path, options = {}) {
    const { method = 'GET', body, auth = 'session' } = options;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth === 'session') {
      const session = readSession();
      if (!session) {
        showLogin('다시 로그인해 주세요.');
        throw new ApiError(401, '로그인이 필요해요.');
      }
      headers.Authorization = 'Bearer ' + session.token;
    }

    let res;
    try {
      res = await fetch(RELAY + path, {
        method: method,
        headers: headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store'
      });
    } catch (err) {
      throw new ApiError(0, '릴레이 서버에 연결하지 못했어요. 무료 서버가 깨어나는 중이면 잠시 뒤 다시 시도돼요.');
    }

    if (res.status === 401) {
      if (auth === 'session') {
        clearSession();
        showLogin('세션이 만료됐어요. 다시 로그인해 주세요.');
      }
      throw new ApiError(401, '인증이 필요해요.');
    }
    if (res.status === 429) {
      const retry = res.headers.get('Retry-After');
      throw new ApiError(429, '요청이 너무 잦아요. ' + (retry ? retry + '초 뒤에' : '잠시 뒤에') + ' 다시 시도해 주세요.');
    }

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      data = null;
    }
    if (!res.ok) {
      const detail = data && typeof data === 'object' ? data.detail || data.message : '';
      throw new ApiError(res.status, detail ? String(detail) : '요청을 처리하지 못했어요. (' + res.status + ')');
    }
    return data;
  }

  // ---------- 화면 전환 ----------
  function stopTimers() {
    if (timers.room) {
      clearInterval(timers.room);
      timers.room = null;
    }
    if (timers.office) {
      clearInterval(timers.office);
      timers.office = null;
    }
    if (timers.chat) {
      clearInterval(timers.chat);
      timers.chat = null;
    }
  }

  function showLogin(message) {
    stopTimers();
    $('main-screen').hidden = true;
    $('login-screen').hidden = false;
    $('login-status').textContent = message || '';
    state.officeItems = [];
    state.officeSignature = '';
    state.chatItems = [];
    state.chatSignature = '';
    state.roomMsgs = [];
    state.roomRenderedIds = new Set();
    state.roomLastId = 0;
    state.roomParticipants = null;
    state.roomQuote = null;
    state.roomEmptyShown = false;
    $('room-list').innerHTML = '';
    $('room-presence').innerHTML = '';
    $('room-presence').dataset.sig = '';
    applyRoomQuoteUi();
    initLoginButton();
  }

  function enterApp() {
    const session = readSession();
    if (!session) {
      showLogin('');
      return;
    }
    $('login-screen').hidden = true;
    $('main-screen').hidden = false;
    $('user-email').textContent = session.email || '';
    restoreSettings();
    applyTargetUi();
    applyChatModeUi();
    renderPresence();
    switchTab('room');
  }

  function restoreSettings() {
    const savedTarget = sessionStorage.getItem(OFFICE_TARGET_KEY);
    state.target = savedTarget === 'muse' ? 'muse' : 'pickle';

    const savedMode = sessionStorage.getItem(CHAT_MODE_KEY);
    state.chatMode = savedMode === 'meeting' ? 'meeting' : 'single';

    const savedTurns = Number(sessionStorage.getItem(MEETING_TURNS_KEY));
    state.meetingTurns = TURN_OPTIONS.includes(savedTurns) ? savedTurns : 4;

    try {
      const savedHidden = JSON.parse(sessionStorage.getItem(HIDDEN_IDS_KEY) || '[]');
      state.hiddenIds = new Set(Array.isArray(savedHidden) ? savedHidden.filter((v) => typeof v === 'string') : []);
    } catch (err) {
      state.hiddenIds = new Set();
    }
  }

  function switchTab(tab) {
    if (tab !== 'room' && tab !== 'office' && tab !== 'chat') return;
    state.tab = tab;
    ['room', 'office', 'chat'].forEach((name) => {
      const active = tab === name;
      const btn = $('tab-' + name + '-btn');
      const panel = $('tab-' + name);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      panel.hidden = !active;
    });

    stopTimers();
    if (tab === 'room') {
      syncRoom();
      timers.room = window.setInterval(syncRoom, ROOM_POLL_MS);
    } else if (tab === 'office') {
      loadOffice();
      timers.office = window.setInterval(loadOffice, OFFICE_POLL_MS);
    } else {
      loadChatFeed();
      timers.chat = window.setInterval(loadChatFeed, CHAT_POLL_MS);
    }
  }

  // ---------- 로그인 (Google Identity Services) ----------
  function loadGsi() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve(window.google);
    }
    if (!gsiPromise) {
      gsiPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.onload = () => resolve(window.google);
        script.onerror = () => {
          gsiPromise = null;
          reject(new Error('gsi_load_failed'));
        };
        document.head.appendChild(script);
      });
    }
    return gsiPromise;
  }

  function renderSetupNotice(notice) {
    notice.innerHTML = '';
    const title = document.createElement('p');
    title.className = 'setup-title';
    title.textContent = '설정을 마치면 로그인할 수 있어요';
    notice.appendChild(title);

    const list = document.createElement('ul');
    list.className = 'setup-list';
    const lines = [];
    if (isPlaceholder(CLIENT_ID)) {
      lines.push('config.js · GOOGLE_CLIENT_ID — Google OAuth 웹 클라이언트 ID');
    }
    if (isPlaceholder(RELAY)) {
      lines.push('config.js · RELAY_BASE_URL — Render 에 올린 ai-office-relay 주소');
    }
    lines.push('Render 환경변수 — RELAY_SHARED_KEY, GOOGLE_CLIENT_ID, ALLOWED_EMAILS');
    lines.forEach((line) => {
      const li = document.createElement('li');
      li.textContent = line;
      list.appendChild(li);
    });
    notice.appendChild(list);

    const hint = document.createElement('p');
    hint.className = 'setup-hint';
    hint.textContent = '값을 채운 뒤 이 페이지를 새로고침하면 Google 로그인 버튼이 나타나요.';
    notice.appendChild(hint);
  }

  async function initLoginButton() {
    const notice = $('setup-notice');
    const host = $('google-signin');
    if (isPlaceholder(CLIENT_ID) || isPlaceholder(RELAY)) {
      host.hidden = true;
      notice.hidden = false;
      renderSetupNotice(notice);
      return;
    }
    notice.hidden = true;
    host.hidden = false;
    if (gsiClientReady) return;
    try {
      const google = await loadGsi();
      google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: handleGoogleCredential,
        ux_mode: 'popup',
        auto_select: false
      });
      google.accounts.id.renderButton(host, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        locale: 'ko'
      });
      gsiClientReady = true;
    } catch (err) {
      $('login-status').textContent = 'Google 로그인 버튼을 불러오지 못했어요. 새로고침해 주세요.';
    }
  }

  async function handleGoogleCredential(response) {
    const status = $('login-status');
    status.textContent = '로그인 확인 중…';
    try {
      const res = await fetch(RELAY + '/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: response.credential })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 403) status.textContent = '이 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.';
        else if (res.status === 503) status.textContent = '릴레이 서버에 GOOGLE_CLIENT_ID 가 설정되지 않았어요.';
        else status.textContent = '로그인하지 못했어요. 다시 시도해 주세요.';
        return;
      }
      writeSession(data.token, data.email, data.expires_in);
      status.textContent = '';
      enterApp();
    } catch (err) {
      status.textContent = '릴레이 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
    }
  }

  // ---------- 공통 말풍선 ----------
  function emptyState(icon, title, sub) {
    const box = document.createElement('div');
    box.className = 'empty-state';
    const iconEl = document.createElement('div');
    iconEl.className = 'empty-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    iconEl.textContent = icon;
    const titleEl = document.createElement('div');
    titleEl.className = 'empty-title';
    titleEl.textContent = title;
    const subEl = document.createElement('div');
    subEl.className = 'empty-sub';
    subEl.textContent = sub;
    box.append(iconEl, titleEl, subEl);
    return box;
  }

  function bubbleRow({ side, speaker, text, time, meetingTag }) {
    const row = document.createElement('div');
    row.className = 'bubble-row ' + (side === 'me' ? 'me' : 'ai ' + speaker.key);

    if (side === 'ai') {
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = speaker.avatar;
      row.appendChild(avatar);
    }

    const col = document.createElement('div');
    col.className = 'bubble-col';

    if (side === 'ai') {
      const name = document.createElement('div');
      name.className = 'bubble-name';
      name.textContent = speaker.name;
      col.appendChild(name);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (meetingTag) {
      const tag = document.createElement('div');
      tag.className = 'meeting-tag';
      tag.textContent = meetingTag;
      bubble.appendChild(tag);
    }
    const body = document.createElement('div');
    body.className = 'bubble-text';
    body.textContent = text;
    bubble.appendChild(body);
    col.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'bubble-meta';
    meta.textContent = timeLabel(time);
    col.appendChild(meta);

    row.appendChild(col);
    return row;
  }

  function awaitingBubble(speaker, label, createdAt, meetingTag) {
    const row = document.createElement('div');
    row.className = 'bubble-row ai ' + speaker.key;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = speaker.avatar;
    row.appendChild(avatar);

    const col = document.createElement('div');
    col.className = 'bubble-col';

    const name = document.createElement('div');
    name.className = 'bubble-name';
    name.textContent = speaker.name;
    col.appendChild(name);

    const bubble = document.createElement('div');
    bubble.className = 'bubble bubble-awaiting';
    if (meetingTag) {
      const tag = document.createElement('div');
      tag.className = 'meeting-tag';
      tag.textContent = meetingTag;
      bubble.appendChild(tag);
    }
    const line = document.createElement('div');
    line.className = 'awaiting-line';
    const dots = document.createElement('span');
    dots.className = 'typing-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i += 1) dots.appendChild(document.createElement('i'));
    const text = document.createElement('span');
    text.className = 'awaiting-text';
    text.textContent = label;
    line.append(dots, text);
    bubble.appendChild(line);
    col.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'bubble-meta';
    meta.textContent = timeLabel(createdAt);
    col.appendChild(meta);

    row.appendChild(col);
    return row;
  }

  // ---------- 탭 1: 셋톡형 다인 그룹 채팅방 ----------
  function normWho(who) {
    return String(who || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/^@/, '');
  }

  function whoTheme(who, senderType) {
    if (senderType === 'human') {
      return Object.assign({ key: 'me' }, ME_THEME);
    }
    const raw = String(who || '').trim().replace(/^@/, '');
    let key = normWho(raw);
    key = WHO_ALIASES[key] || key;
    for (const theme of WHO_THEMES) {
      if (normWho(theme.name) === key) {
        return Object.assign({ key: 'who-' + key }, theme, { name: raw || theme.name });
      }
    }
    // 모르는 이름은 이름 해시로 파스텔 색을 자동 배정한다
    let hash = 0;
    for (const ch of key || 'ai') hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    const palette = PASTEL_PALETTE[hash % PASTEL_PALETTE.length];
    return Object.assign({ key: 'who-custom', name: raw || 'AI', emoji: raw ? Array.from(raw)[0] : '✨' }, palette);
  }

  function applyWhoVars(el, theme) {
    el.style.setProperty('--who-bg', theme.bg);
    el.style.setProperty('--who-ink', theme.ink);
    el.style.setProperty('--who-text', theme.text);
    el.style.setProperty('--who-solid', theme.solid);
    el.style.setProperty('--who-avatar', theme.avatar);
  }

  function excerpt(text, max) {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(flat);
    return chars.length > max ? chars.slice(0, max).join('') + '…' : flat;
  }

  function renderPresence() {
    const host = $('room-presence');
    const agents =
      state.roomParticipants && state.roomParticipants.length
        ? state.roomParticipants
        : DEFAULT_ROOM_PARTICIPANTS;
    const names = ['나'].concat(agents);
    const sig = JSON.stringify(names);
    if (host.dataset.sig === sig && host.childElementCount) return;
    host.dataset.sig = sig;
    host.innerHTML = '';
    names.forEach((name) => {
      const theme = whoTheme(name, name === '나' ? 'human' : 'ai');
      const chip = document.createElement('span');
      chip.className = 'presence-chip';
      applyWhoVars(chip, theme);
      const dot = document.createElement('span');
      dot.className = 'presence-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = theme.emoji || name.slice(0, 1);
      const label = document.createElement('span');
      label.textContent = name;
      chip.append(dot, label);
      host.appendChild(chip);
    });
  }

  function roomRow(msg) {
    const isMe = msg.sender_type === 'human';
    const theme = whoTheme(msg.who, msg.sender_type);
    const row = document.createElement('div');
    row.className = 'room-row ' + (isMe ? 'me' : 'ai');
    row.dataset.msgId = String(msg.id);
    applyWhoVars(row, theme);

    if (!isMe) {
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = theme.emoji || '✨';
      row.appendChild(avatar);
    }

    const col = document.createElement('div');
    col.className = 'bubble-col';

    if (!isMe || (msg.who && msg.who !== '나')) {
      const name = document.createElement('div');
      name.className = 'bubble-name';
      name.textContent = msg.who || (isMe ? '나' : 'AI');
      col.appendChild(name);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble room-bubble';
    bubble.dataset.msgId = String(msg.id);
    bubble.setAttribute('role', 'button');
    bubble.tabIndex = 0;
    bubble.title = '탭해서 인용 답장';
    bubble.setAttribute('aria-label', (msg.who || 'AI') + '의 메시지에 인용 답장');

    if (msg.reply_to != null) {
      const quoted = state.roomMsgs.find((m) => Number(m.id) === Number(msg.reply_to));
      const line = document.createElement('div');
      line.className = 'quote-line';
      line.textContent = quoted
        ? '↳ ' + (quoted.who || 'AI') + ' · ' + excerpt(quoted.text, 46)
        : '↳ 메시지 #' + msg.reply_to;
      bubble.appendChild(line);
    }

    const body = document.createElement('div');
    body.className = 'bubble-text';
    body.textContent = msg.text;
    bubble.appendChild(body);
    col.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'bubble-meta';
    meta.textContent = timeLabel(msg.ts) + ' · ↳ 인용';
    col.appendChild(meta);

    row.appendChild(col);
    return row;
  }

  function appendRoomMsgs(msgs, opts = {}) {
    const list = $('room-list');
    const fresh = (Array.isArray(msgs) ? msgs : [])
      .filter((m) => m && Number.isFinite(Number(m.id)) && !state.roomRenderedIds.has(Number(m.id)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    if (!fresh.length) return 0;

    const nearBottom = isNearBottom(list);
    const firstBatch = state.roomRenderedIds.size === 0;
    const empty = list.querySelector('.empty-state');
    if (empty) empty.remove();
    state.roomEmptyShown = false;

    const frag = document.createDocumentFragment();
    fresh.forEach((msg) => {
      const id = Number(msg.id);
      state.roomRenderedIds.add(id);
      state.roomMsgs.push(msg);
      state.roomLastId = Math.max(state.roomLastId, id);
      const row = roomRow(msg);
      if (!firstBatch) row.classList.add('bubble-in');
      frag.appendChild(row);
    });
    state.roomMsgs.sort((a, b) => Number(a.id) - Number(b.id));
    list.appendChild(frag);
    if (opts.scroll || firstBatch || nearBottom) scrollToBottom(list);
    return fresh.length;
  }

  function resetRoomView() {
    state.roomMsgs = [];
    state.roomRenderedIds = new Set();
    state.roomLastId = 0;
    state.roomQuote = null;
    state.roomEmptyShown = false;
    $('room-list').innerHTML = '';
    applyRoomQuoteUi();
  }

  function applyRoomQuoteUi() {
    const bar = $('room-quote');
    const q = state.roomQuote;
    const input = $('room-input');
    if (!q) {
      bar.hidden = true;
      $('room-quote-text').textContent = '';
      input.placeholder = ROOM_PLACEHOLDER;
    } else {
      bar.hidden = false;
      $('room-quote-text').textContent =
        '↳ ' + (q.who || 'AI') + '에게 인용 답장 · “' + excerpt(q.text, 48) + '”';
      input.placeholder = (q.who || 'AI') + '에게 답장';
    }
    document.querySelectorAll('#room-list .room-bubble').forEach((el) => {
      el.classList.toggle('quoted', Boolean(q) && Number(el.dataset.msgId) === Number(q.id));
    });
  }

  function setRoomQuote(msg) {
    if (!msg) {
      state.roomQuote = null;
    } else if (state.roomQuote && Number(state.roomQuote.id) === Number(msg.id)) {
      state.roomQuote = null; // 같은 말풍선을 다시 탭하면 취소
    } else {
      state.roomQuote = { id: Number(msg.id), who: msg.who || 'AI', text: msg.text || '' };
    }
    applyRoomQuoteUi();
  }

  function insertRoomMention(token) {
    const input = $('room-input');
    const value = input.value;
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before && !/\s$/.test(before) ? ' ' : '';
    const insertion = prefix + token + ' ';
    input.value = before + insertion + after;
    const caret = before.length + insertion.length;
    input.focus({ preventScroll: true });
    try {
      input.setSelectionRange(caret, caret);
    } catch (err) {
      /* 커서 위치를 못 옮겨도 입력값은 들어간다 */
    }
    autoGrow(input);
  }

  async function syncRoom() {
    if (state.roomLoading) return;
    state.roomLoading = true;
    try {
      const data = await api('/api/room/msgs?since=' + encodeURIComponent(String(state.roomLastId)));
      if (Array.isArray(data.participants)) {
        state.roomParticipants = data.participants;
        renderPresence();
      }
      // 무료 인스턴스 재시작 등으로 서버 상태가 비었으면 처음부터 다시 받는다
      if (typeof data.last_id === 'number' && data.last_id < state.roomLastId) {
        resetRoomView();
        state.roomLoading = false;
        return syncRoom();
      }
      appendRoomMsgs(data.msgs || []);
      if (typeof data.last_id === 'number' && data.last_id > state.roomLastId) {
        state.roomLastId = data.last_id;
      }
      const list = $('room-list');
      if (!state.roomMsgs.length && !list.childElementCount && !state.roomEmptyShown) {
        list.appendChild(
          emptyState(
            '💬',
            '아직 그룹 채팅이 없어요',
            '아래에 첫 메시지를 보내 보세요. 멘션 칩으로 @all · @피클 을 바로 넣을 수 있어요.'
          )
        );
        state.roomEmptyShown = true;
      }
      $('room-sync-info').textContent = '마지막 동기화 ' + clockLabel() + ' · 8초마다 새 메시지를 확인해요';
      if ($('room-status').dataset.kind === 'error') {
        $('room-status').textContent = '';
        $('room-status').dataset.kind = '';
      }
    } catch (err) {
      $('room-sync-info').textContent = err.message || '동기화하지 못했어요.';
    } finally {
      state.roomLoading = false;
    }
  }

  function bindRoom() {
    document.querySelectorAll('.mention-chip').forEach((chip) => {
      const token = chip.dataset.mention || '';
      const who = token.replace(/^@/, '');
      if (who.toLowerCase() === 'all') {
        chip.style.setProperty('--who-bg', '#eef4ff');
        chip.style.setProperty('--who-solid', '#b9d2ff');
        chip.style.setProperty('--who-ink', '#1d4ed8');
      } else {
        applyWhoVars(chip, whoTheme(who, 'ai'));
      }
      chip.addEventListener('click', () => insertRoomMention(token));
    });

    $('room-quote-cancel').addEventListener('click', () => setRoomQuote(null));

    const input = $('room-input');
    input.addEventListener('input', () => autoGrow(input));
    bindEnterToSend(input, $('room-form'));

    // 말풍선 클릭/탭 → 인용 답장 모드 (다시 탭하면 취소)
    $('room-list').addEventListener('click', (event) => {
      const bubble = event.target.closest('.room-bubble');
      if (!bubble) return;
      const id = Number(bubble.dataset.msgId);
      const msg = state.roomMsgs.find((m) => Number(m.id) === id);
      if (msg) setRoomQuote(msg);
    });
    $('room-list').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const bubble = event.target.closest('.room-bubble');
      if (!bubble) return;
      event.preventDefault();
      const id = Number(bubble.dataset.msgId);
      const msg = state.roomMsgs.find((m) => Number(m.id) === id);
      if (msg) setRoomQuote(msg);
    });

    $('room-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      const sendBtn = $('room-send');
      if (sendBtn.disabled) return;
      sendBtn.disabled = true;
      const quote = state.roomQuote;
      try {
        const data = await api('/api/room/send', {
          method: 'POST',
          body: { text: text, reply_to: quote ? quote.id : null }
        });
        input.value = '';
        autoGrow(input);
        if (data && data.msg) {
          appendRoomMsgs([data.msg], { scroll: true });
        }
        setRoomQuote(null);
        $('room-status').textContent = quote
          ? quote.who + '에게 인용 답장을 보냈어요'
          : '보냈어요 · 8초마다 새 메시지를 확인해요';
        $('room-status').dataset.kind = 'done';
      } catch (err) {
        $('room-status').textContent = err.message || '보내지 못했어요.';
        $('room-status').dataset.kind = 'error';
      } finally {
        sendBtn.disabled = false;
      }
    });
  }

  // ---------- 탭 2: 비서실 지시 ----------
  function applyTargetUi() {
    document.querySelectorAll('.target-btn').forEach((btn) => {
      const active = btn.dataset.target === state.target;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    $('office-input').placeholder =
      state.target === 'muse' ? '메타 뮤즈에게 질문할 내용' : '피클 AI에게 지시할 내용';
  }

  function isOfficeItem(item) {
    return Boolean(item) && !item.meeting_id && (item.source === 'web' || item.source === 'pickle');
  }

  function officeSignatureOf(items) {
    return JSON.stringify(items.map((it) => [it.id, it.status, it.reply, it.acked]));
  }

  async function loadOffice() {
    if (state.loadingOffice) return;
    state.loadingOffice = true;
    try {
      const data = await api('/api/muse-chat/replies?include_pending=true&limit=100');
      const items = (data.items || [])
        .filter(isOfficeItem)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      state.officeItems = items;
      renderOffice();
      ackDisplayedOffice();
      $('office-status').textContent = '마지막 확인 ' + clockLabel() + ' · 25초마다 새 답변을 확인해요';
    } catch (err) {
      $('office-status').textContent = err.message || '불러오지 못했어요.';
    } finally {
      state.loadingOffice = false;
    }
  }

  function renderOffice() {
    const list = $('office-list');
    const signature = officeSignatureOf(state.officeItems);
    if (signature === state.officeSignature) return;

    const nearBottom = isNearBottom(list);
    const firstRender = list.childElementCount === 0;
    state.officeSignature = signature;
    list.innerHTML = '';

    if (!state.officeItems.length) {
      list.appendChild(
        emptyState('📋', '아직 보낸 지시가 없어요', '아래에서 대상을 고르고 첫 질문을 보내 보세요.')
      );
      return;
    }

    const frag = document.createDocumentFragment();
    state.officeItems.forEach((item) => {
      frag.appendChild(bubbleRow({ side: 'me', text: item.message, time: item.created_at }));
      const who = speakerOf(item.source);
      if (item.status === 'done' && item.reply) {
        frag.appendChild(bubbleRow({ side: 'ai', speaker: who, text: item.reply, time: item.replied_at }));
      } else {
        frag.appendChild(awaitingBubble(who, '답변을 기다리고 있어요', item.created_at));
      }
    });
    list.appendChild(frag);

    if (firstRender || nearBottom) scrollToBottom(list);
  }

  function ackDisplayedOffice() {
    // 화면에 띄운 순간 즉시 ack (탭이 보이고 문서가 보일 때만)
    if (state.tab !== 'office' || document.visibilityState !== 'visible') return;
    const ids = state.officeItems
      .filter((it) => it.status === 'done' && it.reply && !it.acked && !state.ackingIds.has(it.id))
      .map((it) => it.id);
    if (!ids.length) return;
    ids.forEach((id) => state.ackingIds.add(id));
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
      .then(() => {
        state.officeItems.forEach((it) => {
          if (ids.includes(it.id)) it.acked = true;
        });
        // 로컬 표시와 서버 상태를 맞춰 불필요한 재렌더를 막는다
        state.officeSignature = officeSignatureOf(state.officeItems);
      })
      .catch(() => {
        /* ack 실패는 다음 폴링에서 다시 시도한다 */
      })
      .finally(() => {
        ids.forEach((id) => state.ackingIds.delete(id));
      });
  }

  function bindOffice() {
    document.querySelectorAll('.target-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.target = btn.dataset.target === 'muse' ? 'muse' : 'pickle';
        sessionStorage.setItem(OFFICE_TARGET_KEY, state.target);
        applyTargetUi();
      });
    });

    const input = $('office-input');
    input.addEventListener('input', () => autoGrow(input));
    bindEnterToSend(input, $('office-form'));

    $('office-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      const sendBtn = $('office-send');
      if (sendBtn.disabled) return;
      sendBtn.disabled = true;
      try {
        const data = await api('/api/muse-chat/send', {
          method: 'POST',
          body: { message: text, target: state.target, room: 'office', meeting_turns: 1 }
        });
        input.value = '';
        autoGrow(input);
        if (data && data.item) {
          state.officeItems.push(data.item);
          state.officeItems.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
          renderOffice();
          scrollToBottom($('office-list'));
        }
        const who = state.target === 'muse' ? '메타 뮤즈' : '피클 AI';
        $('office-status').textContent = who + '에게 전달했어요 · 25초마다 새 답변을 확인해요';
      } catch (err) {
        $('office-status').textContent = err.message || '보내지 못했어요.';
      } finally {
        sendBtn.disabled = false;
      }
    });
  }

  // ---------- 탭 2: 에이전트 채팅방 ----------
  function isMeetingItem(item) {
    return Boolean(item && item.meeting_id && item.max_turns >= 2 && item.turn_index);
  }

  function stripMeetingHeader(message) {
    return String(message || '')
      .replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, '')
      .split(/\r?\n/)[0]
      .trim();
  }

  function applyChatModeUi() {
    const single = $('mode-single');
    const meeting = $('mode-meeting');
    single.classList.toggle('active', state.chatMode === 'single');
    meeting.classList.toggle('active', state.chatMode === 'meeting');
    single.setAttribute('aria-checked', String(state.chatMode === 'single'));
    meeting.setAttribute('aria-checked', String(state.chatMode === 'meeting'));

    $('turn-pills').hidden = state.chatMode !== 'meeting';
    document.querySelectorAll('.turn-pills .pill').forEach((pill) => {
      const active = Number(pill.dataset.turns) === state.meetingTurns;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-checked', String(active));
    });

    const hint = $('chat-hint');
    const input = $('chat-input');
    if (state.chatMode === 'single') {
      hint.textContent = '💬 1회 질문 · 메타 뮤즈가 한 번 답해요';
      input.placeholder = '메타 뮤즈에게 1회 질문';
    } else {
      const turns = state.meetingTurns;
      hint.textContent =
        turns === 4
          ? '🤝 자동 회의 4턴 · 뮤즈 → 피클 → 뮤즈 → 피클'
          : '🤝 자동 회의 ' + turns + '턴 · 뮤즈 → 피클 순서로 번갈아 답해요';
      input.placeholder = turns + '턴 회의 주제를 입력하세요';
    }
  }

  function setChatMode(mode) {
    state.chatMode = mode === 'meeting' ? 'meeting' : 'single';
    sessionStorage.setItem(CHAT_MODE_KEY, state.chatMode);
    applyChatModeUi();
  }

  function persistHiddenIds() {
    try {
      sessionStorage.setItem(HIDDEN_IDS_KEY, JSON.stringify(Array.from(state.hiddenIds)));
    } catch (err) {
      /* 저장 실패해도 화면 정리는 계속 */
    }
  }

  function chatSignatureOf(items, visible) {
    return JSON.stringify([
      items.length,
      visible.map((it) => [it.id, it.status, it.reply]),
      state.hiddenIds.size
    ]);
  }

  async function loadChatFeed() {
    if (state.loadingChat) return;
    state.loadingChat = true;
    try {
      const data = await api('/api/agent-chat/feed');
      const items = (data.items || [])
        .slice()
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      state.chatItems = items;
      renderChat(state.forceScroll);
      state.forceScroll = false;
      $('chat-sync-info').textContent = '마지막 동기화 ' + clockLabel() + ' · 28초마다';
    } catch (err) {
      $('chat-sync-info').textContent = err.message || '동기화하지 못했어요.';
    } finally {
      state.loadingChat = false;
    }
  }

  function chatItemNodes(item) {
    const nodes = [];
    const meeting = isMeetingItem(item);
    const turnTag = meeting ? '회의 ' + item.turn_index + '/' + item.max_turns : '';
    const speaker = speakerOf(item.source);

    if (meeting && item.turn_index >= 2) {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지로 접는다 (펼치기 없음)
      const badge = document.createElement('div');
      badge.className = 'relay-badge';
      const stateText = item.status === 'done' ? '전달 완료' : '전달 중';
      badge.textContent =
        '🤝 회의 ' + item.turn_index + '/' + item.max_turns + ' · ' + speaker.name + '에게 ' + stateText;
      nodes.push(badge);
    } else {
      // 내가 보낸 주제/질문 (오른쪽 노랑) · 1턴 머리말은 떼고 주제 원문만 보여 준다
      const text = meeting ? item.topic || stripMeetingHeader(item.message) : item.message;
      nodes.push(bubbleRow({ side: 'me', text: text, time: item.created_at, meetingTag: turnTag }));
    }

    if (item.status === 'done' && item.reply) {
      nodes.push(bubbleRow({ side: 'ai', speaker: speaker, text: item.reply, time: item.replied_at, meetingTag: turnTag }));
    } else {
      nodes.push(
        awaitingBubble(
          speaker,
          meeting ? '다음 답변을 작성하고 있어요' : '답변을 작성하고 있어요',
          item.created_at,
          turnTag
        )
      );
    }
    return nodes;
  }

  function updateChatStatus() {
    const el = $('chat-status');
    const items = state.chatItems;
    if (!items.length) {
      el.textContent = '새 메시지를 28초마다 확인해요';
      el.dataset.kind = 'idle';
      return;
    }
    const pending = items.find((it) => it.status === 'pending');
    if (pending) {
      const speaker = speakerOf(pending.source);
      const meeting = isMeetingItem(pending);
      el.textContent =
        (meeting ? '🤝 회의 ' + pending.turn_index + '/' + pending.max_turns + ' · ' : '') +
        '다음 답변을 기다려요 · ' + speaker.name;
      el.dataset.kind = 'pending';
      return;
    }
    const last = items[items.length - 1];
    if (isMeetingItem(last) && last.turns_left === 0) {
      el.textContent = '✅ 회의가 끝났어요 · 회의 ' + last.turn_index + '/' + last.max_turns;
    } else {
      el.textContent = '✅ 답변이 도착했어요';
    }
    el.dataset.kind = 'done';
  }

  function updateTidyButtons() {
    $('undo-tidy-btn').hidden = state.hiddenIds.size === 0;
    $('tidy-btn').disabled = state.chatItems.length === 0;
  }

  function renderChat(forceScroll) {
    const feed = $('chat-feed');
    const visible = state.chatItems.filter((it) => !state.hiddenIds.has(it.id));
    const signature = chatSignatureOf(state.chatItems, visible);
    updateTidyButtons();
    if (signature === state.chatSignature) {
      updateChatStatus();
      return;
    }

    const nearBottom = isNearBottom(feed);
    const firstRender = feed.childElementCount === 0;
    state.chatSignature = signature;
    feed.innerHTML = '';

    if (!state.chatItems.length) {
      feed.appendChild(emptyState('💬', '아직 대화가 없어요', '아래에서 회의 주제나 질문을 보내 보세요.'));
    } else if (!visible.length) {
      feed.appendChild(
        emptyState('🧹', '화면을 정리했어요', '서버 기록은 그대로예요. 새 메시지가 오면 여기에 나타나고, “되돌리기”로 다시 볼 수 있어요.')
      );
    } else {
      const frag = document.createDocumentFragment();
      visible.forEach((item) => {
        chatItemNodes(item).forEach((node) => frag.appendChild(node));
      });
      feed.appendChild(frag);
    }

    updateChatStatus();
    updateTidyButtons();
    if (forceScroll || firstRender || nearBottom) scrollToBottom(feed);
  }

  function tidyChat() {
    if (!state.chatItems.length) return;
    state.chatItems.forEach((it) => state.hiddenIds.add(it.id));
    persistHiddenIds();
    renderChat(true);
  }

  function undoTidy() {
    state.hiddenIds.clear();
    persistHiddenIds();
    renderChat(true);
    loadChatFeed();
  }

  function bindChat() {
    $('mode-single').addEventListener('click', () => setChatMode('single'));
    $('mode-meeting').addEventListener('click', () => setChatMode('meeting'));
    document.querySelectorAll('.turn-pills .pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const turns = Number(pill.dataset.turns);
        if (!TURN_OPTIONS.includes(turns)) return;
        state.meetingTurns = turns;
        sessionStorage.setItem(MEETING_TURNS_KEY, String(turns));
        applyChatModeUi();
      });
    });

    $('tidy-btn').addEventListener('click', tidyChat);
    $('undo-tidy-btn').addEventListener('click', undoTidy);

    const input = $('chat-input');
    input.addEventListener('input', () => autoGrow(input));
    bindEnterToSend(input, $('chat-form'));

    $('chat-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      const sendBtn = $('chat-send');
      if (sendBtn.disabled) return;
      sendBtn.disabled = true;
      const meetingTurns = state.chatMode === 'meeting' ? state.meetingTurns : 1;
      try {
        const data = await api('/api/muse-chat/send', {
          method: 'POST',
          body: { message: text, room: 'agent', meeting_turns: meetingTurns }
        });
        input.value = '';
        autoGrow(input);
        if (data && data.item) {
          // 새 메시지는 정리 상태에서도 보이게 한다
          state.hiddenIds.delete(data.item.id);
          persistHiddenIds();
          state.chatItems.push(data.item);
          state.chatItems.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
          renderChat(true);
        }
      } catch (err) {
        $('chat-status').textContent = err.message || '보내지 못했어요.';
        $('chat-status').dataset.kind = 'error';
      } finally {
        sendBtn.disabled = false;
      }
    });
  }

  // ---------- 공통 바인딩 ----------
  function bindEnterToSend(textarea, form) {
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    });
  }

  function bindTabs() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
  }

  function bindCommon() {
    $('logout-btn').addEventListener('click', () => {
      clearSession();
      if (window.google && window.google.accounts && window.google.accounts.id) {
        try {
          window.google.accounts.id.disableAutoSelect();
        } catch (err) {
          /* 무시 */
        }
      }
      showLogin('로그아웃했어요.');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if ($('main-screen').hidden) return;
      if (state.tab === 'room') syncRoom();
      else if (state.tab === 'office') loadOffice();
      else loadChatFeed();
    });
  }

  function init() {
    bindTabs();
    bindRoom();
    bindOffice();
    bindChat();
    bindCommon();
    if (readSession()) enterApp();
    else showLogin('');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
