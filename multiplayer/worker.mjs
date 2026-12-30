import {boards, engine, rules} from './generated/engine.mjs';

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const codePattern = /^[2-9A-HJ-NP-Z]{6}$/;
const tokenPattern = /^[a-f0-9-]{36}$/;
const day = 86_400_000;
const maxBody = 4_096;
const terrainBallot = 'terrain-01';
// Review artwork is independent of this ballot. Add choices only after approval.
const terrainChoices = ['softened', 'painted', 'tabletop', 'narrow-verges'];

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function randomInteger(max) {
  const values = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  do { crypto.getRandomValues(values); } while (values[0] >= limit);
  return values[0] % max;
}

function newCode() {
  return Array.from({length: 6}, () => alphabet[randomInteger(alphabet.length)]).join('');
}

function playerName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 20) throw new RequestError(400, 'Enter a name of 1 to 20 characters.');
  return name;
}

function member(token, name, layoutVersion) {
  return {token, name, layoutVersion};
}

function clientLayout(url) {
  return url.searchParams.get('layout') === String(boards.BOARD_LAYOUT_VERSION) ? boards.BOARD_LAYOUT_VERSION : 1;
}

function requireCompatibleLayout(room, layoutVersion) {
  if ((room.match?.boardLayoutVersion ?? 1) > layoutVersion)
    throw new RequestError(409, 'Update Pioneer Lands to rejoin this match.');
}

async function input(request) {
  if (!request.body) throw new RequestError(400, 'Missing request.');
  const stream = request.body.getReader();
  const decoder = new TextDecoder();
  let body = '', length = 0;
  while (true) {
    const {value, done} = await stream.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBody) {
      await stream.cancel();
      throw new RequestError(413, 'The request is too large.');
    }
    body += decoder.decode(value, {stream: true});
  }
  try {
    const item = JSON.parse(body + decoder.decode());
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error();
    return item;
  } catch {
    throw new RequestError(400, 'Invalid request.');
  }
}

function bearer(request) {
  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  return tokenPattern.test(token ?? '') ? token : '';
}

function privateView(match, seat) {
  const {board, rng, produced, nextOffer, nextEvent, ...publicMatch} = match;
  return {
    ...publicMatch,
    // Older clients still use action points to enable their turn controls.
    ap: match.phase === 'actions' ? 3 : 0,
    settings: {...match.settings, name: match.players[seat].name},
    bank: engine.bankStock(match),
    development: {remaining: match.development.deck.length},
    harvests: match.harvests.filter(entry => entry.owner === seat),
    discards: match.discards.map((count, id) => id === seat ? count : 0),
    offers: match.offers.filter(offer => offer.from === seat || offer.to === seat),
    players: match.players.map(player => {
      if (player.id === seat) return player;
      const {autoDeclineTrades, ...publicPlayer} = player;
      return {...publicPlayer, cards: [], stock: rules.empty(), visibleCount: rules.sum(player.stock), visibleDevCount: player.cards.length};
    })
  };
}

function snapshot(code, revision, room, seat) {
  const latest = room.latest;
  const match = room.match;
  const event = latest ? {
    actor: latest.actor,
    action: latest.action,
    theft: latest.theft && (latest.theft.actor === seat || latest.theft.victim === seat) ? latest.theft : null,
    drawn: latest.actor === seat ? latest.drawn : null
  } : null;
  return {
    code, revision, seat, names: room.members.map(item => item.name), map: room.map,
    game: match ? privateView(match, seat) : null, event
  };
}

