'use strict';
/* =========================================================
   알록달록 숨바꼭질 — 크롬북 함께 모드 서버
   - 설치할 것 없이 Node.js만으로 돌아가요. (Render Web Service 시작 명령: node server.js)
   - 학생 이름은 받지 않아요. 번호(1~40)만 써요.
   - 방 정보는 서버 메모리에만 있고, 서버가 다시 켜지면 사라져요.
   ========================================================= */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const PORT = process.env.PORT || 8770;
const PUB = path.join(__dirname, 'public');
const MAX_BODY = 400 * 1024;
const MAX_ROOMS = 300, MAX_PLAYERS = 60, MAX_NUM = 40;
const SURVIVE_PTS = 15, LV_BONUS = [0, 0, 5, 10], FIND_PTS = [0, 10, 15, 20], LV_CAUGHT = [1, 1, 1.25, 1.5];
/* 기다리는 시간 놀이 (index.html의 EX와 같은 값이에요)
   - 깃발: 상대 팀이 숨는 동안 숨을 것 같은 곳에 꽂아요. 둘레(FLAG_R) 안에 물감콩이 있으면 하나에 +3점
   - 메롱: 숨어 있는 동안 눈을 뜨고 혀를 내밀어요. +2점, 대신 어느 방인지 알려져요
   - 점수 걸기: 들킨 뒤, 끝까지 살아남을 우리 팀 친구에게 내 점수를 걸어요. 맞히면 2배를 받고, 틀리면 잃어요 */
const FLAG_MAX = 3, FLAG_R = 130, FLAG_PTS = 3;
const TAUNT_MAX = 3, TAUNT_PTS = 2, TAUNT_GAP = 15000, TAUNT_END = 10000;
const BET_MAX = 3, BET_WIN = 2, BET_END = 20000;
const LOOK_MS = 400;   // 찾는 사람들이 보는 곳을 모아서 보내는 간격
/* 찾는 시간 놀이 (시간은 모두 1000분의 1초)
   - 물감통: 틀리면 한 칸 줄고 REFILL_MS마다 한 칸씩 차요. 맞히면 줄지 않아요. 마지막 30초에 한 번 가득 채워 줘요
   - 간지럼 물감: 절반이 지나면 한 번. 원 안에 몇 명이 숨었는지만 알려 줘요
   - 황금 물감통: 두 팀 화면에 동시에 나타나요. 찾는 사람은 15초 동안 물감이 안 줄고 점수 2배, 숨는 사람은 자국을 모두 지우고 +5점
   찾는 사람이 SEEK_N명보다 많으면 물감통은 천천히 차고, 간지럼 원은 작아져요 (난이도를 비슷하게) */
const SEEK_N = 8, REFILL_MS = 15000, CHARGE_LEFT = 30000, TICKLE_R = 250, SPLAT_MAX = 600;
const GOLD_SHOW = 2200, GOLD_MS = 10000, GOLD_RUN = 15000, GOLD_PTS = 5, GOLD_X = 2;
const POSES = new Set(['round', 'flat', 'tall', 'square']);
const EYES = new Set(['big', 'small', 'slit', 'none']);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- 정적 파일 (public 폴더) ---------- */
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon' };
const fileCache = new Map();
function serveStatic(req, res, pathname){
  if (pathname === '/') pathname = '/index.html';
  let fp;
  try { fp = path.join(PUB, decodeURIComponent(pathname)); } catch (e) { return notFound(res); }
  if (!fp.startsWith(PUB + path.sep)) return notFound(res);
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) return notFound(res);
    const ext = path.extname(fp).toLowerCase(), type = MIME[ext] || 'application/octet-stream';
    const etag = '"' + st.size.toString(36) + '-' + Math.round(st.mtimeMs).toString(36) + '"';
    const headers = { 'Content-Type': type, 'ETag': etag, 'Vary': 'Accept-Encoding',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' };
    if (req.headers['if-none-match'] === etag){ res.writeHead(304, headers); return res.end(); }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && /^(text\/|application\/json)/.test(type);
    const key = fp + etag + (gz ? ':gz' : '');
    const done = buf => { if (gz) headers['Content-Encoding'] = 'gzip'; headers['Content-Length'] = buf.length; res.writeHead(200, headers); res.end(buf); };
    if (fileCache.has(key)) return done(fileCache.get(key));
    fs.readFile(fp, (e, data) => {
      if (e) return notFound(res);
      const out = gz ? zlib.gzipSync(data, { level: 6 }) : data;
      fileCache.set(key, out); done(out);
    });
  });
}
function notFound(res){ res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('없는 주소예요'); }
function json(res, code, obj){ const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); }
function readBody(req){
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', d => { size += d.length; if (size > MAX_BODY){ no(new Error('too big')); req.destroy(); } else parts.push(d); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { no(e); } });
    req.on('error', no);
  });
}

