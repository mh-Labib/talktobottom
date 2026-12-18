// Kotha mini-games — ORIGINAL code/design. Server-authoritative 2-player
// games between the two people in a chat (or vs labelled Kotha Bot).
// Catalog is exactly Labib's requested list; no assets/art/code copied.
'use strict';

const CATALOG = [
  { id:'wrestle', name:'Wrestle', icon:'🤼', tag:'Tap race', hue:8, how:'Tap fast to push them out of the ring!' },
  { id:'chicken', name:'Chicken Jump', icon:'🐔', tag:'Race', hue:42, how:'Tap to jump the fences. First chicken home wins!' },
  { id:'spike', name:'Spike Attacks', icon:'🌵', tag:'Dodge', hue:130, how:'Move between lanes and dodge the falling spikes!' },
  { id:'hammer', name:'Hammer Hit', icon:'🔨', tag:'Timing', hue:24, how:'Hit when the hammer is centred. First to 3!' },
  { id:'flappy', name:'Flappy Jump', icon:'🐤', tag:'Race', hue:195, how:'Tap to flap through the pipes. First to 2 rounds!' },
  { id:'chess', name:'Chess', icon:'♞', tag:'Board', hue:32, how:'Classic chess (basic rules).' },
  { id:'golf', name:'Mini Golf', icon:'⛳', tag:'Aim', hue:145, how:'Aim and putt. Sink your ball first!' },
  { id:'ship', name:'Ship Battle', icon:'🚢', tag:'Board', hue:210, how:'Find and sink all their hidden ships!' },
  { id:'slap', name:'Hand Slap', icon:'✋', tag:'Speed', hue:350, how:'Wait for the signal, then SLAP first!' },
  { id:'memory', name:'Memory', icon:'🃏', tag:'Brain', hue:280, how:'Find the matching pairs.' },
  { id:'rps', name:'Rock Paper Scissors', icon:'✂️', tag:'Quick', hue:160, how:'First to 3 rounds.' },
  { id:'rope', name:'Pull the Rope', icon:'🪢', tag:'Tap race', hue:24, how:'Tap fast to pull the rope to your side!' },
  { id:'ttt', name:'Tic Tac Toe', icon:'❌', tag:'Board', hue:199, how:'Three in a row wins.' },
  { id:'sea', name:'Sea Battle', icon:'⚓', tag:'Aim', hue:190, how:'Cannon their ship on the sea. 3 hits!' },
  { id:'ludo', name:'Ludo', icon:'🎲', tag:'Board', hue:265, how:'Roll 6 to leave base, capture rivals, bring all 4 home!' },
  { id:'soccer', name:'Soccer Pool', icon:'⚽', tag:'Aim', hue:150, how:'Pot more soccer balls than them.' },
  { id:'darts', name:'Darts', icon:'🎯', tag:'Timing', hue:0, how:'Throw when the crosshair is centred. 3 darts each!' },
  { id:'cannon', name:'Cannon Duel', icon:'💥', tag:'Aim', hue:28, how:'Aim, power, fire! 3 hits.' },
  { id:'archery', name:'Archery', icon:'🏹', tag:'Aim', hue:120, how:'Shoot when the target centres.' },
  { id:'stack', name:'Animal Stacks', icon:'🦒', tag:'Timing', hue:95, how:'Drop animals when centred. First stack of 8!' },
  { id:'throw', name:'Throw', icon:'🥎', tag:'Aim', hue:55, how:'Angle + power: throw farthest. 3 throws each!' },
  { id:'crash', name:'Crash It', icon:'🚗', tag:'Arcade', hue:220, how:'Steer and ram their car. Wreck them first!' },
];
const byId = Object.fromEntries(CATALOG.map(g => [g.id, g]));
const REALTIME = new Set(['chicken','spike','flappy','golf','sea','soccer','cannon','crash','slap']);
const TURN_GAMES = new Set(['chess','memory','ttt','ship','ludo','golf','soccer','cannon','sea','throw']);
const rnd = n => Math.floor(Math.random() * n);
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ANIMALS = ['🐶','🐱','🐰','🦊','🐼','🐸','🦁','🐵','🐷','🦒'];

