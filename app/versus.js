'use strict';

function installVersus(game) {
  const get = id => document.getElementById(id);
  const panel = get('versus');
  const message = get('versus-message');
  const toggle = get('versus-toggle');
  const params = new URLSearchParams(location.search);
  const inviteCode = (params.get('room') || '').toUpperCase();
  const invited = params.has('room');
  let session = null;
  let ticket = null;
  const quickControls = get('quick-controls');
  const quickButton = get('quick-search');
  const modeControls = get('versus-modes');
  const privateMode = get('versus-private-mode');
  let currentMode = null;
  let snapshot = null;
  let previousElo = null;
  let busy = false;
  let polling = false;
  let generation = 0;
  let timer = null;
  let announcedRound = null;
  const result = get('versus-result');

  const ratingPending = data => data.winner !== null && Boolean(data.rating?.enabled && !data.rating.result && !data.rating.failed);

  function updateResult(data) {
    if (data.ended || data.setup || data.winner === null) {
      get('rematch-actions').hidden = true;
      if (result.open) result.close();
      return;
    }
    const done = data.complete || data.player.finishedAt !== null || data.player.gaveUp;
    if (!done) return;
    const won = data.winner === data.player.id;
    get('versus-result-title').textContent = won ? 'You won!' : data.player.gaveUp ? 'You forfeited' : versusWinnerName(data) + ' won';
    const jumps = data.player.finishedAt === null ? '' : data.player.moves + (data.player.moves === 1 ? ' jump' : ' jumps');
    get('versus-result-text').textContent = [jumps, versusTimeGap(data), data.complete ? '' : data.capacity > 2 ? 'Other players can still finish.' : 'Your opponent can still finish.']
      .filter(Boolean).join(' · ');
    const accuracy = get('versus-result-accuracy');
    accuracy.textContent = accuracyLabel(data.player.extraJumps);
    accuracy.hidden = !accuracy.textContent;
    result.classList.toggle('winner', won);
    const rematch = get('result-rematch');
    get('rematch-actions').hidden = !data.quick || !data.complete;
    rematch.hidden = data.departed;
    const opponentName = data.opponent?.name || 'Your opponent';
    get('rematch-status').textContent = data.departed ? opponentName + ' left the room.'
      : data.opponentRematch ? opponentName + ' challenged you to a rematch.'
      : data.rematch ? 'Rematch requested from ' + opponentName + '.' : '';
    rematch.disabled = data.rematch || ratingPending(data);
    rematch.textContent = data.rematch ? 'Waiting for rematch…' : data.opponentRematch ? 'Accept rematch' : 'Rematch';
    const rating = data.rating;
    get('versus-rating').textContent = !rating ? '' : rating.result
      ? (rating.result.points > 0 ? '+' : '') + rating.result.points + ' Elo (' + sizeLabels[data.size] + ')'
      : !rating.enabled ? 'Elo is not configured yet.'
      : rating.failed ? 'Could not save your rating.' : 'Saving Elo…';
    get('result-search').hidden = !data.quick || !data.complete;
    if (announcedRound !== data.round) {
      announcedRound = data.round;
      if (!result.open) result.show();
    }
  }

  async function send(action, payload = {}, token) {
    const response = await fetch('/api/versus', {
      method: 'POST', headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
      body: JSON.stringify({action, ...payload}), signal: AbortSignal.timeout(6000)
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), {status: response.status});
    return data;
  }

  function showInvites(data) {
    const box = get('versus-invite');
    box.replaceChildren();
    if (data.quick || !data.host || data.ended || data.start !== null || data.opponents.length + 1 >= data.capacity) return;
    if (location.hostname === '127.0.0.1' && session.addresses.length === 0) {
      box.textContent = 'The host has no LAN address. Connect both devices to the same network.';
    }
    const urls = session.addresses.length ? session.addresses : location.hostname === '127.0.0.1'
      ? [] : [new URL('/?room=' + data.code, location.href).href];
    if (window.sprungwerkAccount?.playerId()) {
      const invite = document.createElement('button');
      invite.type = 'button';
      invite.className = 'secondary';
      invite.textContent = 'Invite a friend';
      invite.addEventListener('click', () => window.sprungwerkSocial?.openFriends(session));
      box.append(invite);
    }
    if (!urls.length) return;
    const label = document.createElement('p');
    label.textContent = 'Room ' + data.code + ' · Scan with your phone camera or share the link.';
    const image = document.createElement('img');
    image.className = 'invite-qr';
    image.width = image.height = 156;
    image.alt = 'QR code for room ' + data.code;
    const link = document.createElement('a');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'secondary';
    copy.textContent = 'Copy link';
    const feedback = document.createElement('span');
    feedback.id = 'invite-copy-status';
    feedback.setAttribute('role', 'status');
    const fallback = document.createElement('input');
    fallback.id = 'invite-link-input';
    fallback.readOnly = true;
    fallback.hidden = true;
    fallback.setAttribute('aria-label', 'Einladungslink');
    copy.addEventListener('click', async () => {
      const url = link.href;
      try {
        await navigator.clipboard.writeText(url);
        fallback.hidden = true;
        feedback.textContent = 'Link copied.';
      } catch {
        fallback.value = url;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        if (document.execCommand('copy')) {
          fallback.hidden = true;
          copy.focus();
          feedback.textContent = 'Link copied.';
        } else {
          feedback.textContent = 'The link is selected. You can copy it now.';
        }
      }
    });
    box.append(label);
    const update = url => {
      const code = qrcode(0, 'M');
      code.addData(url);
      code.make();
      image.src = code.createDataURL(5, 20);
      link.href = url;
      link.textContent = url;
      fallback.value = url;
      feedback.textContent = '';
    };
    if (urls.length > 1) {
      const picker = document.createElement('select');
      picker.setAttribute('aria-label', 'Netzwerkadresse');
      for (const url of urls) {
        const host = new URL(url).hostname;
        const tailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
        picker.append(new Option(tailnet ? 'Tailscale · ' + host : host, url));
      }
      picker.addEventListener('change', () => update(picker.value));
      box.append(picker);
    }
    update(urls[0]);
    box.append(image, link, copy, feedback, fallback);
  }

  function receive(data, sentAt, focus) {
    if (snapshot && data.revision < snapshot.revision) return;
    const change = !snapshot || snapshot.revision !== data.revision;
    snapshot = data;
    delete message.dataset.offline;
    const edit = data.host && data.setup && !data.ended;
    get('versus-setup').hidden = !edit;
    get('versus-host-settings').hidden = !edit;
    get('invite-account-controls').hidden = true;
    if (!data.quick) get('versus-title').textContent = data.ranked ? 'Private room · Ranked' : data.capacity > 2 ? 'Private room · ' + data.capacity + ' players' : 'Private room · Unranked';
    get('versus-leave').hidden = false;
    get('versus-create').hidden = true;
    get('versus-join').hidden = true;
    quickControls.hidden = true;
    modeControls.hidden = true;
    for (const id of ['versus-save-setup', 'versus-cancel-setup', 'versus-setup-note']) get(id).hidden = !edit;
    if (edit && change) {
      get('versus-capacity').value = String(data.capacity);
      get('versus-capacity').disabled = true;
      get('versus-rated').value = data.ranked ? 'ranked' : 'unranked';
      get('versus-size').value = data.size;
      get('versus-hints').checked = data.hints;
      get('versus-target').value = String(data.target);
      get('versus-enemy').value = data.enemy;
      get('versus-handicap').value = data.handicap || 'off';
      const names = [data.player, ...data.opponents].map(player => [player.id, player.name]);
      for (const [index, input] of redPieceInputs.entries()) {
        input.value = data.extraByPlayer[index] ?? 0;
        const name = names.find(([id]) => id === index)?.[1];
        input.previousElementSibling.textContent = 'Extra red pieces for ' + (name || 'player ' + (index + 1));
      }
      updateHandicapFields();
    }
    const start = get('versus-start');
    const between = !data.quick && !data.ended && !data.departed && !ratingPending(data) &&
      (data.start === null || data.complete);
    get('versus-room-setup').hidden = !(between && data.host && !data.setup);
    start.hidden = !between || (data.setup ? !data.host : !data.host && !data.opponent);
    const rematch = data.start !== null && data.complete && !data.setup;
    const sameMap = get('versus-same-map');
    start.setAttribute('aria-pressed', String(rematch ? data.privateChoice === 'new' : Boolean(data.privateReady)));
    start.textContent = data.setup ? 'Apply & ready' : rematch ? 'Rematch' : data.privateReady ? 'Cancel ready' : 'Ready';
    sameMap.hidden = start.hidden || !rematch;
    sameMap.setAttribute('aria-pressed', String(data.privateChoice === 'same'));
    const readiness = get('versus-ready-status');
    readiness.hidden = start.hidden || data.setup;
    const choiceLabel = choice => choice === 'new' ? 'Rematch (new map)' : choice === 'same' ? 'Rematch same map'
      : choice === 'ready' ? 'ready' : 'not ready';
    readiness.textContent = readiness.hidden ? '' :
      'You: ' + choiceLabel(data.privateChoice) + ' · ' +
      [
        ...data.opponents.map(opponent => opponent.name + ': ' + choiceLabel(opponent.choice)),
        ...(data.opponents.length + 1 < data.capacity ? ['Waiting for players'] : [])
      ].join(' · ');
    if (change) showInvites(data);
    if (change) updateResult(data);
    game.state(data, data.now + (performance.now() - sentAt) / 2 - performance.now(), focus);
    if (data.rating?.result?.total !== undefined && data.rating.result.total !== previousElo) {
      previousElo = data.rating.result.total;
      window.dispatchEvent(new CustomEvent('sprungwerk-elo', {detail: previousElo}));
    }
    if (data.ended) {
      message.textContent = invited ? 'The room was closed.' : 'The room was closed. Open Versus to start another race.';
      clearInterval(timer);
    }
  }

  async function request(action, payload, accessToken) {
    const poll = action === 'state' || action === 'quick-state';
    if (busy || (poll && polling)) return;
    if (poll) polling = true;
    else {
      busy = true;
      get('versus-action-error').hidden = true;
    }
    const attempt = generation;
    const sentAt = performance.now();
    try {
      const data = await send(action, {...session, ...payload}, accessToken);
      if (attempt !== generation) {
        if (data.ticket) send('quick-cancel', {ticket: data.ticket}).catch(() => {});
        else if (data.token) send('leave', {code: data.code, token: data.token}).catch(() => {});
        return;
      }
      if (data.ticket) {
        if (!ticket) timer = setInterval(() => request('quick-state', {ticket}), 500);
        ticket = data.ticket;
        quickControls.hidden = false;
        get('versus-setup').hidden = true;
        message.textContent = 'Looking for an opponent…';
        return;
      }
      if (data.token) {
        clearInterval(timer);
        ticket = null;
        session = {code: data.code, token: data.token, addresses: data.addresses || []};
        timer = setInterval(() => request('state'), 150);
      }
      receive(data, sentAt, payload?.focus);
      return data;
    } catch (error) {
      if (attempt === generation) {
        if (error.status && session && !poll) {
          const note = get('versus-action-error');
          note.textContent = error.message;
          note.hidden = false;
          return;
        }
        if (ticket) {
          stop();
          open(currentMode);
        }
        if (session) message.dataset.offline = 'true';
        message.textContent = session
          ? 'Connection lost. Trying to rejoin…'
          : error.message === 'Failed to fetch' ? 'Could not reach the game server.' : error.message;
      }
    } finally {
      if (attempt === generation) {
        if (poll) polling = false;
        else busy = false;
      }
    }
  }

  function stop() {
    generation++;
    busy = false;
    polling = false;
    clearInterval(timer);
    if (session) send('leave', session).catch(() => {});
    if (ticket) send('quick-cancel', {ticket}).catch(() => {});
    ticket = null;
    session = null;
    snapshot = null;
    previousElo = null;
    announcedRound = null;
    if (result.open) result.close();
  }

  function open(mode = invited || params.has('versus') ? 'private' : null) {
    panel.hidden = false;
    get('versus-leave').hidden = invited;
    get('versus-opponent').hidden = true;
    currentMode = mode;
    get('versus-capacity').disabled = false;
    updateHandicapFields();
    get('versus-title').textContent = invited ? 'Join race' : 'VERSUS · LIVE RACE';
    modeControls.hidden = invited;
    privateMode.setAttribute('aria-expanded', String(mode === 'private'));
    get('versus-host-settings').hidden = invited;
    get('invite-account-controls').hidden = !invited;
    get('versus-setup').hidden = mode !== 'private';
    quickControls.hidden = true;
    get('versus-create').hidden = false;
    get('versus-join').hidden = false;
    get('versus-player').hidden = true;
    get('versus-series').hidden = true;
    get('rematch-actions').hidden = true;
    get('versus-clock').hidden = true;
    for (const id of ['versus-room-setup', 'versus-save-setup', 'versus-cancel-setup', 'versus-setup-note']) get(id).hidden = true;
    get('versus-start').hidden = true;
    get('versus-same-map').hidden = true;
    get('versus-ready-status').hidden = true;
    get('versus-give-up').hidden = true;
    get('versus-restart').hidden = true;
    get('versus-action-error').hidden = true;
    updateHandicapFields();
    get('versus-invite').replaceChildren();
    message.textContent = invited ? 'Invitation to room ' + inviteCode + '.'
      : mode === 'private' ? 'Create a room or enter a room code to join.'
      : '';
    game.enter();
  }

  function leave() {
    if (panel.hidden) return true;
    if (snapshot?.start !== null && snapshot?.start !== undefined && !snapshot.complete && !snapshot.ended &&
        !window.confirm('The race is still running. Leave the room?')) return false;
    stop();
    if (invited) {
      open();
    } else {
      panel.hidden = true;
      game.exit();
    }
    return true;
  }

  toggle.addEventListener('click', async () => {
    if (window.sprungwerkDesktop) {
      try { await window.sprungwerkDesktop.openVersus(); }
      catch { get('status').textContent = 'Could not start the local game server.'; }
      return;
    }
    if (panel.hidden) {
      get('versus-size').value = get('size').value;
      get('versus-hints').checked = get('hints-toggle').getAttribute('aria-pressed') === 'true';
      open('private');
    }
  });
  get('versus-leave').addEventListener('click', leave);
  const redPieceInputs = [...get('versus-extra-fields').querySelectorAll('input')];
  function updateHandicapFields() {
    const capacity = Number(get('versus-capacity').value);
    const rating = get('versus-rated');
    rating.disabled = capacity > 2;
    if (rating.disabled) rating.value = 'unranked';
    get('versus-capacity-note').hidden = !rating.disabled;
    const enemy = get('versus-enemy').value;
    const size = get('versus-size').value;
    const mode = get('versus-handicap').value;
    const maxTotal = extraRedPieceLimit(size, 'none');
    const maxExtra = extraRedPieceLimit(size, enemy);
    get('versus-extra-fields').hidden = mode !== 'manual';
    for (const [index, input] of redPieceInputs.entries()) {
      input.parentElement.hidden = index >= capacity;
      input.max = maxExtra;
      const count = input.valueAsNumber;
      input.value = Number.isFinite(count) ? Math.min(maxExtra, Math.max(0, Math.trunc(count))) : 0;
    }
    const note = get('versus-red-limit');
    note.textContent = 'Up to ' + maxTotal + ' red pieces per player' +
      (enemy === 'none' ? '.' : ', including the shared piece.') +
      (mode === 'elo' ? ' The higher-rated player gets one extra red piece per 20 Elo up to this limit.' : '');
  }
  for (const id of ['versus-capacity', 'versus-size', 'versus-enemy', 'versus-handicap', ...redPieceInputs.map(input => input.id)]) {
    get(id).addEventListener('change', updateHandicapFields);
  }
  const settings = () => ({
    capacity: Number(get('versus-capacity').value),
    ranked: get('versus-rated').value === 'ranked',
    size: get('versus-size').value, hints: get('versus-hints').checked,
    target: Number(get('versus-target').value), enemy: get('versus-enemy').value,
    handicap: get('versus-handicap').value,
    extraByPlayer: redPieceInputs.map(input => input.valueAsNumber)
  });
  async function findOpponent(mode, size) {
    const attempt = generation;
    await window.sprungwerkAccountReady;
    const token = await window.sprungwerkAccount?.accessToken();
    if (attempt !== generation || panel.hidden) return;
    if (mode === 'casual') {
      await request('quick-guest', {size}, token);
      return;
    }
    if (!token) {
      window.sprungwerkAccount?.open();
      message.textContent = 'Log in to find a ranked opponent.';
      return;
    }
    await request('quick-search', {size}, token);
  }

  const homeModeButtons = get('home-screen').querySelectorAll('[aria-controls^="home-"][aria-expanded]');
  for (const button of homeModeButtons) {
    button.addEventListener('click', () => {
      const expand = button.getAttribute('aria-expanded') === 'false';
      for (const choice of homeModeButtons) {
        const selected = choice === button && expand;
        choice.setAttribute('aria-expanded', String(selected));
        get(choice.getAttribute('aria-controls')).hidden = !selected;
      }
    });
  }

  for (const button of document.querySelectorAll('[data-match-mode]')) {
    button.addEventListener('click', () => {
      const {matchMode, size} = button.dataset;
      stop();
      open(matchMode);
      void findOpponent(matchMode, size);
    });
  }
  privateMode.addEventListener('click', () => {
    const mode = currentMode === 'private' ? null : 'private';
    stop();
    open(mode);
  });
  quickButton.addEventListener('click', () => {
    stop();
    open(null);
  });
  get('result-search').addEventListener('click', () => {
    const mode = snapshot?.casual ? 'casual' : 'ranked';
    const size = snapshot?.size;
    stop();
    open(mode);
    if (size) void findOpponent(mode, size);
  });
  async function privateRequest(action, data) {
    const attempt = generation;
    try {
      await window.sprungwerkAccountReady;
      const token = await window.sprungwerkAccount?.accessToken();
      if (attempt === generation && !panel.hidden) request(action, data, token);
    } catch {
      if (attempt === generation) message.textContent = 'Could not check your login. Try again.';
    }
  }
  if (invited) {
    Promise.resolve(window.sprungwerkAccountReady).then(() => {
      if (!window.sprungwerkAccount) get('invite-identity').textContent = 'Login is currently unavailable.';
    });
  }
  get('versus-create').addEventListener('click', () => privateRequest('create', settings()));
  get('versus-room-setup').addEventListener('click', () => request('setup'));
  get('versus-save-setup').addEventListener('click', () => request('save-setup', settings()));
  get('versus-cancel-setup').addEventListener('click', () => request('cancel-setup'));
  get('versus-join').addEventListener('submit', event => {
    event.preventDefault();
    privateRequest('join', {code: invited ? inviteCode : get('versus-code').value.trim().toUpperCase()});
  });
  function selectPrivateReady(choice) {
    if (!snapshot) return;
    void request('private-ready', {
      round: snapshot.round, ready: snapshot.privateChoice !== choice, map: choice
    });
  }

  get('versus-start').addEventListener('click', async () => {
    if (!snapshot) return;
    if (snapshot.setup) {
      const saved = await request('save-setup', settings());
      if (saved && !saved.setup) {
        const choice = saved.start === null ? 'ready' : 'new';
        void request('private-ready', {round: saved.round, ready: true, map: choice});
      }
    } else {
      selectPrivateReady(snapshot.start === null ? 'ready' : 'new');
    }
  });
  get('versus-same-map').addEventListener('click', () => selectPrivateReady('same'));
  get('result-rematch').addEventListener('click', () => request('quick-rematch', {round: snapshot.round}));
  get('versus-restart').addEventListener('click', () => {
    if (snapshot) request('restart-run', {round: snapshot.round, attempt: snapshot.player.attempt});
  });
  get('versus-give-up').addEventListener('click', () => {
    if (snapshot && window.confirm('Forfeit this run?')) request('give-up', {round: snapshot.round});
  });
  window.addEventListener('pagehide', () => {
    if (ticket) navigator.sendBeacon('/api/versus', JSON.stringify({action: 'quick-cancel', ticket}));
    if (session) navigator.sendBeacon('/api/versus', JSON.stringify({action: 'leave', ...session}));
  });

  window.addEventListener('sprungwerk-profile-challenge', async event => {
    const {id, button, status, openSetup} = event.detail;
    if (button.disabled) return;
    button.disabled = true;
    try {
      await window.sprungwerkAccountReady;
      const token = await window.sprungwerkAccount?.accessToken();
      if (!token) throw new Error('Log in to challenge this player.');
      if (invited) {
        throw new Error('Go back to Home before starting a new room.');
      }
      if (!panel.hidden && !leave()) return;
      open('private');
      status.textContent = 'Sending challenge…';
      const room = await request('challenge-player', {player: id, openSetup}, token);
      if (!room?.token) throw new Error(message.textContent || 'Could not send this challenge.');
      for (const id of ['player-dialog', 'leaderboard-dialog', 'friends-dialog', 'daily-board-dialog', 'account-dialog']) {
        const dialog = get(id);
        if (dialog.open) dialog.close();
      }
    } catch (error) {
      status.textContent = error.message || 'Could not send this challenge.';
    } finally {
      button.disabled = false;
    }
  });

  const leaderboardSize = get('leaderboard-size');
  leaderboardSize.addEventListener('change', () => void showLeaderboard('elo'));
  let leaderboardRequest = 0;
  const leaderboardModes = get('leaderboard-modes');
  get('home-leaderboards').addEventListener('click', event => {
    const mode = event.target.closest('button[data-board]')?.dataset.board;
    if (!mode) return;
    const board = get('leaderboard-dialog');
    if (!board.open) board.showModal();
    void showLeaderboard(mode);
  });
  leaderboardModes.addEventListener('click', event => {
    const mode = event.target.closest('button[data-board]')?.dataset.board;
    if (mode) void showLeaderboard(mode);
  });

  async function showLeaderboard(mode) {
    const attempt = ++leaderboardRequest;
    const info = get('leaderboard-status');
    const table = get('leaderboard-table');
    const rows = get('leaderboard-players');
    const elo = mode === 'elo';
    const medals = mode === 'medals';
    get('leaderboard-size-label').hidden = !elo;
    for (const button of leaderboardModes.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.board === mode));
    }
    get('leaderboard-value').textContent = elo ? 'Elo' : medals ? 'Gold' : 'First places';
    get('leaderboard-games').textContent = elo ? 'Games' : 'Silver';
    get('leaderboard-games').hidden = !(elo || medals);
    get('leaderboard-bronze').hidden = !medals;
    rows.replaceChildren();
    table.hidden = true;
    info.textContent = 'Loading leaderboard…';
    try {
      const endpoint = elo ? '/api/leaderboard?size=' + leaderboardSize.value : medals ? '/api/medal-leaderboard' : '/api/first-place-leaderboard?mode=' + mode;
      const response = await fetch(endpoint, {signal: AbortSignal.timeout(6000)});
      const data = await response.json();
      if (attempt !== leaderboardRequest) return;
      if (!response.ok) throw new Error(data.error);
      for (const [index, player] of data.players.entries()) {
        const row = rows.insertRow();
        const values = elo ? [player.rating, player.games] : medals
          ? [player.gold, player.silver, player.bronze] : [player.first_places];
        row.insertCell().textContent = index + 1;
        row.insertCell().append(playerNameControl(player));
        for (const value of values) row.insertCell().textContent = value;
      }
      table.hidden = !data.players.length;
      info.textContent = data.players.length ? (elo ? '' : medals ? 'Online medals from Solo maps and Daily races.' : mode === 'solo'
        ? 'Current first places across Solo maps.' : 'First places across Daily races, including today.')
        : elo ? 'No ranked matches yet.' : medals ? 'No online medals yet.' : 'No first places yet.';
    } catch (error) {
      if (attempt === leaderboardRequest) info.textContent = error.message || 'The leaderboard is currently unavailable.';
    }
  }

  if (invited || params.has('versus')) {
    if (invited) {
      document.body.classList.add('invited');
      const codeInput = get('versus-code');
      codeInput.value = inviteCode;
      codeInput.readOnly = true;
      codeInput.hidden = true;
    }
    open();
  }

  return {
    leave,
    invited,
    move: (cell, focus) => request('move', {cell, round: snapshot.round, moves: snapshot.player.moves, hits: snapshot.player.hits, attempt: snapshot.player.attempt, focus})
  };
}

