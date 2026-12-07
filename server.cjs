const http = require('node:http');
const {randomBytes, randomInt} = require('node:crypto');
const {networkInterfaces} = require('node:os');
const {createReadStream} = require('node:fs');
const {stat} = require('node:fs/promises');
const {join} = require('node:path');
const {makeCourse, neighbors, distances, sizes} = require('./app/spiel.js');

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

function createServer({downloads, supabaseUrl, supabasePublishableKey} = {}) {
  const rooms = new Map();
  const searches = new Map();

  function respond(res, status, data) {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
  }

  function freshPlayer(token, id, course) {
    return {token, id, cell: course.start, moves: 0, pawns: new Set(course.pawns), used: new Set(), finishedAt: null, gaveUpAt: null, hits: 0};
  }

  const done = player => player.finishedAt !== null || player.gaveUpAt !== null;
  const complete = room => room.stopAt !== null || (room.players.length === 2 && room.players.every(done));
  const boardId = course => [course.start, course.goal, ...[...course.platforms].sort((a, b) => a - b)].join(',');

  const targets = [1, 3, 5, 10];
  const pieces = ['rook', 'bishop', 'king', 'queen'];
  const enemies = ['none', 'random', ...pieces];
  const settings = data => ({
    hints: data.hints !== false, target: targets.includes(data.target) ? data.target : 3,
    enemy: enemies.includes(data.enemy) ? data.enemy : data.rook === true ? 'rook' : 'none'
  });
  const seriesOver = room => room.scores.some(score => score >= room.target);

  function enemyPatrol(course, enemy) {
    if (enemy === 'none') return [];
    const stable = new Set([...course.platforms].filter(cell => !course.fragile.has(cell)));
    const fromStart = distances(course.start, stable, course);
    const candidates = [...fromStart.keys()]
      .filter(cell => cell !== course.start && cell !== course.goal && !course.pawns.has(cell))
      .sort((a, b) => fromStart.get(b) - fromStart.get(a));
    const at = cell => [cell % course.width, Math.floor(cell / course.width)];
    const lanes = new Map();
    for (const cell of candidates) {
      const [x, y] = at(cell);
      const keys = enemy === 'rook' ? ['x'+x, 'y'+y] : ['d'+(x-y), 'a'+(x+y)];
      for (const key of keys) {
        if (!lanes.has(key)) lanes.set(key, []);
        lanes.get(key).push(cell);
      }
    }
    let path;
    if (enemy === 'king' || enemy === 'queen') {
      const connected = (a, b) => {
        if (a === b) return false;
        const [x, y] = at(a);
        const [ox, oy] = at(b);
        const dx = Math.abs(x - ox);
        const dy = Math.abs(y - oy);
        return enemy === 'king' ? Math.max(dx, dy) === 1 : dx === 0 || dy === 0 || dx === dy;
      };
      for (const cell of candidates) {
        const adjacent = candidates.filter(other => connected(cell, other));
        if (enemy === 'king' && adjacent.length) {
          path = adjacent.length > 1 ? [adjacent[0], cell, adjacent[1]] : [cell, adjacent[0]];
          break;
        }
        if (enemy === 'queen') {
          const [x, y] = at(cell);
          const straight = adjacent.find(other => other % course.width === x || Math.floor(other / course.width) === y);
          const diagonal = adjacent.find(other => other % course.width !== x && Math.floor(other / course.width) !== y);
          if (straight === undefined || diagonal === undefined) continue;
          const route = [straight, cell, diagonal];
          while (route.length < 10) {
            const next = candidates.find(other => !route.includes(other) && connected(route.at(-1), other));
            if (next === undefined) break;
            route.push(next);
          }
          if (!path || route.length > path.length) path = route;
          if (path.length === 10) break;
        }
      }
    } else {
      path = [...lanes.values()].sort((a, b) => b.length - a.length)[0]?.sort((a, b) => a - b);
    }
    return path?.length >= 2 ? [...path, ...path.slice(1, -1).reverse()] : [];
  }

  function freshTrack(size, enemy, previous) {
    const required = enemy === 'random' ? pieces : enemy === 'none' ? [] : [enemy];
    for (;;) {
      const seed = randomInt(1, 0x100000000);
      const course = makeCourse(seed, size);
      const patrols = Object.fromEntries(required.map(piece => [piece, enemyPatrol(course, piece)]));
      if (required.every(piece => patrols[piece].length) && (!previous || boardId(course) !== previous)) {
        return {seed, course, patrols};
      }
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

  function award(room, playerId) {
    if (room.winner !== null) return;
    room.winner = playerId;
    room.scores[playerId]++;
  }

  function view(room, player) {
    const opponent = room.players.find(candidate => candidate !== player);
    const now = Date.now();
    return {
      code: room.code, quick: Boolean(room.quick), host: player.id === 0, size: room.size, hints: room.hints, seed: room.seed,
      round: room.round, revision: room.revision, now, start: room.start, winner: room.winner,
      scores: room.scores, target: room.target, seriesOver: seriesOver(room), enemy: room.enemy,
      piece: room.piece, enemyCell: enemyCell(room, now), setup: room.setup, stopAt: room.stopAt,
      ended: room.ended, complete: complete(room), player: {id: player.id, cell: player.cell, moves: player.moves,
        pawns: [...player.pawns], used: [...player.used], finishedAt: player.finishedAt,
        gaveUp: player.gaveUpAt !== null, gaveUpAt: player.gaveUpAt, hits: player.hits},
      opponent: opponent ? {cell: opponent.cell, moves: opponent.moves, pawns: opponent.pawns.size,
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
    const track = freshTrack(size, options.enemy);
    const host = freshPlayer(randomBytes(24).toString('hex'), 0, track.course);
    const room = {code, size, ...options, ...track, scores: [0, 0], setup: false,
      players: [host], lastActive: Date.now(), round: 0, revision: 0, start: null,
      winner: null, ended: false, patrolTick: -1, stopAt: null, piece: null, patrol: []};
    rooms.set(code, room);
    return room;
  }

  function searchView(search) {
    if (!search.room) return [200, {ticket: search.ticket}];
    return [200, {...view(search.room, search.player), token: search.player.token}];
  }

  async function handleSearch(data, req) {
    const now = Date.now();
    for (const [ticket, search] of searches) {
      if (!search.room && search.expiry < now ||
          search.room && (search.room.ended || complete(search.room) || !rooms.has(search.room.code))) {
        searches.delete(ticket);
      }
    }

    if (data.action !== 'quick-search') {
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

    const bearer = req.headers.authorization;
    if (!bearer?.startsWith('Bearer ') || !supabaseUrl || !supabasePublishableKey?.startsWith('sb_publishable_')) {
      return [401, {error: 'Melde dich für die Gegnersuche an.'}];
    }
    let identity;
    try {
      const verified = await fetch(new URL('/auth/v1/user', supabaseUrl), {
        headers: {apikey: supabasePublishableKey, authorization: bearer},
        signal: AbortSignal.timeout(4500)
      });
      if (verified.status === 401 || verified.status === 403) {
        return [401, {error: 'Deine Anmeldung ist abgelaufen.'}];
      }
      if (!verified.ok) throw new Error('Auth unavailable');
      identity = await verified.json();
    } catch {
      return [503, {error: 'Das Konto konnte gerade nicht geprüft werden.'}];
    }
    if (typeof identity.id !== 'string' || !identity.id) return [401, {error: 'Ungültiges Konto.'}];

    const received = Date.now();
    const existing = [...searches.values()].find(search => search.account === identity.id &&
      (search.room ? !search.room.ended && !complete(search.room) : search.expiry >= received));
    if (existing) {
      existing.expiry = received + 20_000;
      return searchView(existing);
    }
    const opponent = [...searches.values()].find(search => !search.room && search.account !== identity.id &&
      search.expiry >= received);
    if (!opponent && searches.size >= 600) return [503, {error: 'Die Warteschlange ist gerade voll.'}];
    const search = {ticket: randomBytes(24).toString('hex'), account: identity.id, expiry: received + 20_000};
    if (opponent) {
      const room = openRoom('medium', {hints: true, enemy: 'none', target: 1});
      if (!room) return [503, {error: 'Gerade sind alle Räume belegt.'}];
      room.quick = {ready: new Set(), deadline: received + 20_000};
      const guest = freshPlayer(randomBytes(24).toString('hex'), 1, room.course);
      room.players.push(guest);
      Object.assign(opponent, {room, player: room.players[0]});
      Object.assign(search, {room, player: guest});
    }
    searches.set(search.ticket, search);
    return searchView(search);
  }

  async function handle(data, req) {
    const {action, code, token} = data;
    if (['quick-search', 'quick-state', 'quick-cancel'].includes(action)) return handleSearch(data, req);
    if (action === 'create') {
      if (!Object.hasOwn(sizes, data.size)) return [400, {error: 'Ungültige Parkourgröße.'}];
      const room = openRoom(data.size, settings(data));
      if (!room) return [503, {error: 'Gerade sind alle Räume belegt.'}];
      const host = room.players[0];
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
      if (room.ended || room.players.length !== 1) return [409, {error: 'Dieser Raum ist bereits belegt oder geschlossen.'}];
      const guest = freshPlayer(randomBytes(24).toString('hex'), 1, room.course);
      room.players.push(guest);
      room.revision++;
      return [200, {...view(room, guest), token: guest.token}];
    }

    const player = room.players.find(candidate => candidate.token === token);
    if (!player) return [403, {error: 'Du gehörst nicht zu diesem Raum.'}];
    const now = Date.now();
    advancePatrol(room, now);
    if (action === 'leave') {
      room.ended = true;
      room.revision++;
    }
    if (room.quick && !room.ended && room.start === null && action === 'state') {
      if (now > room.quick.deadline) {
        room.ended = true;
        room.revision++;
      } else {
        room.quick.ready.add(player.id);
        if (room.quick.ready.size === 2) {
          room.start = now + 3000;
          room.round = 1;
          room.revision++;
        }
      }
    }
    const canConfigure = !room.quick && !room.ended && player.id === 0 && (room.start === null || complete(room));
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
      const sizeChanged = room.size !== data.size;
      const enemyChanged = room.enemy !== options.enemy;
      if (seriesOver(room) || sizeChanged || Object.keys(options).some(key => options[key] !== room[key])) {
        room.size = data.size;
        Object.assign(room, options);
        if (sizeChanged || enemyChanged) Object.assign(room, freshTrack(room.size, room.enemy));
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
      if (room.start !== null && data.newMap === true) {
        Object.assign(room, freshTrack(room.size, room.enemy, boardId(room.course)));
      }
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
    if (active && action === 'give-up') {
      player.gaveUpAt = now;
      room.stopAt = now;
      award(room, room.players.find(member => member !== player).id);
      room.revision++;
    }
    if (active && action === 'move' && data.moves === player.moves && data.hits === player.hits &&
        room.course.platforms.has(data.cell) && !player.used.has(data.cell) &&
        neighbors(player.cell, room.course).includes(data.cell)) {
      if (room.course.fragile.has(player.cell)) player.used.add(player.cell);
      if (data.cell === enemyCell(room, now)) {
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
    supabasePublishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  }).listen(port, '0.0.0.0', () => {
    console.log('Sprungwerk lauscht auf Port ' + port);
  });
}
