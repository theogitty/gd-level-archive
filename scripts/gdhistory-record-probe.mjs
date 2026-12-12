import { readFile } from "node:fs/promises";
const snapshot=JSON.parse(await readFile("migration/d1-export.json","utf8"));
const ids=snapshot.rows.map(r=>String(r.level_id));
const hits=[];
for(let offset=0;offset<ids.length;offset+=75){
 const batch=ids.slice(offset,offset+75);
 const params=new URLSearchParams({limit:"1000",filter:"online_id IN ["+batch.join(", ")+"] AND cache_search_available = true",sort:"online_id:asc"});
 const response=await fetch("https://history.geometrydash.eu/api/v1/search/level/advanced/?"+params.toString(),{headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)});
 if(!response.ok){const detail=await response.text();throw Error("GDHistory search HTTP "+response.status+": "+detail.slice(0,300))}
 const payload=await response.json();if(!Array.isArray(payload.hits))throw Error("GDHistory search had no hits array.");
 hits.push(...payload.hits);
 if(offset+75<ids.length)await new Promise(r=>setTimeout(r,1000));
}
const candidates=hits.filter(h=>h.is_public===true&&h.cache_level_string_available===true&&Number(h.cache_available_versions)>1);
console.log("Search candidates with public cached data and multiple versions: "+candidates.length);
let usable=0,downloaded=0;
for(let i=0;i<Math.min(85,candidates.length);i++){
 const hit=candidates[i];
 const r=await fetch("https://history.geometrydash.eu/api/v1/level/"+hit.online_id+"/record/",{headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)});
 const body=await r.text();
 if(!r.ok){console.log("ID "+hit.online_id+" record HTTP "+r.status);continue}
 let record;try{record=JSON.parse(body)}catch{console.log("ID "+hit.online_id+" invalid record JSON");continue}
 console.log("ID "+hit.online_id+" indexVersions="+hit.cache_available_versions+" recordId="+record.id+" recordPublic="+record.cache_is_public+" hasString="+record.level_string_available);
 if(record.cache_is_public===true&&record.level_string_available===true&&record.id){
  usable++;
  const file=await fetch("https://history.geometrydash.eu/level/"+hit.online_id+"/"+record.id+"/download/gdlvl/",{signal:AbortSignal.timeout(30000)});
  const data=await file.text();
  console.log("ID "+hit.online_id+" .gdlvl HTTP "+file.status+" type="+(file.headers.get("content-type")||"")+" bytes="+data.length+" html="+data.trimStart().startsWith("<"));
  if(file.ok&&!data.trimStart().startsWith("<")&&data.length>100)downloaded++;
 }
 if(i<Math.min(85,candidates.length)-1)await new Promise(r=>setTimeout(r,1000));
}

console.log("Record checks complete: "+Math.min(85,candidates.length)+" checked, "+usable+" with usable best-record strings, "+downloaded+" successful public .gdlvl downloads.");