function createGame(type) {
  const g = { type, name: byId[type].name, icon: byId[type].icon, turn: 0, score: [0,0],
              winner: null, over: false, status: '', round: 1, s: {} };
  const s = g.s;
  switch (type) {
    case 'wrestle': s.pos = 0; break;
    case 'chicken': chickenReset(g); break;
    case 'spike': s.lane=[1,1]; s.hp=[3,3]; s.spikes=[]; s.seq=0; s.spawnAt=0; break;
    case 'hammer': s.shot=[null,null]; s.startedAt=Date.now(); s.last=null; break;
    case 'flappy': flappyReset(g); break;
    case 'chess': s.board = chessStart(); break;
    case 'golf': golfReset(g); break;
    case 'ship': s.ships=[placeShips(),placeShips()]; s.shots=[Array(36).fill(0),Array(36).fill(0)];
      s.hp=s.ships.map(sh=>sh.flat().length); s.last=null; break;
    case 'slap': newSlap(g); break;
    case 'memory': { const faces=['🍎','🍌','🍇','🍓','🍍','🥝'];
      s.cards=shuffle([...faces,...faces]).map(f=>({f,up:false,done:false})); s.open=[]; break; }
    case 'rps': s.choice=[null,null]; s.last=null; break;
    case 'rope': s.pos=0; break;
    case 'ttt': s.board=Array(9).fill(0); break;
    case 'sea': s.hp=[3,3]; s.shipX=[0.16,0.84]; s.shot=null; s.wind=rnd(5)-2; break;
    case 'ludo': s.tokens=[[-1,-1,-1,-1],[-1,-1,-1,-1]]; s.dice=null; s.phase='roll';
      s.movable=[]; s.message='Roll the dice!'; break;
    case 'soccer': soccerReset(g); break;
    case 'darts': s.dart=[null,null]; s.throws=[0,0]; s.startedAt=Date.now(); s.last=null; break;
    case 'cannon': s.hp=[3,3]; s.shot=null; s.wind=rnd(5)-2; break;
    case 'archery': s.shot=[null,null]; s.startedAt=Date.now(); s.last=null; break;
    case 'stack': s.height=[0,0]; s.startedAt=[Date.now(),Date.now()]; s.last=[null,null]; break;
    case 'throw': s.throws=[[],[]]; s.wind=rnd(5)-2; s.last=null; break;
    case 'crash': crashReset(g); break;
  }
  g.status = statusFor(g);
  return g;
}
function statusFor(g) {
  if (g.over) return g.winner === -1 ? 'Draw!' : 'Game over';
  if (TURN_GAMES.has(g.type)) return 'Turn: player ' + (g.turn + 1);
  return 'Go!';
}
function finish(g, winner) { g.over=true; g.winner=winner; g.status=statusFor(g); }
function point(g,p,target){ g.score[p]++; if(g.score[p]>=target) finish(g,p); return g.over; }

function chickenReset(g){ const s=g.s; s.x=[0,0]; s.y=[0,0]; s.vy=[0,0]; s.slow=[0,0];
  s.obstacles=[14,28,42,56,70,84]; s.finish=100; }
function flappyReset(g){ const s=g.s; s.y=[0.5,0.5]; s.vy=[0,0]; s.alive=[true,true];
  s.pipes=[{x:1.05,gap:0.35+rnd(30)/100,passed:[false,false]}]; s.pipeScore=[0,0]; }
function golfReset(g){ const s=g.s; s.hole={x:0.86,y:0.5};
  s.balls=[0,1].map(()=>({x:0.12,y:0.5,vx:0,vy:0,strokes:0,done:false}));
  s.walls=[{x:0.42,y:0.08,w:0.035,h:0.34},{x:0.62,y:0.58,w:0.035,h:0.34}]; s.moving=false; }
function placeShips(){ const cells=[], used=new Set();
  for(const len of [3,2,2]){ let placed=null;
    for(let tries=0;tries<300&&!placed;tries++){ const horiz=Math.random()<0.5;
      const x=rnd(horiz?7-len:6), y=rnd(horiz?6:7-len), cand=[];
      for(let k=0;k<len;k++) cand.push((y+(horiz?0:k))*6+(x+(horiz?k:0)));
      if(cand.every(c=>!used.has(c))) placed=cand; }
    placed.forEach(c=>used.add(c)); cells.push(placed); }
  return cells; }
function newSlap(g){ g.s.phase='wait'; g.s.goAt=Date.now()+1200+rnd(2800); g.s.tapped=[false,false]; }
function soccerReset(g){ const s=g.s; s.balls=[{x:0.25,y:0.5,vx:0,vy:0,cue:true}];
  const cols=['#ef4444','#f59e0b','#3b82f6','#a855f7','#22c55e','#ec4899']; let n=0;
  for(let r=0;r<3;r++) for(let k=0;k<=r;k++)
    s.balls.push({x:0.68+r*0.045,y:0.5+(k-r/2)*0.075,vx:0,vy:0,color:cols[n++],owner:null});
  s.moving=false; s.pottedThisShot=[]; }
function crashReset(g){ g.s.cars=[
  {x:0.2,y:0.5,vx:0,vy:0,angle:0,hp:5,cool:0},
  {x:0.8,y:0.5,vx:0,vy:0,angle:Math.PI,hp:5,cool:0}]; }

/* ---------------- chess ---------------- */
function chessStart(){ const back=['r','n','b','q','k','b','n','r'], b=Array(64).fill('');
  back.forEach((p,i)=>{ b[i]=p; b[56+i]=p.toUpperCase(); b[8+i]='p'; b[48+i]='P'; }); return b; }