/* ---------- 방 ---------- */
const rooms = new Map();
const tok = () => crypto.randomBytes(12).toString('hex');
let pidSeq = 0;
function newCode(){ for (;;){ const c = String(1000 + crypto.randomInt(9000)); if (!rooms.has(c)) return c; } }
const DEFAULT_CFG = { team0:'빨강 팀', team1:'파랑 팀', rounds:2, hideTime:120, seekTime:180, tank:3, hints:true };
function cleanCfg(c, base){
  c = c || {}; const o = Object.assign({}, base || DEFAULT_CFG);
  const name = v => String(v == null ? '' : v).replace(/[<>&"'`]/g, '').trim().slice(0, 8);
  if (name(c.team0)) o.team0 = name(c.team0);
  if (name(c.team1)) o.team1 = name(c.team1);
  if ([2, 4, 6].includes(+c.rounds)) o.rounds = +c.rounds;
  if ([60, 90, 120, 150, 180, 240].includes(+c.hideTime)) o.hideTime = +c.hideTime;
  if ([60, 90, 120, 180, 240, 300].includes(+c.seekTime)) o.seekTime = +c.seekTime;
  if ([3, 4, 5].includes(+c.tank)) o.tank = +c.tank;
  if (typeof c.hints === 'boolean') o.hints = c.hints;
  return o;
}
function makeRoom(cfg){
  const r = { code:newCode(), key:tok(), cfg:cleanCfg(cfg), phase:'lobby', round:0, hideTeam:0,
    endsAt:0, phaseStart:Date.now(), hideEndsAt:0, allDone:false, seekStart:0, seekLen:0,
    scores:[0, 0], players:new Map(), beans:new Map(), live:[], history:[], tex:new Map(), final:null,
    extra:new Map(), exSum:[0, 0], exBest:null,
    looks:new Map(), lookNew:new Set(),   // 찾는 사람이 보고 있는 곳
    splats:[], half:false, charged:false, refillMs:REFILL_MS, tickleR:TICKLE_R,
    gold:newGold(), goldBy:null,
    clients:new Set(), lastActive:Date.now(), bcT:null };
  rooms.set(r.code, r);
  return r;
}
function newGold(){ return { seq:0, cur:null, times:[], by:new Set(), won:[], last:null }; }
const beanOf = (r, p) => r.beans.get(r.round + '_' + p.id);
// 찾는 사람의 위치는 숨는 팀과 선생님에게만 보내요. (찾는 팀끼리는 서로 안 보여요)
const canWatch = r => c => c.host || (!!c.p && c.p.team === r.hideTeam);
const ownPts = p => p.hidePts + p.seekPts + p.exPts;
// 들켰을 때 버틴 시간 점수: 숨기만 해도 2점, 어려운 자리는 더 (index.html과 같은 식)
const caughtPts = (r, b) => Math.min(14, Math.max(2, Math.round(10 * b.survive / Math.max(1, r.seekLen) * LV_CAUGHT[b.level])));
function exOf(r, p){   // 이번 라운드의 깃발·메롱·점수 걸기
  let x = r.extra.get(p.id);
  if (!x){ x = { flags:[], hits:[], flagPts:0, taunts:0, tauntAt:0, tauntPts:0, bet:null,
    paint:null, paintAt:0, tkUsed:0, tkBonus:0, goldUntil:0, golds:0, goldPts:0 }; r.extra.set(p.id, x); }
  return x;
}
/* 물감통에 지금 몇 칸이 있는지 (지난 시간만큼 채워서 계산해요) */
function paintOf(r, x, now){
  const max = r.cfg.tank;
  if (x.paint == null){ x.paint = max; x.paintAt = now; }
  while (x.paint < max && now - x.paintAt >= r.refillMs){ x.paint++; x.paintAt += r.refillMs; }
  if (x.paint >= max){ x.paint = max; x.paintAt = now; }
  return x.paint;
}
const ticklesOf = (r, x) => (r.half ? 1 : 0) + x.tkBonus - x.tkUsed;
// 찾는 사람에게 알려 줄 내 물감통·간지럼·황금 물감
const seekInfo = (r, x) => { const now = Date.now(), n = paintOf(r, x, now); return { paint:n, at:x.paintAt, gap:r.refillMs, max:r.cfg.tank, tk:ticklesOf(r, x), gold:x.goldUntil }; };
function addEx(r, p, team, n){ p.exPts += n; r.scores[team] += n; r.exSum[team] += n; }
function beanMeta(b){
  return { uid:b.uid, pid:b.pid, num:b.num, team:b.team, x:b.x, y:b.y, pose:b.pose, eye:b.eye, level:b.level, rev:b.rev,
    placed:b.placed, done:b.done, painted:!!b.painted, found:!!b.found, foundByNum:b.foundByNum || 0, survive:b.survive || 0,
    points:b.points || 0, seekPts:b.seekPts || 0, survivedAll:!!b.survivedAll };
}
/* 받는 사람마다 볼 수 있는 것만 보내요. (찾는 팀에게는 숨는 중인 자리를 보내지 않아요) */
function snapshot(r, c, first){
  const s = { t:'state', now:Date.now(), code:r.code, phase:r.phase, round:r.round, hideTeam:r.hideTeam,
    endsAt:r.endsAt, phaseStart:r.phaseStart, seekLen:r.seekLen, cfg:r.cfg, scores:r.scores };
  s.players = [...r.players.values()].sort((a, b) => a.num - b.num).map(p => {
    const b = beanOf(r, p);
    return { id:p.id, num:p.num, team:p.team, on:p.conns > 0, placed:!!(b && b.placed), done:!!(b && b.done),
      pts:ownPts(p), finds:p.finds };
  });
  const p = c.p;
  if (p){
    s.me = { id:p.id, num:p.num, team:p.team, hidePts:p.hidePts, seekPts:p.seekPts, exPts:p.exPts, finds:p.finds };
    const x = r.extra.get(p.id), mb0 = beanOf(r, p);
    if (x && r.phase !== 'lobby' && r.phase !== 'final') s.myEx = { flags:x.flags, hits:x.hits, flagPts:x.flagPts, taunts:x.taunts, tauntPts:x.tauntPts, bet:x.bet, golds:x.golds, goldPts:x.goldPts };
    if (r.phase === 'seek') s.purse = ownPts(p) + (mb0 && mb0.found ? caughtPts(r, mb0) : 0);   // 걸 수 있는 내 점수
    if (['hide', 'collect'].includes(r.phase) && p.team === r.hideTeam){
      const mb = beanOf(r, p); if (mb) s.myBean = beanMeta(mb);
      s.mates = [...r.beans.values()].filter(b => b.pid !== p.id && b.placed).map(b => ({ num:b.num, x:b.x, y:b.y, pose:b.pose }));
    }
  }
  if (['ready', 'seek', 'reveal'].includes(r.phase)) s.beans = r.live.map(beanMeta);
  if (r.phase === 'seek'){
    if (canWatch(r)(c)) s.looks = [...r.looks.values()];
    else if (p) s.sk = seekInfo(r, exOf(r, p));
    s.gold = r.gold.cur; s.goldBy = r.goldBy; s.tickleR = r.tickleR;
    if (first) s.splats = r.splats;   // 물감 자국은 처음 들어올 때만 한꺼번에, 그 뒤로는 하나씩 보내요
  }
  if (r.phase === 'reveal'){ s.exSum = r.exSum; s.exBest = r.exBest; }
  if (r.phase === 'final') s.final = r.final;
  return s;
}
function send(c, obj){ try { c.res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (e) {} }
function emit(r, filter, obj){ for (const c of r.clients) if (!filter || filter(c)) send(c, obj); }
function broadcast(r, delay){
  if (r.bcT) return;
  r.bcT = setTimeout(() => { r.bcT = null; for (const c of r.clients) send(c, snapshot(r, c)); }, delay == null ? 60 : delay);
}
function flush(r){ if (r.bcT){ clearTimeout(r.bcT); r.bcT = null; } for (const c of r.clients) send(c, snapshot(r, c)); }

/* ---------- 게임 진행 ---------- */
function setPhase(r, phase, ms){
  r.phase = phase; r.phaseStart = Date.now(); r.endsAt = ms ? Date.now() + ms : 0;
  flush(r);
}
function startRound(r){
  r.hideTeam = r.round % 2; r.beans = new Map(); r.live = []; r.allDone = false;
  r.extra = new Map(); r.exSum = [0, 0]; r.exBest = null; r.looks.clear(); r.lookNew.clear();
  r.splats = []; r.gold = newGold(); r.goldBy = null; r.half = r.charged = false;
  setPhase(r, 'hide', r.cfg.hideTime * 1000); r.hideEndsAt = r.endsAt;
}
function hidersOnline(r){ return [...r.players.values()].filter(p => p.team === r.hideTeam && p.conns > 0); }
/* 숨는 팀이 모두 '숨기 완료'를 누르면 기다리지 않고 넘어가요 */
function checkAllDone(r){
  if (r.phase !== 'hide') return;
  const hs = hidersOnline(r);
  const all = hs.length > 0 && hs.every(p => { const b = beanOf(r, p); return b && b.done && b.placed; });
  if (all && !r.allDone){
    r.allDone = true; r.endsAt = Math.min(r.hideEndsAt, Date.now() + 3000);
    emit(r, null, { t:'toast', msg:'모두 숨었어요! 곧 찾기 시작!' }); broadcast(r);
  } else if (!all && r.allDone){ r.allDone = false; r.endsAt = r.hideEndsAt; broadcast(r); }
}
function advance(r){
  if (r.phase === 'hide') setPhase(r, 'collect', 2500);   // 숨는 팀 기기가 마지막 그림을 보내는 시간
  else if (r.phase === 'collect'){
    r.live = [...r.beans.values()].filter(b => b.placed && b.rev > 0 && b.team === r.hideTeam);
    r.live.forEach(b => { b.done = true; });
    if (!r.live.length){ emit(r, null, { t:'toast', msg:'숨은 물감콩이 없어요' }); r.seekLen = r.cfg.seekTime; endSeek(r); }
    else setPhase(r, 'ready', 3600);
  }
  else if (r.phase === 'ready'){
    const L = r.seekLen = r.cfg.seekTime, n = [...r.players.values()].filter(p => p.team !== r.hideTeam && p.conns > 0).length;
    r.refillMs = Math.round(REFILL_MS * Math.max(1, n / SEEK_N)); r.tickleR = Math.round(TICKLE_R * Math.min(1, Math.sqrt(SEEK_N / Math.max(1, n))));
    r.gold.times = (L >= 120 ? [.28, .62] : [.4]).map(k => (k + (Math.random() - .5) * .08) * L * 1000);   // 황금 물감통이 나올 때
    r.seekStart = Date.now(); setPhase(r, 'seek', L * 1000); r.seekStart = r.phaseStart;
  }
  else if (r.phase === 'seek') endSeek(r);
  else r.endsAt = 0;
}
/* 찾는 동안 0.25초마다: 간지럼 물감, 마지막 물감 충전, 황금 물감통 */
function seekTick(r, now){
  const el = now - r.seekStart, left = r.endsAt - now, g = r.gold;
  if (!r.half && r.cfg.hints && el >= r.seekLen * 500){ r.half = true; emit(r, null, { t:'half' }); }
  if (!r.charged && left <= CHARGE_LEFT && left > 3000){
    r.charged = true;
    for (const p of r.players.values()) if (p.team !== r.hideTeam){ const x = exOf(r, p); x.paint = r.cfg.tank; x.paintAt = now; }
    emit(r, null, { t:'charge' });
  }
  if (r.goldBy && now > r.goldBy.until) r.goldBy = null;
  if (g.cur && now > g.cur.until + 300){ g.cur = null; emit(r, null, { t:'goldgone' }); }
  if (!g.cur && g.times.length && el >= g.times[0]){
    g.times.shift();
    if (left < GOLD_SHOW + GOLD_MS + 2000) return;
    let x = 0, y = 0;   // 숨은 물감콩과 겹치지 않는 아무 곳이나
    for (let i = 0; i < 40; i++){
      x = Math.round(150 + Math.random() * 6100); y = Math.round(160 + Math.random() * 490);   // 아래쪽은 안내 칸에 가려져요
      if (r.live.every(b => Math.hypot(b.x - x, b.y - y) > 190)) break;
    }
    g.cur = { id:++g.seq, x, y, at:now + GOLD_SHOW, until:now + GOLD_SHOW + GOLD_MS };
    emit(r, null, Object.assign({ t:'gold', now }, g.cur));
  }
}
function endSeek(r){
  for (const b of r.live){
    const p = r.players.get(b.pid);
    if (!b.found){ b.survive = r.seekLen; b.survivedAll = true; b.points = SURVIVE_PTS + LV_BONUS[b.level]; }
    else b.points = caughtPts(r, b);
    r.scores[r.hideTeam] += b.points;
    if (p) p.hidePts += b.points;
    r.history.push(b);
  }
  settleExtras(r);
  setPhase(r, 'reveal', 0);
}
/* 깃발과 점수 걸기 결과를 정해요. (메롱 점수는 누를 때 바로 받아요) */
function settleExtras(r){
  let topF = 0, topT = 0; const fNums = [], tNums = [];
  for (const [pid, x] of r.extra){
    const p = r.players.get(pid); if (!p) continue;
    if (x.flags.length){
      const used = new Set();   // 물감콩 하나는 깃발 하나로만 맞힌 것으로 쳐요
      x.hits = x.flags.map(([fx, fy]) => {
        let best = null, bd = FLAG_R;
        for (const b of r.live){ const d = Math.hypot(b.x - fx, b.y - fy); if (!used.has(b.uid) && d <= bd){ best = b; bd = d; } }
        if (best) used.add(best.uid);
        return best ? best.num : 0;
      });
      const n = used.size;
      if (n){ x.flagPts = n * FLAG_PTS; p.flagHits += n; addEx(r, p, 1 - r.hideTeam, x.flagPts); }
      if (n > topF){ topF = n; fNums.length = 0; } if (n && n === topF) fNums.push(p.num);
    }
    if (x.taunts > topT){ topT = x.taunts; tNums.length = 0; } if (x.taunts && x.taunts === topT) tNums.push(p.num);
    if (x.bet){
      const b = r.live.find(q => q.uid === x.bet.uid);
      x.bet.win = !!(b && b.survivedAll);
      x.bet.pts = x.bet.win ? x.bet.stake * BET_WIN : -Math.min(x.bet.stake, ownPts(p));   // 내 점수는 0점 아래로 내려가지 않아요
      addEx(r, p, r.hideTeam, x.bet.pts);
    }
  }
  const asc = (a, b) => a - b;
  r.exBest = { flag: topF ? { nums:fNums.sort(asc), n:topF } : null, taunt: topT ? { nums:tNums.sort(asc), n:topT } : null, gold: r.gold.won };
}
function computeFinal(r){
  const hs = r.history.slice().sort((a, b) => ((b.survivedAll ? 1 : 0) - (a.survivedAll ? 1 : 0)) || (b.camo - a.camo) || (b.level - a.level) || (b.survive - a.survive));   // 끝까지 숨음 → 잘 숨은 정도 → 자리 난이도 → 버틴 시간
  const best = hs[0] || null;
  const ps = [...r.players.values()];
  const maxF = Math.max(0, ...ps.map(p => p.finds)), maxG = Math.max(0, ...ps.map(p => p.flagHits));
  r.final = {
    best: best ? Object.assign(beanMeta(best), { camo:best.camo }) : null,
    sleuth: maxG > 0 ? { nums: ps.filter(p => p.flagHits === maxG).map(p => p.num).sort((a, b) => a - b), n: maxG } : null,
    hawk: maxF > 0 ? { nums: ps.filter(p => p.finds === maxF).map(p => p.num).sort((a, b) => a - b), finds: maxF } : null,
    survivors: [...new Set(r.history.filter(b => b.survivedAll).map(b => b.num))].sort((a, b) => a - b),
  };
}
function resetScores(r){
  r.scores = [0, 0]; r.history = []; r.round = 0; r.final = null; r.tex = new Map(); r.beans = new Map(); r.live = [];
  r.extra = new Map(); r.exSum = [0, 0]; r.exBest = null;
  for (const p of r.players.values()){ p.hidePts = 0; p.seekPts = 0; p.exPts = 0; p.flagHits = 0; p.finds = 0; }
}
function teamCounts(r){ const n = [0, 0]; for (const p of r.players.values()) n[p.team]++; return n; }

/* ---------- 요청 처리 ---------- */
function auth(r, pid, key){
  if (!r) return null;
  if (pid === 'host') return key === r.key ? { host:true } : null;
  const p = r.players.get(pid);
  return p && p.key === key ? { p } : null;
}
async function handleApi(req, res, url){
  const route = url.pathname.slice(5);
  if (route === 'ping') return json(res, 200, { ok:true, rooms:rooms.size });

  if (route === 'events' && req.method === 'GET'){
    const r = rooms.get(url.searchParams.get('code'));
    const who = auth(r, url.searchParams.get('pid'), url.searchParams.get('key'));
    if (!who) return json(res, 404, { error:'방이 없어요' });
    res.writeHead(200, { 'Content-Type':'text/event-stream; charset=utf-8', 'Cache-Control':'no-cache, no-transform',
      'Connection':'keep-alive', 'X-Accel-Buffering':'no' });
    res.write('retry: 2000\n\n');
    const c = { res, host:!!who.host, p:who.p || null };
    r.clients.add(c); r.lastActive = Date.now();
    if (c.p) c.p.conns++;
    send(c, snapshot(r, c, true));
    broadcast(r);
    req.on('close', () => {
      r.clients.delete(c);
      if (c.p){ c.p.conns = Math.max(0, c.p.conns - 1); c.p.lastSeen = Date.now(); }
      broadcast(r, 300);
    });
    return;
  }

  if (route === 'tex' && req.method === 'GET'){
    const r = rooms.get(url.searchParams.get('code'));
    const buf = r && r.tex.get(url.searchParams.get('uid'));
    if (!buf) return notFound(res);
    res.writeHead(200, { 'Content-Type':'image/png', 'Content-Length':buf.length, 'Cache-Control':'private, max-age=86400' });
    return res.end(buf);
  }

  if (req.method !== 'POST') return notFound(res);
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { error:'보낸 내용이 너무 커요' }); }

  if (route === 'host'){
    if (rooms.size >= MAX_ROOMS) return json(res, 503, { error:'지금은 방을 더 만들 수 없어요' });
    const r = makeRoom(body.cfg);
    return json(res, 200, { code:r.code, pid:'host', key:r.key });
  }
  if (route === 'join'){
    const r = rooms.get(String(body.code || '').trim());
    if (!r) return json(res, 404, { error:'방 코드를 다시 확인해요' });
    r.lastActive = Date.now();
    if (body.pid && body.key){ const p = r.players.get(body.pid); if (p && p.key === body.key) return json(res, 200, { pid:p.id, key:p.key, num:p.num }); }
    const num = parseInt(body.num, 10);
    if (!(num >= 1 && num <= MAX_NUM)) return json(res, 400, { error:`번호는 1부터 ${MAX_NUM}까지 써요` });
    const same = [...r.players.values()].find(p => p.num === num);
    if (same){
      if (same.conns > 0) return json(res, 409, { error:'이미 들어온 번호예요. 내 번호가 맞는지 확인해요' });
      same.key = tok();   // 기기를 바꿔 다시 들어온 경우: 이어서 해요
      return json(res, 200, { pid:same.id, key:same.key, num });
    }
    if (r.players.size >= MAX_PLAYERS) return json(res, 400, { error:'방이 가득 찼어요' });
    const n = teamCounts(r);
    const p = { id:'p' + (++pidSeq), key:tok(), num, team:n[0] <= n[1] ? 0 : 1, conns:0, lastSeen:Date.now(), hidePts:0, seekPts:0, exPts:0, flagHits:0, finds:0, lastMiss:0 };
    r.players.set(p.id, p); broadcast(r);
    return json(res, 200, { pid:p.id, key:p.key, num });
  }
  if (route === 'hello'){
    const r = rooms.get(String(body.code || ''));
    return auth(r, body.pid, body.key) ? json(res, 200, { ok:true }) : json(res, 404, { error:'방이 없어요' });
  }
  if (route === 'act'){
    const r = rooms.get(String(body.code || ''));
    const who = auth(r, body.pid, body.key);
    if (!who) return json(res, 404, { error:'방이 없어요' });
    r.lastActive = Date.now();
    const out = who.host ? hostAct(r, body) : playerAct(r, who.p, body);
    return json(res, out && out.error ? 400 : 200, out || { ok:true });
  }
  return notFound(res);
}

function hostAct(r, d){
  const ph = r.phase;
  switch (d.type){
    case 'ping': return { ok:true };
    case 'cfg':
      if (ph !== 'lobby') return { error:'게임 중에는 설정을 바꿀 수 없어요' };
      r.cfg = cleanCfg(d.cfg, r.cfg); broadcast(r); return { ok:true };
    case 'start': {
      if (ph !== 'lobby') return { error:'이미 시작했어요' };
      const n = teamCounts(r);
      if (!n[0] || !n[1]) return { error:'두 팀 모두 한 명 이상 있어야 해요' };
      resetScores(r); startRound(r); return { ok:true };
    }
    case 'next':
      if (ph !== 'reveal') return { error:'지금은 넘어갈 수 없어요' };
      r.round++;
      if (r.round >= r.cfg.rounds){ computeFinal(r); setPhase(r, 'final', 0); } else startRound(r);
      return { ok:true };
    case 'end':
      if (ph === 'hide' || ph === 'seek'){ r.endsAt = Date.now(); r.hideEndsAt = Math.min(r.hideEndsAt, r.endsAt); return { ok:true }; }
      return { error:'지금은 끝낼 단계가 없어요' };
    case 'addTime':
      if (ph === 'hide'){ r.hideEndsAt += 30000; r.endsAt = r.allDone ? r.endsAt : r.hideEndsAt; broadcast(r, 0); return { ok:true }; }
      if (ph === 'seek'){ r.endsAt += 30000; r.seekLen += 30; broadcast(r, 0); return { ok:true }; }
      return { error:'지금은 시간을 늘릴 수 없어요' };
    case 'team': {
      if (!['lobby', 'reveal'].includes(ph)) return { error:'팀은 기다리는 시간이나 라운드 결과 때 바꿀 수 있어요' };
      const p = r.players.get(d.target); if (!p) return { error:'없는 학생이에요' };
      p.team = 1 - p.team; broadcast(r); return { ok:true };
    }
    case 'shuffle': {
      if (ph !== 'lobby') return { error:'기다리는 시간에만 섞을 수 있어요' };
      const ps = [...r.players.values()];
      for (let i = ps.length - 1; i > 0; i--){ const j = crypto.randomInt(i + 1); [ps[i], ps[j]] = [ps[j], ps[i]]; }
      ps.forEach((p, i) => { p.team = i % 2; }); broadcast(r); return { ok:true };
    }
    case 'kick': {
      const p = r.players.get(d.target); if (!p) return { ok:true };
      r.players.delete(p.id); r.looks.delete(p.id); r.lookNew.delete(p.id);
      for (const c of [...r.clients]) if (c.p === p){ send(c, { t:'kicked' }); r.clients.delete(c); try { c.res.end(); } catch (e) {} }
      checkAllDone(r); broadcast(r); return { ok:true };
    }
    case 'again':
      if (ph !== 'final') return { error:'게임이 끝난 뒤에 할 수 있어요' };
      resetScores(r); setPhase(r, 'lobby', 0); return { ok:true };
    case 'close':
      emit(r, null, { t:'closed' });
      for (const c of r.clients){ try { c.res.end(); } catch (e) {} }
      rooms.delete(r.code); return { ok:true };
  }
  return { error:'모르는 요청이에요' };
}

function playerAct(r, p, d){
  switch (d.type){
    case 'ping': return { ok:true };
    case 'bean': {   // 숨는 사람의 물감콩 (자리, 자세, 눈, 색칠 그림)
      if (!['hide', 'collect'].includes(r.phase) || p.team !== r.hideTeam) return { ok:false };
      const uid = r.round + '_' + p.id;
      if (d.uid !== uid) return { ok:false };
      let b = r.beans.get(uid);
      if (!b){ b = { uid, pid:p.id, num:p.num, team:p.team, x:0, y:0, pose:'round', eye:'none', placed:false, done:false, level:1, camo:1, rev:0, found:false }; r.beans.set(uid, b); }
      const x = +d.x, y = +d.y;
      if (Number.isFinite(x) && Number.isFinite(y)){ b.x = clamp(Math.round(x), 70, 6330); b.y = clamp(Math.round(y), 70, 830); }
      if (POSES.has(d.pose)) b.pose = d.pose;
      if (EYES.has(d.eye)) b.eye = d.eye;
      b.placed = !!d.placed; b.done = !!d.done && b.placed; b.painted = !!d.painted;
      b.level = [1, 2, 3].includes(+d.level) ? +d.level : 1;
      b.camo = [1, 2, 3].includes(+d.camo) ? +d.camo : 1;
      if (typeof d.tex === 'string'){
        if (!d.tex.startsWith('data:image/png;base64,') || d.tex.length > 350000) return { error:'그림을 보낼 수 없어요' };
        r.tex.set(uid, Buffer.from(d.tex.slice(22), 'base64')); b.rev++;
      }
      checkAllDone(r); broadcast(r, 250);
      return { ok:true, rev:b.rev };
    }
    case 'find': {
      if (r.phase !== 'seek') return { ok:false, msg:'지금은 찾는 시간이 아니에요' };
      if (p.team === r.hideTeam) return { ok:false, msg:'숨는 팀은 구경만 해요' };
      const b = r.live.find(x => x.uid === d.uid);
      if (!b) return { ok:false, msg:'다시 눌러 보세요' };
      if (b.found) return { ok:false, msg:`아깝다! ${b.foundByNum}번이 먼저 찾았어요` };
      if (!(Math.hypot(b.x - d.x, b.y - d.y) <= 120)) return { ok:false, msg:'다시 눌러 보세요' };
      const now = Date.now(), x = exOf(r, p), gold = x.goldUntil > now - 400;
      if (!gold && paintOf(r, x, now + 700) < 1) return { ok:false, msg:'물감을 채우는 중이에요', sk:seekInfo(r, x) };
      b.found = true; b.foundBy = p.id; b.foundByNum = p.num;
      b.survive = Math.round((now - r.seekStart) / 1000);
      b.seekPts = FIND_PTS[b.camo] * (gold ? GOLD_X : 1);   // 자리가 아니라 숨김 정도로 (1 잘 보여요 · 2 조금 숨었어요 · 3 감쪽같아요). 황금 물감이면 2배
      p.seekPts += b.seekPts; p.finds++; r.scores[1 - r.hideTeam] += b.seekPts;
      emit(r, null, { t:'found', uid:b.uid, byNum:p.num, byPid:p.id, pts:b.seekPts, survive:b.survive, camo:b.camo, g:gold ? 1 : 0 });
      if (r.live.every(x => x.found)) r.endsAt = Math.min(r.endsAt, Date.now() + 1500);
      broadcast(r);
      return { ok:true, pts:b.seekPts };
    }
    case 'flags': {   // 찾는 팀: 숨을 것 같은 곳에 깃발 꽂기 (숨는 시간에만)
      if (r.phase !== 'hide' || p.team === r.hideTeam || !Array.isArray(d.flags)) return { ok:false };
      exOf(r, p).flags = d.flags.slice(0, FLAG_MAX).filter(f => Array.isArray(f) && Number.isFinite(+f[0]) && Number.isFinite(+f[1]))
        .map(f => [clamp(Math.round(+f[0]), 0, 6400), clamp(Math.round(+f[1]), 0, 900)]);
      return { ok:true, n:exOf(r, p).flags.length };
    }
    case 'taunt': {   // 숨은 사람: 메롱!
      const b = beanOf(r, p), now = Date.now();
      if (r.phase !== 'seek' || p.team !== r.hideTeam || !b || !r.live.includes(b)) return { ok:false, msg:'지금은 메롱을 할 수 없어요' };
      if (b.found) return { ok:false, msg:'이미 들켜서 메롱을 할 수 없어요' };
      const x = exOf(r, p);
      if (x.taunts >= TAUNT_MAX) return { ok:false, msg:`메롱은 한 라운드에 ${TAUNT_MAX}번까지예요` };
      if (r.endsAt - now < TAUNT_END) return { ok:false, msg:'끝나기 10초 전부터는 메롱을 할 수 없어요' };
      if (now - x.tauntAt < TAUNT_GAP) return { ok:false, msg:'조금 쉬었다가 다시 해요', wait:TAUNT_GAP - (now - x.tauntAt) };
      x.taunts++; x.tauntAt = now; x.tauntPts += TAUNT_PTS;
      addEx(r, p, r.hideTeam, TAUNT_PTS);
      emit(r, null, { t:'taunt', uid:b.uid });
      broadcast(r);
      return { ok:true, pts:TAUNT_PTS, left:TAUNT_MAX - x.taunts, wait:TAUNT_GAP };
    }
    case 'bet': {   // 들킨 사람: 끝까지 살아남을 우리 팀 친구에게 내 점수 걸기
      const mine = beanOf(r, p);
      if (r.phase !== 'seek' || p.team !== r.hideTeam || !mine || !mine.found) return { ok:false, msg:'들킨 뒤에만 점수를 걸 수 있어요' };
      const x = exOf(r, p);
      if (x.bet) return { ok:false, msg:'이미 점수를 걸었어요' };
      if (r.endsAt - Date.now() < BET_END) return { ok:false, msg:'끝나기 20초 전까지만 걸 수 있어요' };
      const b = r.live.find(q => q.uid === d.uid);
      if (!b || b.pid === p.id) return { ok:false, msg:'친구를 다시 골라요' };
      if (b.found) return { ok:false, msg:`${b.num}번은 방금 들켰어요. 다른 친구를 골라요` };
      const stake = Math.round(+d.stake);
      if (!(stake >= 1 && stake <= BET_MAX)) return { ok:false, msg:`1점부터 ${BET_MAX}점까지 걸 수 있어요` };
      if (stake > ownPts(p) + caughtPts(r, mine)) return { ok:false, msg:'가진 점수보다 많이 걸 수 없어요' };
      x.bet = { uid:b.uid, num:b.num, stake, win:null, pts:0 };
      broadcast(r);
      return { ok:true };
    }
    case 'look': {   // 찾는 사람이 보고 있는 곳 [보는 점 x, y, 화면 가운데 x, y, 확대 %]
      if (r.phase !== 'seek' || p.team === r.hideTeam || !Array.isArray(d.v) || d.v.length !== 5) return { ok:false };
      const v = d.v.map(n => Math.round(+n)); if (!v.every(Number.isFinite)) return { ok:false };
      r.looks.set(p.id, [p.num, clamp(v[0], 0, 6400), clamp(v[1], 0, 900), clamp(v[2], 0, 6400), clamp(v[3], 0, 900), clamp(v[4], 100, 300)]);
      r.lookNew.add(p.id);
      return { ok:true };
    }
    case 'miss': {   // 잘못 쏜 곳: 물감 자국이 라운드 끝까지 남고 모두에게 보여요
      if (r.phase !== 'seek' || p.team === r.hideTeam) return { ok:false };
      const now = Date.now(), x = exOf(r, p), gold = x.goldUntil > now - 400;
      const px = Math.round(+d.x), py = Math.round(+d.y);
      if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || px > 6400 || py < 0 || py > 900) return { ok:false, sk:seekInfo(r, x) };
      if (now - p.lastMiss < 250 || (!gold && paintOf(r, x, now + 700) < 1)) return { ok:false, sk:seekInfo(r, x) };
      p.lastMiss = now;
      if (!gold){ x.paint--; x.paintAt = Math.min(x.paintAt, now); }
      r.splats.push([px, py, gold ? 1 : 0]); if (r.splats.length > SPLAT_MAX) r.splats.shift();
      emit(r, null, { t:'miss', x:px, y:py, num:p.num, g:gold ? 1 : 0 });
      return { ok:true, sk:seekInfo(r, x) };
    }
    case 'tickle': {   // 간지럼 물감: 원 안에 몇 명이 숨었는지만 알려 줘요
      if (r.phase !== 'seek' || p.team === r.hideTeam) return { ok:false };
      const x = exOf(r, p), px = Math.round(+d.x), py = Math.round(+d.y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return { ok:false, sk:seekInfo(r, x) };
      if (ticklesOf(r, x) < 1) return { ok:false, msg:'지금은 간지럼 물감이 없어요', sk:seekInfo(r, x) };
      x.tkUsed++;
      const n = r.live.filter(b => !b.found && Math.hypot(b.x - px, b.y - py) <= r.tickleR).length;
      emit(r, null, { t:'tickle', x:clamp(px, 0, 6400), y:clamp(py, 0, 900), r:r.tickleR, n, num:p.num });
      return { ok:true, n, sk:seekInfo(r, x) };
    }
    case 'gold': {   // 황금 물감통: 먼저 누른 사람이 가져요 (두 팀 모두)
      if (r.phase !== 'seek') return { ok:false };
      const g = r.gold, c = g.cur, now = Date.now();
      if (!c || c.id !== d.id) return { ok:false, msg: g.last && g.last.id === d.id ? `아깝다! ${g.last.num}번이 먼저 눌렀어요` : '아깝다! 이미 사라졌어요' };
      if (now < c.at - 400 || !(Math.hypot(c.x - d.x, c.y - d.y) <= 130)) return { ok:false };
      if (g.by.has(p.id)) return { ok:false, msg:'황금 물감통은 한 라운드에 한 번만 얻을 수 있어요. 이번에는 친구에게 양보해요!' };
      const x = exOf(r, p), hide = p.team === r.hideTeam;
      g.by.add(p.id); g.won.push(p.num); g.last = { id:c.id, num:p.num }; g.cur = null; x.golds++;
      if (hide){ r.splats = []; x.goldPts += GOLD_PTS; addEx(r, p, r.hideTeam, GOLD_PTS); }
      else { x.goldUntil = now + GOLD_RUN; x.tkBonus++; x.paint = r.cfg.tank; x.paintAt = now; r.goldBy = { num:p.num, until:x.goldUntil }; }
      emit(r, null, { t:'goldwin', id:c.id, num:p.num, side:hide ? 'hide' : 'seek', pts:hide ? GOLD_PTS : 0, until:hide ? 0 : x.goldUntil });
      broadcast(r);
      return hide ? { ok:true } : { ok:true, sk:seekInfo(r, x) };
    }
  }
  return { error:'모르는 요청이에요' };
}

/* ---------- 서버 ---------- */
const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch (e) { return notFound(res); }
  if (url.pathname.startsWith('/api/')){
    handleApi(req, res, url).catch(e => { console.error(e); try { json(res, 500, { error:'서버 오류예요' }); } catch (_) {} });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res);
  serveStatic(req, res, url.pathname);
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;   // 실시간 연결(SSE)이 끊기지 않게

setInterval(() => {   // 시간 확인 (0.25초마다)
  const now = Date.now();
  for (const r of rooms.values()){
    if (r.endsAt && now >= r.endsAt) advance(r);
    else if (r.phase === 'seek') seekTick(r, now);
  }
}, 250);
setInterval(() => {   // 찾는 사람들이 보는 곳: 바뀐 것만 모아서 한 번에
  for (const r of rooms.values()){
    if (!r.lookNew.size) continue;
    const v = [...r.lookNew].map(id => r.looks.get(id)).filter(Boolean); r.lookNew.clear();
    if (r.phase === 'seek' && v.length) emit(r, canWatch(r), { t:'looks', v });
  }
}, LOOK_MS);
setInterval(() => {   // 연결 유지 신호, 오래된 방 정리
  const now = Date.now();
  for (const r of rooms.values()){
    for (const c of r.clients){ try { c.res.write(': hb\n\n'); } catch (e) {} }
    if (r.clients.size === 0 && now - r.lastActive > 3 * 3600e3) rooms.delete(r.code);
  }
}, 20000);

server.listen(PORT, () => console.log(`알록달록 숨바꼭질 서버: http://localhost:${PORT}`));
