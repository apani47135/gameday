'use strict';
const SLEEPER = 'https://api.sleeper.app/v1';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const POLL_MS = 20000;
const $ = s => document.querySelector(s);
// Team names and play text come from other people, so always escape them.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
let demo = false, S = null, timer = null, session = 0;

async function api(url){
  if (demo) return DEMO.fetch(url);
  const r = await fetch(url, {cache:'no-store'});
  if (!r.ok) throw new Error('Request failed (' + r.status + ')');
  return r.json();
}

// The player list is several MB, so keep a trimmed copy on the iPad for a day.
async function loadPlayers(){
  if (demo) return DEMO.fetch(SLEEPER + '/players/nfl');
  let cache, hit;
  try { cache = await caches.open('players'); hit = await cache.match('/players-trim'); } catch {}
  if (hit){ const j = await hit.json(); if (Date.now() - j.at < 864e5) return j.players; }
  const all = await api(SLEEPER + '/players/nfl'), players = {};
  for (const [id,p] of Object.entries(all))
    players[id] = {full_name: p.full_name || `${p.first_name} ${p.last_name}`, team: p.team, position: p.position};
  try { await cache.put('/players-trim', new Response(JSON.stringify({at:Date.now(), players}))); } catch {}
  return players;
}

/* ---------- setup ---------- */
function showSetup(){
  clearTimeout(timer); session++; demo = false;
  $('#app').hidden = true; $('#setup').hidden = false;
  $('#username').value = store.get('username') || '';
  $('#leagueList').innerHTML = ''; $('#setupErr').textContent = '';
}
$('#form').onsubmit = async e => {
  e.preventDefault();
  const name = $('#username').value.trim(); if (!name) return;
  $('#setupErr').textContent = ''; $('#leagueList').textContent = 'Loading…';
  try {
    const user = await api(`${SLEEPER}/user/${encodeURIComponent(name)}`);
    if (!user?.user_id) throw new Error('No Sleeper user with that name.');
    const state = await api(`${SLEEPER}/state/nfl`);
    const leagues = await api(`${SLEEPER}/user/${user.user_id}/leagues/nfl/${state.league_season || state.season}`);
    if (!leagues?.length) throw new Error('No leagues found for this season.');
    store.set('username', name);
    $('#leagueList').innerHTML = '';
    for (const l of leagues){
      const b = document.createElement('button'); b.type = 'button'; b.textContent = l.name;
      b.onclick = () => start({leagueId:l.league_id, userId:user.user_id});
      $('#leagueList').append(b);
    }
  } catch (err){ $('#leagueList').innerHTML = ''; $('#setupErr').textContent = err.message; }
};
$('#demoBtn').onclick = () => { demo = true; start({leagueId:'demo', userId:'u1'}); };
$('#switchBtn').onclick = showSetup;

/* ---------- loading and polling ---------- */
async function start(cfg){
  const mine = ++session; clearTimeout(timer);
  $('#setup').hidden = true; $('#app').hidden = false;
  $('#status').textContent = 'Loading league…';
  for (const id of ['#hero','#matchups','#games','#ticker']) $(id).innerHTML = '';
  $('#feed').innerHTML = '<p class="muted">Plays show up here as points change.</p>';
  try {
    const base = `${SLEEPER}/league/${cfg.leagueId}`;
    const [league, users, rosters, players, state, bracket] = await Promise.all(
      [api(base), api(base+'/users'), api(base+'/rosters'), loadPlayers(), api(SLEEPER+'/state/nfl'), api(base+'/winners_bracket').catch(() => [])]);
    if (mine !== session) return;
    const teams = {};
    for (const r of rosters){
      const u = users.find(u => u.user_id === r.owner_id);
      teams[r.roster_id] = {name: u?.metadata?.team_name || u?.display_name || 'Team ' + r.roster_id,
        me: r.owner_id === cfg.userId || (r.co_owners || []).includes(cfg.userId)};
    }
    S = {cfg, league, teams, players, week: state.display_week || state.week || 1, prev:null, games:[], all:[], matchups:[], seenPlays:null, bracket: bracket || []};
    if (!demo) store.set('cfg', cfg);
    $('#leagueName').textContent = league.name;
    $('#weekLabel').textContent = `Week ${S.week}` + (demo ? ' · DEMO' : '');
    poll(mine);
  } catch (err){
    if (mine !== session) return;
    $('#status').textContent = err.message + ' — retrying';
    timer = setTimeout(() => start(cfg), 15000);
  }
}

