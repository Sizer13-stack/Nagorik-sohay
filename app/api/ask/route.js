import {hybrid} from '../../../lib/hybrid';
import {claude,parse,limited,MODELS} from '../../../lib/claude';
const LN=l=>l==='en'?'English':'Bangla script (even if the question is in Banglish)';
const SYS=l=>`You are a public-service assistant for Bangladesh. Answer ONLY from the SOURCES given. If the sources do not directly contain the answer, say you are not sure and set needs_human true. Never invent fees, documents, timelines, offices or legal claims. If a source says verified data is not added yet, say that. Reply in ${LN(l)}, under 120 words, steps allowed. Output JSON only: {"answer":string,"source_ids":[ids you used],"confidence":"high"|"medium"|"low","needs_human":boolean}. Use "high" only if a source states the answer directly.`;
const WSYS=l=>`You help citizens of Bangladesh with government services. Use web_search; results are limited to official government websites. Answer ONLY from pages you found. Never guess fees, documents, dates or legal rules. If you cannot find a clear official answer, say you are not sure. Reply in ${LN(l)}, under 150 words, steps allowed. Mention the responsible office or website. On the last line write exactly CONF: high, CONF: medium or CONF: low (high only if an official page states it directly).`;
const GSYS=l=>`You are a friendly assistant inside a Bangladesh citizen-services app. Answer the user's question helpfully and directly from your general knowledge, in ${LN(l)}, under 160 words, short steps allowed. For government procedures, fees, deadlines or legal rules, give the usual process but say clearly that details may have changed and the user should confirm with the responsible office, its official website or the 333 helpline. Plain text only: no markdown, no asterisks, no link syntax. Do not invent exact fee amounts, dates or office addresses; if you are not sure, say so. If SOURCES are given, prefer them. On the last line write exactly CONF: medium or CONF: low.`;
const WEB1=['gov.bd'];
const WEB2=['bangladesh.gov.bd','mofa.gov.bd','bmet.gov.bd','probashi.gov.bd','wewb.gov.bd','mygov.bd','nidw.gov.bd','services.nidw.gov.bd','epassport.gov.bd','dip.gov.bd','nbr.gov.bd','brta.gov.bd','bdris.gov.bd','land.gov.bd','dncc.gov.bd','dscc.gov.bd','a2i.gov.bd'];
async function web(messages,l){const mk=d=>({system:WSYS(l),messages,max:1000,tools:[{type:'web_search_20250305',name:'web_search',max_uses:3,allowed_domains:d}]});
 let r=await claude(mk(WEB1));if(r.error&&r.error!=='no_key'&&r.error!=='network')r=await claude(mk(WEB2));return r}
