'use strict';
const $ = (id) => document.getElementById(id);
const bar = $('bar'), main = $('main'), wire = $('wire');

// Tiny element builder. Text always goes in as text, so nobody's answer can inject markup.
function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
// Swap an element's contents, ignoring the blanks that `cond && el` leaves behind.
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const bird = (kind) => { const t = document.createElement('template'); t.innerHTML = birdSVG(kind); return t.content.firstChild; };
const fmt = (n) => n.toLocaleString('en-GB');
const btn = (label, onclick, cls = '', props = {}) => h('button.btn' + cls, { type: 'button', onclick, ...props }, label);
const store = (area, key, val) => {
  try { if (val === undefined) return area().getItem(key); val === null ? area().removeItem(key) : area().setItem(key, val); } catch { /* private mode */ }
  return null;
};
const session = () => sessionStorage, local = () => localStorage;

// ---------- sound ----------
let audio, muted = store(local, 'bc-mute') === '1';
addEventListener('pointerdown', () => { try { audio ??= new AudioContext(); audio.resume(); } catch { /* no audio */ } });
function chirp(...notes) {
  if (muted || !audio || audio.state !== 'running') return;
  notes.forEach(([from, to, at = 0, len = 0.09]) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
    o.type = 'triangle';
    o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.14, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len + 0.02);
  });
}
const SOUND = {
  tap: () => chirp([1500, 2100]),
  land: () => chirp([2400, 1500], [1700, 2600, 0.1]),
  round: () => chirp([900, 1400], [1200, 1800, 0.13], [1600, 2600, 0.26, 0.16]),
  reveal: () => chirp([700, 1300, 0, 0.16], [1900, 2700, 0.35], [2100, 3000, 0.46]),
  tick: () => chirp([1100, 1000, 0, 0.05]),
  win: () => chirp([1000, 1500], [1250, 1900, 0.13], [1500, 2250, 0.26], [2000, 3000, 0.39, 0.3]),
};

// ---------- connection ----------
let ws, S = null, seat = null, deadline = 0, retry = 0, opening = null, screen = null;
const saved = (area) => { try { return JSON.parse(store(area, 'bc-seat')); } catch { return null; } };
const urlCode = () => (location.pathname.match(/^\/([a-z]{4})$/i)?.[1] || '').toUpperCase();

function connect(first) {
  opening = first;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  const mine = ws;
  ws.onopen = () => { retry = 0; tx(first); };
  ws.onmessage = (e) => { if (mine === ws) receive(JSON.parse(e.data)); };
  ws.onclose = (e) => {
    if (mine !== ws) return;
    ws = null;
    if (e.code === 4001) { seat = S = null; store(session, 'bc-seat', null); home('This game is open in another tab.'); return; }
    if (!seat) { if (opening) { toast("Couldn't reach the server. If it was asleep, give it a minute and try again."); busy(false); } return; }
    toast('Lost connection. Getting you back in…', true);
    setTimeout(() => { if (!ws && seat) connect({ type: 'rejoin', ...seat }); }, Math.min(8000, 500 * 2 ** retry++));
  };
}
const tx = (msg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); };
const act = (type, extra) => { SOUND.tap(); tx({ type, ...extra }); };
setInterval(() => tx({ type: 'ping' }), 25000); // also stops free hosting dozing off mid-game
document.addEventListener('visibilitychange', () => { // phones freeze sockets in the background
  if (!document.hidden && seat && !ws) connect({ type: 'rejoin', ...seat });
});

