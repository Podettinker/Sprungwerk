'use strict';

const sizes = {
  small: {width: 7, height: 5, count: 15, walks: 8, minSteps: 3, maxSteps: 6, pawnCount: 1, fragileCount: 1, limits: [3, 5, 8]},
  medium: {width: 9, height: 7, count: 26, walks: 13, minSteps: 5, maxSteps: 10, pawnCount: 2, fragileCount: 2, limits: [4, 7, 10]},
  large: {width: 13, height: 9, count: 46, walks: 24, minSteps: 7, maxSteps: 14, pawnCount: 3, fragileCount: 3, limits: [5, 8, 12]},
  extra: {width: 17, height: 11, count: 70, walks: 36, minSteps: 9, maxSteps: 18, pawnCount: 5, fragileCount: 5, limits: [7, 11, 16]}
};
const redPieceLimits = {small: 3, medium: 4, large: 5, extra: 6};
function extraRedPieceLimit(size, sharedPiece) {
  return redPieceLimits[size] - (sharedPiece === 'none' ? 0 : 1);
}

const offsets = [[1,2], [2,1], [2,-1], [1,-2], [-1,-2], [-2,-1], [-2,1], [-1,2]];

function neighbors(cell, {width, height} = sizes.medium) {
  const x = cell % width;
  const y = Math.floor(cell / width);
  return offsets.map(([dx, dy]) => [x + dx, y + dy])
    .filter(([nx, ny]) => nx >= 0 && nx < width && ny >= 0 && ny < height)
    .map(([nx, ny]) => ny * width + nx);
}

function optimalJumps(course) {
  const pawns = new Map([...course.pawns].map((cell, index) => [cell, 1 << index]));
  const fragile = new Map([...course.fragile].map((cell, index) => [cell, 1 << (index + pawns.size)]));
  const allPawns = (1 << pawns.size) - 1;
  const stride = course.width * course.height;
  const edges = new Map([...course.platforms].map(cell => [
    cell, neighbors(cell, course).filter(next => course.platforms.has(next))
  ]));
  // Each state encodes the tile, captured pawns, and single-use tiles already visited.
  const queue = [course.start];
  const distance = new Map([[course.start, 0]]);
  for (const state of queue) {
    const cell = state % stride;
    const mask = Math.floor(state / stride);
    const jumps = distance.get(state);
    if (cell === course.goal && (mask & allPawns) === allPawns) return jumps;
    for (const next of edges.get(cell)) {
      if (mask & (fragile.get(next) ?? 0)) continue;
      const nextState = (mask | (fragile.get(next) ?? 0) | (pawns.get(next) ?? 0)) * stride + next;
      if (distance.has(nextState)) continue;
      distance.set(nextState, jumps + 1);
      queue.push(nextState);
    }
  }
  return null;
}

function extraJumps(course, jumps) {
  const optimum = optimalJumps(course);
  return optimum === null ? null : Math.max(0, jumps - optimum);
}

function accuracyLabel(extra) {
  if (!Number.isInteger(extra)) return '';
  return 'Accuracy: ' + extra;
}

function distances(start, platforms, size) {
  const result = new Map([[start, 0]]);
  const queue = [start];
  for (const cell of queue) {
    for (const next of neighbors(cell, size)) {
      if (!platforms.has(next) || result.has(next)) continue;
      result.set(next, result.get(cell) + 1);
      queue.push(next);
    }
  }
  return result;
}

function addChallenges(start, goal, platforms, size, fromStart) {
  const steps = fromStart.get(goal);
  const toGoal = distances(goal, platforms, size);
  const detour = cell => fromStart.get(cell) + toGoal.get(cell) - steps;
  const candidates = [...fromStart.keys()].filter(cell => detour(cell) > 0 && detour(cell) <= 4);
  if (candidates.length < size.pawnCount) return null;
  const pawns = new Set(Array.from({length: size.pawnCount}, (_, index) =>
    candidates[Math.floor((index + 0.5) * candidates.length / size.pawnCount)]
  ));

  const fragile = new Set();
  const stable = new Set(fromStart.keys());
  const removable = [...stable].filter(cell => cell !== start && cell !== goal && !pawns.has(cell));
  removable.sort((a, b) => detour(a) - detour(b));
  for (const cell of removable) {
    stable.delete(cell);
    fragile.add(cell);
    // Keep every permanent platform connected, with a permanent exit from every fragile platform.
    const connected = distances(start, stable, size).size === stable.size;
    const canLeave = connected && [...fragile].every(tile => neighbors(tile, size).some(next => stable.has(next)));
    if (!canLeave) {
      stable.add(cell);
      fragile.delete(cell);
    }
    if (fragile.size === size.fragileCount) return {start, goal, steps, platforms, ...size, pawns, fragile};
  }
  return null;
}

function makeLandscapeCourse(level, sizeName) {
  const size = sizes[sizeName];
  const {width, height, count, walks, minSteps, maxSteps} = size;
  const starts = Array.from({length: height}, (_, y) => y * width);
  let seed = level >>> 0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = options => options[Math.floor(random() * options.length)];
  for (let attempt = 0; attempt < 160; attempt++) {
    const start = pick(starts);
    const platforms = new Set([start]);
    let current = start;
    for (let i = 0; i < walks; i++) {
      const options = neighbors(current, size).filter(cell => !platforms.has(cell));
      if (!options.length) break;
      current = pick(options);
      platforms.add(current);
    }
    while (platforms.size < count) platforms.add(Math.floor(random() * width * height));
    const reachable = distances(start, platforms, size);
    const candidates = [...reachable].filter(([cell, steps]) => cell % width >= width - 3 && steps >= minSteps && steps <= maxSteps);
    if (candidates.length) {
      const [goal] = pick(candidates);
      const course = addChallenges(start, goal, platforms, size, reachable);
      if (course) return course;
    }
  }
  const fallback = {
    small: [7, 18, [7,16,3,8,23,18,9,0,15,22,14,20,29,34,30]],
    medium: [9, 61, [9,20,3,10,29,22,11,0,19,2,21,14,7,24,61,54,43,33,13,6,4,8,44,36,23,16]],
    large: [26, 103, [26,41,16,1,28,17,2,13,40,15,30,19,8,33,48,73,98,87,60,45,34,61,88,103,76,82,68,44,108,20,39,115,64,54,116,102,83,112,114,18,43,80,57,69,38,111]],
    extra: [34, 186, [34,53,20,1,36,21,2,17,52,19,38,23,8,41,60,93,126,111,76,57,42,77,112,131,166,147,128,95,114,79,94,113,98,63,30,15,50,185,163,133,179,182,28,69,92,32,110,61,3,177,43,155,4,71,64,24,151,27,148,174,5,186,150,85,73,125,180,137,91,168]]
  };
  const [start, goal, cells] = fallback[sizeName];
  const platforms = new Set(cells);
  return addChallenges(start, goal, platforms, size, distances(start, platforms, size));
}

