const D=window.DIVVIEW_DATA,$=(s,e=document)=>e.querySelector(s),esc=s=>String(s).replace(/[&<>"]/g,c=>`&#${c.charCodeAt(0)};`);
const ORB={ex:'Exalted Orb',div:'Divine Orb',chaos:'Chaos Orb'},SHORT={ex:'Exalted',div:'Divine',chaos:'Chaos'};
const icon=(n,alt='')=>`<img src="${ICONS[n]?'icons/'+ICONS[n]:'icons/none.svg'}" alt="${esc(alt)}">`;
const num=n=>n>=1e4?Math.round(n).toLocaleString('en-US'):n>=100?Math.round(n).toLocaleString('en-US'):n>=10?n.toFixed(1):n>=1?n.toFixed(2):n>=.01?n.toFixed(3):n.toPrecision(2);
const key={ex:'priceEx',div:'priceDiv',chaos:'priceChaos'},unitOf=r=>(r.priceDiv??r.lastKnownPriceDiv)>=1?'div':'ex';
const priced=(n,u)=>`<b class="price">${num(n)}${icon(ORB[u],SHORT[u])}</b>`;
const change=(c,tag='em')=>c==null?`<${tag} class="flat">·</${tag}>`:`<${tag} class="${Math.abs(c)<.5?'flat':c>0?'up':'down'}">${Math.abs(c)<.5?'0%':`${c>0?'▲':'▼'} ${Math.abs(c)>=1000?'999+':Math.abs(c).toFixed(0)}%`}</${tag}>`;
const path=(v,w,h,p=0)=>{const x=v.filter(n=>n!=null),lo=Math.min(...x),hi=Math.max(...x),s=hi-lo||1;return v.map((n,i)=>[i*w/(v.length-1),h-p-(n-lo)/s*(h-2*p)])};
const line=p=>'M'+p.map(q=>q.map(n=>n.toFixed(1)).join(' ')).join('L');
const LOGO=`<svg viewBox="0 0 31 32" aria-hidden="true"><path stroke-width="4.2" d="M3 9 13 30 21 13 24 17 29 2"/></svg>`;
const time=t=>new Date(t*1000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
function head(late){const end=D.meta.latestHour+3600;$('header').innerHTML=`<a class="logo" href="index.html" aria-label="DivView, start page">Div${LOGO}iew</a><p class="when"><i></i>${late?`${time(end)}, 4 hours ago`:`${time(end)}, 18 minutes ago`}</p>
  <div class="seg" role="group" aria-label="League"><button aria-pressed="true">Softcore</button><button aria-pressed="false">Hardcore</button></div>
  <button class="round" id="look" aria-label="Light or dark"><svg viewBox="0 0 24 24"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg></button>`;
  const q=new URLSearchParams(location.search);document.documentElement.dataset.look=q.get('look')||localStorage.look||'dark';document.body.classList.toggle('late',late);
  $('#look').onclick=()=>{const l=document.documentElement.dataset.look==='light'?'dark':'light';localStorage.look=document.documentElement.dataset.look=l}}
const FOOT=`<span>Average of real trades, once an hour. <a href="#">How it works</a></span><span>This product isn't affiliated with or endorsed by Grinding Gear Games in any way.</span>`;
