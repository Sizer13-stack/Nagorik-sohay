// Hybrid retrieval: keyword ranking fused with Gemini embedding similarity (reciprocal rank fusion).
// Falls back to keyword results if embeddings are unavailable.
import {SEED_KB} from './kb';
const MODEL='models/gemini-embedding-001';
const DOCS=SEED_KB.filter(d=>!/এখনও যোগ হয়নি|has not been added yet/.test(String(d.text)+String(d.text_en)));
let cache=null;
async function embed(texts,taskType){
 const r=await fetch('https://generativelanguage.googleapis.com/v1beta/'+MODEL+':batchEmbedContents',{method:'POST',signal:AbortSignal.timeout(5000),
  headers:{'content-type':'application/json','x-goog-api-key':process.env.GEMINI_API_KEY},
  body:JSON.stringify({requests:texts.map(text=>({model:MODEL,content:{parts:[{text}]},taskType,outputDimensionality:768}))})});
 if(!r.ok)throw new Error('embed '+r.status);
 return (await r.json()).embeddings.map(e=>e.values);
}
const cos=(a,b)=>{let d=0,x=0,y=0;for(let i=0;i<a.length;i++){d+=a[i]*b[i];x+=a[i]*a[i];y+=b[i]*b[i]}return d/Math.sqrt(x*y||1)};
// Each record is one chunk, prefixed with its title, office and aliases.
const chunk=d=>[d.title_en,d.title,d.office_en,d.aliases,d.text_en,d.text].filter(Boolean).join('\n').slice(0,6000);
export async function hybrid(q,lexical=[],lang='en',k=4){
 if(!process.env.GEMINI_API_KEY||!q)return{chunks:lexical,mode:'lexical'};
 try{
  if(!cache)cache=embed(DOCS.map(chunk),'RETRIEVAL_DOCUMENT').catch(e=>{cache=null;throw e});
  const [vecs,[qv]]=await Promise.all([cache,embed([q],'RETRIEVAL_QUERY')]);
  const near=DOCS.map((d,i)=>({d,s:cos(qv,vecs[i])})).sort((a,b)=>b.s-a.s).slice(0,3);
  const P=(d,f)=>lang==='en'&&d[f+'_en']?d[f+'_en']:d[f];
  const score=new Map(),item=new Map();
  const add=(c,rank)=>{score.set(c.id,(score.get(c.id)||0)+1/(60+rank));if(!item.has(c.id))item.set(c.id,c)};
  lexical.forEach(add);
  near.forEach(({d},i)=>add({id:d.id,title:P(d,'title'),office:P(d,'office'),text:P(d,'text')},i));
  const ids=[...score.keys()].sort((a,b)=>score.get(b)-score.get(a));
  // The first keyword hit (the service the user selected) stays first.
  if(lexical[0])ids.sort((a,b)=>(b===lexical[0].id)-(a===lexical[0].id));
  // Semantic dedup: drop a chunk whose embedding is >0.93 similar to one already kept (saves prompt tokens).
  const vi=new Map(DOCS.map((d,i)=>[d.id,vecs[i]])),keep=[];
  for(const id of ids){const v=vi.get(id);if(v&&keep.some(x=>vi.get(x)&&cos(v,vi.get(x))>0.93))continue;keep.push(id)}
  return{chunks:keep.slice(0,k).map(id=>item.get(id)),mode:'hybrid'};
 }catch{return{chunks:lexical,mode:'lexical'}}
}