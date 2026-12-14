// Second MCP server: ward-level report statistics (read-only, no descriptions or locations).
import {sb,sbOn,pub,SEL} from '../../../lib/sb';
import {limited} from '../../../lib/claude';
export const dynamic='force-dynamic';

const ward={type:'integer',minimum:1,maximum:9,description:'Optional ward number'};
const TOOLS=[
 {name:'report_stats',description:'Counts of civic issue reports by status, category and ward. Says how many are sample (demo) data.',inputSchema:{type:'object',properties:{ward}}},
 {name:'open_issues',description:'Unresolved civic issues (category, ward, status, priority, date), highest priority first.',inputSchema:{type:'object',properties:{ward}}}
];
const text=(v,isError=false)=>({content:[{type:'text',text:typeof v==='string'?v:JSON.stringify(v,null,1)}],isError});
const count=(rows,k)=>rows.reduce((o,r)=>(o[r[k]]=(o[r[k]]||0)+1,o),{});

async function call(name,args={}){
 if(!TOOLS.some(t=>t.name===name))return null;
 if(!sbOn())return text('Report database is not configured.',true);
 const w=Number.isInteger(args.ward)?'&ward=eq.'+args.ward:'';
 const r=await sb('reports?select='+SEL+w+'&order=created_at.desc&limit=500');
 if(!r.ok)return text('Database error.',true);
 const rows=(r.data||[]).map(pub);
 if(name==='report_stats')return text({total:rows.length,sample_data:rows.filter(x=>x.is_mock).length,by_status:count(rows,'status'),by_category:count(rows,'cat'),by_ward:count(rows,'ward')});
 const rank={high:0,medium:1,low:2};
 return text(rows.filter(x=>x.status!=='done').sort((a,b)=>rank[a.priority]-rank[b.priority]).slice(0,20)
  .map(x=>({category:x.cat,ward:x.ward,status:x.status,priority:x.priority,created:x.created,sample:!!x.is_mock})));
}

export async function POST(req){
 if(limited(req))return new Response('Too many requests',{status:429});
 const m=await req.json().catch(()=>null);
 const reply=(o,status=200)=>Response.json({jsonrpc:'2.0',id:m?.id??null,...o},{status});
 if(!m||m.jsonrpc!=='2.0'||typeof m.method!=='string')return reply({error:{code:-32600,message:'Invalid request'}},400);
 if(m.id===undefined)return new Response(null,{status:202});
 if(m.method==='initialize')return reply({result:{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'nagorik-stats',version:'1.0.0'}}});
 if(m.method==='ping')return reply({result:{}});
 if(m.method==='tools/list')return reply({result:{tools:TOOLS}});
 if(m.method==='tools/call'){
  const result=await call(m.params?.name,m.params?.arguments);
  return result?reply({result}):reply({error:{code:-32602,message:'Unknown tool'}});
 }
 return reply({error:{code:-32601,message:'Method not found'}});
}
export async function GET(){return new Response(null,{status:405,headers:{allow:'POST'}})}
