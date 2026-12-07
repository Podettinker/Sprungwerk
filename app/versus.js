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
  const rankedMode = get('versus-ranked-mode');
  const privateMode = get('versus-private-mode');
  const casualMode = get('versus-casual-mode');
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
      if (result.open) result.close();
      return;
    }
    const done = data.complete || data.player.finishedAt !== null || data.player.gaveUp;
    if (!done) return;
    const won = data.winner === data.player.id;
    get('versus-result-title').textContent = won ? 'Du hast gewonnen!' : data.player.gaveUp ? 'Du hast aufgegeben' : 'Dein Mitspieler hat gewonnen';
    get('versus-result-text').textContent = data.complete
      ? 'Du ' + data.scores[data.player.id] + ' : ' + data.scores[1 - data.player.id] + ' Gegner' +
        (data.seriesOver ? ' · Serie beendet' : '')
      : 'Dein Mitspieler kann den Lauf noch beenden.';
    result.classList.toggle('winner', won);
    get('result-same').hidden = get('result-next').hidden = data.quick || data.departed || ratingPending(data) || !(data.host && data.complete && !data.seriesOver);
    const rematch = get('result-rematch');
    rematch.hidden = !data.quick || !data.complete || data.departed;
    rematch.disabled = data.rematch || ratingPending(data);
    rematch.textContent = data.rematch ? 'Warte auf Revanche …' : data.opponentRematch ? 'Revanche annehmen' : 'Revanche';
    const rating = data.rating;
    get('versus-rating').textContent = !rating ? '' : rating.result
      ? (rating.result.points > 0 ? '+' : '') + rating.result.points + ' Elo · Neu ' + rating.result.total
      : !rating.enabled ? 'Elo ist noch nicht eingerichtet.'
      : rating.failed ? 'Das Rating konnte nicht gespeichert werden.' : 'Elo wird gespeichert …';
    get('result-search').hidden = !data.quick || !data.complete;
    get('result-setup').hidden = data.quick || data.departed || ratingPending(data) || !(data.host && data.complete && data.seriesOver);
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
    if (data.quick || !data.host || data.opponent) return;
    if (location.hostname === '127.0.0.1' && session.addresses.length === 0) {
      box.textContent = 'Der Host hat gerade keine LAN-Adresse. Verbindet beide Geräte mit demselben Netzwerk.';
    }
    const urls = session.addresses.length ? session.addresses : location.hostname === '127.0.0.1'
      ? [] : [new URL('/?room=' + data.code, location.href).href];
    if (!urls.length) return;
    const label = document.createElement('p');
    label.textContent = 'Raum ' + data.code + ' · Mit der Handykamera scannen oder den Link teilen.';
    const image = document.createElement('img');
    image.className = 'invite-qr';
    image.width = image.height = 156;
    image.alt = 'QR-Code für Raum ' + data.code;
    const link = document.createElement('a');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'secondary';
    copy.textContent = 'Link kopieren';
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
        feedback.textContent = 'Link kopiert.';
      } catch {
        fallback.value = url;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        if (document.execCommand('copy')) {
          fallback.hidden = true;
          copy.focus();
          feedback.textContent = 'Link kopiert.';
        } else {
          feedback.textContent = 'Der Link ist markiert. Du kannst ihn jetzt kopieren.';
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
    if (!data.quick) get('versus-title').textContent = data.ranked ? 'Privatraum · Ranked' : 'Privatraum · Unranked';
    get('versus-leave').hidden = false;
    get('versus-create').hidden = true;
    get('versus-join').hidden = true;
    quickControls.hidden = true;
    modeControls.hidden = true;
    for (const id of ['versus-save-setup', 'versus-cancel-setup', 'versus-setup-note']) get(id).hidden = !edit;
    if (edit && change) {
      get('versus-rated').value = data.ranked ? 'ranked' : 'unranked';
      get('versus-size').value = data.size;
      get('versus-hints').checked = data.hints;
      get('versus-target').value = String(data.target);
      get('versus-enemy').value = data.enemy;
      get('versus-handicap').value = data.handicap || 'off';
      get('versus-extra-host').value = data.extraHost ?? 0;
      get('versus-extra-guest').value = data.extraGuest ?? 0;
      updateHandicapFields();
    }
    const start = get('versus-start');
    const between = !data.quick && data.host && !data.ended && !data.departed && !ratingPending(data) && !data.setup && (data.start === null || data.complete);
    get('versus-room-setup').hidden = !between;
    start.hidden = !between || !data.opponent || data.seriesOver;
    start.textContent = data.start === null ? 'Rennen starten'
      : 'Nächstes Rennen · gleiche Karte';
    const newMap = get('versus-new-map');
    newMap.hidden = start.hidden || data.start === null;
    newMap.textContent = 'Nächstes Rennen · neue Karte';
    if (change) showInvites(data);
    game.state(data, data.now + (performance.now() - sentAt) / 2 - performance.now(), focus);
    if (change) updateResult(data);
    if (data.rating?.result?.total !== undefined && data.rating.result.total !== previousElo) {
      previousElo = data.rating.result.total;
      window.dispatchEvent(new CustomEvent('sprungwerk-elo', {detail: previousElo}));
    }
    if (data.ended) {
      message.textContent = invited ? 'Der Raum wurde geschlossen.' : 'Der Raum wurde verlassen. Öffne Versus erneut für ein neues Rennen.';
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
        quickButton.textContent = 'Suche abbrechen';
        get('versus-setup').hidden = true;
        message.textContent = 'Gegner wird gesucht …';
        return;
      }
      if (data.token) {
        clearInterval(timer);
        ticket = null;
        session = {code: data.code, token: data.token, addresses: data.addresses || []};
        timer = setInterval(() => request('state'), 150);
      }
      receive(data, sentAt, payload?.focus);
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
          ? 'Verbindung unterbrochen. Versuche, den Raum wieder zu erreichen …'
          : error.message === 'Failed to fetch' ? 'Der Spielserver ist nicht erreichbar.' : error.message;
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
    get('versus-title').textContent = invited ? 'Rennen beitreten' : 'VERSUS · LIVE-RENNEN';
    modeControls.hidden = invited;
    rankedMode.setAttribute('aria-pressed', String(mode === 'ranked'));
    casualMode.setAttribute('aria-pressed', String(mode === 'casual'));
    privateMode.setAttribute('aria-pressed', String(mode === 'private'));
    get('versus-host-settings').hidden = invited;
    get('invite-account-controls').hidden = !invited;
    get('versus-setup').hidden = mode !== 'private';
    quickControls.hidden = invited || (mode !== 'ranked' && mode !== 'casual');
    quickButton.hidden = mode === 'ranked' && !window.sprungwerkAccount;
    get('quick-unavailable').hidden = mode !== 'ranked' || Boolean(window.sprungwerkAccount);
    quickButton.textContent = 'Gegner suchen';
    get('versus-create').hidden = false;
    get('versus-join').hidden = false;
    get('versus-score').hidden = true;
    get('versus-clock').hidden = true;
    for (const id of ['versus-room-setup', 'versus-save-setup', 'versus-cancel-setup', 'versus-setup-note']) get(id).hidden = true;
    get('versus-start').hidden = true;
    get('versus-new-map').hidden = true;
    get('versus-give-up').hidden = true;
    get('versus-restart').hidden = true;
    get('versus-action-error').hidden = true;
    updateHandicapFields();
    get('versus-invite').replaceChildren();
    message.textContent = invited ? 'Einladung zu Raum ' + inviteCode + '.'
      : mode === 'private' ? 'Eröffne einen Raum oder tritt mit einem Raumcode bei.'
      : mode === 'casual' ? 'Spiel gegen einen zufälligen Gegner. Ein Konto ist dafür nicht nötig.'
      : mode === 'ranked' ? 'Ein Rennen auf einer extragroßen Karte mit zufälliger roter Figur.' : '';
    game.enter();
  }

  function leave() {
    if (panel.hidden) return true;
    if (snapshot?.start !== null && snapshot?.start !== undefined && !snapshot.complete && !snapshot.ended &&
        !window.confirm('Das Rennen läuft noch. Möchtest du es verlassen?')) return false;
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
      catch { get('status').textContent = 'Der lokale Spielserver konnte nicht gestartet werden.'; }
      return;
    }
    if (panel.hidden) {
      get('versus-rated').value = data.ranked ? 'ranked' : 'unranked';
      get('versus-size').value = get('size').value;
      get('versus-hints').checked = get('hints-toggle').getAttribute('aria-pressed') === 'true';
      open();
    }
  });
  get('versus-leave').addEventListener('click', leave);
  function updateHandicapFields() {
    get('versus-extra-fields').hidden = get('versus-handicap').value !== 'manual';
  }
  get('versus-handicap').addEventListener('change', updateHandicapFields);
  const settings = () => ({
    ranked: get('versus-rated').value === 'ranked',
    size: get('versus-size').value, hints: get('versus-hints').checked,
    target: Number(get('versus-target').value), enemy: get('versus-enemy').value,
    handicap: get('versus-handicap').value,
    extraHost: Number(get('versus-extra-host').value), extraGuest: Number(get('versus-extra-guest').value)
  });
  async function findOpponent() {
    if (ticket) {
      stop();
      open(currentMode);
      return;
    }
    if (currentMode === 'casual') {
      await request('quick-guest', {});
      return;
    }
    const attempt = generation;
    const token = await window.sprungwerkAccount?.accessToken();
    if (attempt !== generation || panel.hidden) return;
    if (!token) {
      window.sprungwerkAccount?.open();
      message.textContent = 'Melde dich für die Gegnersuche an.';
      return;
    }
    await request('quick-search', {}, token);
  }

  window.addEventListener('sprungwerk-account-ready', () => {
    quickButton.hidden = false;
    get('quick-unavailable').hidden = true;
  });
  rankedMode.addEventListener('click', () => {
    stop();
    open('ranked');
  });
  casualMode.addEventListener('click', () => {
    stop();
    open('casual');
  });
  privateMode.addEventListener('click', () => {
    stop();
    open('private');
  });
  quickButton.addEventListener('click', findOpponent);
  get('result-search').addEventListener('click', () => {
    const mode = snapshot?.casual ? 'casual' : 'ranked';
    stop();
    open(mode);
    findOpponent();
  });
  async function privateRequest(action, data) {
    const attempt = generation;
    try {
      await window.sprungwerkAccountReady;
      const token = await window.sprungwerkAccount?.accessToken();
      if (attempt === generation && !panel.hidden) request(action, data, token);
    } catch {
      if (attempt === generation) message.textContent = 'Die Anmeldung konnte nicht geprüft werden. Versuche es erneut.';
    }
  }
  if (invited) {
    Promise.resolve(window.sprungwerkAccountReady).then(() => {
      if (!window.sprungwerkAccount) get('invite-identity').textContent = 'Die Anmeldung ist hier gerade nicht verfügbar.';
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
  get('versus-start').addEventListener('click', () => request('start'));
  get('versus-new-map').addEventListener('click', () => request('start', {newMap: true}));
  get('result-setup').addEventListener('click', () => request('setup'));
  get('result-rematch').addEventListener('click', () => request('quick-rematch', {round: snapshot.round}));
  get('result-same').addEventListener('click', () => request('start'));
  get('result-next').addEventListener('click', () => request('start', {newMap: true}));
  get('versus-restart').addEventListener('click', () => {
    if (snapshot) request('restart-run', {round: snapshot.round, attempt: snapshot.player.attempt});
  });
  get('versus-give-up').addEventListener('click', () => {
    if (snapshot && window.confirm('Diesen Lauf aufgeben?')) request('give-up', {round: snapshot.round});
  });
  window.addEventListener('pagehide', () => {
    if (ticket) navigator.sendBeacon('/api/versus', JSON.stringify({action: 'quick-cancel', ticket}));
    if (session) navigator.sendBeacon('/api/versus', JSON.stringify({action: 'leave', ...session}));
  });

  get('leaderboard-open').addEventListener('click', async () => {
    const board = get('leaderboard-dialog');
    const info = get('leaderboard-status');
    const table = get('leaderboard-table');
    const rows = get('leaderboard-players');
    if (!board.open) board.showModal();
    rows.replaceChildren();
    table.hidden = true;
    info.textContent = 'Rangliste wird geladen …';
    try {
      const response = await fetch('/api/leaderboard', {signal: AbortSignal.timeout(6000)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      for (const [index, player] of data.players.entries()) {
        const row = rows.insertRow();
        for (const value of [index + 1, player.display_name, player.rating, player.games]) {
          row.insertCell().textContent = value;
        }
      }
      table.hidden = !data.players.length;
      info.textContent = data.players.length ? '' : 'Es gibt noch keine gewerteten Spiele.';
    } catch (error) {
      info.textContent = error.message || 'Die Rangliste ist gerade nicht verfügbar.';
    }
  });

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