function versusWinnerName(data) {
  return data.capacity > 2 ? data.opponents.find(player => player.id === data.winner)?.name || 'An opponent' : 'Your opponent';
}

function versusTimeGap(data) {
  const own = data.player.finishedAt;
  const other = data.capacity > 2
    ? Math.min(...data.opponents.map(player => player.finishedAt).filter(Number.isFinite))
    : data.opponent?.finishedAt;
  if (!Number.isFinite(own) || !Number.isFinite(other)) return '';
  const gap = Math.abs(own - other);
  if (!gap) return 'Same finish time';
  if (gap < 10) return 'Time gap: less than 0.01 s';
  return 'Time gap: ' + (gap / 1000).toFixed(2) + ' s';
}

function playerNameControl(player) {
  if (!player.account_id) return document.createTextNode(player.display_name);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'player-link';
  button.textContent = player.display_name;
  button.addEventListener('click', () => void openPlayerProfile(player.account_id));
  return button;
}

const sizeLabels = {small: 'Small', medium: 'Medium', large: 'Large', extra: 'Very large'};
function renderSizeRatings(target, elos) {
  target.replaceChildren();
  for (const [size, label] of Object.entries(sizeLabels)) {
    const item = document.createElement('div');
    const heading = document.createElement('dt');
    const value = document.createElement('dd');
    heading.textContent = label;
    const rating = elos?.[size];
    value.textContent = (rating?.elo ?? 1000) + ' Elo · ' + (rating?.games ?? 0) + ' games';
    item.append(heading, value);
    target.append(item);
  }
}

