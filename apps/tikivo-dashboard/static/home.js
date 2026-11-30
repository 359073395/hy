const $ = s => document.querySelector(s);
const root = $('#main');
const nf = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2});
const money = amount => '$' + amount.toFixed(2);
const pretty = (value, fmt=nf.format) => value == null ? '—' : fmt(value);
const longDate = date => date ? date.replaceAll('-','.') : '—';
function el(tag, props={}, ...children) {
  const obj=document.createElement(tag);
  for (const [k,v] of Object.entries(props)) {
    if (k==='class') obj.className=v;
    else if (k==='click') obj.addEventListener('click',v);
    else if (k==='change') obj.addEventListener('change',v);
    else obj.setAttribute(k,v);
  }
  obj.append(...children.filter(v=>v!=null));
  return obj;
}
const pathIcons={
  spend:'M4 7h15v11H4z M5 7V5l12-2v4 M14 10h6v5h-6z',
  orders:'M6 7h12l2 14H4L6 7z M9 9V6a3 3 0 0 1 6 0v3',
  target:'M21 11v1a9 9 0 1 1-9-9h1 M17 11v1a5 5 0 1 1-5-5 M12 12l7-7 M17 3v4h4',
  coverage:'M3 9l2-5h14l2 5 M4 11v9h16v-9 M3 9c0 4 4 4 4 0 0 4 5 4 5 0 0 4 5 4 5 0 0 4 4 4 4 0 M9 20v-5h6v5',
  refresh:'M20 4v5h-5 M4 20v-5h5 M5 9a8 8 0 0 1 14-3l1 3 M4 15l1 3a8 8 0 0 0 14-3'
};
const svgNS='http://www.w3.org/2000/svg';
function sv(tag,values) {
  const e=document.createElementNS(svgNS,tag);
  for(const [k,v] of Object.entries(values)) e.setAttribute(k,v);
  return e;
}
function icon(name) {
  const e=sv('svg',{viewBox:'0 0 24 24','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':1.65,'stroke-linejoin':'round','stroke-linecap':'round'});
  e.append(sv('path',{d:pathIcons[name]}));return e;
}
let data,shop='',day='',metric='orders',includeMissing=false,fetching=false;
function select(name,options,value,onChange) {
  const control=el('select',{'aria-label':name,change:event=>onChange(event.target.value)});
  for(const [key,label] of options) control.append(el('option',{value:key},label));
  control.value=value;return control;
}
const button=(label,fn,props={})=>el('button',{type:'button',click:fn,...props},label);