async function poll(mine = session){
  clearTimeout(timer);
  if (mine !== session || S.busy) return;
  S.busy = true; const s = S;
  try {
    const [raw, board] = await Promise.all([
      api(`${SLEEPER}/league/${s.cfg.leagueId}/matchups/${s.week}`),
      api(`${ESPN}/scoreboard`).catch(() => null)   // NFL scores are a bonus; fantasy still works without them
    ]);
    if (mine !== session) return;
    if (board) s.games = parseGames(board);
    s.all = group(raw || []);
    applyPick();
    const shown = rostersShown();
    const plays = detect(raw || []).filter(p => shown.has(p.roster));
    render(); plays.forEach(addPlay); celebrate(plays);
    await nflScoring(mine);
    $('#status').textContent = 'Updated ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit', second:'2-digit'}) + (board ? '' : ' · NFL scores unavailable');
  } catch (err){
    $('#status').textContent = 'Connection problem, retrying';
    console.error(err);
  } finally {
    s.busy = false;
    if (mine === session) timer = setTimeout(() => poll(mine), demo ? 6000 : POLL_MS);
  }
}
$('#refreshBtn').onclick = () => poll();
document.addEventListener('visibilitychange', () => { if (!document.hidden && S && !$('#app').hidden){ poll(); keepAwake(); } });

function group(raw){
  const by = {};
  for (const m of raw) if (m.matchup_id != null) (by[m.matchup_id] ||= []).push(m);
  const list = Object.values(by).filter(p => p.length === 2);
  for (const p of list) if (S.teams[p[1].roster_id]?.me) p.reverse();
  return list.sort((a,b) => mineFirst(b) - mineFirst(a) || margin(a) - margin(b));
}
const pts = m => m.custom_points ?? m.points ?? 0;
const margin = p => Math.abs(pts(p[0]) - pts(p[1]));
const mineFirst = p => p.some(m => S.teams[m.roster_id]?.me) ? 1 : 0;

function parseGames(board){
  return (board.events || []).map(e => {
    const c = e.competitions[0];
    const side = h => c.competitors.find(x => x.homeAway === h);
    const t = x => ({abbr: x.team.abbreviation === 'WSH' ? 'WAS' : x.team.abbreviation, score: +x.score || 0});
    return {id:e.id, state:e.status.type.state, detail:e.status.type.shortDetail, period:e.status.period,
      away:t(side('away')), home:t(side('home'))};
  });
}

/* ---------- choosing which matchups to follow ---------- */
// Title-race games this week: the winners bracket minus 3rd/5th place games.
function titlePairs(){
  const set = S.league.settings || {}, start = set.playoff_week_start;
  if (!start || S.week < start || !S.bracket.length) return [];
  let round = set.playoff_round_type === 2 ? Math.floor((S.week - start) / 2) + 1 : S.week - start + 1;
  round = Math.min(round, Math.max(...S.bracket.map(g => g.r)));
  const games = S.bracket.filter(g => g.r === round && (!g.p || g.p === 1));
  return S.all.filter(pair => games.some(g => pair.every(m => m.roster_id === g.t1 || m.roster_id === g.t2)));
}
// The choice is saved per week, because matchup numbers change every week. No choice = automatic.
const pickKey = () => `pick:${S.cfg.leagueId}:${S.week}`;
function applyPick(){
  const ids = store.get(pickKey());
  let list = ids ? S.all.filter(p => ids.includes(p[0].matchup_id)) : titlePairs();
  if (!list.length) list = S.all;
  S.matchups = list;
}
const rostersShown = () => new Set(S.matchups.flatMap(p => p.map(m => m.roster_id)));
function filterFeed(){
  const shown = rostersShown();
  document.querySelectorAll('#feed [data-roster]').forEach(el => el.hidden = !shown.has(+el.dataset.roster));
}
function openPicker(){
  if (!S?.all.length) return;
  const shown = new Set(S.matchups.map(p => p[0].matchup_id));
  $('#picker').innerHTML = `<h2>Follow which matchups?</h2>` + S.all.map(p => `<label class="p"><span>${p.map(m => esc(S.teams[m.roster_id]?.name)).join(' vs ')}</span>
    <input type="checkbox" value="${p[0].matchup_id}" ${shown.has(p[0].matchup_id) ? 'checked' : ''}></label>`).join('') +
    `<div class="actions"><button id="savePick">Save</button>${titlePairs().length ? '<button id="autoPick">Title race only</button>' : ''}<button id="allPick">Show all</button></div>`;
  $('#picker').showModal();
}
function setPick(ids){
  store.set(pickKey(), ids);
  applyPick(); queue = []; render(); filterFeed(); $('#picker').close();
}
$('#pickBtn').onclick = openPicker;
$('#picker').addEventListener('click', e => {
  if (e.target.id === 'savePick'){
    const ids = [...document.querySelectorAll('#picker input:checked')].map(i => +i.value);
    if (ids.length) setPick(ids); else alert('Pick at least one matchup.');
  }
  if (e.target.id === 'autoPick') setPick(null);
  if (e.target.id === 'allPick') setPick(S.all.map(p => p[0].matchup_id));
});

