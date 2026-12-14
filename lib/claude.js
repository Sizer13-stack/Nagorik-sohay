// Server-side helper. Needs ANTHROPIC_API_KEY (never exposed to the browser).
// Model router: cheap/fast tier for classification + extraction, main tier for grounded answers and web search.
// Override with ANTHROPIC_MODEL (main) and ANTHROPIC_MODEL_FAST (fast) env vars.
export const MODELS={fast:process.env.ANTHROPIC_MODEL_FAST||'claude-haiku-5-5',main:process.env.ANTHROPIC_MODEL||'claude-sonnet-5-5'};
async function call(model,{system,messages,max,tools},key){
 const body={model,max_tokens:max,system,messages};if(tools)body.tools=tools;
 const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'content-type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01'},body:JSON.stringify(body)});
 if(!r.ok)return{error:'api_'+r.status};const d=await r.json();const cites=[],seen=new Set();
 const text=(d.content||[]).map(c=>{if(c.type!=='text')return'';(c.citations||[]).forEach(z=>{if(z.url&&!seen.has(z.url)){seen.add(z.url);cites.push({url:z.url,title:z.title})}});return c.text||''}).join('');
 return{text,cites,model}}
// Gemini fallback (free key from aistudio.google.com). Text only: no web search tool, so the route skips the live-web step.
const GEM=process.env.GEMINI_MODEL||'gemini-3.1-flash-lite';
const GEMS=[...new Set([GEM,'gemini-3.5-flash','gemini-3.1-flash-lite','gemini-3.5-flash-lite','gemini-flash-latest','gemini-2.5-flash-lite'])];
// Tries each model in turn; busy (503/429) or unavailable (404) models are skipped so one overloaded model never breaks the chatbot.
async function gem({system,messages,max},key){
 const body={systemInstruction:{parts:[{text:system||''}]},contents:messages.map(m=>({role:m.role==='assistant'?'model':'user',parts:Array.isArray(m.content)?m.content.map(c=>c.type==='image'?{inlineData:{mimeType:c.source.media_type,data:c.source.data}}:{text:String(c.text||'')}):[{text:String(m.content)}]})),generationConfig:{maxOutputTokens:max*3+1500}};
 const errs=[];
 for(const mdl of GEMS){
  try{
   // minimal thinking = much faster replies; if a model rejects the setting (400), retry the same model without it
   const call1=b=>fetch('https://generativelanguage.googleapis.com/v1beta/models/'+mdl+':generateContent',{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':key},body:JSON.stringify(b)});
   const tc=/^gemini-3/.test(mdl)?{thinkingLevel:'minimal'}:/^gemini-2\.5/.test(mdl)?{thinkingBudget:0}:null;
   let r=await call1(tc?{...body,generationConfig:{...body.generationConfig,thinkingConfig:tc}}:body);
   if(r.status===400&&tc)r=await call1(body);
   if(!r.ok){let m='';try{m=((await r.json()).error||{}).message||''}catch{}errs.push(mdl+':'+r.status+' '+m.slice(0,60));continue}
   const d=await r.json();const text=((d.candidates||[])[0]?.content?.parts||[]).map(p=>p.text||'').join('');
   if(text)return{text,cites:[],model:mdl};
   errs.push(mdl+':empty '+((d.candidates||[])[0]?.finishReason||d.promptFeedback?.blockReason||''))
  }catch(e){errs.push(mdl+':net')}}
 return{error:'api_all '+errs.join(' ; ')}}
// tier: 'fast' (classify/extract) or 'main' (default). If the fast tier fails for a non-rate-limit reason, retry once on main.
// Provider: ANTHROPIC_API_KEY first; otherwise GEMINI_API_KEY (no tools). Neither set -> {error:'no_key'}.
async function claudeCore({system,messages,max=800,tools,tier='main'}){
 const key=process.env.ANTHROPIC_API_KEY,gk=process.env.GEMINI_API_KEY;
 if(!key&&!gk)return process.env.GROQ_API_KEY?{error:'no_web'}:{error:'no_key'};// Groq-only mode: let the Groq fallback answer
 try{
  if(!key){if(tools)return{error:'no_web'};return await gem({system,messages,max},gk)}
  const a={system,messages,max,tools};let r=await call(MODELS[tier]||MODELS.main,a,key);
  if(r.error&&tier==='fast'&&r.error!=='api_429'&&MODELS.fast!==MODELS.main)r=await call(MODELS.main,a,key);
  return r}catch{return{error:'network'}}}

// Third fallback: Groq (open models: Llama, Qwen). Text only, so it is skipped for web-search and image requests.
// Env: GROQ_API_KEY (free at console.groq.com), GROQ_MODELS (comma list, tried in order).
const GQ=(process.env.GROQ_MODELS||'llama-3.3-70b-versatile,qwen/qwen3-32b').split(',').map(x=>x.trim()).filter(Boolean);
async function groq({system,messages,max},key){
 const errs=[];
 for(const m of GQ){
  try{
   const r=await fetch('https://api.groq.com/openai/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({model:m,max_tokens:max*3+1500,messages:[{role:'system',content:system||''},...messages]})});
   if(!r.ok){errs.push(m+':'+r.status);continue}
   const t=((await r.json()).choices?.[0]?.message?.content||'').replace(/<think>[\s\S]*?<\/think>/g,'').trim();
   if(t)return{text:t,cites:[],model:m};
   errs.push(m+':empty')
  }catch{errs.push(m+':net')}}
 return{error:'api_all '+errs.join(' ; ')}}
// Public entry: Claude -> Gemini (inside claudeCore) -> Groq (Llama/Qwen).
export async function claude(a){
 const r=await claudeCore(a),gq=process.env.GROQ_API_KEY;
 if(r.error&&gq&&!a.tools&&a.messages.every(m=>typeof m.content==='string')){const g=await groq(a,gq);if(!g.error||r.error==='no_web')return g}
 return r}
export function parse(t){try{const a=t.indexOf('{'),b=t.lastIndexOf('}');return JSON.parse(t.slice(a,b+1))}catch{return null}}
const hits=new Map();// best-effort per-instance rate limit (use Upstash/Vercel KV for production)
export function limited(req){const ip=(req.headers.get('x-forwarded-for')||'x').split(',')[0];const now=Date.now();const a=(hits.get(ip)||[]).filter(x=>now-x<60000);a.push(now);hits.set(ip,a);return a.length>20}