function receive(m) {
  if (m.type === 'seated') {
    seat = { code: m.code, token: m.token }; opening = null;
    store(session, 'bc-seat', JSON.stringify(seat)); store(local, 'bc-seat', JSON.stringify(seat));
    history.replaceState(null, '', '/' + m.code);
    hush();
  } else if (m.type === 'state') {
    const prev = S; S = m;
    deadline = m.msLeft == null ? 0 : performance.now() + m.msLeft;
    render(prev);
  } else if (m.type === 'gone') {
    seat = S = opening = null;
    store(session, 'bc-seat', null); store(local, 'bc-seat', null);
    const old = ws; ws = null; old?.close();
    home(m.kicked ? 'The host removed you from that game.' : 'That game has finished.');
  } else if (m.type === 'error') {
    toast(m.message);
    if (!seat) { const old = ws; ws = null; opening = null; old?.close(); busy(false); }
    else screen?.patch?.(S, true);
  }
}

let toastTimer;
function toast(text, sticky) { $('toast').textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer); if (!sticky) toastTimer = setTimeout(hush, 4500); }
function hush() { $('toast').classList.remove('on'); }
const busy = (on) => main.querySelectorAll('.home button').forEach((b) => { b.disabled = on; });

// ---------- home ----------
function home(note) {
  screen = null; wire.replaceChildren(); bar.replaceChildren();
  document.body.dataset.sky = 'day'; document.body.className = '';
  const last = saved(local);
  const code = h('input.code-in', { id: 'code', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'CODE', value: urlCode() });
  const name = h('input', { id: 'name', maxlength: 12, autocomplete: 'nickname', placeholder: 'Up to 12 letters', value: store(local, 'bc-name') || '' });
  const go = (msg) => { store(local, 'bc-name', name.value.trim()); busy(true); connect(msg); };
  const needName = () => { if (name.value.trim()) return true; toast('Pop a name in first.'); name.focus(); return false; };
  const joinGame = (e) => {
    e.preventDefault();
    if (code.value.trim().length !== 4) { toast('The code is four letters.'); return code.focus(); }
    if (needName()) go({ type: 'join', code: code.value.trim(), name: name.value });
  };
  fill(main, h('.home', null,
    h('div', null,
      h('.perch', null, ['robin', 'owl', 'puffin', 'parakeet'].map(bird)),
      h('h1.logo', null, 'Backchat'),
      h('p.pitch', null, 'Give a daft answer. Let your mates decide whose was dafter. Three to eight players, any phone.')),
    h('form.card', { onsubmit: joinGame },
      last && btn(`Get back into ${last.code}`, () => { busy(true); connect({ type: 'rejoin', ...last }); }, '.red'),
      h('div', null, h('label', { for: 'name' }, 'Your name'), name),
      h('div', null, h('label', { for: 'code' }, 'Game code'), code),
      h('button.btn', { type: 'submit' }, 'Join the game'),
      h('p.or', null, 'or'),
      btn('Start a new game', () => { if (needName()) go({ type: 'create', name: name.value }); }, '.red'),
      h('button.link', { type: 'button', onclick: () => {
        const c = code.value.trim();
        go(c.length === 4 ? { type: 'join', code: c, screen: true } : { type: 'create', screen: true });
      } }, 'Use this device as the big screen'))));
  if (note) toast(note);
  else if (urlCode()) name.focus();
}

// ---------- shared furniture ----------
const isTV = () => S.you.role === 'screen';
const ROUND = { 1: ['Dawn Chorus', 'Two prompts each. Two birds per prompt. The flock votes for the funnier one.'], 2: ['Short and Tweet', 'Same again for double points, but you only get three words.'], 3: ['Night Owls', 'One prompt, everybody answers. Then feed three seeds to your favourites.'] };
const SKY = { 0: 'day', 1: 'dawn', 2: 'dusk', 3: 'night' };

