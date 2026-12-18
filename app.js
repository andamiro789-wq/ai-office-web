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
  const CHAT_POLL_MS = 28000;   // 에이전트 채팅방: 28초 피드 동기화

  const SESSION_KEY = 'ai-office.session';
  const OFFICE_TARGET_KEY = 'ai-office.office-target';
  const CHAT_MODE_KEY = 'ai-office.chat-mode';
  const MEETING_TURNS_KEY = 'ai-office.meeting-turns';
  const HIDDEN_IDS_KEY = 'ai-office.hidden-ids';
  const TURN_OPTIONS = [4, 6, 8];

  const state = {
    tab: 'office',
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
    forceScroll: false
  };

  const timers = { office: null, chat: null };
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
    switchTab('office');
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
    if (tab !== 'office' && tab !== 'chat') return;
    state.tab = tab;
    $('tab-office-btn').classList.toggle('active', tab === 'office');
    $('tab-chat-btn').classList.toggle('active', tab === 'chat');
    $('tab-office-btn').setAttribute('aria-selected', String(tab === 'office'));
    $('tab-chat-btn').setAttribute('aria-selected', String(tab === 'chat'));
    $('tab-office').hidden = tab !== 'office';
    $('tab-chat').hidden = tab !== 'chat';

    stopTimers();
    if (tab === 'office') {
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

  // ---------- 탭 1: 비서실 지시 ----------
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
      if (state.tab === 'office') loadOffice();
      else loadChatFeed();
    });
  }

  function init() {
    bindTabs();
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