const isWhite=p=>p&&p===p.toUpperCase();
function chessMoves(board,i,ignoreCheck){ const p=board[i]; if(!p)return[];
  const white=isWhite(p),x=i%8,y=(i/8)|0,out=[];
  const inside=(nx,ny)=>nx>=0&&nx<8&&ny>=0&&ny<8;
  const canLand=(nx,ny)=>{if(!inside(nx,ny))return false;const q=board[ny*8+nx];return !q||isWhite(q)!==white;};
  const slide=dirs=>{for(const[dx,dy]of dirs){let nx=x+dx,ny=y+dy;
    while(inside(nx,ny)){const q=board[ny*8+nx];
      if(!q)out.push(ny*8+nx); else{if(isWhite(q)!==white)out.push(ny*8+nx);break;}
      nx+=dx;ny+=dy;}}};
  const t=p.toLowerCase();
  if(t==='p'){const dir=white?-1:1,startRow=white?6:1;
    if(inside(x,y+dir)&&!board[(y+dir)*8+x]){out.push((y+dir)*8+x);
      if(y===startRow&&!board[(y+2*dir)*8+x])out.push((y+2*dir)*8+x);}
    for(const dx of[-1,1]){const nx=x+dx,ny=y+dir;
      if(inside(nx,ny)&&board[ny*8+nx]&&isWhite(board[ny*8+nx])!==white)out.push(ny*8+nx);}
  }else if(t==='n'){for(const[dx,dy]of[[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]])
      if(canLand(x+dx,y+dy))out.push((y+dy)*8+x+dx);
  }else if(t==='k'){for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)
      if((dx||dy)&&canLand(x+dx,y+dy))out.push((y+dy)*8+x+dx);
  }else if(t==='b')slide([[1,1],[1,-1],[-1,1],[-1,-1]]);
  else if(t==='r')slide([[1,0],[-1,0],[0,1],[0,-1]]);
  else if(t==='q')slide([[1,1],[1,-1],[-1,1],[-1,-1],[1,0],[-1,0],[0,1],[0,-1]]);
  if(ignoreCheck)return out;
  return out.filter(to=>{const nb=[...board];nb[to]=nb[i];nb[i]='';return !inCheck(nb,white);}); }
function inCheck(board,white){ const k=board.indexOf(white?'K':'k'); if(k<0)return true;
  for(let i=0;i<64;i++){const p=board[i];
    if(p&&isWhite(p)!==white&&chessMoves(board,i,true).includes(k))return true;} return false; }
function chessLegal(board,white){ const all=[];
  for(let i=0;i<64;i++) if(board[i]&&isWhite(board[i])===white)
    for(const to of chessMoves(board,i)) all.push([i,to]); return all; }

/* ---------------- ludo ---------------- */
// token pos: -1 base, 0..50 main track (relative), 51..55 home column, 56 home
const LUDO_OFFSET=[0,26], LUDO_SAFE=new Set([0,8,13,21,26,34,39,47]);
const ludoAbs=(p,pos)=> pos>=0&&pos<=50 ? (pos+LUDO_OFFSET[p])%52 : -1;
function ludoMovable(g,p,dice){ return g.s.tokens[p].map((pos,i)=>{
    if(pos===56) return null;
    if(pos===-1) return dice===6?i:null;
    return pos+dice<=56?i:null; }).filter(v=>v!=null); }
function ludoApply(g,p,idx){ const s=g.s,dice=s.dice,pos=s.tokens[p][idx];
  let extra=dice===6, captured=false;
  s.tokens[p][idx]= pos===-1?0:pos+dice;
  const np=s.tokens[p][idx];
  if(np===56) extra=true;
  const abs=ludoAbs(p,np);
  if(abs>=0&&!LUDO_SAFE.has(abs)){ const o=1-p;
    s.tokens[o]=s.tokens[o].map(q=> ludoAbs(o,q)===abs ? (captured=true,-1) : q); }
  if(captured) extra=true;
  g.score[p]=s.tokens[p].filter(q=>q===56).length;
  s.dice=null; s.phase='roll'; s.movable=[];
  s.message=captured?'Capture! Roll again.':(np===56?'Token home! Roll again.':(extra?'Six! Roll again.':''));
  if(g.score[p]>=4){ finish(g,p); return; }
  if(!extra) g.turn=1-p; }

/* ---------------- moves ---------------- */
function timingShot(g,p,period){ // distance from centre 0..1 at tap time
  const t=((Date.now()-g.s.startedAt)%period)/period;
  return Math.abs(Math.sin(t*Math.PI*2)); }
