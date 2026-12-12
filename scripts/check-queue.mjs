// Read-only verification of the pending queue and PostgREST credentials.
const base=process.env.SUPABASE_URL, key=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY;
if(!base||!key)throw Error("Missing SUPABASE_URL or Supabase key.");
const headers={apikey:key,"content-type":"application/json",...(key.startsWith("sb_secret_")?{}:{authorization:"Bearer "+key})};
const rows=[],seen=new Set();
for(let offset=0;offset<10000;offset+=1000){
 const url=base+"/rest/v1/levels?select=level_id,status,level_data,last_checked_at,submitted_at,likes&status=eq.pending&order=last_checked_at.asc.nullsfirst,likes.desc.nullslast,submitted_at.asc,level_id.asc&limit=1000";
 const response=await fetch(url,{headers:{...headers,"range-unit":"items","range":offset+"-"+(offset+999)}});
 const body=await response.text();
 if(!response.ok)throw Error("Supabase queue read returned HTTP "+response.status+": "+body.slice(0,300));
 const page=body?JSON.parse(body):[];
 for(const row of page){
  const id=String(row.level_id);
  if(seen.has(id))throw Error("Duplicate level ID across queue pages: "+id);
  if(row.status!=="pending")throw Error("Non-pending row appeared in pending queue: "+id);
  seen.add(id);rows.push(row);
 }
 if(page.length<1000)break;
}
if(rows.length>=10000)throw Error("Queue reached the configured 10,000-row cap; review pagination ceiling.");
const withData=rows.filter(x=>typeof x.level_data==="string"&&x.level_data.length>0).length;
console.log("Read-only queue audit passed: "+rows.length+" pending rows; "+withData+" have imported full level data; "+(rows.length-withData)+" still need a permitted online source or local import.");