function daysBefore(day,count) {
  const end=new Date(day+'T00:00:00Z').getTime();
  return Array.from({length:count},(_,i)=>new Date(end-(count-1-i)*86400000).toISOString().slice(0,10));
}
function summary(rows) {
  if(!rows.length) return {spend:null,orders:null,cpa:null};
  const spend=rows.some(r=>r.cost==null)?null:rows.reduce((n,r)=>n+Math.round(r.cost*100),0)/100;
  const orders=rows.some(r=>r.orders==null)?null:rows.reduce((n,r)=>n+r.orders,0);
  return {spend,orders,cpa:orders&&spend!=null?spend/orders:null};
}
function field(title,value,foot,symbol,style) {
  return el('div',{class:'kpi '+style},el('div',{class:'kpi-label'},el('span',{},title),el('i',{},icon(symbol))),el('strong',{},value),el('small',{},foot));
}
const chartLabels={orders:'广告订单',cost:'广告消耗'};
function trend(visible,scopeSize) {
  const dateRange=daysBefore(day,7);
  const points=dateRange.map(d=>{
    const rows=visible.filter(r=>r.day===d);
    const sum=summary(rows);
    return {d,n:metric==='orders'?sum.orders:sum.spend,k:rows.length};
  });
  const seriesLabel=chartLabels[metric], unit=metric==='orders'?'单':'USD';
  const controls=el('div',{class:'chart-tabs','aria-label':'趋势指标'},...Object.entries(chartLabels).map(([key,label])=>button(label,()=>{metric=key;draw('trend-'+key);},{id:'trend-'+key,'aria-pressed':String(metric===key)})));
  const title=el('div',{class:'panel-head'},el('h2',{},'近 7 天广告趋势'),controls);
  const card=el('section',{class:'home-panel trend'},title);
  const label={cost:v=>money(v),orders:v=>nf.format(v)+' 单'}[metric];
  const detail=p=>p.n==null?p.d.slice(5)+' · 无回执':p.d.slice(5)+' · '+label(p.n)+' · '+p.k+'/'+scopeSize+' 店';
  let selected=points.at(-1);
  const caption=el('div',{class:'chart-reading','aria-live':'polite'},detail(selected));
  const header=el('div',{class:'chart-caption'},el('span',{},el('i',{class:'series-dot'}),seriesLabel+'（'+unit+'）'),caption);
  card.append(header);
  if(points.every(p=>p.n==null)) {card.append(el('p',{class:'blank-chart'},'这 7 天没有可用的巡店回执'));return card;}
  const W=600,H=128,left=44,right=22,top=11,bottom=23,base=H-bottom;
  const largest=Math.max(1,...points.map(p=>p.n||0));
  const scale=10**Math.floor(Math.log10(largest));
  const roughStep=Math.ceil(largest/(scale/2))*scale/4;
  const step=metric==='orders'?Math.max(1,Math.ceil(roughStep)):Math.max(0.01,roughStep);
  const max=step*2;
  const x=i=>left+i*(W-left-right)/6;
  const y=n=>base-(n/max)*(base-top);
  const graphic=sv('svg',{class:'plot',viewBox:'0 0 '+W+' '+H,preserveAspectRatio:'none',role:'img','aria-label':seriesLabel+'逐日趋势，最多覆盖 '+scopeSize+' 家店'});
  const textAt=(xx,yy,txt,anchor)=>{const t=sv('text',{x:xx,y:yy,'text-anchor':anchor||'middle'});t.textContent=txt;graphic.append(t);};
  for(const level of [0,step,max]) {
    const yy=y(level); graphic.append(sv('line',{x1:left,x2:W-right,y1:yy,y2:yy,class:'grid-line'}));textAt(left-6,yy+4,nf.format(level),'end');
  }
  const segments=[];let segment=[];
  points.forEach((p,i)=>{if(p.n!=null)segment.push([x(i),y(p.n)]);else if(segment.length){segments.push(segment);segment=[];}});
  if(segment.length)segments.push(segment);
  for(const seq of segments){
    const coords=seq.map(([xx,yy])=>xx+' '+yy);
    graphic.append(sv('path',{d:'M '+coords.join(' L ')+' L '+seq.at(-1)[0]+' '+base+' L '+seq[0][0]+' '+base+' Z',class:'area'}));
    graphic.append(sv('path',{d:'M '+coords.join(' L '),class:'series','vector-effect':'non-scaling-stroke'}));
  }
  points.forEach((p,i)=>{
    textAt(x(i),H-4,p.d.slice(5).replace('-','/'));
    if(p.n!=null)graphic.append(sv('circle',{cx:x(i),cy:y(p.n),r:3.5,class:'point'}));
  });
  const marks=el('div',{class:'chart-marks'},...points.map((p,i)=>{
    const b=button('',()=>{selected=p;caption.textContent=detail(p);},{'aria-label':detail(p),title:detail(p)});
    b.style.left=((x(i)-20)/W*100)+'%';
    b.addEventListener('focus',()=>{caption.textContent=detail(p);});
    b.addEventListener('mouseenter',()=>{caption.textContent=detail(p);});
    b.addEventListener('mouseleave',()=>{caption.textContent=detail(selected);});
    b.addEventListener('blur',()=>{caption.textContent=detail(selected);});
    return b;
  }));
  const covered=points.filter(p=>p.n!=null).map(p=>p.k);
  const lo=Math.min(...covered),hi=Math.max(...covered);
  const coverage=lo===hi?String(lo):lo+'–'+hi;
  card.append(el('div',{class:'plot-wrap'},graphic,marks),el('small',{class:'panel-foot'},'有回执的日期每天覆盖 '+coverage+' / '+scopeSize+' 家店。'));
  return card;
}
function crmPanel() {
  const card=el('section',{class:'home-panel people'},el('div',{class:'panel-head'},el('h2',{},'达人与视频')));
  if(!data.crm) {card.append(el('p',{class:'blank-chart'},'达人数据暂不可读'));return card;}
  const c=shop?(Object.hasOwn(data.crm.byShop,shop)?data.crm.byShop[shop]:data.crm.empty):data.crm.all;
  const metric=(title,value,foot,style)=>el('div',{class:'people-stat '+style},el('span',{},title),el('strong',{},pretty(value)),el('small',{},foot));
  card.append(el('div',{class:'people-grid'},metric('达人档案',c.profiles,'当前登记','people-count'),metric('登记视频',c.videos,c.counted+' 条跟进已填条数','video-count')),
    el('div',{class:'people-row'},el('span',{},'已发布的跟进记录'),el('b',{},String(c.published)+' / '+c.followups)),
    el('div',{class:'people-row'},el('span',{},'跟进记录'),el('b',{},String(c.followups))),
    el('small',{class:'panel-foot'},'CRM 累计 · 截至 '+longDate(data.crm.asof)));
  return card;
}
function compare(shopList,rows) {
  const panel=el('section',{class:'home-panel compare'});
  const byName=new Map(rows.map(r=>[r.shop,r]));
  const ordered=[...shopList].sort((a,b)=>(byName.get(b)?.orders??-1)-(byName.get(a)?.orders??-1)||a.localeCompare(b));
  const gaps=shopList.length-rows.length;
  const tools=el('div',{class:'compare-tools'});
  if(gaps>0 && rows.length) {
    const chk=el('input',{id:'show-missing',type:'checkbox',change:e=>{includeMissing=e.target.checked;draw('show-missing');}});chk.checked=includeMissing;
    tools.append(el('label',{},chk,'显示未回传店铺（'+gaps+'）'));
  }
  panel.append(el('div',{class:'panel-head'},el('h2',{},'各店广告表现'),tools));
  const table=el('table',{class:'ops-table'},el('thead',{},el('tr',{},...['店铺','广告订单','消耗 USD','实际 ROI','目标 ROI'].map(name=>el('th',{scope:'col'},name)))));
  const fmtROI=v=>v.toFixed(2)+'×', rowsNode=el('tbody');
  const maxOrder=Math.max(1,...rows.map(r=>r.orders));
  for(const name of ordered){
    const r=byName.get(name);
    if(!r&&!includeMissing&&rows.length)continue;
    const bar=el('i',{class:'order-fill'});bar.style.width=(r?r.orders/maxOrder*100:0)+'%';
    const hasTarget=r?.roi_setting!=null && r?.roi!=null;
    const result=hasTarget?(r.roi>=r.roi_setting?'reached':'below'):'';
    const badge=el('span',{class:'roi '+result,title:hasTarget?(result==='reached'?'达到目标 ROI':'低于目标 ROI'):'实际 ROI'},pretty(r?.roi,fmtROI)+(hasTarget?(result==='reached'?' ↑':' ↓'):''));
    rowsNode.append(el('tr',{},el('th',{scope:'row'},el('span',{class:'status '+(r?'has':'miss')}),name),
      el('td',{},r?.orders!=null?el('div',{class:'order-cell'},el('strong',{},nf.format(r.orders)),el('i',{class:'order-track'},bar)):el('span',{class:'quiet'},r?'—':'未回传')),
      el('td',{},pretty(r?.cost,v=>v.toFixed(2))),el('td',{},badge),el('td',{class:'quiet'},pretty(r?.roi_setting,fmtROI))));
  }
  table.append(rowsNode);
  panel.append(el('div',{class:'comparison-scroll'},table),
    el('small',{class:'panel-foot'},'单量来自广告后台。实际 ROI 采用巡店回执值，跨店总 ROI 需有广告归因收入。'));
  return panel;
}
function draw(refocus) {
  const adShops=data.adShops||[];
  const scope=shop?(adShops.includes(shop)?[shop]:[]):adShops;
  const records=data.ads.filter(r=>!shop||r.shop===shop);
  const rows=records.filter(r=>r.day===day);
  const stats=summary(rows);
  const s=select('店铺',[['','全部店铺'],...data.shops.map(v=>[v,v])],shop,v=>{shop=v;draw('store-control');});s.id='store-control';
  const date=el('input',{id:'date-control',type:'date',value:day,max:data.today,'aria-label':'广告数据日期',change:e=>{const v=e.target.value;if(v && e.target.validity.valid){day=v;draw('date-control');}}});
  const toolbar=el('div',{class:'home-filters'},s,date,button(icon('refresh'),load,{class:'reload','aria-label':'刷新仪表盘',title:'刷新仪表盘'}));
  const top=el('div',{class:'home-title'},el('h1',{},'仪表盘'),toolbar);
  const kpis=el('div',{class:'home-kpis'},
    field('广告消耗',pretty(stats.spend,money),'巡店回执 · USD','spend','spend'),
    field('广告订单',pretty(stats.orders),rows.length?'所选日期 · 单':'当日暂无回执','orders','orders'),
    field(shop?'实际 ROI':'单均广告消耗',shop?pretty(rows[0]?.roi,v=>v.toFixed(2)+'×'):pretty(stats.cpa,money),shop?'广告后台实测':'消耗 ÷ 广告订单','target','efficiency'),
    field('已回传店铺',rows.length+' / '+scope.length,!scope.length?'尚无已连接店铺':rows.length===scope.length?'已全部回传':(scope.length-rows.length)+' 家暂无当日回执','coverage','coverage'));
  root.replaceChildren(top,...(data.notices||[]).map(s=>el('p',{class:'notice',role:'status'},s)),kpis,el('div',{class:'home-mid'},trend(records,scope.length),crmPanel()),compare(scope,rows));
  root.setAttribute('aria-busy','false');
  if(refocus)document.getElementById(refocus)?.focus({preventScroll:true});
}
async function load() {
  if(fetching)return;
  fetching=true;
  root.setAttribute('aria-busy','true');
  if(!data)root.replaceChildren(el('p',{class:'loading-state'},'正在读取飞书经营数据…'));
  try {
    const result=await fetch('/api/dashboard');
    if(result.status===401){location.assign('/login');return;}
    if(!result.ok){const body=await result.json().catch(()=>({}));throw Error(body.error || '飞书服务暂不可用');}
    data=await result.json();
    if(!day)day=data.ads.reduce((latest,r)=>r.day>latest?r.day:latest,'')||data.today;
    if(!data.shops.includes(shop))shop='';
    draw();
  } catch (error) {
    root.setAttribute('aria-busy','false');
    const err=el('div',{role:'alert',class:'load-failure'},data?'刷新失败，正在显示上次读取的数据。':'读取失败。'+error.message,button('重试',load));
    if(data){root.querySelector('.load-failure')?.remove();root.prepend(err);}else{root.replaceChildren(err);}
  } finally {fetching=false;}
}
load();