function drawBar() {
  const where = { lobby: S.you.role === 'crowd' ? "You're in the crowd" : '', podium: '' }[S.phase] ?? ROUND[S.round][0];
  fill(bar, 
    h('span.code', { title: 'Game code' }, S.code),
    h('span.where', null, where),
    S.you.host && !['lobby', 'podium'].includes(S.phase) && h('button.link', { type: 'button', onclick: () => act('skip') }, 'Skip'),
    h('button.link', { type: 'button', 'aria-pressed': String(muted), onclick: () => { muted = !muted; store(local, 'bc-mute', muted ? '1' : '0'); drawBar(); } }, muted ? 'Sound off' : 'Sound on'),
    ['lobby', 'podium'].includes(S.phase) && h('button.link', { type: 'button', onclick: leave }, 'Leave'),
    S.msLeft != null && h('span.timer', { id: 'timer', role: 'timer' }));
  tick();
}
function leave() {
  tx({ type: 'leave' });
  const old = ws; ws = null; seat = S = null;
  store(session, 'bc-seat', null); store(local, 'bc-seat', null);
  setTimeout(() => old?.close(), 200);
  history.replaceState(null, '', '/');
  home();
}

const seen = new Set();
function drawWire() {
  if (['reveal', 'scores', 'podium'].includes(S.phase) || (S.phase === 'vote' && S.final)) return wire.replaceChildren();
  const n = S.players.length, busyPhase = ['writing', 'vote'].includes(S.phase);
  const svg = document.createElement('template');
  svg.innerHTML = '<svg class="cable" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0Q50 60 100 0"/></svg>';
  fill(wire, svg.content.firstChild, ...S.players.map((p, i) => {
    const x = (i + 1) / (n + 1), sag = 60 * 2 * x * (1 - x); // height of the curve above at x
    const isNew = !seen.has(p.id); seen.add(p.id);
    if (isNew && S.phase === 'lobby') SOUND.land();
    const el = h('.sitter', { style: `left:${x * 100}%;bottom:${64 - sag - 4}px;--d:${(i * 0.61).toFixed(2)}s` }, bird(p.bird),
      busyPhase && p.done && h('span.mark', { title: 'Done' }, '✓'),
      h('span.n', null, p.name),
      S.phase === 'lobby' && S.you.host && p.id !== S.you.id && h('button', { type: 'button', 'aria-label': `Remove ${p.name}`, onclick: () => { if (confirm(`Remove ${p.name}?`)) act('kick', { id: p.id }); } }, '×'));
    el.classList.toggle('landing', isNew); el.classList.toggle('away', !p.connected);
    el.classList.toggle('thinking', busyPhase && !p.done && p.connected);
    return el;
  }));
}