/* ---------- big plays: compare each starter's points with the last check ---------- */
function detect(raw){
  const now = {}, out = [];
  for (const m of raw) (m.starters || []).forEach((id,i) => {
    if (id === '0') return;
    const v = m.players_points?.[id] ?? m.starters_points?.[i] ?? 0;
    now[m.roster_id+':'+id] = v;
    const before = S.prev?.[m.roster_id+':'+id];
    if (before === undefined) return;
    const d = Math.round((v - before) * 100) / 100;
    if (d >= 4 || d <= -1.5) out.push({id, d, total:v, roster:m.roster_id});
  });
  S.prev = now;
  return out.sort((a,b) => Math.abs(b.d) - Math.abs(a.d));
}
const player = id => S.players[id] || {full_name:id + ' D/ST', team:id, position:'DEF'};
const label = d => d >= 6 ? 'HUGE PLAY' : d > 0 ? 'BIG PLAY' : 'OUCH';

function addFeed(html, neg, roster){
  const f = $('#feed'); f.querySelector('p.muted')?.remove();
  const el = document.createElement('div'); el.className = 'play' + (neg ? ' neg' : ''); el.innerHTML = html;
  if (roster) el.dataset.roster = roster;
  f.prepend(el);
  while (f.children.length > 30) f.lastChild.remove();
}
function addPlay(p){
  const pl = player(p.id);
  addFeed(`<div class="row"><b>${esc(pl.full_name)}</b><b>${p.d > 0 ? '+' : ''}${p.d.toFixed(1)}</b></div>
    <div class="muted">${esc(S.teams[p.roster]?.name)} · ${esc(pl.position)} ${esc(pl.team)}</div>`, p.d < 0, p.roster);
  document.querySelectorAll(`[data-r~="${p.roster}"]`).forEach(c => c.classList.add('flash'));
}

let queue = [], showing = false;
function celebrate(plays){
  // Only followed teams reach here. Yours go first; cap the queue so animations never pile up.
  const mine = S.matchups.find(mineFirst)?.map(m => m.roster_id) || [];
  queue.push(...[...plays].sort((a,b) => mine.includes(b.roster) - mine.includes(a.roster)));
  queue = queue.slice(0,3);
  if (!showing) nextSplash();
}
function nextSplash(){
  const p = queue.shift(); showing = !!p;
  if (!p) return;
  const pl = player(p.id);
  $('#splash').innerHTML = `<div class="${p.d < 0 ? 'neg' : ''}"><h3>${label(p.d)}</h3><h1>${esc(pl.full_name)}</h1>
    <p>${p.d > 0 ? '+' : ''}${p.d.toFixed(1)} pts · ${esc(S.teams[p.roster]?.name)}</p></div>`;
  if (p.d >= 6) confetti();
  setTimeout(() => { $('#splash').innerHTML = ''; nextSplash(); }, 2900);
}
function confetti(){
  const c = $('#confetti'), x = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const bits = Array.from({length:180}, () => ({x:innerWidth/2, y:innerHeight/2, vx:(Math.random()-.5)*24, vy:-Math.random()*18-3,
    c:['#00e5a8','#ffd166','#ff5c7a','#5aa9ff'][Math.random()*4|0]}));
  let n = 0;
  (function frame(){
    x.clearRect(0,0,c.width,c.height);
    if (++n > 130) return;
    for (const b of bits){ b.x += b.vx; b.y += b.vy; b.vy += .45; b.vx *= .98; x.fillStyle = b.c; x.fillRect(b.x, b.y, 9, 6); }
    requestAnimationFrame(frame);
  })();
}

/* ---------- NFL touchdowns and field goals with descriptions ---------- */
async function nflScoring(mine){
  const live = S.games.filter(g => g.state === 'in');
  const results = await Promise.all(live.map(g => api(`${ESPN}/summary?event=${g.id}`).catch(() => null)));
  if (mine !== session) return;
  const names = S.matchups.flat().flatMap(m => (m.starters || []).filter(x => x !== '0').map(x => player(x).full_name));
  const first = S.seenPlays === null; S.seenPlays ||= new Set();
  results.forEach(r => (r?.scoringPlays || []).forEach(p => {
    if (S.seenPlays.has(p.id)) return;
    S.seenPlays.add(p.id);
    if (!first && names.some(n => p.text?.includes(n))) addFeed(`<div class="row"><b>🏈 ${esc(p.team?.abbreviation)} ${esc(p.type?.text || 'Score')}</b></div><div class="muted">${esc(p.text)}</div>`);
  }));
}