let playerProfileRequest = 0;
function openPlayerProfile(id) {
  const dialog = document.getElementById('player-dialog');
  dialog.append(document.getElementById('player-profile-content'));
  if (!dialog.open) dialog.showModal();
  return renderPlayerProfile(id, {title: document.getElementById('player-title')});
}

async function renderPlayerProfile(id, {token, title, showMaps = false} = {}) {
  const request = ++playerProfileRequest;
  const status = document.getElementById('player-status');
  const stats = document.getElementById('player-stats');
  const mapsTitle = document.getElementById('player-maps-title');
  const mapDetails = document.getElementById('player-maps-details');
  mapDetails.open = false;
  mapDetails.hidden = true;
  const maps = document.getElementById('player-maps');
  const history = document.getElementById('player-history');
  const accuracy = document.getElementById('player-accuracy');
  accuracy.ontoggle = null;
  accuracy.open = false;
  accuracy.hidden = true;
  const historySize = document.getElementById('player-history-size');
  window.sprungwerkSocial?.configurePlayer(null);
  history.open = false;
  history.hidden = true;
  if (title) title.textContent = 'Player profile';
  status.textContent = 'Loading profile…';
  stats.replaceChildren();
  maps.replaceChildren();
  try {
    const response = await fetch('/api/player-profile?id=' + encodeURIComponent(id), {
      headers: token ? {Authorization: 'Bearer ' + token} : {},
      signal: AbortSignal.timeout(6000)
    });
    const profile = await response.json();
    if (request !== playerProfileRequest) return;
    if (!response.ok) throw new Error(profile.error);
    if (title) title.textContent = profile.display_name;
    status.textContent = '';
    const ratingCard = document.createElement('section');
    ratingCard.className = 'profile-stats';
    const ratingTitle = document.createElement('h3');
    ratingTitle.textContent = 'Elo by map size';
    const ratings = document.createElement('dl');
    ratings.className = 'player-ratings';
    renderSizeRatings(ratings, profile.elos);
    ratingCard.append(ratingTitle, ratings);

    const achievementCard = document.createElement('section');
    achievementCard.className = 'profile-stats';
    const achievementTitle = document.createElement('h3');
    achievementTitle.textContent = 'Online achievements';
    const achievements = document.createElement('dl');
    for (const [label, value, medal] of [
      ['Gold', profile.gold, 'profile-gold'],
      ['Silver', profile.silver, 'profile-silver'],
      ['Bronze', profile.bronze, 'profile-bronze'],
      ['Daily first places', profile.daily_first_places, '']
    ]) {
      const entry = document.createElement('div');
      entry.className = medal;
      const term = document.createElement('dt');
      term.textContent = label;
      const count = document.createElement('dd');
      count.textContent = value;
      entry.append(term, count);
      achievements.append(entry);
    }
    achievementCard.append(achievementTitle, achievements);
    stats.append(ratingCard, achievementCard);

    history.hidden = false;
    installAccuracy(id, request, accuracy);
    const loadHistory = installRatingHistory(id, historySize, request);
    history.ontoggle = () => { if (history.open) void loadHistory(); };
    historySize.onchange = () => void loadHistory();
    mapDetails.hidden = profile.maps.length === 0;
    window.sprungwerkSocial?.configurePlayer(id);
    mapsTitle.textContent = 'Solo maps at #1 (' + profile.maps.length + ')';
    for (const id of profile.maps) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = '?map=' + encodeURIComponent(id);
      link.textContent = id;
      row.append(link);
      maps.append(row);
    }
    if (showMaps && !mapDetails.hidden) mapDetails.open = true;
  } catch (error) {
    if (request === playerProfileRequest) status.textContent = error.message || 'Profile unavailable.';
  }
}