// ---------- screens: each builds once, then patches, so typing and animation survive updates ----------
const SCREENS = {
  lobby() {
    const link = `${location.origin}/${S.code}`;
    const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
    const img = h('img.qr', { src: `data:image/svg+xml,${encodeURIComponent(qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true }).replace(/fill="black"/g, 'fill="#232045"').replace(/fill="white"/g, 'fill="#FFF8E7"'))}`, alt: 'QR code to join this game' });
    const share = async () => {
      SOUND.tap();
      if (navigator.share) { try { await navigator.share({ title: 'Backchat', text: `Come and play Backchat. Code: ${S.code}`, url: link }); return; } catch (e) { if (e.name === 'AbortError') return; } }
      try { await navigator.clipboard.writeText(link); toast('Link copied. Paste it in the group chat.'); } catch { prompt('Copy this link:', link); }
    };
    const head = h('h2'), note = h('p'), birds = h('.pick'), start = h('div'), pace = h('div');
    const field = h('input', { id: 'own', maxlength: 100, placeholder: 'What Dave does in the shed' });
    const mine = h('p');
    const own = h('form', { onsubmit: (e) => { e.preventDefault(); if (field.value.trim().length < 5) return toast('That prompt is a bit short.'); act('prompt', { text: field.value }); field.value = ''; } },
      h('label', { for: 'own' }, 'Add your own prompt'), h('.row', null, field, h('button.btn', { type: 'submit' }, 'Add')), mine);
    fill(main, h('.lobby', null,
      h('.card.ticket', null, h('p', null, 'Join at ', h('b', null, location.host)), h('.code', null, S.code), img, btn('Share the link', share)),
      h('.side', null, h('div', null, head, note), start, S.you.role === 'player' && h('div', null, h('label', null, 'Pick your bird'), birds), !isTV() && own, pace)));
    return { patch() {
      const n = S.players.length, ready = S.players.filter((p) => p.connected).length, need = S.min - ready;
      head.textContent = need > 0 ? `${need} more ${need === 1 ? 'bird' : 'birds'} needed` : `${n} on the wire`;
      note.textContent = S.you.host ? (need > 0 ? 'Share the link, then start once everyone has landed.' : 'Start whenever everyone has landed.') : S.hostName ? `${S.hostName} starts the game.` : 'The first player to join gets to start the game.';
      if (isTV()) note.textContent = `Scan the code with your phone, or type it in at ${location.host}. ${note.textContent}`;
      if (S.crowd) note.textContent += ` ${S.crowd} watching.`;
      const taken = S.players.map((p) => p.bird);
      fill(birds, ...S.birds.map((b) => h('button', { type: 'button', 'aria-label': b, 'aria-pressed': String(b === S.you.bird), disabled: b !== S.you.bird && taken.includes(b), onclick: () => act('bird', { bird: b }) }, bird(b))));
      mine.textContent = S.custom ? `${S.custom} home-made ${S.custom === 1 ? 'prompt' : 'prompts'} in the pot for round one.` : '';
      pace.replaceChildren(); start.replaceChildren();
      if (S.you.host) {
        pace.append(h('label', null, 'Thinking time'), h('.seg', null, ['quick', 'normal', 'relaxed'].map((k) => h('button', { type: 'button', 'aria-pressed': String(S.pace === k), onclick: () => act('pace', { pace: k }) }, k[0].toUpperCase() + k.slice(1)))));
        start.append(btn('Start the game', () => act('start'), '.red', { disabled: need > 0 }));
      }
    } };
  },

  intro() {
    SOUND.round();
    const [title, rules] = ROUND[S.round];
    fill(main, h('h1.big.pop', null, title), h('p.sub', null, rules));
  },

  writing() {
    const task = S.tasks.find((t) => t.answer == null);
    if (!task) {
      const idle = isTV() || S.you.role === 'crowd';
      fill(main, S.prompt ? h('h1.prompt', null, S.prompt) : h('h1.big', null, idle ? 'Pens out' : 'All done'),
        h('p.sub', null, idle ? 'The flock is thinking. Voting is next.' : 'Now watch the others struggle.'));
      return;
    }
    const short = S.round === 2, nth = S.tasks.indexOf(task) + 1;
    const box = h('textarea', { id: 'answer', maxlength: 60, rows: 2, 'aria-label': 'Your answer', placeholder: short ? 'Three words at most' : 'Your answer', enterkeyhint: 'send' });
    const count = h('span'), wordsIn = () => box.value.trim().split(/\s+/).filter(Boolean);
    const go = btn('Send it', () => submit(), '.red');
    let sent = false;
    const update = () => {
      const n = wordsIn().length, over = short && n > 3;
      count.textContent = short ? `${n} of 3 words` : `${60 - box.value.length} letters left`;
      count.className = over ? 'bad' : '';
      go.disabled = sent || !n || over;
    };
    const submit = (forced) => {
      if (sent || !wordsIn().length || (go.disabled && !forced)) return;
      sent = true; update();
      act('answer', { matchup: task.matchup, text: (short ? wordsIn().slice(0, 3) : wordsIn()).join(' ') });
    };
    box.addEventListener('input', update);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
    fill(main, h('.narrow', null, h('h1.prompt', null, task.prompt), box,
      h('.hint', null, count, S.tasks.length > 1 && h('span', null, `Prompt ${nth} of ${S.tasks.length}`)), go,
      h('button.link', { type: 'button', onclick: () => { if (!sent) { sent = true; act('borrow', { matchup: task.matchup }); } } }, 'Stuck? Send a pigeon for half points')));
    update(); box.focus({ preventScroll: true });
    return { patch(_, failed) { if (failed) { sent = false; update(); } }, timeUp: () => submit(true) };
  },

  vote() {
    if (S.final) return SCREENS.feed();
    const status = h('p.sub');
    const bubbles = S.options.map((o, i) => h('button.bubble.pop' + (i ? '.late' : ''), { type: 'button', onclick: () => act('vote', { side: i }) }, o.text));
    fill(main, h('h1.prompt', null, S.prompt), h('.pair', null, bubbles.map((b) => h('.side-by', null, b))), status);
    return { patch() {
      bubbles.forEach((b, i) => { b.disabled = !S.canVote || !!S.myVote; b.classList.toggle('picked', !!S.myVote?.[i]); });
      status.textContent = S.canVote ? (S.myVote ? 'Vote in. Look innocent.' : 'Tap the funnier one') : isTV() ? 'Vote on your phones' : 'One of these is yours. Say nothing.';
    } };
  },

  feed() {
    const given = S.options.map(() => 0), left = () => S.seeds - given.reduce((a, b) => a + b, 0);
    const seeds = (n) => Array.from({ length: n }, () => h('i.seed'));
    const list = h('.feed'), foot = h('.actions');
    const draw = () => {
      const locked = !S.canVote || !!S.myVote, shown = S.myVote || given;
      const focus = [...list.children].indexOf(document.activeElement);
      fill(list, ...S.options.map((o, i) => h('button' + (o.mine ? '.mine' : ''), { type: 'button', disabled: locked || o.mine, onclick: () => { if (left()) { given[i]++; SOUND.tap(); draw(); } else toast('No seeds left. Take them back to change your mind.'); } },
        h('span.t', null, o.text, o.mine && h('small', null, 'Yours')), h('span', { 'aria-label': `${shown[i]} seeds` }, seeds(shown[i])))));
      list.children[focus]?.focus();
      fill(foot, ...(locked
        ? [h('p.sub', null, isTV() ? 'Feed your favourites on your phones' : S.myVote ? 'Seeds scattered. Waiting for the rest.' : 'Nothing for you to vote on.')]
        : [h('span', { role: 'status' }, left() ? h('span', null, seeds(left()), ` ${left()} to give. Tap an answer.`) : 'All given.'),
          left() < S.seeds && h('button.link', { type: 'button', onclick: () => { given.fill(0); draw(); } }, 'Take them back'),
          btn('Scatter seeds', () => act('seeds', { seeds: given }), '', { disabled: left() === S.seeds })]));
    };
    fill(main, h('h1.prompt', null, S.prompt), list, foot);
    return { patch: draw, timeUp: () => { if (S.canVote && !S.myVote && left() < S.seeds) act('seeds', { seeds: given }); } };
  },

  reveal() {
    SOUND.reveal();
    const who = (id) => S.players.find((p) => p.id === id) || { name: 'Someone', bird: 'pigeon' };
    const pts = (r) => `+${fmt(r.points)}`;
    if (S.final) {
      fill(main, h('h1.prompt', null, S.prompt), h('.feed', null, S.result.map((r) => h('.ans.pop', null, bird(who(r.id).bird),
        h('span.t', null, r.text, h('small', null, who(r.id).name + (r.borrowed ? ', by pigeon' : ''))), h('span.pts', null, pts(r))))));
      return;
    }
    const best = Math.max(...S.result.map((r) => r.share));
    fill(main, h('h1.prompt', null, S.prompt), h('.pair', null, S.result.map((r) => h('.side-by', null,
      h('.bubble' + (r.share === best && best > 0 ? '.win' : ''), null, r.text),
      h('.speaker.pop.late', null, bird(who(r.id).bird), h('div', null, h('b', null, who(r.id).name), h('.pts', null, pts(r)),
        r.sweep && h('span.stamp', null, 'Whole flock!'), r.borrowed && h('span.stamp', null, 'Sent a pigeon'), r.walkover && h('span', null, 'Nobody else answered'))),
      h('.fans.pop.later', null, r.fans.map((f) => { const b = bird(who(f.id).bird); return h('span', { role: 'img', 'aria-label': `${who(f.id).name} voted for this`, title: who(f.id).name }, b); }), r.crowd > 0 && h('span', null, `+${r.crowd} from the crowd`))))));
    main.lastChild.classList.toggle('solo', S.result.length === 1);
  },

  scores() {
    const ranked = [...S.players].sort((a, b) => b.score - a.score), top = Math.max(1, ranked[0].score);
    const lanes = ranked.map((p) => h('.lane', null, bird(p.bird), h('.who', null, p.name, h('span', null, fmt(p.score)))));
    fill(main, h('h1.prompt', null, `${ranked[0].score === ranked[1]?.score ? "It's neck and neck" : `${ranked[0].name} is out in front`}`), h('.race', null, lanes));
    // Birds stop short of the names on the right.
    requestAnimationFrame(() => requestAnimationFrame(() => lanes.forEach((l, i) => { l.firstChild.style.left = `calc((100% - 210px) * ${ranked[i].score / top})`; })));
  },

  podium() {
    SOUND.win();
    const ranked = [...S.players].sort((a, b) => b.score - a.score);
    const place = (p) => 1 + ranked.filter((x) => x.score > p.score).length;
    const winners = ranked.filter((p) => place(p) === 1).map((p) => p.name);
    const top = ranked.slice(0, 3), heights = { 1: 190, 2: 130, 3: 90 };
    const foot = h('.actions');
    fill(main, h('h1.big.pop', { style: 'font-size:clamp(34px,6.5vw,76px)' }, `${winners.length > 1 ? winners.join(' & ') + ' rule' : winners[0] + ' rules'} the roost`),
      h('.podium', null, [top[1], top[0], top[2]].filter(Boolean).map((p) => h('div', null, bird(p.bird), h('.post', { style: `height:${heights[place(p)]}px` }, h('b', null, p.name), fmt(p.score))))),
      ranked.length > 3 && h('p.sub.runners', null, ranked.slice(3).map((p) => h('span', null, `${place(p)}. ${p.name} ${fmt(p.score)}`))), foot);
    return { patch() { fill(foot, S.you.host ? btn('Play again', () => act('again'), '.red') : h('p.sub', null, S.hostName ? `${S.hostName} can start another.` : 'Waiting for the host.')); } };
  },
};