/* ---------- drawing the screen ---------- */
function card(pair, big){
  const [a,b] = pair, A = pts(a), B = pts(b), share = A + B > 0 ? A / (A+B) * 100 : 50;
  const live = new Set(S.games.filter(g => g.state === 'in').flatMap(g => [g.away.abbr, g.home.abbr]));
  const playing = m => (m.starters || []).filter(id => live.has(player(id).team)).length;
  const side = m => `<div class="team"><b>${esc(S.teams[m.roster_id]?.name)}</b><div class="score">${pts(m).toFixed(2)}</div><span class="muted">${playing(m)} playing now</span></div>`;
  const close = margin(pair) < 10 && A + B > 100;
  return `<div class="card" data-m="${a.matchup_id}" data-r="${a.roster_id} ${b.roster_id}">
    <div class="vs">${side(a)}<div class="muted">${close ? '<span class="tag">CLOSE</span>' : 'vs'}</div>${side(b)}</div>
    <div class="bar"><i style="width:${share}%"></i></div></div>`;
}
function render(){
  const my = S.matchups.find(mineFirst);
  $('#hero').innerHTML = my ? '<h2>Your matchup</h2>' + card(my, true) : '';
  $('#matchups').innerHTML = S.matchups.filter(p => p !== my).map(p => card(p)).join('') || '<p class="muted">No other followed matchups.</p>';

  // Rank NFL games: live first, then how many starters (yours count triple), then late and close.
  const weight = {};
  for (const pair of S.matchups) for (const m of pair) for (const id of m.starters || []){
    const t = player(id).team;
    weight[t] = (weight[t] || 0) + (S.teams[m.roster_id]?.me ? 3 : 1);
  }
  const close = g => g.state === 'in' && g.period >= 4 && Math.abs(g.away.score - g.home.score) <= 8;
  const rank = g => ({in:1000, pre:500, post:0}[g.state] || 0) + (weight[g.away.abbr]||0) + (weight[g.home.abbr]||0) + (close(g) ? 100 : 0);
  const games = S.games.filter(g => weight[g.away.abbr] || weight[g.home.abbr]).sort((a,b) => rank(b) - rank(a));
  const mineIn = g => (my?.[0].starters || []).map(player).filter(p => p.team === g.away.abbr || p.team === g.home.abbr).map(p => p.full_name);
  $('#games').innerHTML = games.slice(0,6).map(g => `<div class="game ${g.state === 'in' ? 'live' : ''}">
    <div class="row"><b>${esc(g.away.abbr)} ${g.away.score} @ ${esc(g.home.abbr)} ${g.home.score}</b>${close(g) ? '<span class="tag">CLUTCH</span>' : ''}</div>
    <div class="muted">${esc(g.detail)}</div>${mineIn(g).length ? `<div>Yours: ${esc(mineIn(g).join(', '))}</div>` : ''}</div>`).join('') || '<p class="muted">No NFL games with these teams’ starters.</p>';
  $('#ticker').innerHTML = games.map(g => `<span class="chip ${g.state === 'in' ? 'live' : ''}">${esc(g.away.abbr)} ${g.away.score} – ${g.home.score} ${esc(g.home.abbr)} · ${esc(g.detail)}</span>`).join('');
  if ($('#detail').open) detail($('#detail').dataset.m);
}
function detail(id){
  const pair = S.matchups.find(p => String(p[0].matchup_id) === String(id)); if (!pair) return;
  const col = m => `<div><h2>${esc(S.teams[m.roster_id]?.name)} · ${pts(m).toFixed(2)}</h2>` + (m.starters || []).filter(x => x !== '0').map(x => {
    const p = player(x);
    return `<div class="p"><span>${esc(p.full_name)} <span class="muted">${esc(p.position)} ${esc(p.team)}</span></span><b>${(m.players_points?.[x] ?? 0).toFixed(1)}</b></div>`;
  }).join('') + '</div>';
  const d = $('#detail'); d.dataset.m = id;
  d.innerHTML = `<div class="cols">${col(pair[0])}${col(pair[1])}</div><form method="dialog"><button>Close</button></form>`;
  if (!d.open) d.showModal();
}
document.addEventListener('click', e => { const c = e.target.closest('.card[data-m]'); if (c) detail(c.dataset.m); });
$('#chatBtn').onclick = () => {
  if (demo) return alert('In your real league this opens Sleeper.');
  open(`https://sleeper.com/leagues/${encodeURIComponent(S.cfg.leagueId)}`, '_blank');
};

// Stop the iPad from sleeping while the dashboard is open (needs https).
async function keepAwake(){ try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('pointerdown', keepAwake, {once:true});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

const saved = store.get('cfg');
saved ? start(saved) : showSetup();