function applyMove(g,p,m){
  if(g.over||!m||typeof m!=='object') return false;
  const s=g.s, other=1-p;
  if(TURN_GAMES.has(g.type)&&g.turn!==p) return false;
  switch(g.type){
    case 'wrestle': s.pos+=p===0?1:-1; if(Math.abs(s.pos)>=12){g.score[p]++;finish(g,p);} break;
    case 'rope': s.pos+=p===0?1:-1; if(Math.abs(s.pos)>=10){g.score[p]++;finish(g,p);} break;
    case 'chicken': if(s.y[p]===0) s.vy[p]=2.6; break;
    case 'spike': { const lane=m.lane!=null?clamp(m.lane|0,0,2):clamp(s.lane[p]+(m.dir|0),0,2);
      if(lane===s.lane[p]) return false; s.lane[p]=lane; break; }
    case 'hammer': { if(s.shot[p]!=null)return false; s.shot[p]=timingShot(g,p,2200);
      if(s.shot[0]!=null&&s.shot[1]!=null){s.last=[...s.shot];const[a,b]=s.shot;s.shot=[null,null];
        s.startedAt=Date.now();g.round++;if(Math.abs(a-b)>0.001)point(g,a<b?0:1,3);} break; }
    case 'flappy': if(s.alive[p]) s.vy[p]=-0.021; break;
    case 'chess': { const from=m.from|0,to=m.to|0,piece=s.board[from];
      if(!piece||isWhite(piece)!==(p===0))return false;
      if(!chessMoves(s.board,from).includes(to))return false;
      s.board[to]=piece;s.board[from]='';
      if(piece==='P'&&to<8)s.board[to]='Q'; if(piece==='p'&&to>=56)s.board[to]='q';
      g.turn=other; const legal=chessLegal(s.board,other===0);
      if(!legal.length){ if(inCheck(s.board,other===0)){g.score[p]++;finish(g,p);} else finish(g,-1); }
      else g.status=inCheck(s.board,other===0)?'Check!':statusFor(g);
      return true; }
    case 'golf': { if(s.moving)return false; const ball=s.balls[p]; if(ball.done)return false;
      const ang=Number(m.angle)||0,power=clamp(Number(m.power)||0.5,0.05,1);
      ball.vx=Math.cos(ang)*0.018*power; ball.vy=Math.sin(ang)*0.018*power;
      ball.strokes++; s.moving=true; break; }
    case 'ship': { const i=m.i|0; if(i<0||i>35||s.shots[p][i])return false;
      const hit=s.ships[other].flat().includes(i);
      s.shots[p][i]=hit?2:1; s.last={p,i,hit};
      if(hit){ s.hp[other]--; g.score[p]++;
        if(s.hp[other]<=0){finish(g,p);break;} }
      else g.turn=other; break; }
    case 'slap': { if(s.tapped[p])return false; s.tapped[p]=true;
      if(s.phase==='wait'){s.phase='done';if(!point(g,other,3)){g.round++;newSlap(g);}}
      else if(s.phase==='go'){s.phase='done';if(!point(g,p,3)){g.round++;newSlap(g);}}
      break; }
    case 'memory': { const i=m.i|0,card=s.cards[i]; if(!card||card.done||card.up)return false;
      if(s.open.length>=2){s.open.forEach(j=>{if(!s.cards[j].done)s.cards[j].up=false;});s.open=[];}
      card.up=true;s.open.push(i);
      if(s.open.length===2){const[a,b]=s.open;
        if(s.cards[a].f===s.cards[b].f){s.cards[a].done=s.cards[b].done=true;s.open=[];g.score[p]++;
          if(s.cards.every(c=>c.done))finish(g,g.score[0]===g.score[1]?-1:(g.score[0]>g.score[1]?0:1));}
        else g.turn=other;}
      break; }
    case 'rps': { if(!['rock','paper','scissors'].includes(m.choice)||s.choice[p])return false;
      s.choice[p]=m.choice;
      if(s.choice[0]&&s.choice[1]){const[a,b]=s.choice;
        const beats={rock:'scissors',paper:'rock',scissors:'paper'};
        s.last={a,b};s.choice=[null,null];g.round++;
        if(a!==b)point(g,beats[a]===b?0:1,3);} break; }
    case 'ttt': { const i=m.i|0; if(i<0||i>8||s.board[i])return false; s.board[i]=p+1;
      const L=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
      if(L.some(l=>l.every(j=>s.board[j]===p+1))){g.score[p]++;finish(g,p);}
      else if(s.board.every(v=>v))finish(g,-1); else g.turn=other; break; }
    case 'sea': { if(s.shot)return false;
      const ang=clamp(Number(m.angle)||45,5,85)*Math.PI/180,power=clamp(Number(m.power)||50,10,100)/100;
      const dir=p===0?1:-1;
      s.shot={x:s.shipX[p],y:0.74,vx:dir*Math.cos(ang)*0.035*power,vy:-Math.sin(ang)*0.035*power,by:p};
      break; }
    case 'ludo': { if(m.kind==='roll'){ if(s.phase!=='roll')return false;
        s.dice=1+rnd(6); s.movable=ludoMovable(g,p,s.dice); s.phase='move';
        s.message='Rolled '+s.dice+(s.movable.length?' — pick a token!':' — no move possible.');
        if(!s.movable){ if(s.dice!==6)g.turn=other; s.dice=null; s.phase='roll'; }
        break; }
      if(m.kind==='token'){ if(s.phase!=='move')return false; const idx=m.i|0;
        if(!s.movable.includes(idx))return false; ludoApply(g,p,idx); break; }
      return false; }
    case 'soccer': { if(s.moving)return false; const cue=s.balls[0];
      if(!cue||cue.potted)return false;
      const ang=Number(m.angle)||0,power=clamp(Number(m.power)||0.5,0.05,1);
      cue.vx=Math.cos(ang)*0.02*power; cue.vy=Math.sin(ang)*0.02*power;
      s.moving=true;s.pottedThisShot=[]; break; }
    case 'darts': { if(s.dart[p]!=null||s.throws[p]>=3)return false;
      const t=(Date.now()-s.startedAt)/1000;
      const dx=Math.sin(t*2.6),dy=Math.cos(t*3.7),dist=Math.hypot(dx,dy)/Math.SQRT2;
      const pts=dist<0.12?50:dist<0.3?25:dist<0.5?15:dist<0.75?10:5;
      s.dart[p]={x:dx,y:dy,pts}; s.throws[p]++; g.score[p]+=pts;
      if(s.dart[0]&&s.dart[1]){s.last=[s.dart[0].pts,s.dart[1].pts];s.dart=[null,null];
        s.startedAt=Date.now();g.round++;
        if(s.throws[0]>=3&&s.throws[1]>=3)
          finish(g,g.score[0]===g.score[1]?-1:(g.score[0]>g.score[1]?0:1));}
      break; }
    case 'cannon': { if(s.shot)return false;
      const ang=clamp(Number(m.angle)||45,5,85)*Math.PI/180,power=clamp(Number(m.power)||50,10,100)/100;
      const dir=p===0?1:-1,x0=p===0?0.12:0.88;
      s.shot={x:x0,y:0.78,vx:dir*Math.cos(ang)*0.035*power,vy:-Math.sin(ang)*0.035*power,by:p};
      break; }
    case 'archery': { if(s.shot[p]!=null)return false; s.shot[p]=timingShot(g,p,2400);
      if(s.shot[0]!=null&&s.shot[1]!=null){s.last=[...s.shot];const[a,b]=s.shot;s.shot=[null,null];
        s.startedAt=Date.now();g.round++;if(Math.abs(a-b)>0.001)point(g,a<b?0:1,3);} break; }
    case 'stack': { if(Date.now()-s.startedAt[p]<450)return false;
      const t=((Date.now()-s.startedAt[p])%1800)/1800;
      const pos=Math.sin(t*Math.PI*2), err=Math.abs(pos); s.last[p]=err;
      s.startedAt[p]=Date.now();
      if(err<0.34){ s.height[p]++; g.score[p]=s.height[p];
        if(s.height[p]>=8)finish(g,p); }
      else if(err>0.82&&s.height[p]>0){ s.height[p]--; g.score[p]=s.height[p]; }
      break; }
    case 'throw': { if(s.throws[p].length>=3)return false;
      const ang=clamp(Number(m.angle)||45,5,85),power=clamp(Number(m.power)||50,10,100);
      const rad=ang*Math.PI/180;
      const dist=Math.max(1,Math.round((Math.sin(2*rad)*power*0.9)+s.wind*2+(Math.random()*4-2)));
      s.throws[p].push(dist); s.last={p,dist,angle:ang,power};
      g.score[p]=s.throws[p].reduce((a,b)=>a+b,0);
      s.wind=rnd(5)-2;
      if(s.throws[0].length>=3&&s.throws[1].length>=3)
        finish(g,g.score[0]===g.score[1]?-1:(g.score[0]>g.score[1]?0:1));
      else g.turn=other; break; }
    case 'crash': { const car=s.cars[p];
      const ang=Number(m.angle); if(!Number.isFinite(ang))return false;
      car.angle=ang; car.vx+=Math.cos(ang)*0.006; car.vy+=Math.sin(ang)*0.006;
      const sp=Math.hypot(car.vx,car.vy); if(sp>0.02){car.vx*=0.02/sp;car.vy*=0.02/sp;}
      return false; } // tick broadcasts
    default: return false;
  }
  if(!g.over&&g.type!=='chess') g.status=statusFor(g);
  return true;
}

