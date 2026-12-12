import { createInterface } from "node:readline";
import { Readable } from "node:stream";

const base=process.env.SUPABASE_URL;
const key=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY;
if(!base||!key)throw new Error("Missing Supabase connection.");
const headers={apikey:key,...(key.startsWith("sb_secret_")?{}:{authorization:"Bearer "+key}),accept:"application/json"};
async function read(path){
 const r=await fetch(base+"/rest/v1/"+path,{headers,signal:AbortSignal.timeout(60000)});
 const body=await r.text();
 if(!r.ok)throw new Error("Supabase HTTP "+r.status+": "+body.slice(0,300));
 return body?JSON.parse(body):[];
}
const pending=await read("levels?select=level_id&status=eq.pending&limit=1000");
const ready=await read("levels?select=level_id&status=eq.pending&level_data=not.is.null&limit=1000");
const readyIds=new Set(ready.map(x=>String(x.level_id)));
const wanted=new Set(pending.map(x=>String(x.level_id)).filter(id=>!readyIds.has(id)));
console.log("Pending IDs needing level data:",wanted.size);

async function scanMetadata(url){
 const r=await fetch(url,{signal:AbortSignal.timeout(300000)});
 if(!r.ok||!r.body)throw new Error("Metadata HTTP "+r.status);
 const rl=createInterface({input:Readable.fromWeb(r.body),crlfDelay:Infinity});
 const positions=new Map();const matches=new Map();let idx=0;
 for await(const line of rl){
  if(!line.trim())continue;
  let row;try{row=JSON.parse(line)}catch{idx++;continue}
  const id=String(row.level_id??"");
  positions.set(id,idx);
  if(wanted.has(id))matches.set(id,idx);
  idx++;
 }
 return {positions,matches,total:idx};
}

async function shardFirstId(url,label){
 const r=await fetch(url,{headers:{range:"bytes=0-2047"},redirect:"follow",signal:AbortSignal.timeout(60000)});
 if(r.status!==206){await r.body?.cancel();throw new Error(label+" prefix range HTTP "+r.status);}
 const text=await r.text();
 const match=text.match(/"level_id"\s*:\s*"?(\d+)"?/);
 if(!match)throw new Error(label+" did not expose a level_id in first 2KB.");
 return match[1];
}
async function mapDataset(label,metadataUrl,folder,prefix,count){
 console.log("Scanning",label,"metadata file.");
 const {positions,matches,total}=await scanMetadata(metadataUrl);
 console.log(label,"metadata rows:",total,"queue matches:",matches.size);
 const starts=[];
 for(let i=0;i<count;i++){
  const num=String(i).padStart(5,"0");
  const file=prefix+num+".jsonl";
  const url="https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/"+folder+"/"+file;
  const id=await shardFirstId(url,label+" shard "+num);
  const position=positions.get(id);
  if(position===undefined)throw new Error(label+" shard "+num+" first ID "+id+" did not map into its nodata metadata file.");
  starts.push({shard:i,start:position,id});
  if(i%10===0)console.log(label,"mapped shard",i,"start row",position);
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 starts.sort((a,b)=>a.start-b.start);
 for(let i=1;i<starts.length;i++)if(starts[i].start<=starts[i-1].start)throw new Error(label+" shard starts are not strictly increasing.");
 const counts=new Map();
 for(const [id,index] of matches){
  let selected=starts[0];
  for(const item of starts){if(item.start<=index)selected=item;else break;}
  counts.set(selected.shard,(counts.get(selected.shard)||0)+1);
 }
 const rows=[...counts.entries()].sort((a,b)=>a[0]-b[0]).map(([shard,n])=>({shard,count:n,start:starts.find(x=>x.shard===shard)?.start}));
 console.log(label,"candidate shard distribution:",JSON.stringify(rows));
 console.log(label,"queued matches within shard coverage:",[...counts.values()].reduce((a,b)=>a+b,0));
 return {positions,matches,starts,counts};
}
const a=await mapDataset(
 "2024_300k",
 "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl",
 "2024_300k","levels-v1-",66);
const b=await mapDataset(
 "2026_50k_rated",
 "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2026_50k_rated_nodata/2026_50k_rated_nodata.jsonl",
 "2026_50k_rated","levels-v2-",39);
const all=new Set([...a.matches.keys(),...b.matches.keys()]);
console.log("Unique pending candidate IDs across both snapshots:",all.size);
console.log("Candidate IDs already equipped with full data were excluded from mapping.");