function startGame(room, layoutVersion) {
  // Everyone must reproduce the same seeded board, including players on older apps.
  const boardLayoutVersion = Math.min(layoutVersion, ...room.members.map(player => player.layoutVersion ?? 1));
  const settings = {map: room.map, boardLayoutVersion, onlinePlayers: room.members.map(item => item.name)};
  const state = engine.newMatch(settings, newCode() + newCode());
  // The public map seed may reproduce terrain. It never determines the private deck or live dice.
  const deck = state.development.deck;
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInteger(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const {board, ...portable} = state;
  return portable;
}

function move(room, seat, action) {
  if (!room.match) throw new RequestError(409, 'The host has not started the match.');
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw new RequestError(400, 'Invalid move.');
  const before = {...room.match, board: boards.makeBoard(room.match.settings.map, room.match.settings.seed, undefined, room.match.boardLayoutVersion),
    rng: randomInteger(0xffffffff) + 1};
  const result = engine.apply(before, seat, action);
  if (!result.ok) throw new RequestError(422, result.error);
  const {board, ...portable} = result.state;
  return {
    ...room,
    match: portable,
    latest: {
      actor: seat,
      action: {type: action.type, at: action.at, id: action.id},
      theft: result.theft,
      drawn: action.type === 'buyCard' ? before.development.deck[0] : null
    }
  };
}

async function create(db, request, layoutVersion) {
  const body = await input(request);
  const name = playerName(body.name);
  if (!Object.hasOwn(boards.MAPS, body.map)) throw new RequestError(400, 'Choose a map.');
  const token = crypto.randomUUID();
  const room = {map: body.map, members: [member(token, name, layoutVersion)], match: null, latest: null};
  const now = Date.now();
  await db.prepare('DELETE FROM rooms WHERE expires_at <= ?').bind(now).run();
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const write = await db.prepare('INSERT OR IGNORE INTO rooms VALUES (?, 1, ?, ?)').bind(code, now + day, JSON.stringify(room)).run();
    if (write.meta.changes) return {...snapshot(code, 1, room, 0), token};
  }
  throw new RequestError(503, 'Could not create a room. Try again.');
}

async function readRoom(db, code) {
  const row = await db.prepare('SELECT revision, contents FROM rooms WHERE code = ? AND expires_at > ?').bind(code, Date.now()).first();
  if (!row) throw new RequestError(404, 'That room has expired or the code is incorrect.');
  return {revision: row.revision, room: JSON.parse(row.contents)};
}

async function update(db, code, revision, room) {
  const expiry = Date.now() + (room.match ? 7 * day : day);
  const write = await db.prepare('UPDATE rooms SET revision = ?, expires_at = ?, contents = ? WHERE code = ? AND revision = ?')
    .bind(revision + 1, expiry, JSON.stringify(room), code, revision).run();
  return Boolean(write.meta.changes);
}

async function join(db, request, code, layoutVersion) {
  const body = await input(request);
  const name = playerName(body.name);
  const token = bearer(request) || crypto.randomUUID();
  for (let i = 0; i < 5; i++) {
    const {revision, room} = await readRoom(db, code);
    const seat = room.members.findIndex(item => item.token === token);
    if (seat >= 0) {
      requireCompatibleLayout(room, layoutVersion);
      return {...snapshot(code, revision, room, seat), token};
    }
    if (room.match) throw new RequestError(409, 'This match has already started.');
    if (room.members.length >= rules.RULES.players) throw new RequestError(409, 'This room is full.');
    if (room.members.some(item => item.name.toLowerCase() === name.toLowerCase()))
      throw new RequestError(409, 'That name is taken in this room. Choose another.');
    room.members.push(member(token, name, layoutVersion));
    if (await update(db, code, revision, room)) return {...snapshot(code, revision + 1, room, room.members.length - 1), token};
  }
  throw new RequestError(409, 'The room changed. Try joining again.');
}

async function roomRequest(db, request, url, code, operation) {
  const layoutVersion = clientLayout(url);
  if (operation === 'join' && request.method === 'POST') return join(db, request, code, layoutVersion);
  const {revision, room} = await readRoom(db, code);
  const seat = room.members.findIndex(item => item.token === bearer(request));
  if (seat < 0) throw new RequestError(401, 'This device is not signed into that room.');
  requireCompatibleLayout(room, layoutVersion);
  if (!operation && request.method === 'GET') {
    if (url.searchParams.get('after') === String(revision)) return {revision, unchanged: true};
    return snapshot(code, revision, room, seat);
  }
  if (request.method !== 'POST') throw new RequestError(405, 'Method not supported.');
  const body = await input(request);
  if (body.revision !== revision) throw new RequestError(409, 'The room changed. Try again.');
  let next = room;
  if (operation === 'start') {
    if (seat !== 0) throw new RequestError(403, 'Only the host can start the match.');
    if (room.match) throw new RequestError(409, 'This match has already started.');
    if (room.members.length < rules.RULES.minPlayers) throw new RequestError(409, 'You need at least two players to start.');
    next = {...room, match: startGame(room, layoutVersion)};
  } else if (operation === 'move') {
    next = move(room, seat, body.action);
  } else if (operation === 'leave') {
    if (room.match && room.match.phase !== 'won') throw new RequestError(409, 'This match is still in progress.');
    if (!room.match) {
      const members = room.members.filter((_, index) => index !== seat);
      const changed = members.length ? await update(db, code, revision, {...room, members}) :
        (await db.prepare('DELETE FROM rooms WHERE code = ? AND revision = ?').bind(code, revision).run()).meta.changes;
      if (!changed) throw new RequestError(409, 'The room changed. Try again.');
    }
    return {left: true};
  } else throw new RequestError(404, 'Unknown room operation.');
  if (!await update(db, code, revision, next)) throw new RequestError(409, 'The room changed. Try again.');
  return snapshot(code, revision + 1, next, seat);
}

