const http = require('node:http');
const {randomBytes, randomInt, randomUUID} = require('node:crypto');
const {networkInterfaces} = require('node:os');
const {createReadStream} = require('node:fs');
const {stat} = require('node:fs/promises');
const {join} = require('node:path');
const {makeCourse, neighbors, dailyChallenge, enemyPatrol, sizes} = require('./app/spiel.js');

const types = {
  'web-paket.html': 'text/html; charset=utf-8',
  'account.js': 'text/javascript; charset=utf-8', 'supabase.js': 'text/javascript; charset=utf-8',
  'supabase.LICENSE': 'text/plain; charset=utf-8',
  'index.html': 'text/html; charset=utf-8', 'spiel.js': 'text/javascript; charset=utf-8',
  'versus.js': 'text/javascript; charset=utf-8', 'download.js': 'text/javascript; charset=utf-8',
  'download.html': 'text/html; charset=utf-8', 'update.html': 'text/html; charset=utf-8', 'qrcode.js': 'text/javascript; charset=utf-8', 'style.css': 'text/css; charset=utf-8',
  'icon.svg': 'image/svg+xml', 'sw.js': 'text/javascript; charset=utf-8',
  'spiel.webmanifest': 'application/manifest+json'
};

function createServer({downloads, supabaseUrl, supabasePublishableKey, supabaseSecretKey} = {}) {
  const rooms = new Map();
  const searches = new Map();
  const dailyRuns = new Map();

  function respond(res, status, data) {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
  }

  function freshPlayer(token, id, course) {
    return {token, id, cell: course.start, moves: 0, pawns: new Set(course.pawns), used: new Set(), finishedAt: null, gaveUpAt: null, hits: 0, attempt: 0};
  }

  const done = player => player.finishedAt !== null || player.gaveUpAt !== null;
  const complete = room => room.stopAt !== null || (room.players.length === 2 && room.players.every(done));
  const boardId = course => [course.start, course.goal, ...[...course.platforms].sort((a, b) => a - b)].join(',');

  const targets = [1, 3, 5, 10];
  const pieces = ['rook', 'bishop', 'king', 'queen'];
  const enemies = ['none', 'random', ...pieces];
  const extraCount = value => Number.isInteger(value) ? Math.min(20, Math.max(0, value)) : 0;
  const settings = data => ({
    ranked: data.ranked === true, hints: data.hints !== false, target: targets.includes(data.target) ? data.target : 3,
    enemy: enemies.includes(data.enemy) ? data.enemy : data.rook === true ? 'rook' : 'none',
    handicap: ['elo', 'manual'].includes(data.handicap) ? data.handicap : 'off',
    extraHost: extraCount(data.extraHost), extraGuest: extraCount(data.extraGuest)
  });
  const seriesOver = room => room.scores.some(score => score >= room.target);

  function freshTrack(size, enemy, previous, withHandicap = false) {
    const required = enemy === 'random' ? pieces : enemy === 'none' ? [] : [enemy];
    for (;;) {
      const seed = randomInt(1, 0x100000000);
      const course = makeCourse(seed, size);
      const patrols = Object.fromEntries(required.map(piece => [piece, enemyPatrol(course, piece)]));
      const extraPatrols = withHandicap ? pieces.map(piece => ({piece, path: patrols[piece] ?? enemyPatrol(course, piece)}))
        .filter(patrol => patrol.path.length) : [];
      if (required.every(piece => patrols[piece].length) && (!withHandicap || extraPatrols.length) &&
          (!previous || boardId(course) !== previous)) return {seed, course, patrols, extraPatrols};
    }
  }

  function patrolTick(room, now) {
    if (room.ended || !room.patrol.length || room.start === null || now < room.start || complete(room)) return -1;
    return Math.floor((now - room.start) / (room.piece === 'queen' ? 750 : 1100));
  }

  function sendToStart(room, player) {
    player.cell = room.course.start;
    player.hits++;
  }

  function advancePatrol(room, now) {
    const current = patrolTick(room, now);
    if (current <= room.patrolTick) return;
    // Checking a whole patrol cycle is sufficient if nobody sent a request for a while.
    const first = Math.max(room.patrolTick + 1, current - room.patrol.length + 1);
    for (let tick = first; tick <= current; tick++) {
      const cell = room.patrol[tick % room.patrol.length];
      for (const player of room.players) {
        if (!done(player) && player.cell === cell) {
          sendToStart(room, player);
          room.revision++;
        }
      }
    }
    room.patrolTick = current;
  }

  function enemyCell(room, now) {
    const tick = patrolTick(room, now);
    return tick < 0 ? null : room.patrol[tick % room.patrol.length];
  }

  function handicapCounts(room) {
    if (room.handicap === 'manual') return [room.extraHost, room.extraGuest];
    if (room.handicap !== 'elo') return [0, 0];
    const [host, guest] = room.profiles.map(profile => profile.elo);
    if (!Number.isInteger(host) || !Number.isInteger(guest)) return null;
    return [Math.floor(Math.max(0, host - guest) / 20), Math.floor(Math.max(0, guest - host) / 20)];
  }

  function buildHandicap(room, counts) {
    const options = room.extraPatrols.flatMap(patrol =>
      patrol.path.map((_, offset) => ({...patrol, offset})));
    room.extraTracks = counts.map(count => {
      const remaining = [...options];
      return Array.from({length: count}, () => remaining.length
        ? remaining.splice(randomInt(remaining.length), 1)[0]
        : options[randomInt(options.length)]);
    });
    room.extraTick = -1;
  }

  function extraTick(room, now) {
    if (room.ended || room.start === null || now < room.start || complete(room)) return -1;
    return Math.floor((now - room.start) / 1000);
  }

  const extraCell = (patrol, tick) => patrol.path[(tick + patrol.offset) % patrol.path.length];

  function extraFigures(room, id, now) {
    const tick = extraTick(room, now);
    if (tick < 0) return [];
    return room.extraTracks[id].map(patrol => ({piece: patrol.piece, cell: extraCell(patrol, tick)}));
  }

  function advanceHandicap(room, now) {
    const tick = extraTick(room, now);
    if (tick <= room.extraTick) return;
    for (const player of room.players) {
      if (done(player)) continue;
      const hit = room.extraTracks[player.id].some(patrol => {
        const first = Math.max(room.extraTick + 1, tick - patrol.path.length + 1);
        for (let cursor = first; cursor <= tick; cursor++) {
          if (player.cell === extraCell(patrol, cursor)) return true;
        }
        return false;
      });
      if (hit) {
        sendToStart(room, player);
        room.revision++;
      }
    }
    room.extraTick = tick;
  }

  const ratingsEnabled = Boolean(supabaseUrl && supabaseSecretKey);
  function ratingsRequest(path, body) {
    return fetch(new URL('/rest/v1/' + path, supabaseUrl), {
      method: body ? 'POST' : 'GET',
      headers: {apikey: supabaseSecretKey, 'Content-Type': 'application/json',
        ...(supabaseSecretKey.startsWith('sb_secret_') ? {} : {Authorization: 'Bearer ' + supabaseSecretKey})},
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000)
    }).then(response => {
      if (!response.ok) throw new Error('Ratings request failed: ' + response.status);
      return response.json();
    });
  }

  async function publicProfile(identity) {
    const name = typeof identity.user_metadata?.display_name === 'string'
      ? identity.user_metadata.display_name.trim().slice(0, 24) : '';
    if (!ratingsEnabled) return {name: name || 'Spieler', elo: null};
    try {
      const row = (await ratingsRequest('sprungwerk_ratings?select=rating&account_id=eq.' +
        encodeURIComponent(identity.id) + '&limit=1'))[0];
      return {name: name || 'Spieler', elo: row?.rating ?? 1000};
    } catch {
      return {name: name || 'Spieler', elo: null};
    }
  }

  async function roomMember(req) {
    const identity = req.headers.authorization ? await verifiedIdentity(req) : null;
    if (!identity || identity.error) return {account: null, profile: {name: 'Gast', elo: null}};
    const profile = await publicProfile(identity);
    return {account: {id: identity.id, name: profile.name}, profile};
  }

  const isRated = room => room.quick?.rated ?? room.ranked;
  const newRatingMatch = () => ({id: randomUUID(), rating: null});
  const ratingPending = room => isRated(room) && ratingsEnabled && room.winner !== null &&
    !room.ratingMatch.rating && !room.ratingMatch.failed;

  function rankedError(accounts) {
    if (!ratingsEnabled) return [503, {error: 'Elo ist noch nicht eingerichtet.'}];
    if (accounts.some(account => !account)) return [401, {error: 'Für Ranked müssen beide Spieler eingeloggt sein.'}];
    if (accounts.length === 2 && accounts[0].id === accounts[1].id) {
      return [409, {error: 'Für Ranked braucht ihr zwei verschiedene Konten.'}];
    }
    return null;
  }

  function award(room, playerId) {
    if (room.winner !== null) return;
    room.winner = playerId;
    room.scores[playerId]++;
    if (!isRated(room) || !ratingsEnabled) return;
    const winner = room.accounts[playerId];
    const loser = room.accounts[1 - playerId];
    const match = room.ratingMatch;
    const settle = async attempt => {
      try {
        match.rating = await ratingsRequest('rpc/sprungwerk_rate_match', {
          p_match: match.id, p_winner: winner.id, p_loser: loser.id,
          p_winner_name: winner.name, p_loser_name: loser.name
        });
        room.profiles[playerId].elo = match.rating.winnerRating;
        room.profiles[1 - playerId].elo = match.rating.loserRating;
        room.revision++;
      } catch {
        if (attempt < 4) {
          setTimeout(() => settle(attempt + 1), 1000 * 2 ** attempt).unref();
        } else {
          match.failed = true;
          if (room.ratingMatch === match) room.revision++;
        }
      }
    };
    void settle(0);
  }

  function view(room, player) {
    const opponent = room.players.find(candidate => candidate !== player);
    const now = Date.now();
    return {
      code: room.code, ranked: Boolean(isRated(room)), quick: Boolean(room.quick), casual: Boolean(room.quick && !room.quick.rated), host: player.id === 0, size: room.size, hints: room.hints, seed: room.seed,
      round: room.round, revision: room.revision, now, start: room.start, winner: room.winner,
      extraFigures: extraFigures(room, player.id, now),
      handicaps: room.extraTracks.map(tracks => tracks.length),
      handicap: room.handicap, extraHost: room.extraHost, extraGuest: room.extraGuest,
      scores: room.scores, target: room.target, seriesOver: seriesOver(room), enemy: room.enemy,
      piece: room.piece, enemyCell: enemyCell(room, now), setup: room.setup, stopAt: room.stopAt,
      departed: Boolean(room.departed),
      rematch: room.quick?.rematch.has(player.id) || false,
      opponentRematch: room.quick?.rematch.has(1 - player.id) || false,
      rating: isRated(room) ? {enabled: ratingsEnabled, failed: Boolean(room.ratingMatch.failed),
        result: room.ratingMatch.rating && (room.winner === player.id
          ? {points: room.ratingMatch.rating.points, total: room.ratingMatch.rating.winnerRating}
          : {points: -room.ratingMatch.rating.points, total: room.ratingMatch.rating.loserRating})} : null,
      ended: room.ended, complete: complete(room), player: {id: player.id, ...room.profiles[player.id], cell: player.cell, moves: player.moves,
        pawns: [...player.pawns], used: [...player.used], finishedAt: player.finishedAt,
        gaveUp: player.gaveUpAt !== null, gaveUpAt: player.gaveUpAt, hits: player.hits, attempt: player.attempt},
      opponent: opponent ? {...room.profiles[opponent.id], cell: opponent.cell, moves: opponent.moves, pawns: opponent.pawns.size,
        finishedAt: opponent.finishedAt, gaveUp: opponent.gaveUpAt !== null} : null
    };
  }

  function openRoom(size, options) {
    for (const [id, room] of rooms) {
      if (Date.now() - room.lastActive > 3_600_000) rooms.delete(id);
    }
    if (rooms.size >= 300) return null;
    let code;
    do { code = randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(code));
    const track = freshTrack(size, options.enemy, null, Boolean(options.handicap && options.handicap !== 'off'));
    const host = freshPlayer(randomBytes(24).toString('hex'), 0, track.course);
    const room = {code, size, ...options, ...track, scores: [0, 0], setup: false,
      accounts: [null, null], ratingMatch: newRatingMatch(), players: [host], profiles: [{name: 'Gast', elo: null}, {name: 'Gast', elo: null}], lastActive: Date.now(), round: 0, revision: 0, start: null,
      winner: null, ended: false, patrolTick: -1, stopAt: null, piece: null, patrol: [], extraTracks: [[], []], extraTick: -1};
    rooms.set(code, room);
    return room;
  }

  function searchView(search) {
    if (!search.room) return [200, {ticket: search.ticket}];
    return [200, {...view(search.room, search.player), token: search.player.token}];
  }

  async function verifiedIdentity(req) {
    const bearer = req.headers.authorization;
    if (!bearer?.startsWith('Bearer ') || !supabaseUrl || !supabasePublishableKey?.startsWith('sb_publishable_')) {
      return {status: 401, error: 'Melde dich für die Gegnersuche an.'};
    }
    let identity;
    try {
      const verified = await fetch(new URL('/auth/v1/user', supabaseUrl), {
        headers: {apikey: supabasePublishableKey, authorization: bearer},
        signal: AbortSignal.timeout(4500)
      });
      if (verified.status === 401 || verified.status === 403) {
        return {status: 401, error: 'Deine Anmeldung ist abgelaufen.'};
      }
      if (!verified.ok) throw new Error('Auth unavailable');
      identity = await verified.json();
    } catch {
      return {status: 503, error: 'Das Konto konnte gerade nicht geprüft werden.'};
    }
    if (typeof identity.id !== 'string' || !identity.id) return {status: 401, error: 'Ungültiges Konto.'};

    return identity;
  }

  async function handleSearch(data, req) {
    const now = Date.now();
    for (const [ticket, search] of searches) {
      if (!search.room && search.expiry < now ||
          search.room && (search.room.ended || complete(search.room) || !rooms.has(search.room.code))) {
        searches.delete(ticket);
      }
    }

    if (data.action !== 'quick-search' && data.action !== 'quick-guest') {
      const search = searches.get(data.ticket);
      if (!search) return [404, {error: 'Die Suche ist abgelaufen. Starte sie bitte erneut.'}];
      if (data.action === 'quick-cancel') {
        searches.delete(data.ticket);
        if (search.room) {
          search.room.ended = true;
          search.room.revision++;
        }
        return [200, {canceled: true}];
      }
      search.expiry = now + 20_000;
      return searchView(search);
    }

    const casual = data.action === 'quick-guest';
    const identity = casual ? {id: randomUUID()} : await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];

    const profile = casual ? {name: 'Gast', elo: null} : await publicProfile(identity);
    const received = Date.now();
    const existing = [...searches.values()].find(search => search.account === identity.id &&
      (search.room ? !search.room.ended && !complete(search.room) : search.expiry >= received));
    if (existing) {
      existing.expiry = received + 20_000;
      return searchView(existing);
    }
    const opponent = [...searches.values()].find(search => !search.room && search.casual === casual && search.account !== identity.id &&
      search.expiry >= received);
    if (!opponent && searches.size >= 600) return [503, {error: 'Die Warteschlange ist gerade voll.'}];
    const search = {ticket: randomBytes(24).toString('hex'), casual, account: identity.id,
      name: profile.name, profile,
      expiry: received + 20_000};
    if (opponent) {
      const room = openRoom('extra', {hints: true, enemy: 'random', target: 1});
      if (!room) return [503, {error: 'Gerade sind alle Räume belegt.'}];
      room.quick = {rated: !casual, ready: new Set(), deadline: received + 20_000, rematch: new Set()};
      room.accounts = [{id: opponent.account, name: opponent.name}, {id: search.account, name: search.name}];
      const guest = freshPlayer(randomBytes(24).toString('hex'), 1, room.course);
      room.players.push(guest);
      room.profiles = [opponent.profile, search.profile];
      Object.assign(opponent, {room, player: room.players[0]});
      Object.assign(search, {room, player: guest});
    }
    searches.set(search.ticket, search);
    return searchView(search);
  }

  function startQuickRound(room, now) {
    const choices = pieces.filter(piece => piece !== room.piece);
    room.piece = choices[randomInt(choices.length)];
    room.patrol = room.patrols[room.piece];
    room.patrolTick = -1;
    room.start = now + 3000;
    room.round++;
    room.revision++;
  }

  async function handleDaily(data, req) {
    if (!ratingsEnabled) return [503, {error: 'Die Tagesrangliste ist noch nicht eingerichtet.'}];
    if (data.action === 'daily-start') {
      const identity = await verifiedIdentity(req);
      if (identity.error) return [identity.status, {error: identity.error}];
      const now = Date.now();
      for (const [ticket, run] of dailyRuns) {
        if (run.expires < now || run.account === identity.id) dailyRuns.delete(ticket);
      }
      if (dailyRuns.size >= 1000) return [503, {error: 'Gerade laufen zu viele Tagesrennen.'}];
      const day = dailyChallenge(new Date(now));
      const ticket = randomBytes(24).toString('hex');
      dailyRuns.set(ticket, {account: identity.id, name: identity.user_metadata?.display_name || '',
        day, start: now, expires: now + 30 * 60_000});
      return [200, {ticket, day}];
    }

    const run = dailyRuns.get(data.ticket);
    if (!run || run.expires < Date.now()) return [404, {error: 'Dieser Lauf ist abgelaufen.'}];
    if (run.timeMs === undefined) {
      if (!Array.isArray(data.moves) || !data.moves.length || data.moves.length > 512) {
        return [400, {error: 'Der Lauf enthält ungültige Züge.'}];
      }
      const course = makeCourse(run.day.seed, 'large', true);
      const available = new Set(course.platforms);
      const pawns = new Set(course.pawns);
      let cell = course.start;
      for (const [index, next] of data.moves.entries()) {
        if (!available.has(next) || !neighbors(cell, course).includes(next)) {
          return [400, {error: 'Der Lauf enthält einen ungültigen Sprung.'}];
        }
        if (course.fragile.has(cell)) available.delete(cell);
        cell = next;
        pawns.delete(cell);
        if (cell === course.goal && pawns.size === 0 && index < data.moves.length - 1) {
          return [400, {error: 'Das Ziel wurde bereits erreicht.'}];
        }
      }
      if (cell !== course.goal || pawns.size) return [400, {error: 'Der Lauf ist nicht abgeschlossen.'}];
      run.timeMs = Math.max(1, Date.now() - run.start);
    }
    try {
      const best = await ratingsRequest('rpc/sprungwerk_submit_daily', {
        p_account: run.account, p_name: typeof run.name === 'string' ? run.name : '',
        p_day: run.day.id, p_time_ms: run.timeMs
      });
      return [200, {timeMs: run.timeMs, best}];
    } catch {
      return [503, {error: 'Die Tageszeit konnte gerade nicht gespeichert werden.'}];
    }
  }

  async function handle(data, req) {
    const {action, code, token} = data;
    if (action === 'daily-start' || action === 'daily-finish') return handleDaily(data, req);
    if (['quick-search', 'quick-guest', 'quick-state', 'quick-cancel'].includes(action)) return handleSearch(data, req);
    if (action === 'create') {
      if (!Object.hasOwn(sizes, data.size)) return [400, {error: 'Ungültige Parkourgröße.'}];
      const {profile, account} = await roomMember(req);
      const options = settings(data);
      const error = options.ranked && rankedError([account]);
      if (error) return error;
      const room = openRoom(data.size, options);
      if (!room) return [503, {error: 'Gerade sind alle Räume belegt.'}];
      const host = room.players[0];
      room.profiles[0] = profile;
      room.accounts[0] = account;
      const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
      const port = req.socket.localPort;
      const addresses = local ? [...new Set(Object.values(networkInterfaces()).flat()
        .filter(entry => entry.family === 'IPv4' && !entry.internal)
        .map(entry => 'http://' + entry.address + ':' + port + '/?room=' + room.code))] : [];
      return [200, {...view(room, host), token: host.token, addresses}];
    }

    const room = rooms.get(code);
    if (!room) return [404, {error: 'Dieser Raum wurde nicht gefunden.'}];
    room.lastActive = Date.now();
    if (action === 'join') {
      const {profile, account} = await roomMember(req);
      if (room.ended || room.players.length !== 1) return [409, {error: 'Dieser Raum ist bereits belegt oder geschlossen.'}];
      const error = room.ranked && rankedError([room.accounts[0], account]);
      if (error) return error;
      const guest = freshPlayer(randomBytes(24).toString('hex'), 1, room.course);
      room.players.push(guest);
      room.profiles[1] = profile;
      room.accounts[1] = account;
      room.revision++;
      return [200, {...view(room, guest), token: guest.token}];
    }

    const player = room.players.find(candidate => candidate.token === token);
    if (!player) return [403, {error: 'Du gehörst nicht zu diesem Raum.'}];
    const now = Date.now();
    advancePatrol(room, now);
    advanceHandicap(room, now);
    if (action === 'leave' && !room.departed) {
      if ((room.quick || room.ranked) && room.start !== null && now >= room.start && !room.ended) {
        if (!complete(room)) {
          if (!done(player)) player.gaveUpAt = now;
          room.stopAt = now;
          award(room, 1 - player.id);
        }
        room.departed = true;
      } else {
        room.ended = true;
      }
      room.revision++;
    }
    if (room.quick && !room.ended && room.start === null && action === 'state') {
      if (now > room.quick.deadline) {
        room.ended = true;
        room.revision++;
      } else {
        room.quick.ready.add(player.id);
        if (room.quick.ready.size === 2) {
          startQuickRound(room, now);
        }
      }
    }
    if (room.quick && action === 'quick-rematch' && !room.ended && !room.departed && complete(room) && data.round === room.round) {
      if (ratingPending(room)) {
        return [200, view(room, player)];
      }
      const accounts = room.accounts.map(account => account.id);
      if ([...rooms.values()].some(other => other !== room && other.quick && !other.ended && !complete(other) &&
        other.accounts.some(account => accounts.includes(account.id)))) {
        return [409, {error: 'Ein Spieler ist bereits in einem anderen Rennen.'}];
      }
      room.quick.rematch.add(player.id);
      room.revision++;
      if (room.quick.rematch.size === 2) {
        Object.assign(room, freshTrack(room.size, room.enemy, boardId(room.course)));
        room.players = room.players.map(member => freshPlayer(member.token, member.id, room.course));
        room.quick.rematch.clear();
        room.ratingMatch = newRatingMatch();
        room.winner = null;
        room.stopAt = null;
        room.scores = [0, 0];
        startQuickRound(room, now);
        return [200, view(room, room.players[player.id])];
      }
    }
    const canConfigure = !room.quick && !room.ended && !room.departed && !ratingPending(room) && player.id === 0 && (room.start === null || complete(room));
    if (canConfigure && action === 'setup') {
      room.setup = true;
      room.revision++;
    }
    if (canConfigure && action === 'cancel-setup') {
      room.setup = false;
      room.revision++;
    }
    if (canConfigure && action === 'save-setup' && room.setup && Object.hasOwn(sizes, data.size)) {
      const options = settings(data);
      const error = options.ranked && rankedError(room.accounts.slice(0, room.players.length));
      if (error) return error;
      const sizeChanged = room.size !== data.size;
      const enemyChanged = room.enemy !== options.enemy;
      const handicapChanged = room.handicap !== options.handicap;
      if (seriesOver(room) || sizeChanged || Object.keys(options).some(key => options[key] !== room[key])) {
        room.size = data.size;
        Object.assign(room, options);
        if (sizeChanged || enemyChanged || handicapChanged) {
          Object.assign(room, freshTrack(room.size, room.enemy, null, room.handicap !== 'off'));
        }
        room.extraTracks = [[], []];
        room.extraTick = -1;
        room.scores = [0, 0];
        room.start = null;
        room.winner = null;
        room.stopAt = null;
        room.players = room.players.map(member => freshPlayer(member.token, member.id, room.course));
      }
      room.setup = false;
      room.revision++;
      return [200, view(room, room.players[0])];
    }
    if (canConfigure && action === 'start' && !room.setup && !seriesOver(room) && room.players.length === 2) {
      const counts = handicapCounts(room);
      if (!counts) return [409, {error: 'Für das Elo-Handicap müssen beide Spieler mit verfügbarem Elo eingeloggt sein.'}];
      if (room.start !== null && data.newMap === true) {
        Object.assign(room, freshTrack(room.size, room.enemy, boardId(room.course), room.handicap !== 'off'));
      }
      room.ratingMatch = newRatingMatch();
      buildHandicap(room, counts);
      const choices = pieces.filter(piece => piece !== room.piece);
      room.piece = room.enemy === 'random' ? choices[randomInt(choices.length)] : room.enemy;
      room.patrol = room.patrols[room.piece] ?? [];
      room.players = room.players.map(member => freshPlayer(member.token, member.id, room.course));
      room.round++;
      room.revision++;
      room.start = now + 3000;
      room.patrolTick = -1;
      room.winner = null;
      room.stopAt = null;
      return [200, view(room, room.players[0])];
    }
    const active = !room.ended && !complete(room) && room.start !== null && now >= room.start &&
      !done(player) && data.round === room.round;
    if (active && action === 'restart-run' && data.attempt === player.attempt) {
      Object.assign(player, freshPlayer(player.token, player.id, room.course), {attempt: player.attempt + 1});
      room.revision++;
    }
    if (active && action === 'give-up') {
      player.gaveUpAt = now;
      room.stopAt = now;
      award(room, room.players.find(member => member !== player).id);
      room.revision++;
    }
    if (active && action === 'move' && (data.attempt ?? 0) === player.attempt && data.moves === player.moves && data.hits === player.hits &&
        room.course.platforms.has(data.cell) && !player.used.has(data.cell) &&
        neighbors(player.cell, room.course).includes(data.cell)) {
      if (room.course.fragile.has(player.cell)) player.used.add(player.cell);
      if (data.cell === enemyCell(room, now) || extraFigures(room, player.id, now).some(figure => figure.cell === data.cell)) {
        sendToStart(room, player);
      } else {
        player.cell = data.cell;
      }
      player.moves++;
      player.pawns.delete(player.cell);
      room.revision++;
      if (player.cell === room.course.goal && player.pawns.size === 0) {
        player.finishedAt = Date.now();
        award(room, player.id);
      }
    }
    return [200, view(room, player)];
  }

  async function route(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      return respond(res, 200, {ok: true});
    }
    if (path === '/api/account-rating' && req.method === 'GET') {
      const identity = await verifiedIdentity(req);
      if (identity.error) return respond(res, identity.status, {error: identity.error});
      const {elo} = await publicProfile(identity);
      return respond(res, 200, {elo});
    }
    if (path === '/api/daily-leaderboard' && req.method === 'GET') {
      if (!ratingsEnabled) return respond(res, 503, {error: 'Die Tagesrangliste ist noch nicht eingerichtet.'});
      const day = dailyChallenge();
      try {
        const players = await ratingsRequest('sprungwerk_daily_times?select=display_name,time_ms&day=eq.' +
          day.id + '&order=time_ms.asc,display_name.asc&limit=100');
        return respond(res, 200, {day, players});
      } catch {
        return respond(res, 503, {error: 'Die Tagesrangliste ist gerade nicht verfügbar.'});
      }
    }
    if (path === '/api/leaderboard' && req.method === 'GET') {
      if (!ratingsEnabled) return respond(res, 503, {error: 'Die Rangliste ist noch nicht eingerichtet.'});
      try {
        const players = await ratingsRequest('sprungwerk_ratings?select=display_name,rating,games&order=rating.desc,display_name.asc&limit=100');
        return respond(res, 200, {players});
      } catch {
        return respond(res, 503, {error: 'Die Rangliste ist gerade nicht verfügbar.'});
      }
    }
    if (path === '/api/auth-config' && req.method === 'GET') {
      if (!supabaseUrl || !supabasePublishableKey?.startsWith('sb_publishable_')) {
        return respond(res, 404, {enabled: false});
      }
      return respond(res, 200, {url: supabaseUrl, publishableKey: supabasePublishableKey});
    }
    if (path === '/api/versus' && req.method === 'POST') {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4096) return respond(res, 413, {error: 'Anfrage zu groß.'});
        chunks.push(chunk);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {
        return respond(res, 400, {error: 'Ungültige Anfrage.'});
      }
      if (!data || typeof data !== 'object') return respond(res, 400, {error: 'Ungültige Anfrage.'});
      return respond(res, ...await handle(data, req));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return respond(res, 405, {error: 'Methode nicht verfügbar.'});
    const name = path === '/' ? 'index.html' : path.slice(1);
    const download = downloads && /^downloads\/Sprungwerk-(Setup\.exe|Quellcode\.zip|Windows\.zip|Update\.zip|Web\.zip)$/.test(name);
    if (!download && !Object.hasOwn(types, name)) return respond(res, 404, {error: 'Datei nicht gefunden.'});
    const file = download ? join(downloads, name.slice('downloads/'.length)) : join(__dirname, 'app', name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return respond(res, 404, {error: 'Datei nicht gefunden.'});
    const range = download && req.headers.range;
    let start = 0;
    let end = info.size - 1;
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      start = match ? Number(match[1]) : info.size;
      end = match?.[2] ? Math.min(Number(match[2]), end) : end;
      if (start > end) {
        res.writeHead(416, {'Content-Range': 'bytes */' + info.size});
        return res.end();
      }
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': download ? (name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream') : types[name],
      'Content-Length': end - start + 1, 'Cache-Control': 'no-cache',
      ...(download ? {
        'Content-Disposition': 'attachment; filename="' + name.slice('downloads/'.length) + '"',
        'Accept-Ranges': 'bytes'
      } : {}),
      ...(range ? {'Content-Range': 'bytes ' + start + '-' + end + '/' + info.size} : {})
    });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file, range ? {start, end} : undefined);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  return http.createServer((req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) respond(res, 500, {error: 'Der Spielserver konnte die Anfrage nicht verarbeiten.'});
      else res.destroy();
    });
  });
}

module.exports = {createServer};
if (require.main === module) {
  const port = Number(process.env.PORT || process.env.SPRUNGWERK_PORT || 3218);
  createServer({
    downloads: process.env.SPRUNGWERK_DOWNLOADS,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabasePublishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    supabaseSecretKey: process.env.SUPABASE_SECRET_KEY
  }).listen(port, '0.0.0.0', () => {
    console.log('Sprungwerk lauscht auf Port ' + port);
  });
}