function makeCourse(level, sizeName = 'medium', portrait = false) {
  const course = makeLandscapeCourse(level, sizeName);
  if (sizeName !== 'extra' && !portrait) return course;
  const {width, height} = course;
  const transpose = cell => (cell % width) * height + Math.floor(cell / width);
  const transposeSet = cells => new Set([...cells].map(transpose));
  return {...course, width: height, height: width, start: transpose(course.start), goal: transpose(course.goal),
    platforms: transposeSet(course.platforms), pawns: transposeSet(course.pawns), fragile: transposeSet(course.fragile)};
}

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

const berlinDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit'
});

function dailyChallenge(date = new Date()) {
  const parts = Object.fromEntries(berlinDate.formatToParts(date).map(({type, value}) => [type, value]));
  const {year, month, day} = parts;
  return {id: year + '-' + month + '-' + day, label: berlinDate.format(date),
    seed: Number(year + month + day)};
}

const medalTimes = (limits, hints) => limits.map((seconds, index) => seconds + (hints ? 0 : index + 2));
function medalTotals(records) {
  const totals = [0, 0, 0];
  for (const [id, ms] of Object.entries(records)) {
    const size = id.split(':')[0];
    if (!Object.hasOwn(sizes, size) || !Number.isFinite(ms) || ms < 0) continue;
    const rank = medalTimes(sizes[size].limits, id.endsWith(':guided')).findIndex(seconds => ms <= seconds * 1000);
    if (rank !== -1) totals[rank]++;
  }
  return totals;
}

const maxSoloSeed = 0xffffffff;
const mapId = (size, seed) => 'v1-' + size + '-' + seed;
function parseMapId(value) {
  const match = /^v1-(small|medium|large|extra)-([1-9][0-9]{0,9})$/i.exec(value.trim());
  if (!match || Number(match[2]) > maxSoloSeed) return null;
  return {size: match[1].toLowerCase(), seed: Number(match[2])};
}

function soloPatrolFor(course, seed) {
  if (seed % 3 !== 0) return {piece: null, patrol: []};
  const figures = ['rook', 'bishop', 'king', 'queen'];
  const first = (seed / 3 - 1) % figures.length;
  for (let index = 0; index < figures.length; index++) {
    const piece = figures[(first + index) % figures.length];
    const patrol = enemyPatrol(course, piece);
    if (patrol.length) return {piece, patrol};
  }
  return {piece: null, patrol: []};
}

if (typeof module !== 'undefined') module.exports = {makeCourse, neighbors, distances, dailyChallenge, enemyPatrol, sizes, soloPatrolFor, parseMapId, mapId, extraRedPieceLimit, extraJumps};

