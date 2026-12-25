'use strict';
const crypto = require('crypto');
const PROMPTS = require('./prompts');

const MIN_PLAYERS = 3;
const MAX_PLAYERS = 8;
const MAX_CROWD = 60;
const BIRDS = ['robin', 'magpie', 'puffin', 'owl', 'duck', 'parakeet', 'kingfisher', 'hen'];
const FINAL = 3;
const SEEDS = 3;
const FINAL_POT = 5000;
// Seconds. `pace` stretches the thinking and voting time only.
const TIME = { intro: 6, writing: 80, finalWriting: 60, vote: 20, finalVote: 40, reveal: 8, finalReveal: 14, scores: 8 };
const PACE = { quick: 0.65, normal: 1, relaxed: 1.75 };
const GRACE_MS = 1200; // lets a phone's last-second auto-submit arrive

const clean = (s, max) =>
  [...String(s ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, max).join('').trim();
const words = (s) => s.split(' ').filter(Boolean);
const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const uid = () => crypto.randomBytes(6).toString('hex');

class GameError extends Error {}

class Room {
  constructor(code, { onChange = () => {}, speed = 1 } = {}) {
    this.code = code;
    this.onChange = onChange;
    this.speed = speed;
    this.people = []; // {id, token, name, bird, role: player|crowd|screen, connected, score}
    this.phase = 'lobby';
    this.round = 0;
    this.pace = 'normal';
    this.custom = [];
    this.used = new Set();
    this.matchups = [];
    this.current = 0;
    this.deadline = 0;
    this.timer = null;
    this.touched = Date.now();
  }

  // ---------- people ----------
  get players() { return this.people.filter((p) => p.role === 'player'); }
  get crowd() { return this.people.filter((p) => p.role === 'crowd'); }
  // First connected player in seat order, so the host badge returns if they reconnect.
  get host() { return this.players.find((p) => p.connected) || null; }
  find(id) { return this.people.find((p) => p.id === id); }

  freeBird() {
    const taken = new Set(this.players.map((p) => p.bird));
    return BIRDS.find((b) => !taken.has(b)) || null;
  }

  join({ name, screen = false }) {
    if (screen) {
      if (this.people.filter((p) => p.role === 'screen').length >= 4) throw new GameError('That game already has plenty of big screens.');
      return this.add({ name: 'Big screen', role: 'screen', bird: null });
    }
    name = clean(name, 12);
    if (!name) throw new GameError('Pop a name in first.');
    if (this.people.some((p) => p.role !== 'screen' && p.name.toLowerCase() === name.toLowerCase())) {
      throw new GameError('Someone here already has that name. Try another.');
    }
    const seat = this.phase === 'lobby' && this.players.length < MAX_PLAYERS;
    if (!seat && this.crowd.length >= MAX_CROWD) throw new GameError('This game is completely full.');
    return this.add({ name, role: seat ? 'player' : 'crowd', bird: seat ? this.freeBird() : null });
  }

  add(props) {
    const person = { id: uid(), token: crypto.randomBytes(16).toString('hex'), connected: true, score: 0, ...props };
    this.people.push(person);
    this.changed();
    return person;
  }

  rejoin(token) {
    const p = this.people.find((x) => x.token === token);
    if (!p) return null;
    p.connected = true;
    this.changed();
    return p;
  }

  disconnect(id) {
    const p = this.find(id);
    if (!p) return;
    p.connected = false;
    this.changed();
    this.checkDone();
  }

  remove(id) {
    const p = this.find(id);
    if (!p) return;
    // Mid-game, keep the seat so scores and answers still make sense.
    if (p.role === 'player' && this.phase !== 'lobby') p.connected = false;
    else this.people = this.people.filter((x) => x !== p);
    this.changed();
    this.checkDone();
  }

  // ---------- actions ----------
  act(id, msg) {
    const p = this.find(id);
    if (!p) throw new GameError('You are no longer in this game.');
    const hostOnly = () => { if (this.host !== p) throw new GameError('Only the host can do that.'); };
    const lobbyOnly = () => { if (this.phase !== 'lobby') throw new GameError('That can only be changed before the game starts.'); };
    switch (msg.type) {
      case 'start': hostOnly(); lobbyOnly(); return this.start();
      case 'skip': hostOnly(); if (!['lobby', 'podium'].includes(this.phase)) this.next(); return;
      case 'again': hostOnly(); if (this.phase === 'podium') this.toLobby(); return;
      case 'pace':
        hostOnly(); lobbyOnly();
        if (Object.hasOwn(PACE, msg.pace)) this.pace = msg.pace;
        return this.changed();
      case 'kick': {
        hostOnly(); lobbyOnly();
        const target = this.find(String(msg.id));
        if (target && target !== p) { target.kicked = true; this.remove(target.id); }
        return;
      }
      case 'bird':
        lobbyOnly();
        if (p.role !== 'player' || !BIRDS.includes(msg.bird)) return;
        if (this.players.some((x) => x !== p && x.bird === msg.bird)) throw new GameError('That bird is taken.');
        p.bird = msg.bird;
        return this.changed();
      case 'prompt': return lobbyOnly(), this.addPrompt(p, msg.text);
      case 'answer': return this.answer(p, msg.matchup, msg.text, false);
      case 'borrow': return this.answer(p, msg.matchup, null, true);
      case 'vote': return this.vote(p, msg.side);
      case 'seeds': return this.giveSeeds(p, msg.seeds);
    }
  }

  addPrompt(p, raw) {
    const text = clean(raw, 100);
    if (text.length < 5) throw new GameError('That prompt is a bit short.');
    if (this.custom.filter((c) => c.by === p.id).length >= 5) throw new GameError('Five prompts each is the limit.');
    this.custom.push({ text, by: p.id });
    this.changed();
  }

  // ---------- flow ----------
  after(seconds, thinking = false) {
    clearTimeout(this.timer);
    const ms = (seconds * 1000 * (thinking ? PACE[this.pace] : 1)) / this.speed;
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => this.next(), ms + (thinking ? GRACE_MS / this.speed : 0));
    this.timer.unref?.();
  }

  start() {
    const ready = this.players.filter((p) => p.connected);
    if (ready.length < MIN_PLAYERS) throw new GameError(`You need at least ${MIN_PLAYERS} players.`);
    this.people = this.people.filter((p) => p.role !== 'player' || p.connected);
    this.players.forEach((p) => { p.score = 0; });
    this.beginRound(1);
  }

  draw(pool, n) {
    let fresh = pool.filter((t) => !this.used.has(t));
    if (fresh.length < n) { pool.forEach((t) => this.used.delete(t)); fresh = [...pool]; }
    const picked = shuffle(fresh).slice(0, n);
    picked.forEach((t) => this.used.add(t));
    return picked;
  }

  beginRound(round) {
    this.round = round;
    this.current = 0;
    const ids = shuffle(this.players.map((p) => p.id));
    const make = (prompt, authors) => ({ prompt, authors, answers: new Map(), votes: new Map(), result: null });
    if (round === FINAL) {
      this.matchups = [make(this.draw(PROMPTS.night, 1)[0], ids)];
    } else {
      // Seat everyone in a ring: each prompt goes to two neighbours, so each player gets two.
      let prompts;
      if (round === 1) {
        const own = shuffle(this.custom.map((c) => c.text)).slice(0, ids.length);
        const spent = new Set(own);
        this.custom = this.custom.filter((c) => !spent.has(c.text));
        prompts = shuffle([...own, ...this.draw(PROMPTS.dawn, ids.length - own.length)]);
      } else prompts = this.draw(PROMPTS.dusk, ids.length);
      this.matchups = shuffle(prompts.map((t, i) => make(t, shuffle([ids[i], ids[(i + 1) % ids.length]]))));
    }
    this.phase = 'intro';
    this.after(TIME.intro);
    this.changed();
  }

  next() {
    clearTimeout(this.timer);
    switch (this.phase) {
      case 'intro':
        this.phase = 'writing';
        this.after(this.round === FINAL ? TIME.finalWriting : TIME.writing, true);
        break;
      case 'writing': this.current = -1; return this.nextMatchup();
      case 'vote': return this.reveal();
      case 'reveal': return this.nextMatchup();
      case 'scores': return this.beginRound(this.round + 1);
      default: return;
    }
    this.changed();
  }

  nextMatchup() {
    while (++this.current < this.matchups.length) {
      const m = this.matchups[this.current];
      m.options = m.authors.filter((id) => m.answers.has(id));
      if (!m.options.length) continue; // nobody answered: nothing to see
      if (m.options.length === 1) return this.reveal();
      this.phase = 'vote';
      this.after(this.round === FINAL ? TIME.finalVote : TIME.vote, true);
      return this.changed();
    }
    if (this.round === FINAL) { this.phase = 'podium'; this.deadline = 0; }
    else { this.phase = 'scores'; this.after(TIME.scores); }
    this.changed();
  }

  answer(p, index, raw, borrowed) {
    const m = this.matchups[index];
    if (this.phase !== 'writing') throw new GameError('Too late, the pens are down.');
    if (!Number.isInteger(index) || !m || !m.authors.includes(p.id) || m.answers.has(p.id)) return;
    const text = borrowed ? this.draw(PROMPTS.pigeon, 1)[0] : clean(raw, 60);
    if (!text) throw new GameError('Say something, anything.');
    if (this.round === 2 && words(text).length > 3) throw new GameError('Three words at most this round.');
    m.answers.set(p.id, { text, borrowed });
    this.changed();
    this.checkDone();
  }

  canVote(p) {
    const m = this.matchups[this.current];
    if (this.phase !== 'vote' || !m || p.role === 'screen') return false;
    return this.round === FINAL ? m.options.some((id) => id !== p.id) : !m.authors.includes(p.id);
  }

  vote(p, side) {
    const m = this.matchups[this.current];
    if (this.round === FINAL || !this.canVote(p) || m.votes.has(p.id)) return;
    if (!Number.isInteger(side) || !m.options[side]) return;
    m.votes.set(p.id, m.options.map((_, i) => (i === side ? 1 : 0)));
    this.changed();
    this.checkDone();
  }

  giveSeeds(p, seeds) {
    const m = this.matchups[this.current];
    if (this.round !== FINAL || !this.canVote(p) || m.votes.has(p.id)) return;
    if (!Array.isArray(seeds) || seeds.length !== m.options.length) return;
    if (!seeds.every((n) => Number.isInteger(n) && n >= 0 && n <= SEEDS)) return;
    const total = seeds.reduce((a, b) => a + b, 0);
    if (total < 1 || total > SEEDS) return;
    if (seeds[m.options.indexOf(p.id)] > 0) throw new GameError('No feeding yourself.');
    m.votes.set(p.id, seeds);
    this.changed();
    this.checkDone();
  }

  // Move on early once every connected player has done their bit. The crowd never holds things up.
  checkDone() {
    if (this.phase === 'writing') {
      const live = this.players.filter((p) => p.connected);
      if (live.length && live.every((p) => this.isDone(p))) this.next();
    } else if (this.phase === 'vote') {
      const live = this.players.filter((p) => p.connected && this.canVote(p));
      if (live.length && live.every((p) => this.isDone(p))) this.next();
    }
  }

  isDone(p) {
    if (this.phase === 'writing') return this.matchups.every((m) => !m.authors.includes(p.id) || m.answers.has(p.id));
    if (this.phase === 'vote') return this.matchups[this.current].votes.has(p.id);
    return false;
  }

  reveal() {
    const m = this.matchups[this.current];
    const final = this.round === FINAL;
    const walkover = m.options.length === 1;
    const weight = m.options.map(() => 0);
    const crowdTally = m.options.map(() => 0);
    for (const [id, tally] of m.votes) {
      const into = this.find(id)?.role === 'crowd' ? crowdTally : weight;
      tally.forEach((n, i) => { into[i] += n; });
    }
    // However big the crowd, together it counts as one voter.
    const crowdTotal = crowdTally.reduce((a, b) => a + b, 0);
    if (crowdTotal) crowdTally.forEach((n, i) => { weight[i] += (n / crowdTotal) * (final ? SEEDS : 1); });
    const total = weight.reduce((a, b) => a + b, 0);
    const pot = final ? FINAL_POT : 1000 * this.round;

    m.result = m.options.map((id, i) => {
      const { text, borrowed } = m.answers.get(id);
      const share = walkover ? 0.5 : total ? weight[i] / total : 0;
      const sweep = !final && !walkover && total >= 2 && share === 1;
      const points = Math.round((pot * share + (sweep ? pot / 4 : 0)) * (borrowed ? 0.5 : 1));
      const author = this.find(id);
      if (author) author.score += points;
      const fans = [...m.votes].filter(([v, t]) => t[i] && this.find(v)?.role === 'player').map(([v, t]) => ({ id: v, n: t[i] }));
      return { id, text, borrowed, share, sweep, walkover, points, fans, crowd: crowdTally[i] };
    });
    if (final) m.result.sort((a, b) => b.points - a.points);
    this.phase = 'reveal';
    this.after(final ? TIME.finalReveal : TIME.reveal);
    this.changed();
  }

  toLobby() {
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.round = 0;
    this.matchups = [];
    this.deadline = 0;
    this.people = this.people.filter((p) => p.connected);
    this.people.forEach((p) => {
      p.score = 0;
      if (p.role === 'crowd' && this.players.length < MAX_PLAYERS) { p.bird = this.freeBird(); p.role = 'player'; }
    });
    this.changed();
  }

  changed() { this.touched = Date.now(); this.onChange(this); }
  destroy() { clearTimeout(this.timer); this.people = []; }

  // ---------- what one person is allowed to see ----------
  view(id) {
    const me = this.find(id);
    const v = {
      type: 'state',
      code: this.code, phase: this.phase, round: this.round, final: this.round === FINAL, pace: this.pace,
      msLeft: this.deadline ? Math.max(0, this.deadline - Date.now()) : null,
      you: { id: me.id, role: me.role, name: me.name, bird: me.bird, host: this.host === me },
      hostName: this.host?.name || null,
      players: this.players.map((p) => ({ id: p.id, name: p.name, bird: p.bird, score: p.score, connected: p.connected, done: this.isDone(p) })),
      crowd: this.crowd.filter((p) => p.connected).length,
      min: MIN_PLAYERS, max: MAX_PLAYERS,
    };
    if (this.phase === 'lobby') {
      v.birds = BIRDS;
      v.custom = this.custom.length;
      v.myCustom = this.custom.filter((c) => c.by === id).length;
    }
    if (this.phase === 'writing') {
      v.tasks = this.matchups.flatMap((m, i) => (m.authors.includes(id) ? [{ matchup: i, prompt: m.prompt, answer: m.answers.get(id)?.text ?? null }] : []));
      if (this.round === FINAL) v.prompt = this.matchups[0].prompt;
    }
    if (this.phase === 'vote' || this.phase === 'reveal') {
      const m = this.matchups[this.current];
      v.prompt = m.prompt;
      v.index = this.current;
      v.count = this.matchups.length;
      if (this.phase === 'vote') {
        v.options = m.options.map((a) => ({ text: m.answers.get(a).text, mine: a === id }));
        v.canVote = this.canVote(me);
        v.myVote = m.votes.get(id) || null;
        v.voted = m.votes.size;
        v.seeds = SEEDS;
      } else v.result = m.result;
    }
    return v;
  }
}

module.exports = { Room, GameError, BIRDS, MIN_PLAYERS, MAX_PLAYERS, clean };
