'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Room, GameError } = require('../game');
const PROMPTS = require('../prompts');

const setup = (n) => {
  const room = new Room('TEST');
  const ps = Array.from({ length: n }, (_, i) => room.join({ name: 'P' + i }));
  return { room, ps };
};
const writeAll = (room, text = 'ok then') => {
  for (const p of room.players) room.matchups.forEach((m, i) => { if (m.authors.includes(p.id)) room.act(p.id, { type: 'answer', matchup: i, text }); });
};
const voteAll = (room, side = 0) => {
  for (const p of room.players) {
    if (!room.canVote(p)) continue;
    if (room.round < 3) room.act(p.id, { type: 'vote', side });
    else { const o = room.matchups[0].options; const s = o.map(() => 0); s[o.findIndex((id) => id !== p.id)] = 3; room.act(p.id, { type: 'seeds', seeds: s }); }
  }
};

for (const n of [3, 4, 5, 8]) test(`a full game runs with ${n} players`, () => {
  const { room, ps } = setup(n);
  room.act(ps[0].id, { type: 'start' });
  for (let r = 1; r <= 3; r++) {
    assert.equal(room.round, r); assert.equal(room.phase, 'intro');
    room.next();
    if (r < 3) for (const p of ps) {
      const mine = room.matchups.filter((m) => m.authors.includes(p.id));
      assert.equal(mine.length, 2);
      assert.equal(new Set(room.matchups.map((m) => m.prompt)).size, n);
    }
    writeAll(room);
    while (room.phase === 'vote') { voteAll(room); assert.equal(room.phase, 'reveal'); room.next(); }
    if (r < 3) { assert.equal(room.phase, 'scores'); room.next(); }
  }
  assert.equal(room.phase, 'podium');
  assert.ok(room.players.reduce((a, p) => a + p.score, 0) > 0);
  room.act(ps[0].id, { type: 'again' });
  assert.equal(room.phase, 'lobby');
  room.destroy();
});

test('authors stay hidden while voting, and cannot vote on their own prompt', () => {
  const { room, ps } = setup(4);
  room.start(); room.next(); writeAll(room);
  const author = room.matchups[0].authors[0];
  const outsider = ps.find((p) => !room.matchups[0].authors.includes(p.id));
  assert.deepEqual(Object.keys(room.view(outsider.id).options[0]).sort(), ['mine', 'text']);
  assert.equal(room.view(outsider.id).options.some((o) => o.mine), false);
  room.act(author, { type: 'vote', side: 0 });
  assert.equal(room.matchups[0].votes.size, 0);
  room.destroy();
});

test('sweep, borrowed and walkover scoring', () => {
  const { room } = setup(4);
  room.start(); room.next();
  const [a, b] = room.matchups[0].authors;
  room.act(a, { type: 'borrow', matchup: 0 });
  room.act(b, { type: 'answer', matchup: 0, text: 'mine' });
  room.act(room.matchups[1].authors[0], { type: 'answer', matchup: 1, text: 'alone' });
  room.next(); voteAll(room, 0);
  assert.equal(room.matchups[0].result[0].points, 625); // (1000 + 250) / 2
  room.next();
  assert.equal(room.phase, 'reveal');
  assert.equal(room.matchups[1].result[0].points, 500);
  room.next();
  assert.equal(room.phase, 'scores'); // blank matchups are skipped
  room.destroy();
});

test('round two enforces three words', () => {
  const { room } = setup(3);
  room.start(); room.beginRound(2); room.next();
  const id = room.matchups[0].authors[0];
  assert.throws(() => room.act(id, { type: 'answer', matchup: 0, text: 'one two three four' }), GameError);
  room.act(id, { type: 'answer', matchup: 0, text: 'one two three' });
  assert.ok(room.matchups[0].answers.has(id));
  room.destroy();
});

test('a dropout does not stall the game, and host passes then returns', () => {
  const { room, ps } = setup(4);
  room.start(); room.next();
  for (const p of ps.slice(1)) room.matchups.forEach((m, i) => { if (m.authors.includes(p.id)) room.act(p.id, { type: 'answer', matchup: i, text: 'x' }); });
  assert.equal(room.phase, 'writing');
  room.disconnect(ps[0].id);
  assert.notEqual(room.phase, 'writing');
  assert.equal(room.host, ps[1]);
  assert.equal(room.rejoin(ps[0].token), ps[0]);
  assert.equal(room.host, ps[0]);
  room.destroy();
});

test('ninth person joins the crowd, whose votes count as one voter', () => {
  const { room } = setup(8);
  const c = [room.join({ name: 'C1' }), room.join({ name: 'C2' })];
  assert.equal(c[0].role, 'crowd');
  room.start(); room.next(); writeAll(room);
  c.forEach((p) => room.act(p.id, { type: 'vote', side: 1 }));
  assert.equal(room.phase, 'vote');
  voteAll(room, 0); // six voters
  assert.equal(room.matchups[0].result[1].points, Math.round(1000 / 7));
  room.destroy();
});

test('custom prompts are used in round one', () => {
  const { room, ps } = setup(3);
  room.act(ps[1].id, { type: 'prompt', text: 'Why Dave is late again' });
  room.start();
  assert.ok(room.matchups.some((m) => m.prompt === 'Why Dave is late again'));
  room.destroy();
});

test('final rejects self-feeding and junk', () => {
  const { room, ps } = setup(3);
  room.start(); room.beginRound(3); room.next(); writeAll(room);
  const o = room.matchups[0].options; const me = ps[0].id;
  assert.throws(() => room.act(me, { type: 'seeds', seeds: o.map((id) => (id === me ? 1 : 0)) }), GameError);
  for (const bad of [null, [1], o.map(() => 2), o.map(() => -1), o.map(() => 0.5)]) room.act(me, { type: 'seeds', seeds: bad });
  assert.equal(room.matchups[0].votes.size, 0);
  room.destroy();
});

test('prompt lists are sane', () => {
  for (const k of ['dawn', 'dusk', 'night', 'pigeon']) assert.equal(new Set(PROMPTS[k]).size, PROMPTS[k].length);
  assert.ok(PROMPTS.pigeon.every((t) => t.split(' ').length <= 3));
});