function render(prev) {
  const task = S.phase === 'writing' ? S.tasks.findIndex((t) => t.answer == null) : '';
  const key = [S.phase, S.round, S.index, task, S.you.role].join('|');
  document.body.dataset.sky = S.phase === 'podium' ? 'gold' : SKY[S.round];
  document.body.className = isTV() ? 'screen' : '';
  if (!prev || screen?.key !== key) {
    screen = { ...(SCREENS[S.phase]() || {}), key };
    main.className = 'p-' + S.phase; ticked = null;
    if (prev) scrollTo(0, 0);
  }
  screen.patch?.(S);
  drawBar(); drawWire();
}

let ticked = null;
function tick() {
  const el = $('timer');
  if (!el || !S || !deadline) return;
  const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  const urgent = ['writing', 'vote'].includes(S.phase);
  el.textContent = left; el.classList.toggle('low', urgent && left <= 10);
  if (left !== ticked) {
    if (urgent && left <= 5 && left > 0 && ticked != null) SOUND.tick();
    if (left === 0 && ticked) screen?.timeUp?.();
    ticked = left;
  }
}
setInterval(tick, 200);

// ---------- go ----------
(() => {
  const mine = saved(session);
  if (mine && (!urlCode() || urlCode() === mine.code)) { seat = mine; connect({ type: 'rejoin', ...mine }); } else home();
})();