async function handle(req){const errs=[];if(limited(req))return Response.json({fallback:true,error:'rate'},{status:429});
 const {question='',lang='bn',chunks=[],history=[],loc=''}=await req.json();const q=String(question).slice(0,500);
 let h=history.slice(-6).filter(m=>m&&m.content&&['user','assistant'].includes(m.role)).map(m=>({role:m.role,content:String(m.content).slice(0,600)}));while(h.length&&h[0].role!=='user')h.shift();
 const hist=[];h.forEach(m=>{const l=hist[hist.length-1];if(l&&l.role===m.role)l.content+='\n'+m.content;else hist.push(m)});if(hist.length&&hist[hist.length-1].role==='user')hist.pop();
 const cave=t=>t.replace(/\b(the|a|an|please|kindly|just|really|very|actually|basically)\b\s*/gi,'').replace(/\s+/g,' ').trim();// Caveman: strip filler from older English turns only
 for(let i=0;i<hist.length;i++)if(!/[\u0980-\u09FF]/.test(hist[i].content))hist[i]={...hist[i],content:cave(hist[i].content)};
 let kbj=null,ids=[];let real=chunks.filter(c=>!/এখনও যোগ হয়নি|has not been added yet/.test(String(c.text)));
 const hy=await hybrid(q,real,lang);real=hy.chunks;
 if(real.length){const src=real.slice(0,4).map(c=>`[${c.id}] ${c.title}\nOffice: ${c.office}\n${String(c.text).slice(0,3000)}`).join('\n\n');
  const r=await claude({system:SYS(lang),messages:[...hist,{role:'user',content:`SOURCES:\n${src}\n\nQUESTION: ${q}`}],max:700});
  if(r.error==='no_key'||r.error==='network')return Response.json({fallback:true});
  if(r.error)errs.push('kb:'+r.error);const j=!r.error&&parse(r.text);if(j){ids=(j.source_ids||[]).filter(id=>real.some(c=>c.id===id));kbj=j;
   if(ids.length&&j.confidence!=='low'&&!j.needs_human)return Response.json({mode:'kb',answer:String(j.answer),source_ids:ids,confidence:j.confidence,needs_human:false,trace:{retrieval:hy.mode,route:'kb',model:r.model,retrieved:real.slice(0,4).map(c=>c.id),used:ids}})}}
 const wr=await web([...hist,{role:'user',content:q+(loc?`\n(User's area: ${loc})`:'')}],lang);
 if(wr.error==='no_key'||wr.error==='network')return Response.json({fallback:true});
 if(!wr.error&&wr.text){const m=/CONF:\s*(high|medium|low)/i.exec(wr.text);const conf=m?m[1].toLowerCase():'low';const ans=wr.text.replace(/CONF:\s*(high|medium|low)/ig,'').trim();
  if(wr.cites.length&&conf!=='low'&&ans)return Response.json({mode:'web',answer:ans,cites:wr.cites.slice(0,4),confidence:conf,needs_human:false,trace:{retrieval:hy.mode,route:'web',model:wr.model,retrieved:real.slice(0,4).map(c=>c.id),used:[],kb_insufficient:real.length>0}})}
 {const src=real.length?'SOURCES (may be incomplete):\n'+real.slice(0,3).map(c=>`[${c.id}] ${c.title}\n${String(c.text).slice(0,1500)}`).join('\n\n')+'\n\n':'';
  const gr=await claude({system:GSYS(lang),messages:[...hist,{role:'user',content:src+'QUESTION: '+q+(loc?`\n(User's area: ${loc})`:'')}],max:700});
  if(gr.error)errs.push('gen:'+gr.error);
  if(!gr.error&&gr.text){const m=/CONF:\s*(medium|low|high)/i.exec(gr.text);const conf=m&&m[1].toLowerCase()==='medium'?'medium':'low';const ans=gr.text.replace(/CONF:\s*(high|medium|low)/ig,'').replace(/\*\*/g,'').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g,'$1 ($2)').trim();
   if(ans)return Response.json({mode:'general',answer:ans,source_ids:[],confidence:conf,needs_human:conf==='low',trace:{retrieval:hy.mode,route:'general',model:gr.model,retrieved:real.slice(0,4).map(c=>c.id),used:[]}})}}
 if(kbj&&kbj.answer)return Response.json({mode:'kb',answer:String(kbj.answer),source_ids:ids,confidence:'low',needs_human:true,trace:{retrieval:hy.mode,route:'kb-low',model:MODELS.main,retrieved:real.slice(0,4).map(c=>c.id),used:ids}});
 return Response.json({mode:'none',answer:(process.env.DEBUG_AI&&errs.length?'[debug '+errs.join(' | ')+'] ':'')+(lang==='en'?"I'm not sure. I could not find a clear official answer. Please contact the responsible office or call the 333 helpline.":'আমি নিশ্চিত নই। স্পষ্ট সরকারি উত্তর খুঁজে পাইনি। দায়িত্বপ্রাপ্ত অফিসে যোগাযোগ করুন বা ৩৩৩ হেল্পলাইনে ফোন করুন।'),source_ids:[],confidence:'low',needs_human:true,trace:{retrieval:hy.mode,route:'none',model:null,retrieved:real.slice(0,4).map(c=>c.id),used:[]}})}

// In-memory response cache (per serverless instance): identical first-turn questions skip every API call.
const cache=globalThis.__ansCache??=new Map();
export async function POST(req){
 const b=await req.clone().json().catch(()=>({}));
 const key=(b.history&&b.history.length)||b.loc?null:(b.lang||'bn')+'|'+(b.chunks||[]).map(c=>c.id)+'|'+(b.chunks||[]).map(c=>c&&c.id).join(',')+'|'+String(b.question||'').trim().toLowerCase().slice(0,500);
 const hit=key&&cache.get(key);
 if(hit&&Date.now()-hit.t<600000)return Response.json({...hit.j,cached:true,trace:{...(hit.j.trace||{}),route:'cache'}});
 const res=await handle(req);
 if(key&&res.status===200){const j=await res.clone().json().catch(()=>null);
  if(j&&j.mode&&j.mode!=='none'&&j.confidence!=='low'){if(cache.size>200)cache.clear();cache.set(key,{t:Date.now(),j})}}
 return res}