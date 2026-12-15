import * as E from '../www/engine.js';
const N=1e6, c=[0,0,0,0,0,0]; for(let i=0;i<N;i++) c[E.fairDie()-1]++;
const exp=N/6, chi=c.reduce((a,v)=>a+(v-exp)**2/exp,0);
console.log('faces',c.map(v=>(v/N*100).toFixed(2)+'%').join(' '),'chi2',chi.toFixed(2),'(<11.07 = fair at 95%)');
let games=0,turns=0,errs=0;
for(let gi=0;gi<3000;gi++){
  const n=2+gi%3; const g=E.newGame(Array.from({length:n},(_,i)=>({pid:'b'+i,name:'B'+i,bot:true})));
  let k=0;
  while(g.phase!=='over' && k<20000){
    if(!g.rolled) E.applyRoll(g,E.fairDie()); else { const t=E.botChoose(g); if(!E.legalMoves(g).includes(t)) errs++; E.applyMove(g,t);} k++;
    for(const s of g.seats) for(const p of s.tokens) if(p<-1||p>56) errs++;
  }
  if(g.phase==='over' && g.ranking.length===n) games++; turns+=k;
}
console.log('completed games',games,'/3000 avg actions',(turns/3000).toFixed(0),'errors',errs);
console.log('track len',E.TRACK.length, 'unique', new Set(E.TRACK.map(String)).size);