async function submitTerrainVote(db, request) {
  const {ballot, voter, choice, suggestion = '', revision} = await input(request);
  if (ballot !== terrainBallot || !terrainChoices.includes(choice) || typeof voter !== 'string' || !/^[a-f0-9]{32}$/.test(voter)) {
    throw new RequestError(400, 'Choose one of the current terrain styles.');
  }
  if (typeof suggestion !== 'string' || suggestion.length > 500 ||
    (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))) {
    throw new RequestError(400, 'Invalid survey response.');
  }
  const note = suggestion.trim();
  const updated = revision === undefined
    ? await db.prepare('INSERT OR IGNORE INTO terrain_survey_votes (ballot, voter, choice, suggestion) VALUES (?, ?, ?, ?) RETURNING choice, suggestion, revision')
      .bind(ballot, voter, choice, note).first()
    : await db.prepare('UPDATE terrain_survey_votes SET choice = ?, suggestion = ?, revision = revision + 1 WHERE ballot = ? AND voter = ? AND revision = ? RETURNING choice, suggestion, revision')
      .bind(choice, note, ballot, voter, revision).first();
  if (updated) return {ballot, ...updated};

  const saved = await db.prepare('SELECT choice, suggestion, revision FROM terrain_survey_votes WHERE ballot = ? AND voter = ?')
    .bind(ballot, voter).first();
  if (!saved) throw new RequestError(409, 'There is no saved vote to change.');
  const conflict = revision !== undefined && (saved.choice !== choice || saved.suggestion !== note);
  return {ballot, ...saved, ...(conflict ? {conflict: true} : {})};
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const url = new URL(request.url);
    const origins = (env.ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim());
    const allowed = !origin || origin === 'null' || origin === url.origin || origins.includes(origin);
    const headers = {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'Vary':'Origin'};
    if (origin && allowed) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
      headers['Access-Control-Max-Age'] = '600';
    }
    const respond = (status, data) => new Response(JSON.stringify(data), {status, headers});
    if (!allowed) return respond(403, {error:'This site cannot access the game server.'});
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
    try {
      if (url.pathname === '/api/v1/health' && request.method === 'GET') {
        await env.DB.prepare('SELECT code FROM rooms LIMIT 1').first();
        return respond(200, {online: true});
      }
      if (url.pathname === '/api/v1/terrain-survey') {
        if (request.method === 'GET') return respond(200, {ballot: terrainBallot, choices: terrainChoices, editable: true});
        if (request.method === 'POST') return respond(200, await submitTerrainVote(env.DB, request));
        return respond(405, {error:'Method not supported.'});
      }
      if (url.pathname === '/api/v1/rooms' && request.method === 'POST') return respond(201, await create(env.DB, request, clientLayout(url)));
      const match = url.pathname.match(/^\/api\/v1\/rooms\/([A-Z2-9]{6})(?:\/(join|start|move|leave))?$/);
      if (!match || !codePattern.test(match[1])) throw new RequestError(404, 'Room not found. Check the six-character code.');
      return respond(200, await roomRequest(env.DB, request, url, match[1], match[2]));
    } catch (error) {
      if (error instanceof RequestError) return respond(error.status, {error:error.message});
      console.error(error instanceof Error ? error.message : 'Unexpected room server error');
      return respond(500, {error:'The game server could not finish the request. Try again.'});
    }
  }
};
