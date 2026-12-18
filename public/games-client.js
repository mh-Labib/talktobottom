/* Kotha mini-games client — original code/design. Server is authoritative;
   this file only renders state and sends moves. */
(function(){
'use strict';
let catalog = [], gameState = null, selected = null, aim = { angle: 45, power: 60 };
let pendingGame = null, lastWins = [0, 0];
window.__pendingGameConfirm = () => !!pendingGame;
function updatePlayerBar(){
  $('gameYouScore').textContent = lastWins[0];
  $('gameOppScore').textContent = lastWins[1];
  $('gameOppLabel').textContent = oppName();
  const resume = $('gameResumeBtn');
  if (resume) {
    const active = gameState && !gameState.over;
    resume.style.display = active ? '' : 'none';
    if (active) resume.textContent = '▶ Resume ' + gameState.name;
  }
}
$('gameResumeBtn').onclick = () => show('gamePlayScreen');
window.__kothaGameActive = () => !!gameState;
const move = m => socket.emit('gameMove', m);
const el = (tag, cls, text) => { const d=document.createElement(tag); if(cls)d.className=cls;
  if(text!=null)d.textContent=text; return d; };
const oppName = () => isBotChat ? 'Kotha Bot' : 'Stranger';
const myTurn = () => gameState && !gameState.over && gameState.turn === gameState.you;

/* ---- games menu ---- */
function renderCatalog(){
  const grid = $('gameGrid'); grid.innerHTML='';
  catalog.forEach(g=>{
    const b = el('button','gameTile');
    b.style.background = 'linear-gradient(150deg,hsl('+g.hue+',85%,58%),hsl('+((g.hue+45)%360)+',85%,45%))';
    b.innerHTML = '<span class="gi"></span><span class="gn"></span><span class="gt"></span>';
    b.querySelector('.gi').textContent = g.icon;
    b.querySelector('.gn').textContent = g.name;
    b.querySelector('.gt').textContent = g.tag;
    b.title = g.how;
    b.onclick = () => {
      if (!inChat) { addSys('🎮 Connect with a stranger first, then tap a game.'); show('chatScreen','replace'); return; }
      pendingGame = g;
      $('gameConfirmIcon').textContent = g.icon;
      $('gameConfirmTitle').textContent = g.name;
      $('gameConfirmText').textContent = (isBotChat
        ? 'Send request to Kotha Bot (AI)? ' : 'Send request to stranger? ') + g.how;
      $('gameConfirmModal').classList.add('open');
      pushOverlay('gameConfirm'); // phone Back closes just this popup
    };
    grid.appendChild(b);
  });
}
socket.on('gameCatalog', list => { catalog = list || []; renderCatalog(); });
socket.on('connect', () => socket.emit('gameCatalog'));
$('chatGamesBtn').onclick = () => {
  $('menu').classList.remove('open'); $('reactBar').classList.remove('open');
  if (document.activeElement) document.activeElement.blur();
  updatePlayerBar();
  show('gamesScreen');
  if (!catalog.length) socket.emit('gameCatalog');
};
$('gamesBack').onclick = () => goBack(() => show(inChat ? 'chatScreen' : 'landing', 'replace'));
function closeConfirm(){ requestCloseOverlay('gameConfirm', () => $('gameConfirmModal').classList.remove('open')); }
$('gameConfirmNo').onclick = () => { pendingGame = null; closeConfirm(); };
$('gameConfirmYes').onclick = () => {
  const g = pendingGame; pendingGame = null; closeConfirm();
  if (g) socket.emit('gameRequest', { game: g.id });
};

/* ---- invite flow ---- */
socket.on('gameRequestSent', ({ name, vsBot }) => {
  $('gameWaitIcon').textContent = '🎮';
  $('gameWaitTitle').textContent = name;
  $('gameWaitText').textContent = vsBot
    ? 'Kotha Bot (AI) is joining your game…'
    : 'Request sent! Waiting for the stranger to accept…';
  $('gameWait').classList.add('open');
});
function hideWait(){ $('gameWait').classList.remove('open'); }
$('gameWaitCancel').onclick = () => { socket.emit('gameCancel'); hideWait(); };
socket.on('gameInvite', ({ name, icon, how }) => {
  $('gameInviteIcon').textContent = icon || '🎮';
  $('gameInviteTitle').textContent = '🎮 Game request!';
  $('gameInviteText').textContent = 'The stranger wants to play ' + name + ' with you. ' + (how || '');
  $('gameInviteModal').classList.add('open');
  pushOverlay('gameInvite');
  beep();
});
function closeInvite(){ requestCloseOverlay('gameInvite', () => $('gameInviteModal').classList.remove('open')); }
$('gameAcceptBtn').onclick = () => { socket.emit('gameRespond', { accept: true }); closeInvite(); };
$('gameDeclineBtn').onclick = () => { socket.emit('gameRespond', { accept: false }); closeInvite(); };
socket.on('gameInviteGone', () => { $('gameInviteModal').classList.remove('open'); });
socket.on('gameDeclined', () => hideWait());
socket.on('gameInviteTimeout', () => hideWait());
socket.on('gameSystem', ({ text }) => { addSys(text); });
socket.on('gameEnded', ({ text }) => {
  gameState = null; hideWait(); updatePlayerBar();
  if (text) addSys(text);
  if (currentScreen === 'gamePlayScreen' || currentScreen === 'gamesScreen') show('chatScreen', 'replace');
});
socket.on('partnerLeft', () => { gameState = null; hideWait(); updatePlayerBar(); $('gameInviteModal').classList.remove('open'); });
socket.on('matched', () => { gameState = null; pendingGame = null; lastWins = [0,0]; hideWait(); updatePlayerBar(); });

socket.on('gameStart', ({ name, icon }) => {
  hideWait(); selected = null;
  $('gameTitle').textContent = (icon || '🎮') + ' ' + name;
  $('gameRematch').style.display = 'none';
  if (currentScreen !== 'gamePlayScreen') show('gamePlayScreen');
});
$('gameRematch').onclick = () => { if (gameState) socket.emit('gameRequest', { game: gameState.type }); };
$('gameToChat').onclick = () => show('chatScreen', 'replace');
$('gameLeave').onclick = () => { socket.emit('gameLeave'); gameState = null; show('chatScreen', 'replace'); };
$('gamePlayBack').onclick = () => goBack(() => show('gamesScreen', 'replace'));

/* ---- state + header ---- */
socket.on('gameState', st => {
  gameState = st;
  $('gameTitle').textContent = st.icon + ' ' + st.name;
  $('gameScore').textContent = 'You ' + st.score[st.you] + ' — ' + st.score[1-st.you] + ' ' + oppName();
  if (st.wins) { lastWins = st.wins; $('gameWins').textContent = '🏆 ' + st.wins[0] + ' — ' + st.wins[1]; updatePlayerBar(); }
  $('gameRematch').style.display = st.over ? '' : 'none';
  let status;
  if (st.over) status = st.winner === -1 ? '🤝 Draw!' :
    (st.winner === st.you ? '🏆 You win!' : '😢 ' + oppName() + ' wins');
  else if (['ttt','memory','chess','ship','ludo','golf','soccer','cannon','sea','throw'].includes(st.type))
    status = myTurn() ? '🟢 Your turn' : '⏳ ' + oppName() + "'s turn";
  else status = st.status || 'Go!';
  if (st.type === 'chess' && st.status === 'Check!' && !st.over) status += ' — Check!';
  $('gameStatus').textContent = status;
  renderGame(st);
});

/* ---- renderers ---- */
function renderGame(st){
  const area = $('gameArea'); area.innerHTML = '';
  const s = st.s, you = st.you;
  const R = renderers[st.type];
  if (R) R(area, st, s, you);
  if (st.over) {
    const d = el('div', null, st.winner === -1 ? '🤝 Draw — rematch?' :
      (st.winner === you ? '🎉 Champion! Tap Rematch or pick another game.' : 'Good game! Rematch?'));
    d.style.cssText = 'font-weight:900;font-size:19px;text-align:center';
    area.appendChild(d);
  }
}
function gridBoard(area, cols, cells, onTap, cls){
  const b = el('div', 'board ' + (cls || ''));
  b.style.gridTemplateColumns = 'repeat(' + cols + ',1fr)';
  cells.forEach((c, i) => { const btn = el('button', null, c.text || '');
    if (c.color) btn.style.color = c.color;
    btn.disabled = !!c.disabled; btn.onclick = () => onTap(i); b.appendChild(btn); });
  area.appendChild(b); return b;
}
function canvasArena(area, draw, onPointer){
  const wrap = el('div', 'arena');
  const cv = document.createElement('canvas'); cv.width = 460; cv.height = 529;
  wrap.appendChild(cv); area.appendChild(wrap);
  draw(cv.getContext('2d'), cv.width, cv.height);
  if (onPointer) {
    const handler = e => { const r = wrap.getBoundingClientRect();
      onPointer((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); };
    wrap.addEventListener('pointerdown', handler);
    wrap.addEventListener('pointermove', e => { if (e.buttons) handler(e); });
  }
  return wrap;
}
function aimControls(area, label, onFire, fullCircle){
  const row = el('div', 'aimRow');
  row.innerHTML = '<label>Angle <input type="range" min="' + (fullCircle ? -180 : 5) + '" max="' + (fullCircle ? 180 : 85) + '" value="' + (fullCircle ? 0 : aim.angle) + '"></label>' +
    '<label>Power <input type="range" min="10" max="100" value="' + aim.power + '"></label>';
  const [a, p] = row.querySelectorAll('input');
  a.oninput = () => aim.angle = +a.value; p.oninput = () => aim.power = +p.value;
  const fire = el('button', 'btn', label); fire.disabled = !myTurn();
  fire.onclick = () => onFire(aim.angle, aim.power);
  row.appendChild(fire); area.appendChild(row);
}
const CHESS_GLYPH = { k:'♚', q:'♛', r:'♜', b:'♝', n:'♞', p:'♟' };

function bigButton(area, label, bg, disabled){
  const b = el('button','bigTap',label); b.style.minHeight='150px';
  if(bg) b.style.background=bg; b.disabled=!!disabled||gameState.over;
  b.onclick=()=>move({}); area.appendChild(b); return b;
}
function timingBar(area, startedAt, period, icon, label, disabled){
  const wrap = canvasArena(area,(ctx,W,H)=>{
    ctx.fillStyle='#fef9c3';ctx.fillRect(0,0,W,H);
    ctx.fillStyle='#22c55e';ctx.fillRect(W*0.44,H*0.18,W*0.12,H*0.5);
    ctx.fillStyle='#facc15';ctx.fillRect(W*0.34,H*0.18,W*0.10,H*0.5);ctx.fillRect(W*0.56,H*0.18,W*0.10,H*0.5);
    ctx.strokeStyle='#92400e';ctx.lineWidth=6;ctx.strokeRect(W*0.08,H*0.18,W*0.84,H*0.5);
    const t=((Date.now()-startedAt)%period)/period;
    const x=W/2+Math.sin(t*Math.PI*2)*W*0.40;
    ctx.font='72px serif';ctx.textAlign='center';ctx.fillText(icon,x,H*0.55);
    ctx.fillStyle='#111827';ctx.font='bold 25px sans-serif';
    ctx.fillText('Tap in the green centre!',W/2,H*0.82);
  });
  const cv=wrap.querySelector('canvas');
  const draw=()=>{ if(!document.body.contains(cv))return;
    const ctx=cv.getContext('2d'),W=cv.width,H=cv.height;
    ctx.fillStyle='#fef9c3';ctx.fillRect(0,0,W,H);
    ctx.fillStyle='#22c55e';ctx.fillRect(W*0.44,H*0.18,W*0.12,H*0.5);
    ctx.fillStyle='#facc15';ctx.fillRect(W*0.34,H*0.18,W*0.10,H*0.5);ctx.fillRect(W*0.56,H*0.18,W*0.10,H*0.5);
    ctx.strokeStyle='#92400e';ctx.lineWidth=6;ctx.strokeRect(W*0.08,H*0.18,W*0.84,H*0.5);
    const t=((Date.now()-startedAt)%period)/period;
    const x=W/2+Math.sin(t*Math.PI*2)*W*0.40;
    ctx.font='72px serif';ctx.textAlign='center';ctx.fillText(icon,x,H*0.55);
    ctx.fillStyle='#111827';ctx.font='bold 25px sans-serif';
    ctx.fillText('Tap in the green centre!',W/2,H*0.82);
    requestAnimationFrame(draw); };
  requestAnimationFrame(draw);
  return bigButton(area,label,'linear-gradient(150deg,#f59e0b,#ef4444)',disabled);
}
function tapRace(area, st, pos, limit, icon, label){
  const mine = st.you===0?pos:-pos, pct=50+(mine/limit)*42;
  const track=el('div');
  track.style.cssText='position:relative;width:min(92vw,440px);height:120px;background:var(--card);border:2.5px solid var(--line);border-radius:26px;overflow:hidden';
  track.innerHTML='<div style="position:absolute;left:50%;top:0;bottom:0;width:4px;background:var(--line)"></div>'+
    '<div style="position:absolute;top:50%;font-size:58px;transform:translate(-50%,-50%);left:'+pct+'%">'+icon+'</div>'+
    '<div style="position:absolute;left:10px;top:8px;font-weight:900">😎 '+oppName()+'</div>'+
    '<div style="position:absolute;right:10px;top:8px;font-weight:900">You 🙂</div>';
  area.appendChild(track);
  bigButton(area,label,'linear-gradient(150deg,#f59e0b,#ef4444)');
}
function cannonScene(area, st, s, sea){
  canvasArena(area,(ctx,W,H)=>{
    const grad=ctx.createLinearGradient(0,0,0,H);
    grad.addColorStop(0,'#bae6fd');grad.addColorStop(1,sea?'#e0f2fe':'#fef3c7');
    ctx.fillStyle=grad;ctx.fillRect(0,0,W,H);
    if(sea){ ctx.fillStyle='#0284c7';ctx.fillRect(0,H*0.80,W,H*0.20);
      ctx.font='58px serif';ctx.textAlign='center';
      ctx.fillText('⛵',s.shipX[0]*W,H*0.82);ctx.fillText('🚢',s.shipX[1]*W,H*0.82);
      ctx.font='26px serif';
      ctx.fillText('❤️'.repeat(Math.max(0,s.hp[0])),s.shipX[0]*W,H*0.68);
      ctx.fillText('❤️'.repeat(Math.max(0,s.hp[1])),s.shipX[1]*W,H*0.68);
    } else { ctx.fillStyle='#a16207';ctx.fillRect(0,H*0.84,W,H*0.16);
      ctx.font='54px serif';ctx.textAlign='center';
      ctx.fillText('🛡️',W*0.12,H*0.845);ctx.fillText('🛡️',W*0.88,H*0.845);
      ctx.font='28px serif';
      ctx.fillText('❤️'.repeat(Math.max(0,s.hp[0])),W*0.12,H*0.70);
      ctx.fillText('❤️'.repeat(Math.max(0,s.hp[1])),W*0.88,H*0.70); }
    ctx.fillStyle='#334155';ctx.font='bold 21px sans-serif';ctx.textAlign='center';
    ctx.fillText('Wind: '+(s.wind===0?'calm':(s.wind>0?'→'.repeat(s.wind):'←'.repeat(-s.wind))),W/2,38);
    ctx.fillText(st.you===0?'YOU':oppName(),sea?s.shipX[0]*W:W*0.12,H*0.94);
    ctx.fillText(st.you===1?'YOU':oppName(),sea?s.shipX[1]*W:W*0.88,H*0.94);
    if(s.shot){ctx.fillStyle='#111827';ctx.beginPath();ctx.arc(s.shot.x*W,s.shot.y*H,10,0,7);ctx.fill();}
  });
  if(myTurn()&&!s.shot)
    aimControls(area,sea?'⚓ Fire cannon!':'💥 Fire!',(angle,power)=>move({angle,power}));
}

const renderers = {
  wrestle(area,st,s){ tapRace(area,st,s.pos,12,'🤼','🤼 TAP TO PUSH!'); },
  rope(area,st,s){ tapRace(area,st,s.pos,10,'🪢','🪢 TAP TO PULL!'); },
  chicken(area,st,s){
    canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#bae6fd';ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#86efac';ctx.fillRect(0,H*0.78,W,H*0.22);
      [st.you,1-st.you].forEach((p,row)=>{
        const baseY=H*(row===0?0.68:0.34);
        ctx.fillStyle=row===0?'#fef3c7':'#e0e7ff';ctx.fillRect(0,baseY,W,8);
        ctx.font='30px serif';ctx.textAlign='left';
        ctx.fillText(row===0?'You':'😎',8,baseY-52);
        s.obstacles.forEach(ob=>{ctx.font='34px serif';ctx.textAlign='center';
          ctx.fillText('🚧',(ob/100)*W,baseY-6);});
        ctx.font='52px serif';ctx.textAlign='center';
        ctx.fillText('🐔',(s.x[p]/100)*W,baseY-10-s.y[p]*34);
        ctx.font='28px serif';ctx.fillText('🏁',W-18,baseY-8);
      });
    });
    bigButton(area,'🐔 JUMP!','linear-gradient(150deg,#facc15,#f97316)');
    area.appendChild(el('p',null,'Jump the fences — crashing slows you down!'));
  },
  spike(area,st,s){
    canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#052e16';ctx.fillRect(0,0,W,H);
      [st.you,1-st.you].forEach((p,side)=>{
        const x0=side===0?0:W/2, w=W/2;
        ctx.strokeStyle='rgba(255,255,255,.35)';ctx.lineWidth=3;
        for(let l=1;l<3;l++){ctx.beginPath();ctx.moveTo(x0+w*l/3,0);ctx.lineTo(x0+w*l/3,H);ctx.stroke();}
        ctx.fillStyle='#fff';ctx.font='bold 20px sans-serif';ctx.textAlign='center';
        ctx.fillText((side===0?'You ':'😎 ')+'❤️'.repeat(Math.max(0,s.hp[p])),x0+w/2,28);
        ctx.font='46px serif';
        ctx.fillText(side===0?'🙂':'😎',x0+w*(s.lane[p]+0.5)/3,H*0.92);
        s.spikes.filter(sp=>sp.p===p).forEach(sp=>{
          ctx.font='40px serif';ctx.fillText('🌵',x0+w*(sp.lane+0.5)/3,sp.y*H);});
      });
    });
    const row=el('div','choiceRow');
    [['⬅️',-1],['➡️',1]].forEach(([icon,dir])=>{
      const b=el('button','choiceBtn',icon);
      b.onclick=()=>move({dir});row.appendChild(b);});
    area.appendChild(row);
    area.appendChild(el('p',null,'Dodge the cactus spikes! 3 hits and you are out.'));
  },
  hammer(area,st,s){
    timingBar(area,s.startedAt,2200,'🔨','🔨 HIT!',s.shot[st.you]!=null);
    if(s.last)area.appendChild(el('p',null,'Last hit — you '+Math.round((1-s.last[st.you])*100)+
      ' pts, '+oppName()+' '+Math.round((1-s.last[1-st.you])*100)+' pts'));
  },
  flappy(area,st,s){
    const wrap=canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#7dd3fc';ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#86efac';ctx.fillRect(0,H*0.94,W,H*0.06);
      s.pipes.forEach(pipe=>{
        ctx.fillStyle='#16a34a';
        ctx.fillRect(pipe.x*W,0,W*0.11,(pipe.gap-0.17)*H);
        ctx.fillRect(pipe.x*W,(pipe.gap+0.17)*H,W*0.11,H);
        ctx.fillStyle='#15803d';
        ctx.fillRect(pipe.x*W-4,(pipe.gap-0.17)*H-18,W*0.11+8,18);
        ctx.fillRect(pipe.x*W-4,(pipe.gap+0.17)*H,W*0.11+8,18);});
      [st.you,1-st.you].forEach(p=>{
        ctx.font='46px serif';ctx.textAlign='center';
        ctx.fillText(s.alive[p]?(p===st.you?'🐤':'🐦'):'💫',W*0.16,s.y[p]*H);});
      ctx.fillStyle='#fff';ctx.font='bold 24px sans-serif';ctx.textAlign='center';
      ctx.fillText('Pipes: you '+s.pipeScore[st.you]+' — '+s.pipeScore[1-st.you]+' '+oppName(),W/2,34);
    },()=>move({}));
    wrap.style.touchAction='manipulation';
    bigButton(area,'🐤 FLAP!','linear-gradient(150deg,#38bdf8,#2563eb)');
  },
  chess(area,st,s){
    const legal=s.legal||[];
    const hints=selected!=null?legal.filter(([f])=>f===selected).map(([,t])=>t):[];
    const b=el('div','chessBoard');
    const order=st.you===0?[...Array(64).keys()]:[...Array(64).keys()].reverse();
    order.forEach(i=>{const p=s.board[i],x=i%8,y=(i/8)|0;
      const btn=el('button',((x+y)%2?'dk':'lt')+(selected===i?' sel':'')+(hints.includes(i)?' hint':''),
        p?CHESS_GLYPH[p.toLowerCase()]:'');
      btn.style.color=p&&p===p.toUpperCase()?'#fff':'#111827';
      btn.style.textShadow=p&&p===p.toUpperCase()?'0 1px 2px #000':'0 1px 1px #fff8';
      btn.onclick=()=>{if(!myTurn())return;
        if(selected!=null&&hints.includes(i)){move({from:selected,to:i});selected=null;}
        else if(p&&(p===p.toUpperCase())===(st.you===0))selected=i;
        else selected=null;
        renderGame(gameState);};
      b.appendChild(btn);});
    area.appendChild(b);
    area.appendChild(el('p',null,'Tap your piece, then a highlighted square. Basic rules: no castling/en passant.'));
  },
  golf(area,st,s){
    canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#22c55e';ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#16a34a';ctx.fillRect(0,H*0.44,W,H*0.12);
      ctx.fillStyle='#92400e';
      s.walls.forEach(w=>ctx.fillRect(w.x*W,w.y*H,w.w*W,w.h*H));
      ctx.fillStyle='#111827';ctx.beginPath();ctx.arc(s.hole.x*W,s.hole.y*H,15,0,7);ctx.fill();
      ctx.font='40px serif';ctx.textAlign='center';ctx.fillText('⛳',s.hole.x*W,s.hole.y*H-18);
      s.balls.forEach((ball,p)=>{ctx.fillStyle=p===st.you?'#fff':'#facc15';
        ctx.beginPath();ctx.arc(ball.x*W,ball.y*H,13,0,7);ctx.fill();
        ctx.strokeStyle='#111827';ctx.lineWidth=2;ctx.stroke();});
      ctx.fillStyle='#fff';ctx.font='bold 21px sans-serif';
      ctx.fillText('Strokes: you '+s.balls[st.you].strokes+' — '+s.balls[1-st.you].strokes+' '+oppName(),W/2,32);
    });
    if(myTurn()&&!s.moving)
      aimControls(area,'⛳ Putt',(angle,power)=>
        move({angle:angle*Math.PI/180,power:power/100}),true);
    area.appendChild(el('p',null,'Angle 0 = right, 90 = down. Sink it first (max 6 strokes)!'));
  },
  ship(area,st,s){
    area.appendChild(el('p',null,'🎯 Their sea — tap to shoot (hit = shoot again):'));
    gridBoard(area,6,s.shots[st.you].map(v=>({
      text:v===2?'💥':v===1?'🌊':'🟦',disabled:!!v||!myTurn()})),
      i=>move({i}),'small');
    area.appendChild(el('p',null,'🚢 Your ships:'));
    const mine=new Set(s.myShips.flat());
    gridBoard(area,6,Array.from({length:36},(_,i)=>({
      text:s.shots[1-st.you][i]===2?'💥':s.shots[1-st.you][i]===1?'🌊':mine.has(i)?'🚢':'🟦',
      disabled:true})),()=>{},'small');
    area.appendChild(el('p',null,'Ship cells left — you '+s.hp[st.you]+', '+oppName()+' '+s.hp[1-st.you]));
  },
  slap(area,st,s){
    const b=el('button','bigTap',s.phase==='go'?'✋ SLAP!':'🖐️ Wait for it…');
    b.style.background=s.phase==='go'?'linear-gradient(150deg,#22c55e,#15803d)':
      'linear-gradient(150deg,#f59e0b,#b45309)';
    b.onclick=()=>move({});area.appendChild(b);
    area.appendChild(el('p',null,'Slapping too early gives the point away! First to 3.'));
  },
  memory(area,st,s){ gridBoard(area,4,s.cards.map(c=>({
      text:c.up||c.done?c.f:'🂠',disabled:c.up||c.done||!myTurn()})),
    i=>move({i}),'small'); },
  rps(area,st,s){
    if(s.last)area.appendChild(el('div','scramble',
      {rock:'🪨',paper:'📄',scissors:'✂️'}[st.you===0?s.last.a:s.last.b]+' vs '+
      {rock:'🪨',paper:'📄',scissors:'✂️'}[st.you===0?s.last.b:s.last.a]));
    const row=el('div','choiceRow');
    [['rock','🪨'],['paper','📄'],['scissors','✂️']].forEach(([c,icon])=>{
      const b=el('button','choiceBtn',icon);
      b.disabled=!!s.choice[st.you]||st.over;
      b.onclick=()=>move({choice:c});row.appendChild(b);});
    area.appendChild(row);
    area.appendChild(el('p',null,s.choice[st.you]?'Waiting for '+oppName()+'…':'Pick one! First to 3.'));
  },
  ttt(area,st,s){ gridBoard(area,3,s.board.map(v=>({
      text:v===1?'❌':v===2?'⭕':'',disabled:!!v||!myTurn()})),
    i=>move({i})); },
  sea(area,st,s){ cannonScene(area,st,s,true); },
  ludo(area,st,s){
    const TRACK=[[1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
      [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
      [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14],
      [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6]];
    const HOME_COL=[[[1,7],[2,7],[3,7],[4,7],[5,7]],[[13,7],[12,7],[11,7],[10,7],[9,7]]];
    const BASE=[[[1.5,10.5],[3.5,10.5],[1.5,12.5],[3.5,12.5]],[[10.5,1.5],[12.5,1.5],[10.5,3.5],[12.5,3.5]]];
    const wrap=el('div');wrap.style.cssText=
      'position:relative;width:min(94vw,460px);aspect-ratio:1;background:#fff7ed;border:3px solid #92400e;border-radius:22px;overflow:hidden';
    // board cells
    for(let y=0;y<15;y++)for(let x=0;x<15;x++){
      const c=el('div');let bg='#fff';
      if(x<6&&y>8)bg='#fecaca'; else if(x>8&&y<6)bg='#bfdbfe';
      else if(x>=6&&x<=8&&y>=6&&y<=8)bg='#fde68a';
      else if(y===7&&x>=1&&x<=5)bg='#fca5a5';
      else if(y===7&&x>=9&&x<=13)bg='#93c5fd';
      else if(TRACK.some(([tx,ty])=>tx===x&&ty===y))bg='#f8fafc';
      else bg='#ffedd5';
      c.style.cssText='position:absolute;left:'+(x*100/15)+'%;top:'+(y*100/15)+
        '%;width:'+(100/15)+'%;height:'+(100/15)+'%;background:'+bg+';border:1px solid rgba(146,64,14,.18)';
      wrap.appendChild(c); }
    const centre=el('div',null,'🏠');
    centre.style.cssText='position:absolute;left:43%;top:43%;width:14%;height:14%;display:grid;place-items:center;font-size:30px';
    wrap.appendChild(centre);
    const posXY=(p,idx)=>{
      const pos=s.tokens[p][idx];
      if(pos===-1)return BASE[p][idx];
      if(pos===56)return p===0?[6.4,7]:[7.6,7];
      if(pos>=51)return HOME_COL[p][pos-51];
      return TRACK[(pos+(p===0?0:26))%52]; };
    [0,1].forEach(p=>s.tokens[p].forEach((pos,idx)=>{
      const[x,y]=posXY(p,idx);
      const movable=p===st.you&&myTurn()&&s.phase==='move'&&s.movable.includes(idx);
      const b=el('button',null,p===0?'🔴':'🔵');
      b.style.cssText='position:absolute;left:'+((x+0.5)*100/15)+'%;top:'+((y+0.5)*100/15)+
        '%;transform:translate(-50%,-50%);border:0;background:none;font-size:clamp(18px,5.5vw,27px);cursor:'+
        (movable?'pointer':'default')+';padding:0;line-height:1;z-index:2'+
        (movable?';filter:drop-shadow(0 0 6px #22c55e);animation:bob .7s ease-in-out infinite':'');
      b.disabled=!movable;
      b.onclick=()=>move({kind:'token',i:idx});
      wrap.appendChild(b); }));
    area.appendChild(wrap);
    const faces=['⚀','⚁','⚂','⚃','⚄','⚅'];
    const row=el('div','choiceRow');
    const dice=el('button','choiceBtn',s.dice?faces[s.dice-1]:'🎲');
    dice.disabled=!(myTurn()&&s.phase==='roll')||st.over;
    dice.onclick=()=>move({kind:'roll'});
    row.appendChild(dice);area.appendChild(row);
    area.appendChild(el('p',null,(st.you===0?'🔴 You · 🔵 ':'🔵 You · 🔴 ')+oppName()+
      ' · home: you '+s.tokens[st.you].filter(q=>q===56).length+'/4 — '+
      s.tokens[1-st.you].filter(q=>q===56).length+'/4'));
    if(s.message)area.appendChild(el('p',null,s.message));
    area.appendChild(el('p',null,'Roll 6 to leave base. Land on a rival to capture them (safe ⭐ squares protect). Exact roll to finish.'));
  },
  soccer(area,st,s){
    canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#16a34a';ctx.fillRect(0,0,W,H);
      ctx.strokeStyle='rgba(255,255,255,.7)';ctx.lineWidth=4;
      ctx.beginPath();ctx.moveTo(W/2,0);ctx.lineTo(W/2,H);ctx.stroke();
      ctx.beginPath();ctx.arc(W/2,H/2,58,0,7);ctx.stroke();
      ctx.strokeStyle='#92400e';ctx.lineWidth=18;ctx.strokeRect(0,0,W,H);
      [[0.02,0.03],[0.5,0.02],[0.98,0.03],[0.02,0.97],[0.5,0.98],[0.98,0.97]].forEach(([x,y])=>{
        ctx.fillStyle='#111827';ctx.beginPath();ctx.arc(x*W,y*H,24,0,7);ctx.fill();});
      const cue=s.balls[0];
      if(myTurn()&&!s.moving&&cue&&!cue.potted){
        const a=aim.angle*Math.PI/180;
        ctx.strokeStyle='rgba(255,255,255,.8)';ctx.setLineDash([6,8]);ctx.lineWidth=3;
        ctx.beginPath();ctx.moveTo(cue.x*W,cue.y*H);
        ctx.lineTo(cue.x*W+Math.cos(a)*190,cue.y*H+Math.sin(a)*190);ctx.stroke();ctx.setLineDash([]); }
      s.balls.forEach(b=>{if(b.potted)return;
        ctx.font='30px serif';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillText(b.cue?'⚪':'⚽',b.x*W,b.y*H);
        if(!b.cue){ctx.fillStyle=b.color;ctx.beginPath();
          ctx.arc(b.x*W+11,b.y*H-11,6,0,7);ctx.fill();} });
    });
    if(myTurn()&&!s.moving)
      aimControls(area,'⚽ Shoot',(angle,power)=>
        move({angle:angle*Math.PI/180,power:power/100}),true);
    area.appendChild(el('p',null,'Angle 0 = right, 90 = down. Pot a ball to shoot again.'));
  },
  darts(area,st,s){
    const draw=(ctx,W,H)=>{
      ctx.fillStyle='#1f2937';ctx.fillRect(0,0,W,H);
      [['#f8fafc',170],['#111827',140],['#f8fafc',108],['#ef4444',76],['#22c55e',46],['#facc15',20]]
        .forEach(([c,r])=>{ctx.beginPath();ctx.arc(W/2,H*0.44,r,0,7);ctx.fillStyle=c;ctx.fill();});
      const t=(Date.now()-s.startedAt)/1000;
      const x=W/2+Math.sin(t*2.6)*W*0.34,y=H*0.44+Math.cos(t*3.7)*H*0.30;
      ctx.strokeStyle='#38bdf8';ctx.lineWidth=5;
      ctx.beginPath();ctx.arc(x,y,24,0,7);ctx.stroke();
      ctx.beginPath();ctx.moveTo(x-36,y);ctx.lineTo(x+36,y);ctx.moveTo(x,y-36);ctx.lineTo(x,y+36);ctx.stroke();
      ctx.fillStyle='#fff';ctx.font='bold 23px sans-serif';ctx.textAlign='center';
      ctx.fillText('Darts left: you '+(3-s.throws[st.you])+' — '+(3-s.throws[1-st.you])+' '+oppName(),W/2,H*0.86);
    };
    const wrap=canvasArena(area,draw);const cv=wrap.querySelector('canvas');
    const loop=()=>{if(!document.body.contains(cv))return;
      draw(cv.getContext('2d'),cv.width,cv.height);requestAnimationFrame(loop);};
    requestAnimationFrame(loop);
    bigButton(area,'🎯 THROW!','linear-gradient(150deg,#ef4444,#991b1b)',s.dart[st.you]!=null);
    if(s.last)area.appendChild(el('p',null,'Last darts — you '+s.last[st.you]+' pts, '+oppName()+' '+s.last[1-st.you]+' pts'));
  },
  cannon(area,st,s){ cannonScene(area,st,s,false); },
  archery(area,st,s){
    timingBar(area,s.startedAt,2400,'🏹','🏹 Shoot!',s.shot[st.you]!=null);
    if(s.last)area.appendChild(el('p',null,'Last round — you '+Math.round((1-s.last[st.you])*100)+
      ' pts, '+oppName()+' '+Math.round((1-s.last[1-st.you])*100)+' pts'));
  },
  stack(area,st,s){
    const draw=(ctx,W,H)=>{
      ctx.fillStyle='#bae6fd';ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#86efac';ctx.fillRect(0,H*0.90,W,H*0.10);
      [st.you,1-st.you].forEach((p,side)=>{
        const cx=side===0?W*0.27:W*0.73;
        ctx.fillStyle='#334155';ctx.font='bold 21px sans-serif';ctx.textAlign='center';
        ctx.fillText((side===0?'You ':'😎 ')+s.height[p]+'/8',cx,34);
        for(let i=0;i<s.height[p];i++){ctx.font='42px serif';
          ctx.fillText(s.animals[i%s.animals.length],cx,H*0.88-i*40);}
        const t=((Date.now()-s.startedAt[p])%1800)/1800;
        const x=cx+Math.sin(t*Math.PI*2)*W*0.17;
        const y=H*0.88-s.height[p]*40-58;
        ctx.strokeStyle='#64748b';ctx.lineWidth=3;
        ctx.beginPath();ctx.moveTo(cx,44);ctx.lineTo(x,y-24);ctx.stroke();
        ctx.font='44px serif';
        ctx.fillText(s.animals[s.height[p]%s.animals.length],x,y);
      });
    };
    const wrap=canvasArena(area,draw);const cv=wrap.querySelector('canvas');
    const loop=()=>{if(!document.body.contains(cv))return;
      draw(cv.getContext('2d'),cv.width,cv.height);requestAnimationFrame(loop);};
    requestAnimationFrame(loop);
    bigButton(area,'🦒 DROP!','linear-gradient(150deg,#22c55e,#15803d)');
    area.appendChild(el('p',null,'Drop when your animal is centred over the tower. Wild drops topple one off!'));
  },
  throw(area,st,s){
    canvasArena(area,(ctx,W,H)=>{
      const grad=ctx.createLinearGradient(0,0,0,H);
      grad.addColorStop(0,'#bae6fd');grad.addColorStop(1,'#fef3c7');
      ctx.fillStyle=grad;ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#86efac';ctx.fillRect(0,H*0.82,W,H*0.18);
      ctx.font='54px serif';ctx.textAlign='center';
      ctx.fillText(st.you===0?'🙂':'😎',W*0.14,H*0.82);
      ctx.fillText('🥎',W*0.20,H*0.68);
      for(let d=20;d<=100;d+=20){const x=W*0.16+(d/110)*W*0.78;
        ctx.strokeStyle='rgba(255,255,255,.85)';ctx.lineWidth=3;
        ctx.beginPath();ctx.moveTo(x,H*0.82);ctx.lineTo(x,H*0.90);ctx.stroke();
        ctx.fillStyle='#334155';ctx.font='bold 17px sans-serif';ctx.fillText(d+'m',x,H*0.95);}
      if(s.last){const x=W*0.16+(Math.min(110,s.last.dist)/110)*W*0.78;
        ctx.font='34px serif';ctx.fillText('🥎',x,H*0.80);}
      ctx.fillStyle='#334155';ctx.font='bold 21px sans-serif';
      ctx.fillText('Wind: '+(s.wind===0?'calm':(s.wind>0?'→'.repeat(s.wind):'←'.repeat(-s.wind))),W/2,38);
    });
    if(myTurn())aimControls(area,'🥎 Throw!',(angle,power)=>move({angle,power}));
    area.appendChild(el('p',null,'Your throws: '+(s.throws[st.you].join('m, ')||'—')+
      ' · '+oppName()+': '+(s.throws[1-st.you].join('m, ')||'—')));
  },
  crash(area,st,s){
    const wrap=canvasArena(area,(ctx,W,H)=>{
      ctx.fillStyle='#374151';ctx.fillRect(0,0,W,H);
      ctx.strokeStyle='rgba(255,255,255,.5)';ctx.setLineDash([16,18]);ctx.lineWidth=5;
      ctx.strokeRect(24,24,W-48,H-48);ctx.setLineDash([]);
      ctx.beginPath();ctx.arc(W/2,H/2,66,0,7);ctx.stroke();
      s.cars.forEach((car,p)=>{
        ctx.save();ctx.translate(car.x*W,car.y*H);ctx.rotate(car.angle);
        ctx.font='54px serif';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillText(p===st.you?'🚙':'🚗',0,0);ctx.restore();
        ctx.fillStyle='#fff';ctx.font='bold 19px sans-serif';ctx.textAlign='center';
        ctx.fillText((p===st.you?'You ':'😎 ')+'❤️'.repeat(Math.max(0,car.hp)),car.x*W,car.y*H-46);
      });
    },(x,y)=>{
      const me=s.cars[st.you];
      move({angle:Math.atan2(y-me.y,x-me.x)});
    });
    const pad=el('div','pad');
    [['',null],['⬆️',-Math.PI/2],['',null],['⬅️',Math.PI],['⬇️',Math.PI/2],['➡️',0]]
      .forEach(([icon,ang])=>{const b=el('button',null,icon);
        if(ang!=null)b.onclick=()=>move({angle:ang});else b.style.visibility='hidden';
        pad.appendChild(b);});
    area.appendChild(pad);
    area.appendChild(el('p',null,'Tap the arena or arrows to steer — ram them fast to damage!'));
  },
};
})();