/* ---------------- realtime tick (server calls ~every 40ms) ---------------- */
function tick(g,now){
  if(g.over) return false;
  const s=g.s;
  switch(g.type){
    case 'slap': if(s.phase==='wait'&&now>=s.goAt){s.phase='go';return true;} return false;
    case 'chicken': { let changed=false;
      for(let p=0;p<2;p++){ const speed=s.slow[p]>0?0.09:0.22; if(s.slow[p]>0)s.slow[p]--;
        s.x[p]+=speed; changed=true;
        if(s.y[p]>0||s.vy[p]>0){ s.y[p]+=s.vy[p]*0.14; s.vy[p]-=0.55;
          if(s.y[p]<=0){s.y[p]=0;s.vy[p]=0;} }
        for(const ob of s.obstacles)
          if(Math.abs(s.x[p]-ob)<0.7&&s.y[p]<0.55&&s.slow[p]===0) s.slow[p]=22;
        if(s.x[p]>=s.finish&&!g.over){ g.score[p]++; finish(g,p); } }
      return changed; }
    case 'spike': { let changed=false;
      if(now>=s.spawnAt){ s.spawnAt=now+750;
        for(let p=0;p<2;p++) s.spikes.push({id:++s.seq,p,lane:rnd(3),y:-0.05});
        changed=true; }
      for(const sp of s.spikes){ sp.y+=0.022; changed=true;
        if(!sp.hit&&sp.y>0.82&&sp.y<0.98&&s.lane[sp.p]===sp.lane){ sp.hit=true; s.hp[sp.p]--;
          if(s.hp[sp.p]<=0&&!g.over){ g.score[1-sp.p]++; finish(g,1-sp.p); } }
        if(!sp.counted&&sp.y>=1){ sp.counted=true; if(!sp.hit)g.score[sp.p]++; } }
      s.spikes=s.spikes.filter(sp=>sp.y<1.08);
      return changed; }
    case 'flappy': { for(let p=0;p<2;p++) if(s.alive[p]){
        s.vy[p]+=0.0016; s.y[p]+=s.vy[p];
        if(s.y[p]<0.03||s.y[p]>0.97) s.alive[p]=false; }
      for(const pipe of s.pipes){ pipe.x-=0.006;
        for(let p=0;p<2;p++){ if(!s.alive[p])continue;
          if(pipe.x<0.22&&pipe.x>0.10&&Math.abs(s.y[p]-pipe.gap)>0.17) s.alive[p]=false;
          if(!pipe.passed[p]&&pipe.x<=0.10){pipe.passed[p]=true;s.pipeScore[p]++;} } }
      if(!s.pipes.length||s.pipes[s.pipes.length-1].x<0.62)
        s.pipes.push({x:1.08,gap:0.28+rnd(44)/100,passed:[false,false]});
      s.pipes=s.pipes.filter(pipe=>pipe.x>-0.15);
      if(!s.alive[0]||!s.alive[1]){
        let w=-1;
        if(s.alive[0]!==s.alive[1]) w=s.alive[0]?0:1;
        else if(s.pipeScore[0]!==s.pipeScore[1]) w=s.pipeScore[0]>s.pipeScore[1]?0:1;
        if(w<0){ g.round++; flappyReset(g); }
        else if(!point(g,w,2)){ g.round++; flappyReset(g); } }
      return true; }
    case 'golf': { if(!s.moving)return false; const ball=s.balls[g.turn];
      ball.x+=ball.vx; ball.y+=ball.vy; ball.vx*=0.975; ball.vy*=0.975;
      if(ball.x<0.035||ball.x>0.965)ball.vx*=-0.8;
      if(ball.y<0.05||ball.y>0.95)ball.vy*=-0.8;
      ball.x=clamp(ball.x,0.035,0.965); ball.y=clamp(ball.y,0.05,0.95);
      for(const w of s.walls)
        if(ball.x>w.x&&ball.x<w.x+w.w&&ball.y>w.y&&ball.y<w.y+w.h){ ball.vx*=-0.8; ball.x+=ball.vx*2; }
      const speed=Math.hypot(ball.vx,ball.vy);
      if(Math.hypot(ball.x-s.hole.x,(ball.y-s.hole.y)*1.4)<0.035&&speed<0.012){
        ball.done=true; ball.x=s.hole.x; ball.y=s.hole.y; s.moving=false;
        g.score[g.turn]=Math.max(1,7-ball.strokes); finish(g,g.turn); return true; }
      if(speed<0.0006){ ball.vx=ball.vy=0; s.moving=false;
        if(s.balls.every(b=>b.strokes>=6)){
          const d=s.balls.map(b=>Math.hypot(b.x-s.hole.x,b.y-s.hole.y));
          finish(g,d[0]===d[1]?-1:(d[0]<d[1]?0:1)); }
        else g.turn=1-g.turn; g.status=statusFor(g); }
      return true; }
    case 'sea': case 'cannon': { if(!s.shot)return false; const sh=s.shot;
      sh.vy+=0.0009; sh.vx+=s.wind*0.00002; sh.x+=sh.vx; sh.y+=sh.vy;
      const targetX=g.type==='sea'?s.shipX[1-sh.by]:(sh.by===0?0.88:0.12);
      const targetY=g.type==='sea'?0.74:0.78;
      if(Math.abs(sh.x-targetX)<0.055&&sh.y>targetY-0.10&&sh.y<targetY+0.08){
        const victim=1-sh.by; s.hp[victim]--; g.score[sh.by]=3-s.hp[victim]; s.shot=null;
        s.wind=rnd(5)-2;
        if(g.type==='sea') s.shipX=[0.10+rnd(14)/100,0.76+rnd(14)/100];
        if(s.hp[victim]<=0)finish(g,sh.by); else g.turn=victim;
        return true; }
      if(sh.y>=0.86||sh.x<-0.05||sh.x>1.05){ s.shot=null; s.wind=rnd(5)-2;
        if(g.type==='sea') s.shipX=[0.10+rnd(14)/100,0.76+rnd(14)/100];
        g.turn=1-sh.by; g.status=statusFor(g); }
      return true; }
    case 'soccer': { if(!s.moving)return false; let any=false;
      for(const b of s.balls){ if(b.potted)continue;
        b.x+=b.vx;b.y+=b.vy;b.vx*=0.985;b.vy*=0.985;
        if(Math.abs(b.vx)<0.0004)b.vx=0; if(Math.abs(b.vy)<0.0004)b.vy=0;
        if(b.vx||b.vy)any=true;
        if(b.x<0.035||b.x>0.965)b.vx*=-0.85; if(b.y<0.05||b.y>0.95)b.vy*=-0.85;
        b.x=clamp(b.x,0.035,0.965);b.y=clamp(b.y,0.05,0.95);
        for(const[px,py]of[[0.02,0.03],[0.5,0.02],[0.98,0.03],[0.02,0.97],[0.5,0.98],[0.98,0.97]])
          if(Math.hypot(b.x-px,(b.y-py)*1.6)<0.045&&!b.potted){b.potted=true;b.vx=b.vy=0;
            if(!b.cue)s.pottedThisShot.push(b);} }
      for(let i=0;i<s.balls.length;i++)for(let j=i+1;j<s.balls.length;j++){
        const a=s.balls[i],b=s.balls[j]; if(a.potted||b.potted)continue;
        const dx=b.x-a.x,dy=(b.y-a.y)*1.6,d=Math.hypot(dx,dy);
        if(d>0&&d<0.055){const nx=dx/d,ny=dy/d,rel=(a.vx-b.vx)*nx+(a.vy-b.vy)*ny;
          if(rel>0){a.vx-=rel*nx;a.vy-=rel*ny/1.6;b.vx+=rel*nx;b.vy+=rel*ny/1.6;}}}
      if(!any){ s.moving=false; const cue=s.balls[0];
        if(cue.potted){cue.potted=false;cue.x=0.25;cue.y=0.5;cue.vx=cue.vy=0;}
        const shooter=g.turn;
        s.pottedThisShot.forEach(b=>{b.owner=shooter;g.score[shooter]++;});
        const remaining=s.balls.filter(b=>!b.cue&&!b.potted).length;
        if(!remaining)finish(g,g.score[0]===g.score[1]?-1:(g.score[0]>g.score[1]?0:1));
        else if(!s.pottedThisShot.length)g.turn=1-g.turn;
        s.pottedThisShot=[];g.status=statusFor(g); }
      return true; }
    case 'crash': { const[a,b]=s.cars;
      for(const car of s.cars){ car.x+=car.vx;car.y+=car.vy;car.vx*=0.965;car.vy*=0.965;
        if(car.cool>0)car.cool--;
        if(car.x<0.07||car.x>0.93){car.vx*=-0.7;car.x=clamp(car.x,0.07,0.93);}
        if(car.y<0.09||car.y>0.91){car.vy*=-0.7;car.y=clamp(car.y,0.09,0.91);} }
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
      if(d<0.13&&d>0){ const nx=dx/d,ny=dy/d;
        const rel=(a.vx-b.vx)*nx+(a.vy-b.vy)*ny;
        // faster attacker damages the other
        if(rel>0.004&&b.cool===0){b.hp--;g.score[0]++;b.cool=25;
          if(b.hp<=0)finish(g,0);}
        if(rel<-0.004&&a.cool===0){a.hp--;g.score[1]++;a.cool=25;
          if(a.hp<=0)finish(g,1);}
        const push=(0.13-d)/2; a.x-=nx*push;a.y-=ny*push;b.x+=nx*push;b.y+=ny*push;
        const avx=a.vx,avy=a.vy; a.vx=b.vx*0.8;a.vy=b.vy*0.8;b.vx=avx*0.8;b.vy=avy*0.8; }
      return true; }
  }
  return false;
}

