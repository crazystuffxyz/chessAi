(() => {
  if (window.chessAIFunctions && typeof window.chessAIFunctions.destroy === 'function') {
    window.chessAIFunctions.destroy();
  }

  const BASE_WS_URL = 'ws://localhost:8080';
  const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  const CLOCK_TEXT_RE = /^(?:\d{1,2}:\d{2}(?::\d{2})?(?:\.\d)?|\d{1,2}\.\d)$/;
  const TC_PRESETS = {
    bullet: { label: 'Bullet (1+0)', tc: 'bullet', base: 60, inc: 0 },
    bullet_2_1: { label: 'Bullet (2+1)', tc: 'bullet', base: 120, inc: 1 },
    blitz: { label: 'Blitz (3+0)', tc: 'blitz', base: 180, inc: 0 },
    blitz_5_0: { label: 'Blitz (5+0)', tc: 'blitz', base: 300, inc: 0 },
    rapid: { label: 'Rapid (10+0)', tc: 'rapid', base: 600, inc: 0 },
    rapid_15_10: { label: 'Rapid (15+10)', tc: 'rapid', base: 900, inc: 10 }
  };

  const state = {
    autoMovePiece: false,
    autoRun: false,
    delay: 0.2,
    depth: 10,
    botType: 'human',
    targetElo: 1500,
    timeControl: 'blitz',
    socket: null,
    isThinking: false,
    canGo: true,
    reconnectAttempts: 0,
    reconnectTimer: null,
    runTimer: null,
    pollTimer: null,
    hlTimer: null,
    clockEl: null,
    oppClockEl: null,
    lastRequestedFen: null,
    lastPlacement: null,
    lastTurnWasMine: false,
    ourTurnStartTs: 0,
    oppTurnStartMs: 0,
    lastOppThinkMs: 0,
    oppTotalUsedMs: 0,
    destroyed: false
  };

  const ui = {};
  const styleEl = document.createElement('style');
  styleEl.dataset.aiStyle = '1';
  styleEl.textContent = `
    #aiPanel {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      margin-top: 8px;
      background: #1e2329;
      color: #e6edf3;
      border: 1px solid #3b4450;
      border-radius: 6px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 13px;
      line-height: 1.4;
    }
    #aiPanel * { box-sizing: border-box; }
    .aiRow { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .aiField { display: flex; flex-direction: column; gap: 4px; flex: 1 1 120px; min-width: 0; }
    .aiField label { color: #9aa7b6; font-size: 12px; }
    .aiControl {
      width: 100%;
      min-height: 36px;
      padding: 6px 8px;
      background: #272e36;
      color: #e6edf3;
      border: 1px solid #3b4450;
      border-radius: 4px;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    .aiControl:focus-visible, .aiBtn:focus-visible, .aiCheck input:focus-visible {
      outline: 2px solid #58a6ff;
      outline-offset: 2px;
    }
    .aiCheck { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; cursor: pointer; color: #e6edf3; }
    .aiCheck input { width: 16px; height: 16px; accent-color: #266b40; margin: 0; }
    .aiStatus {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      background: #161b20;
      border: 1px solid #2d353e;
      border-radius: 4px;
      color: #9aa7b6;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      min-height: 32px;
    }
    .aiSpin {
      width: 14px;
      height: 14px;
      flex: 0 0 14px;
      border: 2px solid #3b4450;
      border-top-color: #e6edf3;
      border-radius: 50%;
      animation: aiRotate 0.75s linear infinite;
      opacity: 0;
      transition: opacity 150ms ease-out;
    }
    .aiSpin.on { opacity: 1; }
    .aiBtn {
      min-height: 40px;
      padding: 8px 14px;
      background: #266b40;
      color: #f1f5f9;
      border: 1px solid #2f7d4c;
      border-radius: 4px;
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition: background-color 150ms ease-out;
    }
    .aiBtn:hover { background: #215d37; }
    .aiBtn:active { background: #1a4d2e; }
    .aiHidden { display: none; }
    @keyframes aiRotate { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .aiSpin { animation: none; }
      .aiBtn, .aiSpin { transition: none; }
    }
  `;

  function setStatus(text) {
    if (ui.statusText) ui.statusText.textContent = text;
  }

  function setThinking(flag) {
    state.isThinking = flag;
    if (ui.spinner) ui.spinner.classList.toggle('on', flag);
  }

  function formatMs(ms) {
    const s = Math.max(0, Math.round(ms / 100) / 10);
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  function parseClockMs(raw) {
    if (!raw) return null;
    const t = raw.trim();
    if (!CLOCK_TEXT_RE.test(t)) return null;
    const hms = t.match(/^(\d{1,2}):(\d{2}):(\d{2}(?:\.\d)?)$/);
    if (hms) return (Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3])) * 1000;
    const ms = t.match(/^(\d{1,2}):(\d{2}(?:\.\d)?)$/);
    if (ms) return (Number(ms[1]) * 60 + Number(ms[2])) * 1000;
    const sec = t.match(/^(\d{1,2}\.\d)$/);
    return sec ? Number(sec[1]) * 1000 : null;
  }

  function findClockEl(isTop) {
    const cached = isTop ? state.oppClockEl : state.clockEl;
    if (cached && cached.isConnected && parseClockMs(cached.textContent) !== null) return cached;

    const board = document.querySelector('wc-chess-board');
    const game = board && board.game ? board.game : null;
    const myColor = game ? game.getPlayingAs() : 1;
    const colorCls = isTop
      ? (myColor === 1 ? '.clock-black' : '.clock-white')
      : (myColor === 1 ? '.clock-white' : '.clock-black');
    const pos = isTop ? 'top' : 'bottom';
    const selectors = [
      `.clock-${pos} .clock-time-monospace`,
      `.clock-${pos} [data-cy="clock-time"]`,
      `[data-cy="clock-${pos}"]`,
      `.board-layout-${pos} .clock-time-monospace`,
      `.board-layout-${pos} .clock-component`,
      `.board-layout-${pos} [role="timer"]`,
      `${colorCls} .clock-time-monospace`,
      colorCls
    ];
    const other = isTop ? state.clockEl : state.oppClockEl;

    for (let i = 0; i < selectors.length; i++) {
      const el = document.querySelector(selectors[i]);
      if (el && el !== other && parseClockMs(el.textContent) !== null) {
        if (isTop) state.oppClockEl = el;
        else state.clockEl = el;
        return el;
      }
    }

    if (!board) return null;
    const br = board.getBoundingClientRect();
    const midY = br.top + br.height * 0.5;
    const cands = document.querySelectorAll('[role="timer"], [class*="clock"], [id*="clock"], [data-cy*="clock"]');
    let best = null;
    let bestY = isTop ? Infinity : -Infinity;
    for (let i = 0; i < cands.length; i++) {
      const el = cands[i];
      if (el === other || el.children.length > 0) continue;
      if (parseClockMs(el.textContent) === null) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (isTop ? (r.bottom <= midY && r.top < bestY) : (r.top >= midY && r.top > bestY)) {
        bestY = r.top;
        best = el;
      }
    }
    if (isTop) state.oppClockEl = best;
    else state.clockEl = best;
    return best;
  }

  function readClockMs(isTop) {
    const el = findClockEl(isTop);
    return el ? parseClockMs(el.textContent) : null;
  }

  function getBoardGame() {
    const board = document.querySelector('wc-chess-board');
    return board && board.game ? board.game : null;
  }

  function clearHighlights() {
    if (state.hlTimer) {
      clearTimeout(state.hlTimer);
      state.hlTimer = null;
    }
    const old = document.querySelectorAll('[data-ai-highlight="1"]');
    for (let i = 0; i < old.length; i++) old[i].remove();
  }

  function sqToNum(sq) {
    return `${sq.charCodeAt(0) - 96}${sq[1]}`;
  }

  function highlightMove(uci) {
    if (!uci || uci.length < 4) return;
    clearHighlights();
    const board = document.querySelector('wc-chess-board');
    if (!board) return;
    const anchor = board.querySelector('.element-pool');
    const fromNode = document.createElement('div');
    const toNode = document.createElement('div');
    fromNode.className = `highlight square-${sqToNum(uci.slice(0, 2))}`;
    toNode.className = `highlight square-${sqToNum(uci.slice(2, 4))}`;
    fromNode.dataset.aiHighlight = '1';
    toNode.dataset.aiHighlight = '1';
    fromNode.style.cssText = 'background-color:#1e293b;opacity:0.7;';
    toNode.style.cssText = 'background-color:#266b40;opacity:0.72;';

    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(fromNode, anchor.nextSibling);
      anchor.parentNode.insertBefore(toNode, anchor.nextSibling);
    } else {
      board.appendChild(fromNode);
      board.appendChild(toNode);
    }
    state.hlTimer = setTimeout(clearHighlights, 1800);
  }

  function movePiece(uci) {
    const game = getBoardGame();
    if (!game || !uci || uci.length < 4) return;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promo = uci.length >= 5 ? uci[4] : null;
    const legal = game.getLegalMoves();
    for (let i = 0; i < legal.length; i++) {
      const m = legal[i];
      if (m.from === from && m.to === to && (!promo || !m.promotion || m.promotion === promo)) {
        game.move({ ...m, promotion: promo || m.promotion || 'q', animate: false, userGenerated: true });
        break;
      }
    }
  }

  function buildWsUrl() {
    const preset = TC_PRESETS[state.timeControl] || TC_PRESETS.blitz;
    if (state.botType === 'defensive') return `${BASE_WS_URL}/ws/defensive`;
    if (state.botType === 'brilliant') return `${BASE_WS_URL}/ws/brilliant`;
    if (state.botType === 'draw_seeker') return `${BASE_WS_URL}/ws/draw_seeker`;
    if (state.botType === 'human') {
      return `${BASE_WS_URL}/ws/human?elo=${state.targetElo}&tc=${preset.tc}&base=${preset.base}&inc=${preset.inc}`;
    }
    return `${BASE_WS_URL}/ws/aggressive`;
  }

  function send(msg) {
    if (state.socket && state.socket.readyState === WebSocket.OPEN) state.socket.send(msg);
  }

  function scheduleReconnect() {
    if (state.destroyed || state.reconnectTimer) return;
    const wait = Math.min(8000, 500 * Math.pow(2, state.reconnectAttempts));
    state.reconnectAttempts = Math.min(state.reconnectAttempts + 1, 5);
    setStatus(`Disconnected, retrying in ${(wait / 1000).toFixed(1)}s`);
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connect();
    }, wait);
  }

  function closeSocket() {
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.runTimer) {
      clearTimeout(state.runTimer);
      state.runTimer = null;
    }
    state.canGo = true;
    const ws = state.socket;
    state.socket = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    }
  }

  function handleMessage(ev) {
    const line = typeof ev.data === 'string' ? ev.data : '';
    if (line.startsWith('bestmove ')) {
      setThinking(false);
      state.canGo = true;
      const move = line.split(/\s+/)[1];
      if (move && move !== '(none)') {
        highlightMove(move);
        if (state.autoMovePiece) movePiece(move);
        if (!ui.statusText.textContent.startsWith('Think ')) setStatus(`Move: ${move}`);
      } else {
        setStatus('No legal move returned');
      }
      return;
    }
    if (line.startsWith('info string human ')) {
      const tMatch = line.match(/thinkMs=(\d+)/);
      const rMatch = line.match(/remMs=(\d+)/);
      const oMatch = line.match(/oppRemMs=(\d+)/);
      const cMatch = line.match(/cat=([A-Za-z]+)/);
      const srcMatch = line.match(/clockSrc=([a-z]+)/);
      const sMatch = line.match(/state=([A-Za-z]+)/);
      const bits = [];
      if (tMatch) bits.push(`Think ${formatMs(Number(tMatch[1]))}`);
      if (rMatch) bits.push(`${srcMatch && srcMatch[1] === 'dom' ? 'DOM' : 'Est'} ${formatMs(Number(rMatch[1]))}`);
      if (oMatch) bits.push(`Opp ${formatMs(Number(oMatch[1]))}`);
      if (cMatch) bits.push(cMatch[1]);
      if (sMatch && sMatch[1] !== 'normal') bits.push(sMatch[1]);
      if (bits.length) setStatus(bits.join(' | '));
      return;
    }
    if (line.startsWith('info string ')) {
      setStatus(line.slice(12));
    }
  }

  function connect() {
    if (state.destroyed) return;
    closeSocket();
    const url = buildWsUrl();
    setStatus('Connecting...');
    const ws = new WebSocket(url);
    state.socket = ws;

    ws.onopen = () => {
      state.reconnectAttempts = 0;
      state.lastRequestedFen = null;
      state.lastPlacement = null;
      state.clockEl = null;
      state.oppClockEl = null;
      state.oppTotalUsedMs = 0;
      send('ucinewgame');
      setStatus(`Ready (${state.botType})`);
    };
    ws.onmessage = handleMessage;
    ws.onerror = () => {
      setThinking(false);
      state.canGo = true;
    };
    ws.onclose = () => {
      setThinking(false);
      state.canGo = true;
      if (state.socket === ws) state.socket = null;
      scheduleReconnect();
    };
  }

  function runEngine(depth) {
    const game = getBoardGame();
    if (!game) return;
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
      connect();
      return;
    }
    const fen = game.getFEN();
    const placement = fen.split(' ')[0];
    if (placement === START_PLACEMENT && state.lastPlacement && state.lastPlacement !== START_PLACEMENT) {
      send('ucinewgame');
      state.lastOppThinkMs = 0;
      state.oppTotalUsedMs = 0;
      state.clockEl = null;
      state.oppClockEl = null;
    }
    state.lastPlacement = placement;

    const nowTs = Date.now();
    const startTs = state.ourTurnStartTs > 0 ? state.ourTurnStartTs : nowTs;

    if (state.botType === 'human') {
      const preset = TC_PRESETS[state.timeControl] || TC_PRESETS.blitz;
      const myDom = readClockMs(false);
      const oppDom = readClockMs(true);
      const remArg = myDom === null ? -1 : Math.round(myDom);
      const oppRemArg = oppDom === null ? -1 : Math.round(oppDom);
      const oppUsedArg = Math.round(state.oppTotalUsedMs);
      send(`clock ${remArg} ${preset.inc * 1000} ${Math.round(state.lastOppThinkMs)} ${startTs} ${nowTs} ${oppRemArg} ${oppUsedArg}`);
    }
    state.lastRequestedFen = fen;
    send(`position fen ${fen}`);
    setThinking(true);
    send(`go depth ${depth}`);
  }

  function syncVisibility() {
    const isHuman = state.botType === 'human';
    if (ui.eloWrap) ui.eloWrap.classList.toggle('aiHidden', !isHuman);
    if (ui.tcWrap) ui.tcWrap.classList.toggle('aiHidden', !isHuman);
    if (ui.delayWrap) ui.delayWrap.classList.toggle('aiHidden', isHuman);
  }

  function makeEl(tag, attrs, text) {
    const el = document.createElement(tag);
    if (attrs) {
      const keys = Object.keys(attrs);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === 'className') el.className = attrs[k];
        else el.setAttribute(k, attrs[k]);
      }
    }
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function mountUi(board) {
    if (ui.root) return;
    document.head.appendChild(styleEl);

    const root = makeEl('div', { id: 'aiPanel' });
    const statusRow = makeEl('div', { className: 'aiStatus', role: 'status', 'aria-live': 'polite' });
    const statusText = makeEl('span', null, 'Initializing...');
    const spinner = makeEl('span', { className: 'aiSpin', 'aria-hidden': 'true' });
    statusRow.appendChild(statusText);
    statusRow.appendChild(spinner);

    const topRow = makeEl('div', { className: 'aiRow' });

    const botWrap = makeEl('div', { className: 'aiField' });
    const botLabel = makeEl('label', { for: 'aiBotType' }, 'Bot type');
    const botSel = makeEl('select', { id: 'aiBotType', className: 'aiControl' });
    const bots = [
      ['human', 'Human'],
      ['aggressive', 'Aggressive'],
      ['defensive', 'Defensive'],
      ['brilliant', 'Brilliant'],
      ['draw_seeker', 'Draw seeker']
    ];
    for (let i = 0; i < bots.length; i++) {
      botSel.appendChild(makeEl('option', { value: bots[i][0] }, bots[i][1]));
    }
    botSel.value = state.botType;
    botWrap.appendChild(botLabel);
    botWrap.appendChild(botSel);

    const tcWrap = makeEl('div', { className: 'aiField' });
    const tcLabel = makeEl('label', { for: 'aiTimeControl' }, 'Time control');
    const tcSel = makeEl('select', { id: 'aiTimeControl', className: 'aiControl' });
    const tcKeys = Object.keys(TC_PRESETS);
    for (let i = 0; i < tcKeys.length; i++) {
      const k = tcKeys[i];
      tcSel.appendChild(makeEl('option', { value: k }, TC_PRESETS[k].label));
    }
    tcSel.value = state.timeControl;
    tcWrap.appendChild(tcLabel);
    tcWrap.appendChild(tcSel);

    const eloWrap = makeEl('div', { className: 'aiField' });
    const eloLabel = makeEl('label', { for: 'aiElo' }, 'Target ELO (400-3200)');
    const eloInput = makeEl('input', { id: 'aiElo', className: 'aiControl', type: 'number', min: '400', max: '3200', step: '50' });
    eloInput.value = String(state.targetElo);
    eloWrap.appendChild(eloLabel);
    eloWrap.appendChild(eloInput);

    topRow.appendChild(botWrap);
    topRow.appendChild(tcWrap);
    topRow.appendChild(eloWrap);

    const midRow = makeEl('div', { className: 'aiRow' });

    const depthWrap = makeEl('div', { className: 'aiField' });
    const depthLabel = makeEl('label', { for: 'aiDepth' }, 'Depth (1-20)');
    const depthInput = makeEl('input', { id: 'aiDepth', className: 'aiControl', type: 'number', min: '1', max: '20', step: '1' });
    depthInput.value = String(state.depth);
    depthWrap.appendChild(depthLabel);
    depthWrap.appendChild(depthInput);

    const delayWrap = makeEl('div', { className: 'aiField' });
    const delayLabel = makeEl('label', { for: 'aiDelay' }, 'Auto run delay (s)');
    const delayInput = makeEl('input', { id: 'aiDelay', className: 'aiControl', type: 'number', min: '0.1', max: '30', step: '0.1' });
    delayInput.value = String(state.delay);
    delayWrap.appendChild(delayLabel);
    delayWrap.appendChild(delayInput);

    midRow.appendChild(depthWrap);
    midRow.appendChild(delayWrap);

    const optRow = makeEl('div', { className: 'aiRow' });
    const autoRunWrap = makeEl('label', { className: 'aiCheck', for: 'aiAutoRun' });
    const autoRunCb = makeEl('input', { id: 'aiAutoRun', type: 'checkbox' });
    autoRunCb.checked = state.autoRun;
    autoRunWrap.appendChild(autoRunCb);
    autoRunWrap.appendChild(makeEl('span', null, 'Auto run'));

    const autoMoveWrap = makeEl('label', { className: 'aiCheck', for: 'aiAutoMove' });
    const autoMoveCb = makeEl('input', { id: 'aiAutoMove', type: 'checkbox' });
    autoMoveCb.checked = state.autoMovePiece;
    autoMoveWrap.appendChild(autoMoveCb);
    autoMoveWrap.appendChild(makeEl('span', null, 'Auto move piece'));

    const reloadBtn = makeEl('button', { type: 'button', className: 'aiBtn' }, 'Reload engine');

    optRow.appendChild(autoRunWrap);
    optRow.appendChild(autoMoveWrap);
    optRow.appendChild(reloadBtn);

    root.appendChild(statusRow);
    root.appendChild(topRow);
    root.appendChild(midRow);
    root.appendChild(optRow);

    botSel.addEventListener('change', () => {
      state.botType = botSel.value;
      syncVisibility();
      connect();
    });
    tcSel.addEventListener('change', () => {
      state.timeControl = tcSel.value;
      if (state.botType === 'human') connect();
    });
    eloInput.addEventListener('change', () => {
      const n = parseInt(eloInput.value, 10);
      if (Number.isFinite(n) && n >= 400 && n <= 3200) {
        state.targetElo = n;
        if (state.botType === 'human') connect();
      } else {
        eloInput.value = String(state.targetElo);
        setStatus('ELO must be between 400 and 3200');
      }
    });
    depthInput.addEventListener('change', () => {
      const n = parseInt(depthInput.value, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 20) {
        state.depth = n;
        state.lastRequestedFen = null;
        setStatus(`Depth set to ${n}`);
      } else {
        depthInput.value = String(state.depth);
      }
    });
    delayInput.addEventListener('change', () => {
      const n = parseFloat(delayInput.value);
      if (Number.isFinite(n) && n >= 0.1 && n <= 30) state.delay = n;
      else delayInput.value = String(state.delay);
    });
    autoRunCb.addEventListener('change', () => {
      state.autoRun = autoRunCb.checked;
      if (state.autoRun) state.lastRequestedFen = null;
    });
    autoMoveCb.addEventListener('change', () => {
      state.autoMovePiece = autoMoveCb.checked;
    });
    reloadBtn.addEventListener('click', () => {
      state.lastRequestedFen = null;
      connect();
    });

    const host = (board.parentElement && board.parentElement.parentElement) || board.parentElement || document.body;
    host.appendChild(root);

    ui.root = root;
    ui.statusText = statusText;
    ui.spinner = spinner;
    ui.eloWrap = eloWrap;
    ui.tcWrap = tcWrap;
    ui.delayWrap = delayWrap;
    syncVisibility();
  }

  function poll() {
    if (state.destroyed) return;
    const board = document.querySelector('wc-chess-board');
    if (!board || !board.game) return;
    if (!ui.root) mountUi(board);

    const game = board.game;
    const myTurn = game.getTurn() === game.getPlayingAs();
    const now = Date.now();
    if (!myTurn && state.lastTurnWasMine) {
      state.oppTurnStartMs = now;
      state.ourTurnStartTs = 0;
    } else if (myTurn && !state.lastTurnWasMine) {
      state.ourTurnStartTs = now;
      if (state.oppTurnStartMs > 0) {
        const oppMs = Math.min(600000, now - state.oppTurnStartMs);
        state.lastOppThinkMs = oppMs;
        state.oppTotalUsedMs += oppMs;
        state.oppTurnStartMs = 0;
      }
    } else if (myTurn && state.ourTurnStartTs === 0) {
      state.ourTurnStartTs = now;
    }
    state.lastTurnWasMine = myTurn;

    if (!state.socket && !state.reconnectTimer) connect();
    if (!state.autoRun || !myTurn || !state.canGo || state.isThinking) return;
    if (state.botType === 'human' && document.hidden) return;

    const fen = game.getFEN();
    if (fen === state.lastRequestedFen) return;

    state.canGo = false;
    if (state.botType === 'human') {
      runEngine(state.depth);
      return;
    }
    const waitMs = Math.round(state.delay * 1000);
    state.runTimer = setTimeout(() => {
      state.runTimer = null;
      if (state.destroyed) return;
      const g = getBoardGame();
      if (!g || g.getTurn() !== g.getPlayingAs()) {
        state.canGo = true;
        return;
      }
      runEngine(state.depth);
    }, waitMs);
  }

  const api = {
    reloadChessEngine: () => {
      state.lastRequestedFen = null;
      connect();
    },
    runChessEngine: (d) => runEngine(Number.isFinite(d) ? Math.max(1, Math.min(20, d)) : state.depth),
    destroy: () => {
      state.destroyed = true;
      if (state.pollTimer) clearInterval(state.pollTimer);
      clearHighlights();
      closeSocket();
      if (ui.root) ui.root.remove();
      if (styleEl.parentNode) styleEl.remove();
    }
  };

  window.chessAIVars = state;
  window.chessAIFunctions = api;
  document.chessAIVars = state;
  document.chessAIFunctions = api;

  connect();
  state.pollTimer = setInterval(poll, 40);
})();
