// MCP server (Streamable HTTP, stateless). Read-only tools over verified service records and public report status.
import {SEED_KB} from '../../../lib/kb';
import {retrieve} from '../../../lib/store';
import {hybrid} from '../../../lib/hybrid';
import {sb,sbOn,pub,idOk,SEL} from '../../../lib/sb';
import {limited} from '../../../lib/claude';
export const dynamic='force-dynamic';

const TOOLS=[
 {name:'search_services',description:'Search Bangladesh citizen-service records (Bangla, Banglish or English). Returns text, source URL and retrieval date.',
  inputSchema:{type:'object',properties:{query:{type:'string',description:'What the citizen wants to know'}},required:['query']}},
 {name:'track_report',description:'Public status and history of a civic issue report by tracking ID, e.g. CS-10001.',
  inputSchema:{type:'object',properties:{id:{type:'string',pattern:'^CS-\\d{5}$'}},required:['id']}}
];
const text=(v,isError=false)=>({content:[{type:'text',text:typeof v==='string'?v:JSON.stringify(v,null,1)}],isError});

async function call(name,args={}){
 if(name==='search_services'){
  const q=String(args.query||'').slice(0,500);
  const h=await hybrid(q,retrieve(q,SEED_KB,3).map(r=>r.s),'en',3);
  const hits=h.chunks.map(c=>SEED_KB.find(s=>s.id===c.id)).filter(Boolean).map(s=>({retrieval:h.mode,title:s.title_en||s.title,text:s.text_en||s.text,source:s.url,retrieved:s.retrieved,trust:s.trust,pending:!!s.pending}));
  return text(hits.length?hits:'No verified record found. Call the 333 helpline or contact the local office.');
 }
 if(name==='track_report'){
  const id=String(args.id||'').toUpperCase();
  if(!idOk(id))return text('Invalid tracking ID. Expected CS- followed by 5 digits.',true);
  if(!sbOn())return text('Report database is not configured.',true);
  const r=await sb('reports?select='+SEL+'&id=eq.'+id);
  if(!r.ok)return text('Database error.',true);
  return r.data?.length?text(pub(r.data[0])):text('No report found with that ID.',true);
 }
 return null;
}

export async function POST(req){
 if(limited(req))return new Response('Too many requests',{status:429});
 const m=await req.json().catch(()=>null);
 const reply=(o,status=200)=>Response.json({jsonrpc:'2.0',id:m?.id??null,...o},{status});
 if(!m||m.jsonrpc!=='2.0'||typeof m.method!=='string')return reply({error:{code:-32600,message:'Invalid request'}},400);
 if(m.id===undefined)return new Response(null,{status:202});
 if(m.method==='initialize')return reply({result:{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'nagorik-sohay',version:'1.0.0'}}});
 if(m.method==='ping')return reply({result:{}});
 if(m.method==='tools/list')return reply({result:{tools:TOOLS}});
 if(m.method==='tools/call'){
  const result=await call(m.params?.name,m.params?.arguments);
  return result?reply({result}):reply({error:{code:-32602,message:'Unknown tool'}});
 }
 return reply({error:{code:-32601,message:'Method not found'}});
}
export async function GET(){return new Response(null,{status:405,headers:{allow:'POST'}})}