if (typeof document !== 'undefined') {
  const get = id => document.getElementById(id);
  const read = key => {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  };
  const write = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Spiel bleibt verfügbar. */ }
  };
  const savedSize = read('sprungwerk.size');
  let sizeName = Object.hasOwn(sizes, savedSize) ? savedSize : 'medium';
  const recordsKey = 'sprungwerk.mobileEditionRecords';
  const records = read(recordsKey) || {};
  const ghostsKey = 'sprungwerk.portraitGhosts';
  const ghosts = read(ghostsKey) || Object.fromEntries(
    Object.entries(read('sprungwerk.mobileEditionGhosts') || {}).map(([id, run]) => {
      const size = id.split(':')[0];
      const {width, height} = sizes[size];
      return [id, size === 'extra' ? run : run.map(move => ({
        ...move, cell: (move.cell % width) * height + Math.floor(move.cell / width)
      }))];
    })
  );
  const ghostToggle = get('ghost-enabled');
  ghostToggle.checked = read('sprungwerk.ghostEnabled') !== false;
  const ghostMarker = document.createElement('span');
  ghostMarker.className = 'ghost-marker';
  ghostMarker.setAttribute('aria-hidden', 'true');
  ghostMarker.textContent = '♞';
  ghostMarker.hidden = true;
  const extraOpponents = Array.from({length: 6}, () => {
    const marker = ghostMarker.cloneNode(true);
    marker.classList.add('opponent-marker', 'second-opponent');
    return marker;
  });
  const opponentMarkers = [ghostMarker, ...extraOpponents];
  let recording, ghostRun, ghostIndex;
  let correspondenceRun = null;
  const defaultHints = () => window.sprungwerkAccount?.moveHints() ?? (read('sprungwerk.moveHints') !== false);
  let showHints = defaultHints();
  let usedHints = showHints;
  const hintsToggle = get('hints-toggle');

  const countdownMs = 3000;
  function randomSoloSeed(exclude) {
    const hasExcludedSeed = exclude >= 1 && exclude <= 9999;
    const seed = Math.floor(Math.random() * (hasExcludedSeed ? 9998 : 9999)) + 1;
    return hasExcludedSeed && seed >= exclude ? seed + 1 : seed;
  }
  const mapInput = get('solo-map-id');
  const mapLink = get('solo-map-link');
  const mapInfo = get('solo-map-info');
  const boardCountdown = get('board-countdown');
  const dailyBoard = get('daily-board-inline');
  const soloBoard = get('solo-board');
  const soloBoardStatus = get('solo-board-status');
  const soloBoardPlayers = get('solo-board-players');
  const runResult = get('run-result');
  const dailyResult = get('run-result-daily');
  let level = 1;
  let soloRun = null;
  let soloMoves = [];
  let soloBoardRequest = 0;
  let daily = null;
  let dailyRun = null;
  let runGeneration = 0;
  let countdown = false;
  let soloEnemy = null;
  let soloPatrol = [];
  let soloPatrolTick = -1;
  let versus = false;
  let versusHints = true;
  let race = null;
  const enemyMarker = document.createElement('span');
  enemyMarker.className = 'enemy-marker';
  enemyMarker.textContent = '♜';
  enemyMarker.setAttribute('aria-hidden', 'true');
  enemyMarker.hidden = true;
  const extraMarkers = document.createElement('div');
  extraMarkers.className = 'extra-enemies';
  extraMarkers.setAttribute('aria-hidden', 'true');
  const enemySymbols = {rook: '♜', bishop: '♝', king: '♚', queen: '♛'};
  let hitAtMove = null;
  let raceOffset = 0;
  let raceReady = false;
  let versusController;
  const recordId = () => {
    const track = daily ? 'large:daily:' + daily.id : sizeName + ':' + level;
    return track + (soloEnemy ? ':' + soloEnemy : '') + (usedHints ? ':guided' : ':plain');
  };
  let rankedGhostId = null;

  function savedGhost() {
    return rankedGhostId ? ghosts[rankedGhostId] : (dailyRun || soloRun) ? undefined : ghosts[recordId()];
  }

  let course, position, moves, started, elapsed, finished, medal, frame, remainingPawns, available;

  function format(ms) {
    const centiseconds = Math.floor(ms / 10);
    const pad = number => String(number).padStart(2, '0');
    return pad(Math.floor(centiseconds / 6000)) + ':' +
      pad(Math.floor(centiseconds / 100) % 60) + '.' + pad(centiseconds % 100);
  }

  const soloHintsEnabled = () => showHints;

  function medalLimits() {
    const [gold, silver, bronze] = medalTimes(course.limits, usedHints);
    return [
      {name: 'Gold', color: '#ffd180', seconds: gold},
      {name: 'Silver', color: '#d2ded9', seconds: silver},
      {name: 'Bronze', color: '#e5a678', seconds: bronze}
    ];
  }

  function updateTime() {
    const time = !versus && finishPending ? '—' : format(elapsed);
    get('time').textContent = time;
    if (versus) get('versus-clock').textContent = time;
  }

  function updateGhost() {
    ghostMarker.classList.toggle('opponent-marker', versus);
    get('board').classList.toggle('group-race', versus && race?.capacity > 2);
    if (versus) {
      for (const [index, marker] of opponentMarkers.entries()) {
        const opponent = race?.opponents[index];
        marker.hidden = !opponent || opponent.gaveUp || !raceReady;
        if (!marker.hidden) {
          const label = race.capacity > 2 ? String(opponent.id + 1) : '♞';
          if (marker.textContent !== label) marker.textContent = label;
          const offsets = [[.79,.24],[.24,.24],[.79,.78],[.24,.78],[.5,.12],[.88,.5],[.12,.5]];
          placeMarker(opponent.cell, marker, ...offsets[index]);
        }
      }
      return;
    }
    for (const marker of extraOpponents) marker.hidden = true;
    ghostMarker.textContent = '♞';
    ghostMarker.hidden = !ghostRun || !ghostToggle.checked || finished;
    if (ghostMarker.hidden) return;
    while (ghostIndex + 1 < ghostRun.length && ghostRun[ghostIndex + 1].at <= elapsed) {
      ghostIndex++;
    }
    placeMarker(ghostRun[ghostIndex].cell);
  }

  function placeMarker(cell, marker = ghostMarker, inset = 0.79, top = 0.24) {
    marker.style.left = ((cell % course.width + inset) / course.width * 100) + '%';
    marker.style.top = ((Math.floor(cell / course.width) + top) / course.height * 100) + '%';
  }

  ghostToggle.addEventListener('change', () => {
    write('sprungwerk.ghostEnabled', ghostToggle.checked);
    updateGhost();
  });

  function placeEnemy(cell, piece) {
    enemyMarker.hidden = cell === null;
    if (cell === null) return;
    enemyMarker.textContent = enemySymbols[piece];
    enemyMarker.style.left = ((cell % course.width + 0.5) / course.width * 100) + '%';
    enemyMarker.style.top = ((Math.floor(cell / course.width) + 0.5) / course.height * 100) + '%';
  }

  function placeExtraFigures(figures) {
    while (extraMarkers.childElementCount > figures.length) extraMarkers.lastElementChild.remove();
    const seen = new Map();
    for (const [index, {piece, cell}] of figures.entries()) {
      if (!extraMarkers.children[index]) {
        const marker = document.createElement('span');
        marker.className = 'enemy-marker extra-enemy';
        extraMarkers.append(marker);
      }
      const marker = extraMarkers.children[index];
      const overlap = seen.get(cell) || 0;
      seen.set(cell, overlap + 1);
      const offset = (overlap % 3) * .13;
      marker.textContent = enemySymbols[piece];
      marker.style.left = ((cell % course.width + 0.42 + offset) / course.width * 100) + '%';
      marker.style.top = ((Math.floor(cell / course.width) + 0.43 + offset) / course.height * 100) + '%';
    }
  }

  function soloEnemyCell(now) {
    if (!soloPatrol.length || now < started) return null;
    const interval = soloEnemy === 'queen' ? 750 : 1100;
    return soloPatrol[Math.floor((now - started) / interval) % soloPatrol.length];
  }

  function advanceSoloEnemy(now) {
    if (!soloPatrol.length || now < started || finished) return false;
    const interval = soloEnemy === 'queen' ? 750 : 1100;
    const step = Math.floor((now - started) / interval);
    let collision = false;
    for (let index = Math.max(soloPatrolTick + 1, step - soloPatrol.length + 1); index <= step; index++) {
      if (soloPatrol[index % soloPatrol.length] === position) {
        collision = true;
        position = course.start;
        recording.push({cell: position, at: now - started});
        get('status').textContent = 'A red piece caught you. Back to the start!';
      }
    }
    soloPatrolTick = step;
    if (collision) render(false);
    placeEnemy(soloEnemyCell(now), soloEnemy);
    return collision;
  }

  async function dailyRequest(action, data = {}, token) {
    const response = await fetch('/api/versus', {
      method: 'POST', headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
      body: JSON.stringify({action, ...data}), signal: AbortSignal.timeout(8000)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  async function loadSoloLeaderboard() {
    const attempt = ++soloBoardRequest;
    const id = mapId(sizeName, level);
    soloBoardPlayers.replaceChildren();
    soloBoardStatus.textContent = 'Loading leaderboard…';
    try {
      const response = await fetch('/api/solo-leaderboard?map=' + id, {signal: AbortSignal.timeout(6000)});
      const {players, error} = await response.json();
      if (!response.ok) throw new Error(error);
      if (attempt !== soloBoardRequest) return;
      soloBoardStatus.textContent = players.length ? '' : 'No ranked times yet.';
      for (const player of players) {
        const row = document.createElement('li');
        const time = document.createElement('time');
        time.textContent = format(player.time_ms);
        row.append(playerNameControl(player), time);
        soloBoardPlayers.append(row);
      }
    } catch (error) {
      if (attempt === soloBoardRequest) soloBoardStatus.textContent = error.message;
    }
  }
  soloBoard.addEventListener('toggle', () => {
    if (soloBoard.open && !soloBoard.hidden) void loadSoloLeaderboard();
  });

  let finishPending = false;
  let rankedBest = null;

  function showFinishedTime(id, comparison = '', timeLabel = 'This run') {
    medal = medalLimits().find(entry => elapsed <= entry.seconds * 1000)?.name;
    if (records[id] == null || elapsed < records[id]) {
      records[id] = elapsed;
      write(recordsKey, records);
    }
    get('status').textContent = timeLabel + ': ' + format(elapsed) +
      (medal ? ' · ' + medal : ' · Outside the bronze time') + comparison;
    get('run-result-stats').textContent = format(elapsed) + ' · ' + jumpsLabel() + ' · ' + (medal || 'No medal');
  }

  const jumpsLabel = () => moves + (moves === 1 ? ' jump' : ' jumps');

  async function saveTimedRun(run, route, generation, id) {
    const isDaily = Boolean(run.day);
    let timeLabel = 'This run (local)';
    try {
      const result = await dailyRequest(isDaily ? 'daily-finish' : 'solo-finish', {ticket: run.ticket, moves: route});
      if (generation !== runGeneration) return;
      elapsed = result.timeMs;
      rankedBest = result.best;
      timeLabel = 'This run';
      const previousTime = ghosts[rankedGhostId]?.at(-1).at;
      const localTime = recording.at(-1).at;
      if (rankedGhostId && localTime > 0 && (previousTime === undefined || result.timeMs < previousTime)) {
        // Align replay timestamps with the official finish time used by the leaderboard.
        const scale = result.timeMs / localTime;
        const replay = recording.map(({cell, at}) => ({cell, at: at * scale}));
        replay.at(-1).at = result.timeMs;
        ghosts[rankedGhostId] = replay;
        write(ghostsKey, ghosts);
      }
      if (Number.isInteger(result.place)) {
        dailyResult.textContent = 'This run: #' + result.place + ' on the leaderboard' +
          (result.bestPlace < result.place ? ' · Your best: #' + result.bestPlace : '');
      } else {
        dailyResult.textContent = 'Time saved. Rank currently unavailable.';
      }
      if (isDaily) void loadDailyLeaderboard('daily-board-inline', run.day.id);
      else if (soloBoard.open) void loadSoloLeaderboard();
    } catch (error) {
      if (generation !== runGeneration) return;
      dailyResult.textContent = 'Local time only. ' + error.message;
    }
    finishPending = false;
    showFinishedTime(id, '', timeLabel);
    render(false);
  }

  function paintCountdown(remaining) {
    boardCountdown.hidden = remaining <= 0;
    if (remaining <= 0) return;
    const seconds = String(Math.ceil(remaining / 1000));
    if (boardCountdown.textContent !== seconds) boardCountdown.textContent = seconds;
  }

  function tick(now) {
    if (versus) {
      if (race) tickRace(now);
    } else {
      elapsed = Math.max(0, now - started);
      if (countdown) {
        paintCountdown(started - now);
        if (now >= started) {
          countdown = false;
          render(false);
        }
      }
      advanceSoloEnemy(now);
      updateTime();
    }
    updateGhost();
    frame = requestAnimationFrame(tick);
  }

  function tickRace(now) {
    const clock = now + raceOffset;
    const showBoard = !race.setup && race.start !== null && (!race.ended || clock >= race.start);
    const ready = showBoard && clock >= race.start;
    const layout = get('game-layout');
    if (layout.hidden === showBoard) {
      layout.hidden = !showBoard;
      document.body.classList.toggle('versus-live', showBoard);
      if (showBoard) window.scrollTo(0, 0);
    }
    paintCountdown(showBoard && !race.ended ? race.start - clock : 0);
    if (ready !== raceReady) {
      raceReady = ready;
      render(false);
    }
    const result = race.winner === null ? ''
      : race.winner === race.player.id ? 'You won!' : versusWinnerName(race) + ' won.';
    let text = '';
    if (race.setup) text += race.host ? 'Editing room settings.' : 'The host is editing room settings.';
    else if (race.opponents.length + 1 < race.capacity) text += 'Waiting for players (' + (race.opponents.length + 1) + '/' + race.capacity + ').';
    else if (race.quick && race.start === null) text += 'Opponent found. Getting ready…';
    else if (race.start === null) text = '';
    else if (!ready) text += 'Get ready';
    else if (result) {
      if (!race.complete && race.player.finishedAt === null && !race.player.gaveUp) {
        text = hitAtMove === race.player.moves ? 'Opponent finished · Back to start!' : 'Opponent finished. Keep going!';
      } else if (!get('versus-result').open) {
        text = race.player.gaveUp ? 'You forfeited.' : race.capacity === 2 && race.opponent?.gaveUp ? 'Your opponent forfeited.' : result;
        const gap = versusTimeGap(race);
        if (gap) text += ' · ' + gap;
      }
    }
    if (ready && !result && hitAtMove === race.player.moves && !race.player.gaveUp && !race.ended) text += ' · A red piece caught you!';
    if (race.ended) text = 'The room was closed. Open Versus to start another race.';
    const message = get('versus-message');
    if (!message.dataset.offline && message.textContent !== text) message.textContent = text;
    get('versus-clock').hidden = !showBoard;
    if (showBoard && !ready) get('versus-clock').textContent = '00:00.00';
    const canPlay = ready && !race.ended && !race.complete && race.player.finishedAt === null && !race.player.gaveUp;
    get('versus-give-up').hidden = !canPlay;
    get('versus-restart').hidden = !canPlay;
    if (ready) {
      elapsed = Math.max(0, (race.player.finishedAt ?? race.player.gaveUpAt ?? race.stopAt ?? clock) - race.start);
      updateTime();
    }
  }

  const mobileBoard = get('board');
  const portraitGame = matchMedia('(max-width: 760px) and (orientation: portrait)');
  const visualArea = window.visualViewport;

  function fitMobileBoard() {
    if (!portraitGame.matches || !mobileBoard.getClientRects().length) return;
    if (visualArea && visualArea.scale !== 1) return;
    const viewportHeight = visualArea?.height ?? window.innerHeight;
    // Use the board's document position so scrolling to scores cannot resize it.
    const top = mobileBoard.getBoundingClientRect().top + window.scrollY;
    const available = Math.max(0, Math.floor(viewportHeight - top - 4)) + 'px';
    if (mobileBoard.style.getPropertyValue('--visible-board-height') !== available) {
      mobileBoard.style.setProperty('--visible-board-height', available);
    }
  }

  const boardLayout = new ResizeObserver(fitMobileBoard);
  for (const selector of ['.top', '#versus', '.clock', '.arena-head', '.board-frame']) {
    boardLayout.observe(document.querySelector(selector));
  }
  window.addEventListener('resize', fitMobileBoard);
  visualArea?.addEventListener('resize', fitMobileBoard);

  function render(focusCell) {
    const hints = versus ? versusHints : soloHintsEnabled();
    get('course').textContent = versus ? 'Live race' : daily ? 'Daily race' : '';
    get('level').textContent = versus ? '' : correspondenceRun ? 'Challenge · Map ' + correspondenceRun.index : daily ? daily.label : 'Course ' + level;
    mapInfo.hidden = versus || Boolean(daily || correspondenceRun);
    if (!mapInfo.hidden) {
      const id = mapId(sizeName, level);
      mapLink.textContent = id;
      mapLink.href = '?map=' + id;
      mapLink.setAttribute('aria-label', 'Open map ' + id);
    }
    get('size').disabled = versus || Boolean(daily || correspondenceRun);
    get('size').hidden = Boolean(daily || correspondenceRun);
    get('new').hidden = versus || Boolean(daily || correspondenceRun);
    hintsToggle.disabled = versus;
    hintsToggle.setAttribute('aria-pressed', String(hints));
    get('hints-state').textContent = hints ? 'On' : 'Off';
    get('restart').hidden = versus || Boolean(correspondenceRun);
    get('medal-panel').hidden = versus || Boolean(correspondenceRun);
    get('ghost-panel').hidden = versus || Boolean(correspondenceRun);
    get('moves').textContent = moves + (moves === 1 ? ' jump' : ' jumps');
    get('pawns').textContent = (course.pawns.size - remainingPawns.size) + '/' + course.pawns.size + ' pawns';
    const ranked = Boolean(dailyRun || soloRun);
    const best = ranked ? rankedBest : records[recordId()];
    get('best').hidden = versus || Boolean(correspondenceRun) || (ranked && best == null);
    get('best').textContent = best == null ? 'Personal best —' :
      (ranked ? 'Your ranked best ' : 'Personal best ') + format(best);
    updateTime();

    get('medals').replaceChildren(...medalLimits().map(({name, color, seconds}) => {
      const row = document.createElement('div');
      row.className = 'medal' + (medal === name ? ' earned' : '');
      row.style.setProperty('--medal', color);
      const mark = document.createElement('i');
      const limit = document.createElement('strong');
      limit.textContent = '≤ ' + seconds + ' s';
      row.append(mark, name, limit);
      return row;
    }));

    const ghostFinish = ghostRun?.at(-1);
    get('ghost-description').textContent = ghostFinish
      ? 'Previous ghost (' + (rankedGhostId ? 'ranked' : 'local') + '): ' +
        format(ghostFinish.at)
      : 'Finish a run to unlock your ghost.';

    const lockedBoard = finished || (versus ? !raceReady : countdown);
    const legal = lockedBoard ? [] : neighbors(position, course);
    const board = get('board');
    const {width, height} = course;
    board.style.setProperty('--columns', width);
    board.style.setProperty('--rows', height);
    board.replaceChildren(...[...available].sort((a, b) => a - b).map(cell => {
      const x = cell % width;
      const y = Math.floor(cell / width);
      const current = cell === position;
      const possible = legal.includes(cell);
      const marked = hints && possible;
      const isStart = cell === course.start;
      const goal = cell === course.goal;
      const pawn = remainingPawns.has(cell);
      const fragile = course.fragile.has(cell);
      const locked = goal && remainingPawns.size > 0;
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.dataset.cell = cell;
      tile.className = ['tile', isStart && 'start', goal && 'goal', locked && 'locked', pawn && 'pawn', fragile && 'fragile', current && 'current', marked && 'possible'].filter(Boolean).join(' ');
      tile.style.gridColumn = x + 1;
      tile.style.gridRow = y + 1;
      tile.disabled = lockedBoard || (hints && !possible);
      tile.setAttribute('aria-label', [
        'Square ' + String.fromCharCode(65 + x) + (y + 1),
        isStart && 'Start', goal && (locked ? 'Finish, pawns remaining' : 'Finish'), pawn && 'Pawn', fragile && 'Single-use tile',
        current && 'Knight', marked && 'Legal move'
      ].filter(Boolean).join(', '));
      if (current) {
        const piece = document.createElement('span');
        piece.className = 'piece';
        piece.textContent = '♞';
        if (moves > 0) piece.classList.add('piece-arrival');
        tile.append(piece);
      } else {
        if (pawn) {
          const glyph = document.createElement('span');
          glyph.className = 'pawn-glyph';
          glyph.setAttribute('aria-hidden', 'true');
          tile.append(glyph);
        } else tile.textContent = goal ? '⚑' : isStart ? '⌂' : fragile ? '1' : marked ? '•' : '';
      }
      if (!tile.disabled) tile.addEventListener('click', event => jump(cell, event.detail === 0));
      return tile;
    }), ...opponentMarkers, enemyMarker, extraMarkers);
    updateGhost();
    if (focusCell) (board.querySelector('.possible, .current:not(:disabled)') || (versus ? get('versus-leave') : get('restart'))).focus();
  }

  function jump(cell, fromKeyboard) {
    const now = performance.now();
    if (!versus && (countdown || advanceSoloEnemy(now))) return;
    if (finished || !available.has(cell) || !neighbors(position, course).includes(cell)) return;
    if (versus) {
      if (raceReady) versusController.move(cell, fromKeyboard);
      return;
    }
    if (course.fragile.has(position)) available.delete(position);
    const hit = cell === soloEnemyCell(now);
    position = hit ? course.start : cell;
    elapsed = now - started;
    recording.push({cell: position, at: elapsed});
    if (soloRun || correspondenceRun) soloMoves.push([cell, Math.floor(elapsed)]);
    moves++;
    remainingPawns.delete(position);
    get('status').textContent = hit ? 'A red piece caught you. Back to the start!' : '';
    if (position === course.goal && remainingPawns.size > 0) {
      get('status').textContent = 'Capture all the pawns first.';
    }
    if (position === course.goal && remainingPawns.size === 0) {
      cancelAnimationFrame(frame);
      finished = true;
      const id = recordId();
      const officialRun = dailyRun || soloRun;
      const reference = ghostRun?.at(-1).at;
      let comparison = '';
      if (reference !== undefined && ghostToggle.checked) {
        const difference = Math.round((elapsed - reference) / 10) / 100;
        comparison = difference === 0 ? ' · Tied with your ghost'
          : ' · ' + Math.abs(difference).toFixed(2).replace('.', ',') + ' s ' +
            (difference < 0 ? 'ahead of' : 'behind') + ' your ghost';
      }
      if (!officialRun && !correspondenceRun && (reference === undefined || elapsed < reference)) {
        ghosts[id] = recording;
        write(ghostsKey, ghosts);
      }
      const accuracy = get('run-result-accuracy');
      accuracy.textContent = daily ? '' : accuracyLabel(extraJumps(course, moves));
      accuracy.hidden = !accuracy.textContent;
      get('run-result-title').textContent = daily ? 'Daily race complete!' : 'Course complete!';
      get('run-next').hidden = Boolean(daily || correspondenceRun);
      get('run-retry').hidden = Boolean(correspondenceRun);
      get('run-challenge').hidden = !correspondenceRun;
      get('run-challenge-next').hidden = true;
      get('run-save-challenge').hidden = true;
      dailyResult.hidden = !officialRun;
      if (correspondenceRun) {
        get('run-result-stats').textContent = jumpsLabel();
        void saveChallengeRun(correspondenceRun, soloMoves, runGeneration);
      } else if (officialRun) {
        finishPending = true;
        get('status').textContent = '';
        get('run-result-stats').textContent = jumpsLabel();
        dailyResult.textContent = 'Saving your time…';
        const route = dailyRun ? recording.slice(1).map(move => move.cell) : soloMoves;
        void saveTimedRun(officialRun, route, runGeneration, id);
      } else {
        showFinishedTime(id, comparison);
      }
      if (!runResult.open) runResult.show();
    }
    render(fromKeyboard && !finished);
  }

  function reset(startClock = true, delay = countdownMs, officialRun = null) {
    cancelAnimationFrame(frame);
    runGeneration++;
    if (runResult.open) runResult.close();
    document.body.classList.toggle('solo-live', startClock);
    finishPending = false;
    rankedBest = null;
    dailyRun = daily ? officialRun : null;
    soloRun = daily ? null : officialRun;
    soloMoves = [];
    soloBoardRequest++;
    soloBoard.hidden = !(startClock && !daily && !versus && !correspondenceRun);
    countdown = startClock && delay > 0;
    paintCountdown(countdown ? delay : 0);
    dailyBoard.hidden = !(daily && officialRun);
    course = daily ? makeCourse(daily.seed, 'large', true) : makeCourse(level, sizeName, true);
    const enemy = daily || correspondenceRun ? {piece: null, patrol: []} : soloPatrolFor(course, level);
    soloEnemy = enemy.piece;
    soloPatrol = enemy.patrol;
    soloPatrolTick = -1;
    placeEnemy(null);
    placeExtraFigures([]);
    position = course.start;
    available = new Set(course.platforms);
    recording = [{cell: position, at: 0}];
    usedHints = showHints;
    const account = officialRun && window.sprungwerkAccount?.playerId();
    const rankedTrack = daily ? 'daily:' + daily.id : mapId(sizeName, level);
    rankedGhostId = account ? 'ranked:' + account + ':' + rankedTrack : null;
    ghostRun = correspondenceRun ? null : savedGhost();
    ghostIndex = 0;
    moves = 0;
    elapsed = 0;
    remainingPawns = new Set(course.pawns);
    finished = false;
    medal = null;
    get('status').textContent = '';
    render(false);
    started = performance.now() + delay;
    if (!soloBoard.hidden && soloBoard.open) void loadSoloLeaderboard();
    if (startClock) frame = requestAnimationFrame(tick);
  }

  async function prepareSolo(size = sizeName, seed = level) {
    const generation = ++runGeneration;
    let run = null;
    let delay = countdownMs;
    try {
      await window.sprungwerkAccountReady;
      if (generation !== runGeneration) return;
      const token = await window.sprungwerkAccount?.accessToken();
      if (generation !== runGeneration) return;
      if (token) {
        const sent = performance.now();
        run = await dailyRequest('solo-start', {map: mapId(size, seed)}, token);
        delay = Math.max(0, run.start - run.now - (performance.now() - sent) / 2);
      }
    } catch {
      // The local run can still start if the ranking service is unavailable.
    }
    if (generation !== runGeneration || versus || daily) return;
    showHints = defaultHints();
    sizeName = size;
    level = seed;
    sizePicker.value = size;
    write('sprungwerk.size', size);
    get('home-screen').hidden = true;
    get('game-layout').hidden = false;
    reset(true, delay, run);
    window.scrollTo(0, 0);
  }

  hintsToggle.addEventListener('click', () => {
    showHints = !showHints;
    if (window.sprungwerkAccount?.moveHints() == null) write('sprungwerk.moveHints', showHints);
    if (!finished && (countdown || showHints && !usedHints)) {
      usedHints = showHints;
      ghostRun = correspondenceRun ? null : savedGhost();
      ghostIndex = 0;
    }
    render(false);
  });
  const sizePicker = get('size');
  sizePicker.value = sizeName;
  sizePicker.addEventListener('change', () => {
    void prepareSolo(sizePicker.value, randomSoloSeed());
  });
  const restartRun = () => daily ? startDaily() : prepareSolo();
  get('restart').addEventListener('click', restartRun);
  get('run-retry').addEventListener('click', restartRun);
  get('run-next').addEventListener('click', () => get('new').click());
  const dailyStart = get('daily-ranked');
  dailyStart.addEventListener('click', startDaily);
  async function startDaily() {
    if (dailyStart.disabled) return;
    const message = get('daily-status');
    const generation = ++runGeneration;
    dailyStart.disabled = true;
    get('restart').disabled = true;
    get('run-retry').disabled = true;
    message.hidden = true;
    try {
      await window.sprungwerkAccountReady;
      const token = await window.sprungwerkAccount?.accessToken();
      if (!token) {
        if (generation === runGeneration) window.sprungwerkAccount?.open();
        throw new Error('Log in to start the daily race.');
      }
      const sent = performance.now();
      const data = await dailyRequest('daily-start', {}, token);
      const delay = Math.max(0, data.start - data.now - (performance.now() - sent) / 2);
      if (generation !== runGeneration || versus) return;
      showHints = defaultHints();
      daily = data.day;
      sizePicker.value = 'large';
      get('game-layout').hidden = false;
      get('home-screen').hidden = true;
      reset(true, delay, data);
      void loadDailyLeaderboard('daily-board-inline', data.day.id);
      window.scrollTo(0, 0);
    } catch (error) {
      if (generation === runGeneration) {
        const target = runResult.open ? dailyResult : get('home-screen').hidden ? get('status') : message;
        target.hidden = false;
        target.textContent = error.message;
      }
    } finally {
      dailyStart.disabled = false;
      get('restart').disabled = false;
      get('run-retry').disabled = false;
    }
  }
  const dailyBoardRequests = new Map();
  get('daily-board-open').addEventListener('click', () => {
    const dialog = get('daily-board-dialog');
    if (!dialog.open) dialog.showModal();
    void loadDailyLeaderboard('daily-board');
  });
  async function loadDailyLeaderboard(prefix, dayId) {
    const request = Symbol();
    dailyBoardRequests.set(prefix, request);
    const status = get(prefix + '-status');
    const list = get(prefix + '-players');
    list.replaceChildren();
    status.textContent = 'Loading daily leaderboard…';
    try {
      const response = await fetch('/api/daily-leaderboard', {signal: AbortSignal.timeout(6000)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (dailyBoardRequests.get(prefix) !== request) return;
      if (dayId && data.day.id !== dayId) {
        status.textContent = 'A new daily race is available.';
        return;
      }
      status.textContent = data.players.length ? 'Best ranked times · ' + data.day.label : 'No ranked times yet for ' + data.day.label + '.';
      for (const player of data.players) {
        const row = document.createElement('li');
        const time = document.createElement('time');
        time.textContent = format(player.time_ms);
        row.append(playerNameControl(player), time);
        list.append(row);
      }
    } catch (error) {
      if (dailyBoardRequests.get(prefix) === request) status.textContent = error.message;
    }
  }
  get('new').addEventListener('click', () => {
    void prepareSolo(sizeName, randomSoloSeed(level));
  });
  if (location.protocol === 'https:') {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    fetch('/downloads/Sprungwerk-Setup.exe', {method: 'HEAD'}).then(response => {
      get('download').hidden = !response.ok;
    }).catch(() => {});
  }
  const challengeDialog = get('correspondence-dialog');
  const challengeStatus = get('correspondence-status');
  const challengeLobby = get('correspondence-lobby');
  const challengeDetail = get('correspondence-detail');
  let challengeViewRequest = 0;
  let challengeView;

  async function challengeRequest(action, data = {}) {
    const token = await window.sprungwerkAccount?.accessToken();
    if (!token) throw new Error('Log in to play correspondence.');
    return dailyRequest('correspondence-' + action, data, token);
  }

  const challengeComplete = data => data.hostDone === data.count && data.guestDone === data.count;
  const signedElo = points => (points > 0 ? '+' : '') + points;

  function displayChallenge(data) {
    challengeView = data;
    const complete = challengeComplete(data);
    get('correspondence-title').textContent = complete ? 'Challenge complete!' : 'Correspondence';
    challengeLobby.hidden = true;
    challengeDetail.hidden = false;
    const opponent = data.host ? data.guestName : data.hostName;
    const ownDone = data.host ? data.hostDone : data.guestDone;
    get('correspondence-progress').textContent = (opponent || 'Waiting for opponent') + ' · ' +
      ownDone + '/' + data.count + ' maps played' + (data.accepted ? '' : ' · Awaiting acceptance');
    get('correspondence-join').hidden = data.host || data.accepted;
    get('correspondence-start').hidden = !(data.host || data.accepted) || ownDone >= data.count;
    get('correspondence-copy').hidden = !data.host || data.accepted;
    const list = get('correspondence-results');
    list.replaceChildren();
    let hostWins = 0;
    let guestWins = 0;
    let eloTotal = 0;
    for (const [index, [host, guest]] of data.results.entries()) {
      hostWins += Number(host < guest);
      guestWins += Number(guest < host);
      const row = document.createElement('li');
      row.textContent = data.host ? format(host) + ' vs ' + format(guest) : format(guest) + ' vs ' + format(host);
      const points = data.host ? data.elo?.[index]?.hostDelta : data.elo?.[index]?.guestDelta;
      if (Number.isInteger(points)) {
        eloTotal += points;
        row.textContent += ' · ' + signedElo(points) + ' Elo';
      }
      list.append(row);
    }
    const ownWins = data.host ? hostWins : guestWins;
    const otherWins = data.host ? guestWins : hostWins;
    const outcome = ownWins === otherWins ? 'Draw' : ownWins > otherWins ? 'You won!' : opponent + ' won';
    get('correspondence-score').textContent = data.results.length ?
      (complete ? outcome + ' · ' : '') + 'Maps won (you–opponent): ' + ownWins + '–' + otherWins : '';
    get('correspondence-elo').textContent = complete ?
      (data.elo ? sizeLabels[data.size] + ' Elo: ' + signedElo(eloTotal) : 'Unranked challenge') : '';
  }

  async function openChallenge(id) {
    const request = ++challengeViewRequest;
    await window.sprungwerkAccountReady;
    if (request !== challengeViewRequest) return;
    if (!(await window.sprungwerkAccount?.accessToken())) {
      if (challengeDialog.open) challengeDialog.close();
      window.sprungwerkAccount?.open();
      return;
    }
    challengeLobby.hidden = challengeDetail.hidden = true;
    get('correspondence-title').textContent = 'Correspondence';
    challengeStatus.textContent = 'Loading challenges…';
    if (!challengeDialog.open) challengeDialog.showModal();
    try {
      if (id) {
        const challenge = await challengeRequest('view', {id});
        if (request !== challengeViewRequest || !challengeDialog.open) return;
        displayChallenge(challenge);
      } else {
        const list = get('correspondence-list');
        const challenges = await challengeRequest('list');
        if (request !== challengeViewRequest || !challengeDialog.open) return;
        list.replaceChildren();
        for (const challenge of challenges) {
          const row = document.createElement('li');
          const button = document.createElement('button');
          button.className = 'secondary';
          button.textContent = challenge.host_name + ' vs ' + (challenge.guest_name || '…') +
            ' · ' + challenge.host_done + '/' + challenge.guest_done + ' of ' + challenge.count +
            (challenge.accepted ? '' : ' · Pending');
          button.onclick = () => void openChallenge(challenge.id);
          row.append(button);
          list.append(row);
        }
        challengeLobby.hidden = false;
        const picker = get('correspondence-friend');
        const token = await window.sprungwerkAccount.accessToken();
        void fetch('/api/friends', {headers:{Authorization:'Bearer ' + token}, signal:AbortSignal.timeout(6000)})
          .then(response => response.json()).then(data => {
            if (request !== challengeViewRequest || !challengeDialog.open) return;
            picker.length = 1;
            for (const friend of data.friends || []) {
              if (friend.state === 'friend') picker.add(new Option(friend.display_name || 'Friend', friend.player_id));
            }
          }).catch(() => {});
      }
      challengeStatus.textContent = '';
    } catch (error) {
      if (request === challengeViewRequest) challengeStatus.textContent = error.message;
    }
  }

  get('correspondence-open').onclick = () => void openChallenge(new URLSearchParams(location.search).get('challenge'));
  get('correspondence-back').onclick = () => void openChallenge();
  function challengeAction(button, action) {
    if (button.disabled) return;
    button.disabled = true;
    challengeStatus.textContent = '';
    void action().catch(error => { challengeStatus.textContent = error.message; }).finally(() => { button.disabled = false; });
  }
  get('correspondence-create').onsubmit = event => {
    event.preventDefault();
    challengeAction(event.submitter, async () => {
      const data = await challengeRequest('create', {
        guest: get('correspondence-friend').value, size: get('correspondence-size').value,
        count: get('correspondence-count').valueAsNumber
      });
      if (challengeDialog.open) displayChallenge(data);
    });
  };
  get('correspondence-join').onclick = event => challengeAction(event.currentTarget, async () => {
    const joined = await challengeRequest('join', {id: challengeView.id});
    if (challengeDialog.open) displayChallenge(joined);
  });
  get('correspondence-copy').onclick = event => challengeAction(event.currentTarget, async () => {
    const url = new URL('/', location.origin);
    url.searchParams.set('challenge', challengeView.id);
    try {
      await navigator.clipboard.writeText(url.href);
      challengeStatus.textContent = 'Invite link copied.';
    } catch {
      challengeStatus.textContent = url.href;
    }
  });
  async function startChallengeMap(id, stillOpen) {
    const generation = runGeneration;
    const sent = performance.now();
    const run = await challengeRequest('start', {id});
    if (generation !== runGeneration || !stillOpen() || !run.index) return;
    const delay = run.start - run.now - (performance.now() - sent) / 2;
    challengeDialog.close();
    correspondenceRun = {...run, id};
    daily = null;
    sizeName = run.size;
    level = run.seed;
    showHints = defaultHints();
    get('home-screen').hidden = true;
    get('game-layout').hidden = false;
    reset(true, delay);
    window.scrollTo(0, 0);
  }
  get('correspondence-start').onclick = event => {
    const id = challengeView.id;
    challengeAction(event.currentTarget, () => startChallengeMap(id,
      () => challengeDialog.open && challengeView.id === id));
  };
  get('run-challenge-next').onclick = async event => {
    const button = event.currentTarget;
    const id = correspondenceRun.id;
    const generation = runGeneration;
    button.disabled = true;
    try {
      await startChallengeMap(id, () => runResult.open && correspondenceRun?.id === id);
    } catch (error) {
      if (generation === runGeneration) dailyResult.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };

  async function checkChallengeCompletion(id, generation) {
    if (generation !== runGeneration || !runResult.open) return;
    try {
      const data = await challengeRequest('view', {id});
      if (generation !== runGeneration || !runResult.open) return;
      if (challengeComplete(data)) {
        showHome();
        challengeStatus.textContent = '';
        displayChallenge(data);
        challengeDialog.showModal();
        return;
      }
    } catch {
      // The completed map is already saved. Check again while waiting for the result.
    }
    if (generation === runGeneration && runResult.open) {
      setTimeout(() => void checkChallengeCompletion(id, generation), 15_000);
    }
  }

  async function saveChallengeRun(run, route, generation) {
    finishPending = true;
    dailyResult.hidden = false;
    dailyResult.textContent = 'Saving your time…';
    const retry = get('run-save-challenge');
    retry.hidden = true;
    try {
      const result = await challengeRequest('finish', {id:run.id, index:run.index, moves:route});
      if (generation !== runGeneration) return;
      elapsed = result.timeMs;
      dailyResult.textContent = 'Time saved.';
      get('run-challenge-next').hidden = run.index >= run.count;
      if (run.index >= run.count) {
        dailyResult.textContent = 'All maps played. Waiting for the final result…';
        void checkChallengeCompletion(run.id, generation);
      }
    } catch (error) {
      if (generation !== runGeneration) return;
      dailyResult.textContent = error.message;
      retry.hidden = false;
      retry.onclick = () => void saveChallengeRun(run, route, generation);
    }
    finishPending = false;
    get('run-result-stats').textContent = format(elapsed) + ' · ' + jumpsLabel();
    updateTime();
  }
  get('run-challenge').onclick = () => {
    const id = correspondenceRun.id;
    showHome();
    void openChallenge(id);
  };

  function showHome() {
    if (versus) {
      versusController.leave();
      return;
    }
    daily = null;
    correspondenceRun = null;
    get('daily-status').hidden = true;
    get('home-screen').hidden = false;
    sizePicker.value = sizeName;
    get('game-layout').hidden = true;
    reset(false);
    get('new').hidden = true;
  }

  function goHome(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (versusController.invited) {
      if (!versusController.leave()) event.preventDefault();
      return;
    }
    event.preventDefault();
    showHome();
    const url = new URL(location.href);
    if (url.searchParams.has('map')) {
      url.searchParams.delete('map');
      history.replaceState(history.state, '', url);
    }
    window.scrollTo(0, 0);
  }
  get('home-link').addEventListener('click', goHome);
  get('game-home').addEventListener('click', goHome);
  get('solo-start-form').addEventListener('submit', event => {
    event.preventDefault();
    const size = event.submitter?.value;
    if (size && Object.hasOwn(sizes, size)) startSolo(size);
  });
  mapInput.addEventListener('input', () => mapInput.setCustomValidity(''));
  get('solo-map-form').addEventListener('submit', event => {
    event.preventDefault();
    const map = parseMapId(mapInput.value);
    if (!map) {
      mapInput.setCustomValidity('Enter a valid map ID, such as v1-medium-42.');
      mapInput.reportValidity();
      return;
    }
    startSolo(map.size, map.seed);
  });

  function startSolo(size, seed = randomSoloSeed()) {
    void prepareSolo(size, seed);
  }

  reset(false);
  versusController = installVersus({
    enter() {
      if (runResult.open) runResult.close();
      document.body.classList.remove('solo-live');
      versus = true;
      get('home-screen').hidden = true;
      daily = null;
      runGeneration++;
      dailyRun = null;
      paintCountdown(0);
      dailyBoard.hidden = true;
      soloBoard.hidden = true;
      soloBoardRequest++;
      race = null;
      raceReady = false;
      enemyMarker.hidden = true;
      placeExtraFigures([]);
      document.body.classList.remove('versus-live');
      get('versus-message').removeAttribute('data-offline');
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
      get('game-layout').hidden = true;
      get('new').hidden = true;
      get('status').textContent = '';
      get('size').disabled = true;
    },
    exit() {
      versus = false;
      enemyMarker.hidden = true;
      placeExtraFigures([]);
      document.body.classList.remove('versus-live');
      race = null;
      raceReady = false;
      get('versus-message').removeAttribute('data-offline');
      showHome();
    },
    state(data, offset, focus) {
      const first = !race;
      const hints = window.sprungwerkAccount?.moveHints(data.hints) ?? data.hints;
      const newMap = first || data.seed !== race.seed;
      const restarted = !first && data.round === race.round && data.player.attempt !== race.player.attempt;
      const hit = !first && !restarted && data.round === race.round && data.player.hits > race.player.hits;
      if (first || restarted || data.round !== race.round) hitAtMove = null;
      if (hit) hitAtMove = data.player.moves;
      const changed = hints !== versusHints || newMap || restarted || hit || data.round !== race.round || data.player.moves !== race.player.moves ||
        data.player.finishedAt !== race.player.finishedAt || data.player.gaveUp !== race.player.gaveUp || data.complete !== race.complete || data.ended !== race.ended;
      race = data;
      versusHints = hints;
      raceOffset = offset;
      if (newMap) {
        course = makeCourse(data.seed, data.size, true);
        sizePicker.value = data.size;
      }
      if (changed) {
        position = data.player.cell;
        moves = data.player.moves;
        remainingPawns = new Set(data.player.pawns);
        available = new Set([...course.platforms].filter(cell => !data.player.used.includes(cell)));
        finished = data.complete || data.player.finishedAt !== null || data.player.gaveUp || data.ended;
        medal = null;
        ghostRun = null;
        render(focus);
      }
      const playerLabel = player => (data.capacity > 2 ? (player.id + 1) + '. ' : '') +
        (player.name || 'Guest') + (Number.isInteger(player.elo) ? ' · ' + player.elo + ' Elo' : '');
      const own = get('versus-player');
      const others = get('versus-opponent');
      own.hidden = false;
      others.hidden = data.opponents.length === 0;
      own.textContent = playerLabel(data.player);
      others.textContent = data.opponents.map(playerLabel).join('  ·  ');
      const series = get('versus-series');
      series.hidden = data.quick || data.target <= 1 || data.opponents.length === 0;
      if (!series.hidden) {
        const scores = data.capacity > 2 ? data.scores : [data.scores[data.player.id], data.scores[1 - data.player.id]];
        series.textContent = 'Series · ' + scores.join('–') + ' · First to ' + data.target;
      }
      placeEnemy(data.setup || data.ended ? null : data.enemyCell, data.piece);
      placeExtraFigures(data.setup || data.ended ? [] : data.extraFigures || []);
      if (hit && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        get('board').animate([{opacity:1}, {opacity:.55}, {opacity:1}], {duration:300});
      }
      tickRace(performance.now());
      updateGhost();
    }
  });

  if (!versus) {
    showHome();
    const sharedMap = parseMapId(new URLSearchParams(location.search).get('map') || '');
    const challenge = new URLSearchParams(location.search).get('challenge');
    if (challenge) void openChallenge(challenge);
    else if (sharedMap) startSolo(sharedMap.size, sharedMap.seed);
  }
}
