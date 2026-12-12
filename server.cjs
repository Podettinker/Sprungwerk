const http = require('node:http');
const {randomBytes, randomInt, randomUUID} = require('node:crypto');
const {networkInterfaces} = require('node:os');
const {createReadStream} = require('node:fs');
const {stat} = require('node:fs/promises');
const {join} = require('node:path');
const {makeCourse, neighbors, dailyChallenge, enemyPatrol, sizes, soloPatrolFor, parseMapId, mapId, extraRedPieceLimit, extraJumps} = require('./app/spiel.js');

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
  const presence = new Map();
  const presenceLifetime = 90_000;
  const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

  function activePresence() {
    const now = Date.now();
    const online = new Set();
    for (const [visitor, entry] of presence) {
      if (now - entry.at > presenceLifetime) presence.delete(visitor);
      else online.add(entry.account || visitor);
    }
    return online;
  }

  async function handlePresence(data, req) {
    if (typeof data.visitor !== 'string' || !uuidPattern.test(data.visitor)) return [400, {error: 'Invalid visitor ID.'}];
    const identity = req.headers.authorization ? await verifiedIdentity(req) : null;
    activePresence();
    if (presence.size < 20_000 || presence.has(data.visitor)) {
      presence.set(data.visitor, {account: identity?.id, at: Date.now()});
    }
    return [200, {online: activePresence().size}];
  }

  async function friendRequest(data, req) {
    if (typeof data.player !== 'string' || !uuidPattern.test(data.player) ||
        !['request', 'accept', 'remove'].includes(data.operation)) return [400, {error: 'Invalid friend request.'}];
    const identity = await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];
    try {
      const name = typeof identity.user_metadata?.display_name === 'string'
        ? identity.user_metadata.display_name.trim().slice(0, 24) : '';
      const changed = await ratingsRequest('rpc/sprungwerk_friend_action', {
        p_account: identity.id, p_other: data.player, p_name: name || 'Player', p_action: data.operation
      });
      return changed ? [200, {ok: true}] : [409, {error: 'This friendship could not be changed.'}];
    } catch {
      return [503, {error: 'Friends are currently unavailable.'}];
    }
  }

  const rooms = new Map();
  const invitations = new Map();

  const roomOpen = room => room && !room.quick && !room.ended && room.start === null &&
    room.players.length < room.capacity;

  function openInvitations(accountId) {
    const active = [];
    for (const [key, invitation] of invitations) {
      const room = rooms.get(invitation.code);
      if (Date.now() >= invitation.expires || !roomOpen(room)) {
        invitations.delete(key);
      } else if (invitation.recipient === accountId) {
        active.push({code: invitation.code, name: invitation.name});
      }
    }
    return active;
  }

  async function createChallenge(data, req) {
    if (typeof data.player !== 'string' || !uuidPattern.test(data.player)) {
      return [400, {error: 'Invalid player ID.'}];
    }
    const identity = await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];
    if (data.player === identity.id) return [400, {error: 'Choose another player to challenge.'}];
    try {
      const recipient = await ratingsRequest('rpc/sprungwerk_public_player', {p_account: data.player});
      if (!recipient) {
        const friends = await ratingsRequest('rpc/sprungwerk_friend_list', {p_account: identity.id});
        if (!friends.some(friend => friend.state === 'friend' && friend.player_id === data.player)) {
          return [404, {error: 'Player not found.'}];
        }
      }
      const size = 'medium';
      const {account, profile} = await memberFromIdentity(identity, size);
      openInvitations(data.player);
      const pending = [...invitations.values()].filter(invite => invite.sender === identity.id);
      if (invitations.size >= 3000 || pending.length >= 3) {
        return [409, {error: 'There are too many pending challenges. Try again later.'}];
      }
      const room = openRoom(size, settings({size, target: 1}));
      if (!room) return [503, {error: 'All rooms are currently occupied.'}];
      room.accounts[0] = account;
      room.profiles[0] = room.capacity > 2 && !account ? {...profile, name: 'Guest 1'} : profile;
      room.setup = data.openSetup === true;
      invitations.set(data.player + ':' + room.code, {
        code: room.code, recipient: data.player, sender: identity.id, name: profile.name, expires: Date.now() + 300_000
      });
      const host = room.players[0];
      return [200, {...view(room, host), token: host.token}];
    } catch {
      return [503, {error: 'Could not send this challenge.'}];
    }
  }

  async function handleInvitation(data, req) {
    if (typeof data.code !== 'string' || !/^[0-9A-F]{6}$/.test(data.code)) return [400, {error: 'Invalid room code.'}];
    const identity = await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];
    if (data.action === 'invite-dismiss') {
      invitations.delete(identity.id + ':' + data.code);
      return [200, {ok: true}];
    }

    const room = rooms.get(data.code);
    const canInvite = () => roomOpen(room) &&
      room.players[0].token === data.token && room.accounts[0]?.id === identity.id;
    if (!canInvite()) return [403, {error: 'Only the host can invite friends to an open private room.'}];
    if (typeof data.player !== 'string' || !uuidPattern.test(data.player)) return [400, {error: 'Invalid player ID.'}];
    try {
      const friends = await ratingsRequest('rpc/sprungwerk_friend_list', {p_account: identity.id});
      if (!friends.some(friend => friend.state === 'friend' && friend.player_id === data.player)) {
        return [403, {error: 'You can only invite confirmed friends.'}];
      }
      if (!canInvite() || rooms.get(data.code) !== room) return [409, {error: 'This room is no longer open.'}];
      openInvitations(data.player);
      const key = data.player + ':' + room.code;
      if (invitations.size >= 3000 && !invitations.has(key)) return [503, {error: 'Too many active invitations.'}];
      invitations.set(key, {code: room.code, recipient: data.player, name: room.accounts[0].name, expires: Date.now() + 300_000});
      return [200, {ok: true}];
    } catch {
      return [503, {error: 'Could not invite your friend.'}];
    }
  }

  const searches = new Map();
  const dailyRuns = new Map();
  const soloRuns = new Map();

  function respond(res, status, data) {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
  }

  function freshPlayer(token, id, course) {
    return {token, id, cell: course.start, moves: 0, pawns: new Set(course.pawns), used: new Set(), finishedAt: null, gaveUpAt: null, hits: 0, attempt: 0};
  }

  const done = player => player.finishedAt !== null || player.gaveUpAt !== null;
  const complete = room => room.stopAt !== null || (room.players.length === room.capacity && room.players.every(done));
  const boardId = course => [course.start, course.goal, ...[...course.platforms].sort((a, b) => a - b)].join(',');

  const targets = [1, 3, 5, 10];
  const pieces = ['rook', 'bishop', 'king', 'queen'];
  const enemies = ['none', 'random', ...pieces];
  const extraCount = (value, limit) => Number.isInteger(value) ? Math.min(limit, Math.max(0, value)) : 0;
  function settings(data) {
    const enemy = enemies.includes(data.enemy) ? data.enemy : data.rook === true ? 'rook' : 'none';
    const limit = extraRedPieceLimit(data.size, enemy);
    const capacity = Number.isInteger(data.capacity) && data.capacity >= 2 && data.capacity <= 8 ? data.capacity : 2;
    return {
      capacity, ranked: capacity === 2 && data.ranked === true, hints: data.hints !== false, target: targets.includes(data.target) ? data.target : 3,
      enemy, handicap: ['elo', 'manual'].includes(data.handicap) ? data.handicap : 'off',
      extraByPlayer: Array.from({length: capacity}, (_, index) => extraCount(
        (Array.isArray(data.extraByPlayer) ? data.extraByPlayer[index] : [data.extraHost, data.extraGuest][index]), limit))
    };
  }
  const seriesOver = room => room.scores.some(score => score >= room.target);

  function freshTrack(size, enemy, previous, withHandicap = false) {
    const required = enemy === 'random' ? pieces : enemy === 'none' ? [] : [enemy];
    for (;;) {
      const seed = randomInt(1, 0x100000000);
      const course = makeCourse(seed, size, true);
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
    const limit = extraRedPieceLimit(room.size, room.enemy);
    if (room.handicap === 'manual') return room.extraByPlayer.map(value => extraCount(value, limit));
    if (room.handicap !== 'elo') return room.players.map(() => 0);
    const elos = room.players.map(player => room.profiles[player.id].elo);
    if (!elos.every(Number.isInteger)) return null;
    const lowest = Math.min(...elos);
    return elos.map(elo => extraCount(Math.floor((elo - lowest) / 20), limit));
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

  const accuracyStarts = new Map();
  function trackAttempt(account, mode, size, seed) {
    if (!ratingsEnabled || !account) return null;
    const map = mapId(size, seed);
    const key = account + ':' + mode + ':' + map;
    const params = {p_attempt: randomUUID(), p_account: account, p_mode: mode, p_size: size, p_map: map};
    const started = (accuracyStarts.get(key) ?? Promise.resolve()).then(() =>
      ratingsRequest('rpc/sprungwerk_accuracy_start', params)
    ).catch(() => false).finally(() => {
      if (accuracyStarts.get(key) === started) accuracyStarts.delete(key);
    });
    accuracyStarts.set(key, started);
    return {account, id: params.p_attempt, started};
  }

  async function saveAccuracy(attempt, extra) {
    if (extra === null || !attempt || !(await attempt.started)) return;
    await ratingsRequest('rpc/sprungwerk_accuracy_finish', {
      p_attempt: attempt.id, p_extra: extra
    }).catch(error => console.warn('Could not save jump accuracy:', error.message));
  }

  function trackRound(room) {
    for (const player of room.players) {
      const account = room.accounts[player.id];
      player.accuracy = trackAttempt(account?.guest ? null : account?.id, 'versus', room.size, room.seed);
    }
  }

  async function playerElos(id) {
    if (!ratingsEnabled) return null;
    return ratingsRequest('rpc/sprungwerk_player_elos', {p_account: id}).catch(() => null);
  }

  const sizeElo = (account, size) => account?.elos ? account.elos[size]?.elo ?? 1000 : null;

  async function roomMember(req, size) {
    const identity = req.headers.authorization ? await verifiedIdentity(req) : null;
    if (!identity || identity.error) return {account: null, profile: {name: 'Guest', elo: null}};
    return memberFromIdentity(identity, size);
  }

  async function memberFromIdentity(identity, size) {
    const name = typeof identity.user_metadata?.display_name === 'string'
      ? identity.user_metadata.display_name.trim().slice(0, 24) : '';
    const account = {id: identity.id, name: name || 'Player', elos: await playerElos(identity.id)};
    return {account, profile: {name: account.name, elo: sizeElo(account, size)}};
  }

  const isRated = room => room.quick?.rated ?? room.ranked;
  const newRatingMatch = () => ({id: randomUUID(), rating: null});
  const ratingPending = room => isRated(room) && ratingsEnabled && room.winner !== null &&
    !room.ratingMatch.rating && !room.ratingMatch.failed;

  function rankedError(accounts) {
    if (!ratingsEnabled) return [503, {error: 'Elo is not configured yet.'}];
    if (accounts.some(account => !account)) return [401, {error: 'Both players must log in for ranked play.'}];
    if (accounts.length === 2 && accounts[0].id === accounts[1].id) {
      return [409, {error: 'Ranked play requires two different accounts.'}];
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
        match.rating = await ratingsRequest('rpc/sprungwerk_record_size_match', {
          p_match: match.id, p_winner: winner.id, p_loser: loser.id,
          p_winner_name: winner.name, p_loser_name: loser.name, p_size: room.size,
          p_winner_start_elo: room.startElos?.[playerId] ?? null,
          p_loser_start_elo: room.startElos?.[1 - playerId] ?? null
        });
        (winner.elos ??= {})[room.size] = {elo: match.rating.winnerRating};
        (loser.elos ??= {})[room.size] = {elo: match.rating.loserRating};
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
    const opponents = room.players.filter(member => member !== player).map(member => ({
      id: member.id, ...room.profiles[member.id], cell: member.cell, moves: member.moves, pawns: member.pawns.size,
      finishedAt: member.finishedAt, gaveUp: member.gaveUpAt !== null, choice: room.privateReady.get(member.id) ?? null
    }));
    const now = Date.now();
    return {
      code: room.code, capacity: room.capacity, ranked: Boolean(isRated(room)), quick: Boolean(room.quick), casual: Boolean(room.quick && !room.quick.rated), host: player.id === 0, size: room.size, hints: room.hints, seed: room.seed,
      round: room.round, revision: room.revision, now, start: room.start, winner: room.winner,
      extraFigures: extraFigures(room, player.id, now),
      handicaps: room.extraTracks.map(tracks => tracks.length),
      handicap: room.handicap, extraByPlayer: room.extraByPlayer,
      scores: room.scores, target: room.target, seriesOver: seriesOver(room), enemy: room.enemy,
      piece: room.piece, enemyCell: enemyCell(room, now), setup: room.setup, stopAt: room.stopAt,
      departed: Boolean(room.departed),
      privateReady: room.privateReady.has(player.id),
      opponentReady: room.privateReady.has(1 - player.id),
      privateChoice: room.privateReady.get(player.id) ?? null,
      opponentChoice: room.privateReady.get(1 - player.id) ?? null,
      rematch: room.quick?.rematch.has(player.id) || false,
      opponentRematch: room.quick?.rematch.has(1 - player.id) || false,
      rating: isRated(room) ? {enabled: ratingsEnabled, failed: Boolean(room.ratingMatch.failed),
        result: room.ratingMatch.rating && (room.winner === player.id
          ? {points: room.ratingMatch.rating.points, total: room.ratingMatch.rating.winnerRating}
          : {points: -room.ratingMatch.rating.points, total: room.ratingMatch.rating.loserRating})} : null,
      ended: room.ended, complete: complete(room), player: {id: player.id, ...room.profiles[player.id], cell: player.cell, moves: player.moves,
        pawns: [...player.pawns], used: [...player.used], finishedAt: player.finishedAt, extraJumps: player.extraJumps,
        gaveUp: player.gaveUpAt !== null, gaveUpAt: player.gaveUpAt, hits: player.hits, attempt: player.attempt},
      opponents, opponent: opponents[0] ?? null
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
    const capacity = options.capacity ?? 2;
    const slots = makeValue => Array.from({length: capacity}, makeValue);
    const room = {code, size, ...options, ...track, capacity, scores: slots(() => 0), setup: false, privateReady: new Map(),
      accounts: slots(() => null), ratingMatch: newRatingMatch(), players: [host], profiles: slots((_, id) => ({name: capacity > 2 ? 'Guest ' + (id + 1) : 'Guest', elo: null})), lastActive: Date.now(), round: 0, revision: 0, start: null,
      winner: null, ended: false, patrolTick: -1, stopAt: null, piece: null, patrol: [], extraTracks: slots(() => []), extraTick: -1};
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
      return {status: 401, error: 'Log in to find a ranked opponent.'};
    }
    let identity;
    try {
      const verified = await fetch(new URL('/auth/v1/user', supabaseUrl), {
        headers: {apikey: supabasePublishableKey, authorization: bearer},
        signal: AbortSignal.timeout(4500)
      });
      if (verified.status === 401 || verified.status === 403) {
        return {status: 401, error: 'Your login expired.'};
      }
      if (!verified.ok) throw new Error('Auth unavailable');
      identity = await verified.json();
    } catch {
      return {status: 503, error: 'Could not verify the account.'};
    }
    if (typeof identity.id !== 'string' || !identity.id) return {status: 401, error: 'Invalid account.'};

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
      if (!search) return [404, {error: 'The search expired. Start a new search.'}];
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
    const size = data.size ?? 'extra';
    if (!Object.hasOwn(sizes, size)) return [400, {error: 'Invalid course size.'}];
    const identity = casual && !req.headers.authorization ? {id: randomUUID(), guest: true} : await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];

    const {account, profile} = casual
      ? {account: {id: identity.id, guest: identity.guest, name: 'Guest', elos: null}, profile: {name: 'Guest', elo: null}}
      : await memberFromIdentity(identity, size);
    const received = Date.now();
    const existing = [...searches.values()].find(search => search.account === identity.id &&
      (search.room ? !search.room.ended && !complete(search.room) : search.expiry >= received));
    if (existing) {
      if (existing.size === size) {
        existing.expiry = received + 20_000;
        return searchView(existing);
      }
      if (existing.room) return [409, {error: 'You already have an active race.'}];
      searches.delete(existing.ticket);
    }
    const opponent = [...searches.values()].find(search => !search.room && search.casual === casual && search.size === size && search.account !== identity.id &&
      search.expiry >= received);
    if (!opponent && searches.size >= 600) return [503, {error: 'The matchmaking queue is full.'}];
    const search = {ticket: randomBytes(24).toString('hex'), casual, size, account: identity.id,
      member: account, profile,
      expiry: received + 20_000};
    if (opponent) {
      const room = openRoom(size, {hints: true, enemy: 'random', target: 1});
      if (!room) return [503, {error: 'All rooms are currently occupied.'}];
      room.quick = {rated: !casual, ready: new Set(), deadline: received + 20_000, rematch: new Set()};
      room.accounts = [opponent.member, search.member];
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
    trackRound(room);
    room.startElos = room.profiles.map(profile => profile.elo);
    room.round++;
    room.revision++;
  }

  function validateRun(run, moves, received) {
    if (!Array.isArray(moves) || !moves.length || moves.length > 512) return 'The run contains invalid moves.';
    const course = makeCourse(run.day?.seed ?? run.map.seed, run.map?.size ?? 'large', true);
    const available = new Set(course.platforms);
    const pawns = new Set(course.pawns);
    let cell = course.start;
    const {piece, patrol} = run.map && !run.noPatrol ? soloPatrolFor(course, run.map.seed) : {patrol: []};
    const interval = piece === 'queen' ? 750 : 1100;
    let lastStep = -1;
    let previousAt = 0;
    for (const [index, move] of moves.entries()) {
      if (run.map && (!Array.isArray(move) || move.length !== 2)) return 'The run contains invalid moves.';
      const [next, at] = run.map ? move : [move, 0];
      if (!Number.isInteger(at) || at < previousAt || at > received - run.start + 1500) {
        return 'The run contains invalid jump times.';
      }
      previousAt = at;
      const step = Math.floor(at / interval);
      if (patrol.length) {
        for (let tick = Math.max(lastStep + 1, step - patrol.length + 1); tick <= step; tick++) {
          if (patrol[tick % patrol.length] === cell) cell = course.start;
        }
      }
      lastStep = step;
      if (!available.has(next) || !neighbors(cell, course).includes(next)) return 'The run contains an invalid jump.';
      if (course.fragile.has(cell)) available.delete(cell);
      cell = patrol[step % patrol.length] === next ? course.start : next;
      pawns.delete(cell);
      if (cell === course.goal && !pawns.size && index < moves.length - 1) return 'The finish was already reached.';
    }
    return cell === course.goal && !pawns.size ? null : 'The run is incomplete.';
  }

  async function correspondence(data, req) {
    const received = Date.now();
    const identity = await verifiedIdentity(req);
    if (identity.error) return [identity.status, {error: identity.error}];
    const action = data.action.slice('correspondence-'.length);
    const name = String(identity.user_metadata?.display_name || 'Player').slice(0, 24);
    const params = {name};
    if (action === 'create') {
      if (!Object.hasOwn(sizes, data.size) || !Number.isInteger(data.count) || data.count < 1 || data.count > 50 ||
        (data.guest && (!uuidPattern.test(data.guest) || data.guest === identity.id))) {
        return [400, {error: 'Choose a map size and between 1 and 50 maps.'}];
      }
      Object.assign(params, {size: data.size, guest: data.guest || null, seeds: []});
      while (params.seeds.length < data.count) {
        const seed = randomInt(1, 0x100000000);
        if (!params.seeds.includes(seed)) params.seeds.push(seed);
      }
    } else if (action !== 'list') {
      if (!uuidPattern.test(data.id || '')) return [400, {error: 'Invalid challenge ID.'}];
      params.id = data.id;
    }
    const rpc = (operation, query) => ratingsRequest('rpc/sprungwerk_correspondence_action', {
      p_account: identity.id, p_action: operation, p_data: query
    });
    try {
      if (params.guest) {
        const friends = await ratingsRequest('rpc/sprungwerk_friend_list', {p_account: identity.id});
        if (!friends.some(friend => friend.state === 'friend' && friend.player_id === params.guest)) {
          return [403, {error: 'Choose a confirmed friend.'}];
        }
      }
      if (action === 'finish') {
        if (!Number.isInteger(data.index) || data.index < 1 || data.index > 50) return [400, {error: 'Invalid attempt.'}];
        const run = await rpc('attempt', {...params, index: data.index});
        if (Number.isInteger(run.timeMs)) return [200, run];
        if (run.error || run.index !== data.index || received < run.start || received > run.start + 1_800_000) {
          return [409, {error: run.error || 'This attempt has expired.'}];
        }
        const error = validateRun({map: run, start: run.start, noPatrol: true}, data.moves, received);
        if (error) return [400, {error}];
        Object.assign(params, {index: run.index, start: run.start, received});
      }
      const result = await rpc(action, params);
      return result.error ? [409, result] : [200, result];
    } catch {
      return [503, {error: 'Correspondence is currently unavailable.'}];
    }
  }

  async function handleTimedRun(data, req) {
    const solo = data.action.startsWith('solo-');
    const runs = solo ? soloRuns : dailyRuns;
    if (!ratingsEnabled) return [503, {error: 'The leaderboard is not configured yet.'}];
    if (data.action.endsWith('-start')) {
      const map = solo && typeof data.map === 'string' ? parseMapId(data.map) : null;
      if (solo && !map) return [400, {error: 'Invalid map ID.'}];
      const identity = await verifiedIdentity(req);
      if (identity.error) return [identity.status, {error: identity.error}];
      const now = Date.now();
      for (const [ticket, run] of runs) {
        if (run.expires < now || run.account === identity.id && run.timeMs === undefined) runs.delete(ticket);
      }
      if (runs.size >= 1000) return [503, {error: 'Too many timed runs are active.'}];
      const day = solo ? null : dailyChallenge(new Date(now));
      const start = now + 3000;
      const ticket = randomBytes(24).toString('hex');
      runs.set(ticket, {account: identity.id, name: identity.user_metadata?.display_name || '',
        day, map, start, expires: now + 30 * 60_000,
        accuracy: solo ? trackAttempt(identity.id, 'solo', map.size, map.seed) : null});
      return [200, {ticket, day, now, start}];
    }

    const run = runs.get(data.ticket);
    const received = Date.now();
    if (!run || run.expires < received) return [404, {error: 'This run expired.'}];
    if (received < run.start) return [409, {error: 'The race has not started yet.'}];
    if (run.timeMs === undefined) {
      const error = validateRun(run, data.moves, received);
      if (error) return [400, {error}];
      run.timeMs = Math.max(1, received - run.start);
      if (run.accuracy) void saveAccuracy(
        run.accuracy, extraJumps(makeCourse(run.map.seed, run.map.size, true), data.moves.length)
      );
    }
    try {
      const id = solo ? mapId(run.map.size, run.map.seed) : null;
      const best = await ratingsRequest(solo ? 'rpc/sprungwerk_submit_solo' : 'rpc/sprungwerk_submit_daily', {
        p_account: run.account, p_name: typeof run.name === 'string' ? run.name : '',
        ...(solo ? {p_map_id: id} : {p_day: run.day.id}), p_time_ms: run.timeMs
      });
      run.expires = Math.min(run.expires, received + 60_000);
      const ranks = await ratingsRequest('rpc/sprungwerk_run_places', {
        p_account: run.account, p_time_ms: run.timeMs, p_map_id: id, p_day: run.day?.id ?? null
      }).catch(() => null);
      return [200, {timeMs: run.timeMs, best, place: ranks?.place, bestPlace: ranks?.bestPlace}];
    } catch {
      return [503, {error: 'Could not save your time.'}];
    }
  }

  async function handle(data, req) {
    const {action, code, token} = data;
    if (['create', 'view', 'list', 'join', 'start', 'finish'].some(operation => action === 'correspondence-' + operation)) return correspondence(data, req);
    if (action === 'presence') return handlePresence(data, req);
    if (action === 'friend') return friendRequest(data, req);
    if (action === 'challenge-player') return createChallenge(data, req);
    if (action === 'invite-friend' || action === 'invite-dismiss') return handleInvitation(data, req);
    if (['daily-start', 'daily-finish', 'solo-start', 'solo-finish'].includes(action)) return handleTimedRun(data, req);
    if (['quick-search', 'quick-guest', 'quick-state', 'quick-cancel'].includes(action)) return handleSearch(data, req);
    if (action === 'create') {
      if (!Object.hasOwn(sizes, data.size)) return [400, {error: 'Invalid course size.'}];
      const {profile, account} = await roomMember(req, data.size);
      const options = settings(data);
      const error = options.ranked && rankedError([account]);
      if (error) return error;
      const room = openRoom(data.size, options);
      if (!room) return [503, {error: 'All rooms are currently occupied.'}];
      const host = room.players[0];
      room.profiles[0] = room.capacity > 2 && !account ? {...profile, name: 'Guest 1'} : profile;
      room.accounts[0] = account;
      const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
      const port = req.socket.localPort;
      const addresses = local ? [...new Set(Object.values(networkInterfaces()).flat()
        .filter(entry => entry.family === 'IPv4' && !entry.internal)
        .map(entry => 'http://' + entry.address + ':' + port + '/?room=' + room.code))] : [];
      return [200, {...view(room, host), token: host.token, addresses}];
    }

    const room = rooms.get(code);
    if (!room) return [404, {error: 'Room not found.'}];
    room.lastActive = Date.now();
    if (action === 'join') {
      const {profile, account} = await roomMember(req, room.size);
      if (account) profile.elo = sizeElo(account, room.size);
      if (!roomOpen(room)) return [409, {error: 'This room is full or closed.'}];
      const error = room.ranked && rankedError([room.accounts[0], account]);
      if (error) return error;
      if (account && room.accounts.some(member => member?.id === account.id)) {
        return [409, {error: 'Your account is already in this room.'}];
      }
      const id = room.players.length;
      const guest = freshPlayer(randomBytes(24).toString('hex'), id, room.course);
      room.players.push(guest);
      room.profiles[id] = room.capacity > 2 && !account ? {...profile, name: 'Guest ' + (id + 1)} : profile;
      room.accounts[id] = account;
      room.revision++;
      return [200, {...view(room, guest), token: guest.token}];
    }

    const player = room.players.find(candidate => candidate.token === token);
    if (!player) return [403, {error: 'You are not in this room.'}];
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
        return [409, {error: 'A player is already in another race.'}];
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
        room.scores = room.scores.map(() => 0);
        startQuickRound(room, now);
        return [200, view(room, room.players[player.id])];
      }
    }
    const canPrepare = !room.quick && !room.ended && !room.departed && !ratingPending(room) &&
      (room.start === null || complete(room));
    const canConfigure = canPrepare && player.id === 0;
    if (canConfigure && action === 'setup') {
      room.setup = true;
      room.privateReady.clear();
      room.revision++;
    }
    if (canConfigure && action === 'cancel-setup') {
      room.setup = false;
      room.revision++;
    }
    if (canConfigure && action === 'save-setup' && room.setup && Object.hasOwn(sizes, data.size)) {
      const options = settings({...data, capacity: room.capacity});
      const error = options.ranked && rankedError(room.accounts.slice(0, room.players.length));
      if (error) return error;
      const sizeChanged = room.size !== data.size;
      const enemyChanged = room.enemy !== options.enemy;
      const handicapChanged = room.handicap !== options.handicap;
      if (seriesOver(room) || sizeChanged || Object.keys(options).some(key => JSON.stringify(options[key]) !== JSON.stringify(room[key]))) {
        room.size = data.size;
        if (sizeChanged) room.profiles.forEach((profile, index) => {
          profile.elo = sizeElo(room.accounts[index], room.size);
        });
        Object.assign(room, options);
        if (sizeChanged || enemyChanged || handicapChanged) {
          Object.assign(room, freshTrack(room.size, room.enemy, null, room.handicap !== 'off'));
        }
        room.extraTracks = room.extraTracks.map(() => []);
        room.extraTick = -1;
        room.scores = room.scores.map(() => 0);
        room.start = null;
        room.winner = null;
        room.stopAt = null;
        room.players = room.players.map(member => freshPlayer(member.token, member.id, room.course));
      }
      room.setup = false;
      room.revision++;
      return [200, view(room, room.players[0])];
    }
    const canReady = canPrepare && !room.setup && data.round === room.round;
    if (canReady && action === 'private-ready' && typeof data.ready === 'boolean') {
      if (!data.ready) {
        if (room.privateReady.delete(player.id)) room.revision++;
        return [200, view(room, player)];
      }
      const choice = room.start === null ? 'ready' : data.map === 'same' ? 'same' : 'new';
      const matched = room.players.length === room.capacity &&
        room.players.every(member => member === player || room.privateReady.get(member.id) === choice);
      const counts = matched ? handicapCounts(room) : null;
      if (matched && !counts) {
        return [409, {error: 'Elo handicap requires all players to log in and have an available rating.'}];
      }
      if (room.privateReady.get(player.id) !== choice) {
        room.privateReady.set(player.id, choice);
        room.revision++;
      }
      if (!matched) return [200, view(room, player)];

      if (choice === 'new') {
        Object.assign(room, freshTrack(room.size, room.enemy, boardId(room.course), room.handicap !== 'off'));
      }
      if (seriesOver(room)) room.scores = room.scores.map(() => 0);
      room.privateReady.clear();
      room.ratingMatch = newRatingMatch();
      buildHandicap(room, counts);
      const choices = pieces.filter(piece => piece !== room.piece);
      room.piece = room.enemy === 'random' ? choices[randomInt(choices.length)] : room.enemy;
      room.patrol = room.patrols[room.piece] ?? [];
      room.players = room.players.map(member => freshPlayer(member.token, member.id, room.course));
      room.round++;
      room.revision++;
      room.start = now + 3000;
      trackRound(room);
      room.startElos = room.profiles.map(profile => profile.elo);
      room.patrolTick = -1;
      room.winner = null;
      room.stopAt = null;
      return [200, view(room, room.players[player.id])];
    }
    const active = !room.ended && !complete(room) && room.start !== null && now >= room.start &&
      !done(player) && data.round === room.round;
    if (active && action === 'restart-run' && data.attempt === player.attempt) {
      const accuracy = player.accuracy && trackAttempt(
        player.accuracy.account, 'versus', room.size, room.seed
      );
      Object.assign(player, freshPlayer(player.token, player.id, room.course), {attempt: player.attempt + 1, accuracy});
      room.revision++;
    }
    if (active && action === 'give-up') {
      player.gaveUpAt = now;
      if (room.capacity === 2) {
        room.stopAt = now;
        award(room, room.players.find(member => member !== player).id);
      } else {
        const remaining = room.players.filter(member => member.gaveUpAt === null);
        if (remaining.length === 1 && room.winner === null) {
          award(room, remaining[0].id);
          room.stopAt = now;
        }
      }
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
        player.extraJumps = extraJumps(room.course, player.moves);
        void saveAccuracy(player.accuracy, player.extraJumps);
      }
    }
    return [200, view(room, player)];
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      return respond(res, 200, {ok: true});
    }
    if (path === '/api/friends' && req.method === 'GET') {
      const identity = await verifiedIdentity(req);
      if (identity.error) return respond(res, identity.status, {error: identity.error});
      try {
        const online = activePresence();
        const friends = (await ratingsRequest('rpc/sprungwerk_friend_list', {p_account: identity.id}))
          .map(friend => ({...friend, online: friend.state === 'friend' && online.has(friend.player_id)}));
        return respond(res, 200, {friends, invitations: openInvitations(identity.id), playerId: identity.id});
      } catch {
        return respond(res, 503, {error: 'Friends are currently unavailable.'});
      }
    }
    if (path === '/api/account-achievements' && req.method === 'GET') {
      const identity = await verifiedIdentity(req);
      if (identity.error) return respond(res, identity.status, {error: identity.error});
      if (ratingsEnabled) {
        try {
          const firstPlaces = await ratingsRequest('rpc/sprungwerk_solo_first_places', {p_account: identity.id});
          return respond(res, 200, {firstPlaces, playerId: identity.id});
        } catch {
          // The SQL function may still need to be installed.
        }
      }
      return respond(res, 503, {error: 'Map standings are unavailable.'});
    }
    if (path === '/api/account-rating' && req.method === 'GET') {
      const identity = await verifiedIdentity(req);
      if (identity.error) return respond(res, identity.status, {error: identity.error});
      return respond(res, 200, {elos: await playerElos(identity.id), playerId: identity.id});
    }
    if (path === '/api/solo-leaderboard' && req.method === 'GET') {
      const map = parseMapId(url.searchParams.get('map') || '');
      if (!map) return respond(res, 400, {error: 'Invalid map ID.'});
      if (!ratingsEnabled) return respond(res, 503, {error: 'The leaderboard is not configured yet.'});
      try {
        const players = await ratingsRequest('sprungwerk_solo_times?select=account_id,display_name,time_ms&map_id=eq.' +
          mapId(map.size, map.seed) + '&order=time_ms.asc,account_id.asc&limit=10');
        return respond(res, 200, {players});
      } catch {
        return respond(res, 503, {error: 'The leaderboard is currently unavailable.'});
      }
    }
    if (path === '/api/daily-leaderboard' && req.method === 'GET') {
      if (!ratingsEnabled) return respond(res, 503, {error: 'The daily leaderboard is not configured yet.'});
      const day = dailyChallenge();
      try {
        const players = await ratingsRequest('sprungwerk_daily_times?select=account_id,display_name,time_ms&day=eq.' +
          day.id + '&order=time_ms.asc,account_id.asc&limit=100');
        return respond(res, 200, {day, players});
      } catch {
        return respond(res, 503, {error: 'The daily leaderboard is currently unavailable.'});
      }
    }
    if (path === '/api/medal-leaderboard' && req.method === 'GET') {
      try {
        const players = await ratingsRequest('rpc/sprungwerk_medal_leaderboard', {});
        return respond(res, 200, {players});
      } catch {
        return respond(res, 503, {error: 'The medal leaderboard is currently unavailable.'});
      }
    }
    if (path === '/api/player-accuracy' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!uuidPattern.test(id)) return respond(res, 400, {error: 'Invalid player ID.'});
      try {
        const days = await ratingsRequest('rpc/sprungwerk_accuracy_history', {p_account: id});
        return respond(res, 200, {days});
      } catch {
        return respond(res, 503, {error: 'Accuracy is currently unavailable.'});
      }
    }
    if (path === '/api/player-profile' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
        return respond(res, 400, {error: 'Invalid player ID.'});
      }
      try {
        const profile = await ratingsRequest('rpc/sprungwerk_public_player', {p_account: id});
        if (profile) return respond(res, 200, profile);
        if (req.headers.authorization) {
          const identity = await verifiedIdentity(req);
          if (identity.id === id) return respond(res, 200, {
            display_name: identity.user_metadata?.display_name || 'Player', elos: {}, maps: [],
            gold: 0, silver: 0, bronze: 0, daily_first_places: 0
          });
        }
        return respond(res, 404, {error: 'Player not found.'});
      } catch {
        return respond(res, 503, {error: 'Profile unavailable.'});
      }
    }
    if (path === '/api/first-place-leaderboard' && req.method === 'GET') {
      const mode = url.searchParams.get('mode');
      if (!['solo', 'daily'].includes(mode)) return respond(res, 400, {error: 'Invalid leaderboard mode.'});
      if (!ratingsEnabled) return respond(res, 503, {error: 'The leaderboard is not configured yet.'});
      try {
        const players = await ratingsRequest('rpc/sprungwerk_public_first_places', {p_mode: mode});
        return respond(res, 200, {players});
      } catch {
        return respond(res, 503, {error: 'The first-place leaderboard is currently unavailable.'});
      }
    }
    if (path === '/api/player-history' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      const size = url.searchParams.get('size');
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) || !Object.hasOwn(sizes, size)) {
        return respond(res, 400, {error: 'Invalid player or map size.'});
      }
      try {
        const games = await ratingsRequest('rpc/sprungwerk_player_game_history', {p_account: id, p_size: size});
        return respond(res, 200, {games});
      } catch {
        return respond(res, 503, {error: 'Rating history is unavailable.'});
      }
    }
    if (path === '/api/leaderboard' && req.method === 'GET') {
      if (!ratingsEnabled) return respond(res, 503, {error: 'The leaderboard is not configured yet.'});
      try {
        const size = url.searchParams.get('size') ?? 'extra';
        if (!Object.hasOwn(sizes, size)) return respond(res, 400, {error: 'Invalid course size.'});
        const players = await ratingsRequest('sprungwerk_size_ratings?select=account_id,display_name,rating,games&size=eq.' +
          size + '&order=rating.desc,account_id.asc&limit=100');
        return respond(res, 200, {players});
      } catch {
        return respond(res, 503, {error: 'The leaderboard is currently unavailable.'});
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
        if (length > 8192) return respond(res, 413, {error: 'Request too large.'});
        chunks.push(chunk);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {
        return respond(res, 400, {error: 'Invalid request.'});
      }
      if (!data || typeof data !== 'object') return respond(res, 400, {error: 'Invalid request.'});
      return respond(res, ...await handle(data, req));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return respond(res, 405, {error: 'Method unavailable.'});
    const name = path === '/' ? 'index.html' : path.slice(1);
    const download = downloads && /^downloads\/Sprungwerk-(Setup\.exe|Quellcode\.zip|Windows\.zip|Update\.zip|Web\.zip)$/.test(name);
    if (!download && !Object.hasOwn(types, name)) return respond(res, 404, {error: 'File not found.'});
    const file = download ? join(downloads, name.slice('downloads/'.length)) : join(__dirname, 'app', name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return respond(res, 404, {error: 'File not found.'});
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
      if (!res.headersSent) respond(res, 500, {error: 'The game server could not process the request.'});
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