const historyStyles = {
  small: {color: '#d6eca4', dash: [], stroke: 'solid'},
  medium: {color: '#90dcef', dash: [8, 4], stroke: 'dashed'},
  large: {color: '#ffd180', dash: [2, 4], stroke: 'dotted'},
  extra: {color: '#f4a8d7', dash: [10, 4, 2, 4], stroke: 'dashed'}
};
const historyDate = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin', year: '2-digit', month: '2-digit', day: '2-digit'
});

async function fetchRatingHistory(id, size) {
  const response = await fetch('/api/player-history?id=' + encodeURIComponent(id) + '&size=' + size, {
    signal: AbortSignal.timeout(6000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data.games;
}

function renderRatingGames(list, games) {
  let day = '';
  let group;
  for (const game of games) {
    const date = historyDate.format(new Date(game.played_at));
    if (date !== day) {
      day = date;
      const header = document.createElement('h4');
      header.textContent = day;
      group = document.createElement('ul');
      list.append(header, group);
    }
    const line = document.createElement('li');
    line.textContent = (game.won ? 'Win' : 'Loss') + ' vs ' + game.opponent_name +
      ' · ' + game.start_elo + ' Elo vs ' + game.opponent_start_elo + ' Elo';
    group.append(line);
  }
}

function drawHistory(chart, legend, series, unit) {
  legend.replaceChildren();
  for (const {size, points, failed} of series) {
    const item = document.createElement('li');
    const swatch = document.createElement('i');
    swatch.style.borderColor = historyStyles[size].color;
    swatch.style.borderTopStyle = historyStyles[size].stroke;
    swatch.setAttribute('aria-hidden', 'true');
    const suffix = failed ? ' (unavailable)' : points.length ? '' : ' (no data)';
    item.append(swatch, sizeLabels[size] + suffix);
    legend.append(item);
  }

  const points = series.flatMap(entry => entry.points);
  chart.hidden = !points.length;
  if (!points.length) return;
  const ctx = chart.getContext('2d');
  if (!ctx) return;
  const left = 44, right = chart.width - 34, top = 23, bottom = chart.height - 44;
  const first = Math.min(...points.map(point => point.time));
  const last = Math.max(...points.map(point => point.time));
  const min = Math.min(...points.map(point => point.value));
  const max = Math.max(...points.map(point => point.value));
  const increment = unit === 'Elo' ? 10 : 1;
  const step = Math.max(increment, Math.ceil((unit === 'Elo' ? max - min : max) / (4 * increment)) * increment);
  const low = unit === 'Elo' ? Math.floor(min / step) * step - step : 0;
  const high = Math.ceil(max / step) * step + step;
  const x = time => first === last ? (left + right) / 2 : left + (time - first) * (right - left) / (last - first);
  const y = elo => bottom - (elo - low) * (bottom - top) / (high - low);

  ctx.clearRect(0, 0, chart.width, chart.height);
  ctx.font = '12px system-ui, sans-serif';
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#c9d6c6';
  for (let value = low; value <= high; value += step) {
    const pos = y(value);
    ctx.strokeStyle = '#536451';
    ctx.beginPath();
    ctx.moveTo(left, pos);
    ctx.lineTo(right, pos);
    ctx.stroke();
    ctx.fillText(String(value), left - 6, pos);
  }
  ctx.strokeStyle = '#83947c';
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(left, bottom);
  ctx.lineTo(right, bottom);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillText(unit, 4, 10);
  ctx.textAlign = 'center';
  ctx.fillText('Date', (left + right) / 2, chart.height - 9);
  const ticks = [first, (first + last) / 2, last];
  const dates = ticks.map(time => historyDate.format(new Date(time)));
  if (dates[0] === dates[2]) {
    ctx.fillText(dates[0], (left + right) / 2, bottom + 15);
  } else {
    ticks.forEach((time, index) => {
      if (index !== 1 || (dates[1] !== dates[0] && dates[1] !== dates[2])) {
        ctx.fillText(dates[index], x(time), bottom + 15);
      }
    });
  }

  for (const {size, points: path} of series) {
    if (!path.length) continue;
    const {color, dash} = historyStyles[size];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(dash);
    ctx.beginPath();
    path.forEach((point, index) => {
      if (index === 0) ctx.moveTo(x(point.time), y(point.value));
      else ctx.lineTo(x(point.time), y(point.value));
    });
    ctx.stroke();
    ctx.setLineDash([]);
    for (const point of path) {
      ctx.beginPath();
      ctx.arc(x(point.time), y(point.value), 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

const historyDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: 'numeric', day: 'numeric'
});

function dailyRatingPoints(games) {
  const days = new Map();
  for (const game of games) {
    const playedAt = Date.parse(game.played_at);
    if (!Number.isFinite(playedAt) || !Number.isFinite(game.elo)) continue;
    const {year, month, day} = Object.fromEntries(
      historyDay.formatToParts(playedAt).map(part => [part.type, part.value])
    );
    const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
    const last = days.get(time);
    if (!last || playedAt > last.playedAt) days.set(time, {time, playedAt, value: game.elo});
  }
  return [...days.values()].sort((a, b) => a.time - b.time);
}

function installAccuracy(id, profileRequest, details) {
  const mode = document.getElementById('accuracy-mode');
  const scope = document.getElementById('accuracy-scope');
  const status = document.getElementById('accuracy-status');
  const table = document.getElementById('accuracy-summary');
  const body = table.tBodies[0];
  const chart = document.getElementById('accuracy-chart');
  const legend = document.getElementById('accuracy-legend');
  const format = new Intl.NumberFormat(undefined, {maximumFractionDigits: 2});
  table.hidden = chart.hidden = legend.hidden = true;
  status.textContent = '';
  details.hidden = false;
  let load;

  async function render() {
    if (!details.open) return;
    if (!load) {
      status.textContent = 'Loading accuracy…';
      load = fetch('/api/player-accuracy?id=' + encodeURIComponent(id), {signal: AbortSignal.timeout(6000)})
        .then(async response => {
          if (!response.ok) throw new Error();
          return (await response.json()).days;
        }).catch(() => null);
    }
    const days = await load;
    if (profileRequest !== playerProfileRequest || !details.open) return;
    if (!days) {
      status.textContent = 'Accuracy is currently unavailable.';
      load = null;
      return;
    }
    const first = scope.value === 'first';
    const runsKey = first ? 'first_runs' : 'runs';
    const totalKey = first ? 'first_total' : 'total';
    const modeDays = days.filter(day => day.mode === mode.value);
    body.replaceChildren();
    const series = Object.keys(historyStyles).map(size => {
      const byDay = modeDays.filter(day => day.size === size);
      const row = body.insertRow();
      const label = document.createElement('th');
      label.scope = 'row';
      label.textContent = sizeLabels[size];
      row.append(label);
      for (const [runs, total] of [['first_runs', 'first_total'], ['runs', 'total']]) {
        const count = byDay.reduce((sum, day) => sum + day[runs], 0);
        const jumps = byDay.reduce((sum, day) => sum + day[total], 0);
        row.insertCell().textContent = count ? format.format(jumps / count) : '—';
      }
      return {size, points: byDay.filter(day => day[runsKey]).map(day => ({
        time: Date.parse(day.day), value: day[totalKey] / day[runsKey]
      }))};
    });
    table.hidden = false;
    legend.hidden = !series.some(entry => entry.points.length);
    drawHistory(chart, legend, series, 'Extra jumps');
    status.textContent = chart.hidden ? 'No completed attempts in this view yet.' : '';
  }

  details.ontoggle = mode.onchange = scope.onchange = () => void render();
}

function installRatingHistory(id, sizePicker, profileRequest) {
  const status = document.getElementById('player-history-status');
  const chartStatus = document.getElementById('player-history-chart-status');
  const list = document.getElementById('player-history-games');
  const chart = document.getElementById('player-history-chart');
  const legend = document.getElementById('player-history-legend');
  let load;
  chart.hidden = true;
  legend.hidden = true;
  chartStatus.textContent = '';
  list.replaceChildren();
  status.textContent = '';
  return async () => {
    if (!load) {
      chartStatus.textContent = 'Loading rating history…';
      load = Promise.allSettled(Object.keys(historyStyles).map(size => fetchRatingHistory(id, size)));
    }
    const results = await load;
    if (profileRequest !== playerProfileRequest) return;
    const sizes = Object.keys(historyStyles);
    const series = results.map((result, index) => ({
      size: sizes[index], failed: result.status === 'rejected',
      points: dailyRatingPoints(result.value || [])
    }));
    legend.hidden = false;
    drawHistory(chart, legend, series, 'Elo');
    chartStatus.textContent = series.some(entry => entry.points.length) ? ''
      : series.every(entry => entry.failed) ? 'Rating history is unavailable.' : 'No ranked games yet.';
    list.replaceChildren();
    const games = results[sizes.indexOf(sizePicker.value)]?.value;
    status.textContent = !games ? 'Rating history is unavailable for this size.'
      : games.length ? 'Most recent ranked games' : 'No ranked games for this size yet.';
    if (games) renderRatingGames(list, games);
  };
}

(function installSocial() {
  const get = id => document.getElementById(id);
  const onlineCount = get('online-count');
  const friendsButton = get('friends-open');
  const dialog = get('friends-dialog');
  const list = get('friends-list');
  const invitationsList = get('friends-invites');
  const status = get('friends-status');
  const addFriend = get('player-add-friend');
  const challenge = get('player-challenge');
  const profileStatus = get('player-friend-status');
  const notice = get('invite-notice');
  const noticeText = get('invite-notice-text');
  const dismissedNotices = new Set();
  let activeNotice = null;
  let nextPresenceAt = 0;
  let presenceToken;
  let refreshing = false;

  const bytes = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  let visitor = bytes.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  try {
    const saved = localStorage.getItem('sprungwerk.visitor');
    if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(saved || '')) visitor = saved;
    else localStorage.setItem('sprungwerk.visitor', visitor);
  } catch {
    // A temporary ID still works when storage is disabled.
  }

  let profileId = null;
  let friends = [];
  let invitations = [];
  let hostRoom = null;
  let friendsRequest = 0;

  async function socialRequest(path, token, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: {
        ...(body ? {'Content-Type': 'application/json'} : {}),
        ...(token ? {Authorization: 'Bearer ' + token} : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }

  function paintFriendAction() {
    const own = window.sprungwerkAccount?.playerId();
    addFriend.hidden = !profileId || !own || profileId === own;
    challenge.hidden = addFriend.hidden;
    if (addFriend.hidden) return;
    const state = friends.find(friend => friend.player_id === profileId)?.state;
    addFriend.textContent = state === 'incoming' ? 'Accept friend request'
      : state === 'friend' ? 'Friends' : state === 'sent' ? 'Friend request sent' : 'Add friend';
    addFriend.disabled = state === 'friend' || state === 'sent';
  }

  function renderNotice() {
    activeNotice = invitations.find(invite => !dismissedNotices.has(invite.code)) ?? null;
    notice.hidden = !activeNotice || dialog.open;
    const message = activeNotice ? activeNotice.name + ' challenged you to a race.' : '';
    if (noticeText.textContent !== message) noticeText.textContent = message;
  }

  get('invite-notice-close').addEventListener('click', () => {
    if (activeNotice) dismissedNotices.add(activeNotice.code);
    renderNotice();
  });
  get('invite-notice-view').addEventListener('click', () => {
    if (activeNotice) dismissedNotices.add(activeNotice.code);
    openFriends();
  });
  dialog.addEventListener('close', renderNotice);

  function renderFriends() {
    renderNotice();
    const count = friends.filter(friend => friend.online).length;
    const requests = friends.filter(friend => friend.state === 'incoming').length;
    const notices = [
      invitations.length ? invitations.length + (invitations.length === 1 ? ' invite' : ' invites') : '',
      requests ? requests + (requests === 1 ? ' request' : ' requests') : ''
    ].filter(Boolean);
    friendsButton.textContent = ['Friends', ...notices, count + ' online'].join(' · ');
    friendsButton.classList.toggle('has-notices', notices.length > 0);
    if (!dialog.open) return;
    get('friends-title').textContent = hostRoom ? 'Invite a friend' : 'Friends';
    status.textContent = friends.length ? count + ' friends online' : 'Add friends from a player profile in the leaderboards.';
    list.replaceChildren();
    invitationsList.replaceChildren();
    for (const invitation of hostRoom ? [] : invitations) {
      const row = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = invitation.name + ' challenged you to a race.';
      const join = document.createElement('a');
      join.href = '?room=' + encodeURIComponent(invitation.code);
      join.className = 'secondary';
      join.textContent = 'Join room';
      const dismiss = document.createElement('button');
      dismiss.className = 'secondary';
      dismiss.type = 'button';
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', () => void dismissInvitation(invitation.code, dismiss));
      row.append(text, join, dismiss);
      invitationsList.append(row);
    }
    const visibleFriends = hostRoom ? friends.filter(friend => friend.state === 'friend') : friends;
    if (hostRoom && !visibleFriends.length) status.textContent = 'No confirmed friends to invite yet.';
    for (const friend of visibleFriends) {
      const row = document.createElement('li');
      row.append(playerNameControl({display_name: friend.display_name, account_id: friend.player_id}));
      const activity = document.createElement('small');
      activity.textContent = friend.state === 'friend' ? (friend.online ? 'Online' : 'Offline')
        : friend.state === 'incoming' ? 'Friend request' : 'Request sent';
      row.append(activity);
      if (hostRoom) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = 'Send invitation';
        button.addEventListener('click', () => void sendInvitation(hostRoom, friend, button));
        row.append(button);
        list.append(row);
        continue;
      }
      if (friend.state === 'friend') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = 'Challenge';
        button.addEventListener('click', () => challengePlayer(friend.player_id, button, status, true));
        row.append(button);
      }
      const operations = friend.state === 'incoming' ? [['Accept', 'accept'], ['Decline', 'remove']]
        : [[friend.state === 'friend' ? 'Remove' : 'Cancel', 'remove']];
      for (const [label, operation] of operations) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = label;
        button.addEventListener('click', () => void changeFriend(friend.player_id, operation, status, button));
        row.append(button);
      }
      list.append(row);
    }
  }

  async function loadFriends(token) {
    const attempt = ++friendsRequest;
    const data = await socialRequest('/api/friends', token);
    if (attempt !== friendsRequest || data.playerId !== window.sprungwerkAccount?.playerId()) return;
    const nextInvites = data.invitations || [];
    const changed = JSON.stringify([friends, invitations]) !== JSON.stringify([data.friends, nextInvites]);
    friends = data.friends;
    invitations = nextInvites;
    if (changed) renderFriends();
    paintFriendAction();
  }

  async function refreshSocial() {
    if (document.hidden || refreshing) return;
    refreshing = true;
    try {
      await window.sprungwerkAccountReady;
      const token = await window.sprungwerkAccount?.accessToken();
      friendsButton.hidden = !token;
      if (!token && (friends.length || invitations.length)) {
        friends = [];
        invitations = [];
        friendsRequest++;
        renderFriends();
        paintFriendAction();
      }
      const tasks = token ? [loadFriends(token)] : [];
      if (token !== presenceToken || Date.now() >= nextPresenceAt) {
        tasks.push(socialRequest('/api/versus', token, {action: 'presence', visitor}).then(data => {
          presenceToken = token;
          nextPresenceAt = Date.now() + 30_000;
          onlineCount.textContent = data.online + (data.online === 1 ? ' player online' : ' players online');
          onlineCount.hidden = false;
        }));
      }
      const results = await Promise.allSettled(tasks);
      if (token && dialog.open && results[0]?.status === 'rejected') {
        status.textContent = results[0].reason.message || 'Friends are currently unavailable.';
      }
    } catch (error) {
      if (dialog.open) status.textContent = error.message || 'Friends are currently unavailable.';
    } finally {
      refreshing = false;
    }
  }

  async function changeFriend(player, operation, feedback, button) {
    button.disabled = true;
    try {
      const token = await window.sprungwerkAccount?.accessToken();
      if (!token) throw new Error('Log in to add friends.');
      await socialRequest('/api/versus', token, {action: 'friend', player, operation});
      await loadFriends(token);
      if (feedback === profileStatus && profileId === player) {
        feedback.textContent = operation === 'accept' ? 'Friend request accepted.' : 'Friend request sent.';
      }
    } catch (error) {
      if (feedback !== profileStatus || profileId === player) feedback.textContent = error.message;
    } finally {
      if (button === addFriend) paintFriendAction();
      else button.disabled = false;
    }
  }

  async function sendInvitation(room, friend, button) {
    button.disabled = true;
    button.textContent = 'Sending…';
    try {
      const token = await window.sprungwerkAccount?.accessToken();
      await socialRequest('/api/versus', token, {action: 'invite-friend', code: room.code, token: room.token, player: friend.player_id});
      status.textContent = 'Invitation sent to ' + friend.display_name + '.';
      button.textContent = 'Sent';
    } catch (error) {
      status.textContent = error.message;
      button.textContent = 'Send invitation';
      button.disabled = false;
    }
  }

  async function dismissInvitation(code, button) {
    button.disabled = true;
    try {
      const token = await window.sprungwerkAccount?.accessToken();
      await socialRequest('/api/versus', token, {action: 'invite-dismiss', code});
      invitations = invitations.filter(invite => invite.code !== code);
      renderFriends();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  function openFriends(room = null) {
    hostRoom = room;
    if (!dialog.open) dialog.showModal();
    renderFriends();
    void refreshSocial();
  }

  window.sprungwerkSocial = {
    openFriends,
    configurePlayer(id) {
      profileId = id;
      profileStatus.textContent = '';
      paintFriendAction();
    }
  };

  function challengePlayer(id, button, status, openSetup) {
    window.dispatchEvent(new CustomEvent('sprungwerk-profile-challenge', {
      detail: {id, button, status, openSetup}
    }));
  }
  challenge.addEventListener('click', () => {
    if (profileId) challengePlayer(profileId, challenge, profileStatus, dialog.open);
  });
  addFriend.addEventListener('click', () => {
    if (!profileId) return;
    const incoming = friends.some(friend => friend.player_id === profileId && friend.state === 'incoming');
    void changeFriend(profileId, incoming ? 'accept' : 'request', profileStatus, addFriend);
  });
  friendsButton.addEventListener('click', () => openFriends());
  window.addEventListener('sprungwerk-user-change', () => void refreshSocial());
  document.addEventListener('visibilitychange', () => void refreshSocial());
  window.addEventListener('focus', () => void refreshSocial());
  window.addEventListener('pageshow', () => void refreshSocial());
  setInterval(() => void refreshSocial(), 5000);
  void refreshSocial();
})();