/* ---------------- public view (hide secrets) ---------------- */
function view(g,p){
  const s=JSON.parse(JSON.stringify(g.s));
  if(g.type==='memory') s.cards=g.s.cards.map(c=>({f:(c.up||c.done)?c.f:null,up:c.up,done:c.done}));
  if(g.type==='rps') s.choice=g.s.choice.map((c,i)=>i===p?c:(c?'hidden':null));
  if(g.type==='ship'){ s.myShips=g.s.ships[p]; delete s.ships; }
  if(g.type==='chess') s.legal=(g.turn===p&&!g.over)?chessLegal(g.s.board,p===0):[];
  if(g.type==='stack') s.animals=ANIMALS;
  return {type:g.type,name:g.name,icon:g.icon,turn:g.turn,score:g.score,round:g.round,
          over:g.over,winner:g.winner,status:g.status,you:p,s};
}

/* ---------------- Kotha Bot AI (player 1, simple & fair) ---------------- */
function botMove(g){
  if(g.over)return null;
  const s=g.s;
  switch(g.type){
    case 'wrestle': case 'rope': return {};
    case 'chicken': { const ahead=s.obstacles.some(ob=>ob-s.x[1]>1.2&&ob-s.x[1]<3.4);
      return (ahead&&s.y[1]===0)||Math.random()<0.08?{}:null; }
    case 'spike': { const danger=s.spikes.find(sp=>sp.p===1&&sp.lane===s.lane[1]&&sp.y>0.45&&sp.y<0.9);
      if(!danger)return null;
      const safe=[0,1,2].filter(l=>l!==s.lane[1]&&
        !s.spikes.some(sp=>sp.p===1&&sp.lane===l&&sp.y>0.45));
      return {lane:safe.length?safe[rnd(safe.length)]:(s.lane[1]+1)%3}; }
    case 'hammer': return timingShot(g,1,2200)<0.3?{}:null;
    case 'flappy': { const pipe=s.pipes.find(pp=>pp.x>0.05);
      const target=pipe?pipe.gap:0.5;
      return s.alive[1]&&s.y[1]>target+0.05?{}:null; }
    case 'chess': { const legal=chessLegal(s.board,false); if(!legal.length)return null;
      const val={p:1,n:3,b:3,r:5,q:9,k:0};
      legal.sort((a,b)=>(val[(s.board[b[1]]||'').toLowerCase()]||0)-(val[(s.board[a[1]]||'').toLowerCase()]||0));
      const top=legal.slice(0,Math.min(5,legal.length)); const[from,to]=top[rnd(top.length)];
      return{from,to}; }
    case 'golf': { if(s.moving)return null; const ball=s.balls[1];
      const dx=s.hole.x-ball.x,dy=s.hole.y-ball.y,dist=Math.hypot(dx,dy);
      return {angle:Math.atan2(dy,dx)+(Math.random()-0.5)*0.06,
              power:clamp(dist*1.15,0.18,1)}; }
    case 'ship': { const shots=s.shots[1];
      const hits=shots.map((v,i)=>v===2?i:null).filter(v=>v!=null);
      for(const h of hits) for(const d of[-6,6,-1,1]){ const i=h+d;
        if(i>=0&&i<36&&!shots[i]&&Math.abs((i%6)-(h%6))<=1)return{i}; }
      const open=shots.map((v,i)=>v?null:i).filter(v=>v!=null);
      return {i:open[rnd(open.length)]}; }
    case 'slap': return s.phase==='go'?{}:null;
    case 'memory': { const down=s.cards.map((c,i)=>c.done||c.up?null:i).filter(v=>v!=null);
      if(s.open.length===1){const f=s.cards[s.open[0]].f;
        const mate=s.cards.findIndex((c,i)=>i!==s.open[0]&&!c.done&&!c.up&&c.f===f&&Math.random()<0.75);
        if(mate>=0)return{i:mate};}
      return{i:down[rnd(down.length)]}; }
    case 'rps': return {choice:['rock','paper','scissors'][rnd(3)]};
    case 'ttt': { const empty=s.board.map((v,i)=>v?null:i).filter(v=>v!=null);
      const win=who=>{const L=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
        for(const l of L){const vals=l.map(j=>s.board[j]);
          if(vals.filter(v=>v===who).length===2&&vals.includes(0))return l[vals.indexOf(0)];}return null;};
      return{i:win(2)??win(1)??(s.board[4]?empty[rnd(empty.length)]:4)}; }
    case 'sea': return s.shot?null:{angle:40+rnd(12),power:52+rnd(18)};
    case 'ludo': { if(s.phase==='roll')return{kind:'roll'};
      if(!s.movable.length)return null;
      // prefer capture / home / leave base / furthest
      let best=s.movable[0],bestScore=-1;
      for(const idx of s.movable){ const pos=s.tokens[1][idx];
        const np=pos===-1?0:pos+s.dice; let sc=np;
        if(pos===-1)sc+=30; if(np===56)sc+=40;
        const abs=ludoAbs(1,np);
        if(abs>=0&&s.tokens[0].some(q=>ludoAbs(0,q)===abs))sc+=50;
        if(sc>bestScore){bestScore=sc;best=idx;} }
      return{kind:'token',i:best}; }
    case 'soccer': { if(s.moving)return null; const cue=s.balls[0];
      const target=s.balls.find(b=>!b.cue&&!b.potted); if(!target)return null;
      return{angle:Math.atan2((target.y-cue.y)*1.6,target.x-cue.x)+(Math.random()-0.5)*0.05,power:0.65}; }
    case 'darts': { const t=(Date.now()-s.startedAt)/1000;
      return Math.hypot(Math.sin(t*2.6),Math.cos(t*3.7))<0.55?{}:null; }
    case 'cannon': return s.shot?null:{angle:42+rnd(10),power:58+rnd(14)};
    case 'archery': return timingShot(g,1,2400)<0.28?{}:null;
    case 'stack': { const t=((Date.now()-s.startedAt[1])%1800)/1800;
      return Math.abs(Math.sin(t*Math.PI*2))<0.3?{}:null; }
    case 'throw': return {angle:42+rnd(8),power:78+rnd(20)};
    case 'crash': { const me=s.cars[1],foe=s.cars[0];
      return {angle:Math.atan2(foe.y-me.y,foe.x-me.x)+(Math.random()-0.5)*0.25}; }
  }
  return null;
}
function botShouldMove(g){
  if(g.over)return false;
  if(TURN_GAMES.has(g.type))
    return g.turn===1&&!(g.type==='soccer'&&g.s.moving)&&!(g.type==='golf'&&g.s.moving)&&
           !((g.type==='cannon'||g.type==='sea')&&g.s.shot);
  if(g.type==='rps')return !g.s.choice[1];
  if(g.type==='hammer'||g.type==='archery')return g.s.shot[1]==null;
  if(g.type==='darts')return g.s.dart[1]==null&&g.s.throws[1]<3;
  return true;
}
module.exports={CATALOG,byId,REALTIME,TURN_GAMES,createGame,applyMove,tick,view,botMove,botShouldMove};
