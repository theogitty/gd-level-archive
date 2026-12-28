// Hourly Internet Archive uploader. Runs on GitHub Actions (Node 22).
import { deflateSync, gzipSync, gunzipSync } from "node:zlib";
import { archiveContentFingerprint, listArchiveVersions, nextArchiveVersion, versionedArchiveFilename, describeArchiveLevel } from "./archive-version-utils.mjs";
import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";
const base=process.env.SUPABASE_URL, key=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY;
const access=process.env.IA_S3_ACCESS_KEY, secret=process.env.IA_S3_SECRET_KEY;
if(!base||!key||!access||!secret)throw Error("Missing required repository secrets: SUPABASE_URL, SUPABASE_SECRET_KEY, IA_S3_ACCESS_KEY, IA_S3_SECRET_KEY.");
// New sb_secret_ keys belong in apikey only; legacy service-role JWTs also support Authorization.
const headers={apikey:key,...(key.startsWith("sb_secret_")?{}:{authorization:"Bearer "+key}),"content-type":"application/json"};
async function rest(path,opts={}){
 const target = path instanceof URL ? path.toString() : base+"/rest/v1/"+path;
 const method=String(opts.method||"GET").toUpperCase();
 const retryReads=method==="GET";
 let lastError=null;
 for(let attempt=0;attempt<(retryReads?3:1);attempt++){
  try{
   const r=await fetch(target,{...opts,headers:{...headers,...opts.headers},signal:opts.signal||AbortSignal.timeout(45000)});
   const t=await r.text();
   if(!r.ok){
    let code=null;try{code=JSON.parse(t)?.code||null}catch{}
    const error=new Error("Supabase REST "+r.status+": "+t.slice(0,300));
    const retryable=retryReads&&(r.status===429||r.status>=500||code==="57014");
    if(retryable&&attempt<2){lastError=error;await new Promise(resolve=>setTimeout(resolve,1000*Math.pow(2,attempt)));continue}
    error.noRetry=true;
    throw error;
   }
   return t?JSON.parse(t):null;
  }catch(error){
   lastError=error;
   if(!retryReads||error?.noRetry||attempt===2)throw error;
   await new Promise(resolve=>setTimeout(resolve,1000*Math.pow(2,attempt)));
  }
 }
 throw lastError||Error("Supabase request failed.");
}
async function patch(id,data){await rest("levels?level_id=eq."+encodeURIComponent(id)+"&status=neq.uploaded",{method:"PATCH",headers:{"prefer":"return=minimal"},body:JSON.stringify(data)})}
async function uploadToArchive(identifier,filename,content,title,description,creator,version,contentFingerprint){
 const headers={
  authorization:"LOW "+access+":"+secret,
  "content-type":"application/octet-stream",
  "x-amz-auto-make-bucket":"1",
  "x-archive-auto-make-bucket":"1",
  "x-archive-queue-derive":"0",
  "x-archive-meta-mediatype":"data",
  "x-archive-meta-title":"uri("+encodeURIComponent(title)+")",
  "x-archive-meta-description":"uri("+encodeURIComponent(description)+")",
  "x-archive-meta-creator":"uri("+encodeURIComponent(creator||"Unknown creator")+")",
  "x-archive-meta-subject":"Geometry Dash; Geometry Dash level; "+String(creator||"Unknown creator"),
  "x-archive-meta-gdla-version":String(version),
  "x-archive-meta-gdla-content-hash":String(contentFingerprint)
 };
 let target="https://s3.us.archive.org/"+encodeURIComponent(identifier)+"/"+encodeURIComponent(filename),redirects=0,lastError=null;
 for(let attempt=0;attempt<4;attempt++){
  let response;
  try{response=await fetch(target,{method:"PUT",headers,body:content,redirect:"manual",signal:AbortSignal.timeout(60000)})}
  catch(e){lastError=new Error("Internet Archive upload request failed: "+String(e).slice(0,220));if(attempt<3){await new Promise(r=>setTimeout(r,750*Math.pow(2,attempt)));continue}throw lastError}
  if([301,302,307,308].includes(response.status)&&response.headers.get("location")){if(++redirects>4)throw Error("Internet Archive redirected the upload too many times.");target=new URL(response.headers.get("location"),target).toString();attempt--;continue}
  const body=(await response.text()).trim(),isError=body.includes("<Error")||body.includes("<Code>");
  if(response.ok&&!isError)return;
  lastError=new Error("Internet Archive upload failed with HTTP "+response.status+": "+body.slice(0,350));
  if(!([408,425,429].includes(response.status)||response.status>=500)||attempt===3)throw lastError;
  await new Promise(r=>setTimeout(r,750*Math.pow(2,attempt)));
 }
 throw lastError||Error("Internet Archive upload failed after retries.");
}
async function listExistingArchiveFiles(identifier,levelId){
 const r=await fetch("https://archive.org/metadata/"+encodeURIComponent(identifier),{headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)});
 if(r.status===404)return {files:[],metadata:{}};
 if(!r.ok)throw Error("Internet Archive duplicate check returned HTTP "+r.status+"; refusing to upload until checked.");
 const m=await r.json();
 if(m&&typeof m==="object"&&(m.is_dark===true||Number(m.is_dark)===1)){
  throw Error("Internet Archive item is dark or restricted; refusing to upload or overwrite it.");
 }
 if(m&&typeof m==="object"&&(Array.isArray(m)?m.length===0:Object.keys(m).length===0))return {files:[],metadata:{}};
 if(!Array.isArray(m.files)){
  const keys=m&&typeof m==="object"?Object.keys(m).slice(0,12).join(", "):typeof m;
  throw Error("Internet Archive metadata response was not a verifiable file listing (HTTP "+r.status+", keys: "+keys+"). Refusing to upload until checked.");
 }
 return {files:listArchiveVersions(m.files,levelId),metadata:m.metadata||{}};
}
async function downloadExistingArchiveFile(identifier,filename){
 const url="https://archive.org/download/"+encodeURIComponent(identifier)+"/"+encodeURIComponent(filename);
 let lastError=null;
 for(let attempt=0;attempt<4;attempt++){
  try{
   const response=await fetch(url,{headers:{accept:"application/octet-stream"},redirect:"follow",cache:"no-store",signal:AbortSignal.timeout(30000)});
   if(response.ok){
    const archivedBytes=Buffer.from(await response.arrayBuffer());
    if(!archivedBytes.length)throw Error("Internet Archive returned an empty archived version.");
    return archivedBytes;
   }
   lastError=new Error("Internet Archive version download returned HTTP "+response.status+".");
  }catch(error){lastError=error}
  if(attempt<3)await new Promise(resolve=>setTimeout(resolve,1500*Math.pow(2,attempt)));
 }
 throw Error("Could not read the latest archived level version "+filename+": "+String(lastError?.message||lastError||"unknown error"));
}
function decodeArchiveGdlvlBytes(archivedFileBytes){
 const encoded=Buffer.from(archivedFileBytes).toString("utf8").trim();
 if(!encoded||!/^[A-Za-z0-9_+/-]+={0,2}$/.test(encoded))throw Error("Archived .gdlvl file did not contain a valid base64 payload.");
 const normalized=encoded.replace(/-/g,"+").replace(/_/g,"/");
 return Buffer.from(normalized,"base64");
}
async function verifyArchiveFile(identifier,filename,expectedContent){
 const url="https://archive.org/download/"+encodeURIComponent(identifier)+"/"+encodeURIComponent(filename);
 const expected=Buffer.from(expectedContent,"utf8");
 let lastError=null;
 for(let attempt=0;attempt<4;attempt++){
  try{
   const response=await fetch(url,{headers:{accept:"application/octet-stream"},redirect:"follow",cache:"no-store",signal:AbortSignal.timeout(20000)});
   if(response.ok){
    const actual=Buffer.from(await response.arrayBuffer());
    if(!actual.equals(expected)){
     const error=new Error("Internet Archive file content does not match the exact uploaded bytes; refusing to mark this level archived.");
     error.permanent=true;
     throw error;
    }
    console.log("Verified exact archived file bytes for "+identifier+"/"+filename+".");
    return;
   }
   lastError=new Error("Internet Archive download verification returned HTTP "+response.status+".");
  }catch(error){
   if(error?.permanent)throw error;
   lastError=error;
  }
  if(attempt<3)await new Promise(resolve=>setTimeout(resolve,2000*Math.pow(2,attempt)));
 }
 throw Error("Could not verify the archived file contents for "+identifier+"/"+filename+": "+String(lastError?.message||lastError||"unknown verification error"));
}
// The intake API caps the pending queue at 10,000 rows. Do not impose a smaller
// per-run batch cap: the internal deadline and Archive.org rationing check below
// determine how many uploads can safely complete in this execution.
const MAX_LEVELS_PER_RUN=10_000;
// Failed rows may be retried after a short fixed cooldown. Queue size should not
// increase this delay; otherwise large archives would leave failures untouched
// for weeks even when the hourly uploader has ample capacity.
const RETRY_COOLDOWN_HOURS=6;
const now=Date.now(),runDeadline=now+22*60*1000,minRowBudgetMs=8*60*1000,forcedSlot=Number(process.env.FORCE_UPLOAD_SLOT||0),isForced=Number.isSafeInteger(forcedSlot)&&forcedSlot>0,slot=isForced?forcedSlot:Math.floor(now/(15*60*1000));
const UPLOAD_CONCURRENCY=3;
if(isForced){
 const claimed=await rest("hourly_runs?hour_slot=eq."+slot+"&outcome=eq.manual%3Arequested",{method:"PATCH",headers:{"prefer":"return=representation"},body:JSON.stringify({outcome:"manual:running"})});
 if(!claimed?.length){console.log("Manual upload reservation is missing or already claimed.");process.exit(0)}
 console.log("Running a manually requested upload check.");
}else{
 const lock=await rest("hourly_runs?on_conflict=hour_slot",{method:"POST",headers:{"prefer":"resolution=ignore-duplicates,return=representation"},body:JSON.stringify({hour_slot:slot,started_at:now,outcome:"running"})});
 if(!lock?.length){console.log("This hourly slot has already been processed.");process.exit(0)}
}
try{
 const pending=[];
 const pendingUrl = new URL("/rest/v1/levels?select=level_id,source_url,submitted_at,title,likes,metadata_json,last_checked_at&status=eq.pending&level_data=not.is.null&order=likes.desc.nullslast,submitted_at.asc",base);
 for(let offset=0;offset<10000;offset+=1000){
  const pageUrl=supabaseOffsetPage(pendingUrl,offset,1000);
  const page=await rest(pageUrl);
  if(!Array.isArray(page))throw Error("Supabase pending queue page was not an array.");
  pending.push(...page);if(page.length<1000)break;
 }
 const cutoff=Date.now()-RETRY_COOLDOWN_HOURS*3600000;
 // Do not repeatedly hit Boomlings while its API is returning HTTP 403. Only
 // process rows that already contain full level data from an approved import.
 const selected=pending.filter(x=>isForced||!x.last_checked_at||Number(x.last_checked_at)<=cutoff).sort((a,b)=>Number(a.last_checked_at||0)-Number(b.last_checked_at||0)||Number(b.likes||0)-Number(a.likes||0)||Number(a.submitted_at||0)-Number(b.submitted_at||0)||String(a.level_id).localeCompare(String(b.level_id))).slice(0,MAX_LEVELS_PER_RUN);
 // Log the complete selected ID set before checking Archive.org availability.
 console.log("UPLOADER_BATCH_SELECTED "+JSON.stringify({
  selectedCount:selected.length,
  levelIds:selected.map(row=>String(row.level_id))
 }));
 if(!selected.length){await finish("empty");console.log("No eligible pending level with imported full data is waiting.");process.exit(0)}
 const limitUrl=new URL("https://s3.us.archive.org/");limitUrl.searchParams.set("check_limit","1");limitUrl.searchParams.set("accesskey",access);limitUrl.searchParams.set("bucket","gd-level-archive-"+selected[0].level_id);
 const lr=await fetch(limitUrl,{headers:{accept:"application/json"},signal:AbortSignal.timeout(15000)});
 const limitText=await lr.text();
 let ld=null;
 try{ld=limitText?JSON.parse(limitText):null}catch{}
 const limitOverRaw=ld&&typeof ld==="object"?ld.over_limit:undefined;
 const limitOverValue=limitOverRaw===undefined?null:Number(limitOverRaw);
 const rationingRaw=ld&&typeof ld==="object"?ld.detail?.rationing_engaged:undefined;
 const rationingValue=rationingRaw===undefined?null:Number(rationingRaw);
 const limitCheckVerified=lr.ok&&!!ld&&typeof ld==="object"&&Object.hasOwn(ld,"over_limit")&&limitOverValue===0;
 const limitReason=!lr.ok?"http_"+lr.status:!ld||typeof ld!=="object"?"invalid_json":!Object.hasOwn(ld,"over_limit")?"missing_over_limit":limitOverValue!==0?"over_limit":rationingValue!==null&&rationingValue>0?"rationing_engaged":null;
 console.log("INTERNET_ARCHIVE_LIMIT_CHECK "+JSON.stringify({
  httpStatus:lr.status,httpOk:lr.ok,contentType:lr.headers.get("content-type"),
  responseBytes:Buffer.byteLength(limitText),responseKeys:ld&&typeof ld==="object"?Object.keys(ld).slice(0,12):[],
  overLimit:limitOverRaw===undefined?null:limitOverRaw,
  rationingEngaged:rationingRaw===undefined?null:rationingRaw,
  verified:limitCheckVerified,reason:limitReason
 }));
 if(!limitCheckVerified||(rationingValue!==null&&rationingValue>0)){
  const pauseReason=limitReason||"rationing_engaged";
  await finish("paused:archive-org-limit:"+pauseReason);
  console.log("UPLOADER_BATCH_PAUSED "+JSON.stringify({
   reason:"archive-org-limit",
   detail:pauseReason,
   selectedCount:selected.length
  }));
  console.log("Internet Archive is not accepting this upload batch ("+pauseReason+"); no upload attempted.");
  process.exit(0);
 }
 // Fetch and process each selected payload inside its own item-level error boundary.
 // A disappearing or unreadable row must not abort the rest of the batch.
 let uploaded=0,unchanged=0,failed=0,deferredForBudget=0;
 const uploadQueue={nextIndex:0,stopStarting:false};
 async function uploadWorker(){
  while(!uploadQueue.stopStarting){
   if(Date.now()+minRowBudgetMs>runDeadline){
    uploadQueue.stopStarting=true;
    return;
   }
   const index=uploadQueue.nextIndex;
   if(index>=selected.length)return;
   uploadQueue.nextIndex=index+1;
   const row=selected[index];
  const id=String(row.level_id),identifier="gd-level-archive-"+id;
  try{
   const levelUrl="levels?select=level_data&level_id=eq."+encodeURIComponent(id)+"&status=eq.pending&level_data=not.is.null&limit=1";
   const levelRows=await rest(levelUrl);
   if(!Array.isArray(levelRows)||levelRows.length!==1||typeof levelRows[0].level_data!=="string"||levelRows[0].level_data.length<10){
    throw Error("Playable data for this level was not available during its individual fetch.");
   }
   row.level_data=levelRows[0].level_data;
   await new Promise(resolve=>setTimeout(resolve,150));
   const meta=typeof row.metadata_json==="string"?JSON.parse(row.metadata_json):row.metadata_json||{};
   let fields={};
   if(typeof row.level_data==="string"&&row.level_data.length>10){
    const importedDifficulty=String(meta.difficulty||"").toLowerCase();
    const importedNumerator=({easy:10,normal:20,hard:30,harder:40,insane:50,auto:0})[importedDifficulty]??0;
    const lengthCode=({tiny:0,short:1,medium:2,long:3,xl:4})[String(meta.length||"").toLowerCase()]??0;
    const gameVersionCode=Number(String(meta.gameVersion||"").replaceAll(".",""))||0;
    fields={
     "1":id,"2":meta.name||row.title||"Untitled Geometry Dash level","3":Buffer.from(String(meta.description||""),"utf8").toString("base64"),
     "4":deflateSync(Buffer.from(row.level_data,"utf8")).toString("base64").replaceAll("+","-").replaceAll("/","_"),
     "5":String(meta.version||1),"6":meta.playerID||"0","9":String(importedNumerator),"10":String(meta.downloads||0),
     "12":String(meta.officialSong??meta.songID??0),"13":String(gameVersionCode),"14":String(row.likes||0),
     "15":String(lengthCode),"17":/demon/.test(importedDifficulty)?"1":"0","18":String(meta.stars||0),
     "25":meta.auto?"1":"0","31":meta.twoPlayer?"1":"0","35":String(meta.customSong||0),"38":meta.verifiedCoins?"1":"0",
     "37":String(meta.coins||0),"39":String(meta.starsRequested||0),"42":String(meta.epicValue||0),"43":String(meta.demonType||0),
     "45":String(meta.objects||0),"46":String(meta.editorTime||0),"47":String(meta.totalEditorTime||0),"52":String(meta.songIDs||""),"53":String(meta.sfxIDs||""),
     "57":String(meta.timestamp||""),"28":meta.uploadDate||""
    };
    console.log("Using GDEX-imported data for level "+id+".");
   }else{
    throw Error("No imported full level data; automatic Boomlings retrieval is disabled.");
   }
   const title=fields["2"]||row.title||"Untitled Geometry Dash level",creator=meta.author||"Unknown creator",difficultyLabel=meta.difficulty||"Unrated",date=fields["28"]||meta.uploadDate||"Unknown date";
   const xmlEscape=v=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
   const difficultyNumerator=Number(fields["9"]||0),isDemon=Number(fields["17"]||0)===1;
   const difficultyMap={10:1,20:2,30:3,40:4,50:5},textDifficulty={auto:0,easy:1,normal:2,hard:3,harder:4,insane:5,demon:6,"easy demon":6,"medium demon":6,"hard demon":6,"insane demon":6,"extreme demon":6};
   const levelDifficulty=difficultyMap[difficultyNumerator]??textDifficulty[String(meta.difficulty||"").toLowerCase()]??0;
   const entries=[["k1",fields["1"],1],["k2",title],["k3",fields["3"]||""],["k4",fields["4"]],["k5",String(meta.author||"").slice(0,200)],["k6",fields["6"]||meta.playerID||0,1],["k7",isDemon?6:levelDifficulty,1],["k8",fields["12"],1],["k11",fields["10"],1],["k13",true,2],["k14",false,2],["k15",true,2],["k16",fields["5"],1],["k17",fields["13"],1],["k21",2,1],["k22",fields["14"]!==undefined?fields["14"]:(row.likes||0),1],["k23",Number(fields["15"]||0),1],["k25",isDemon,2],["k26",fields["18"],1],["k27",fields["19"],1],["k33",Number(fields["25"]||0)===1,2],["k42",fields["30"],1],["k43",Number(fields["31"]||0)===1,2],["k45",fields["35"],1],["k48",fields["45"],1],["k50",51,1],["k60",meta.accountID||0,1],["k64",fields["37"],1],["k65",Number(fields["38"]||0)===1,2],["k66",fields["39"],1],["k72",Number(fields["40"]||0)===1,2],["k75",fields["42"],1],["k76",fields["43"],1],["k80",fields["46"],1],["k81",fields["47"],1],["k104",fields["52"]||""],["k105",fields["53"]||""],["k95",fields["57"],1]];
   const plist='<?xml version="1.0" encoding="UTF-8"?>'+'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'+'<plist version="1.0" gjver="2.0"><dict>'+entries.map(([k,v,t])=>'<key>'+k+'</key>'+(t===1?'<integer>'+Math.trunc(Number(v)||0)+'</integer>':t===2?(v?'<true/>':'<false/>'):'<string>'+xmlEscape(v)+'</string>')).join("")+'</dict></plist>';
   const bytes=gzipSync(Buffer.from(plist,"utf8"),{level:9});
   if(!gunzipSync(bytes).equals(Buffer.from(plist,"utf8")))throw Error("Local gzip round-trip validation failed; refusing to upload.");
   const file=bytes.toString("base64").replace(/\+/g,"-").replace(/\//g,"_");
    const versions=await listExistingArchiveFiles(identifier,id);
    const latest=versions.files.length?versions.files[versions.files.length-1]:null;
    const fingerprint=archiveContentFingerprint(bytes);
    const levelDescription=describeArchiveLevel({
     id,title,author:creator,difficulty:difficultyLabel,length:meta.length||"Unknown",
     version:meta.version||1,gameVersion:meta.gameVersion||"Unknown",uploadDate:date,
     description:meta.description||""
    });
    let versionNumber=1;
    if(latest){
     // Compare playable objects and meaningful level details, not mutable
     // download/like counts. An unchanged resubmission is marked as a no-op.
     const previousArchivedFile=await downloadExistingArchiveFile(identifier,latest.name);
     const previousFingerprint=archiveContentFingerprint(decodeArchiveGdlvlBytes(previousArchivedFile));
     if(previousFingerprint===fingerprint){
      const checkedAt=Date.now();
      await patch(id,{
       status:"uploaded",title,archive_identifier:identifier,
       archive_url:"https://archive.org/details/"+identifier,archived_at:checkedAt,
       last_checked_at:checkedAt,
       last_error:"No changes detected; the latest archived version already matches this submission."
      });
      unchanged++;
      console.log("NO_CHANGES "+id+": submission matches archived version "+latest.version+"; no new file uploaded.");
      continue;
     }
     versionNumber=nextArchiveVersion(versions.files,id);
    }
    const filename=versionedArchiveFilename(title,id,versionNumber);
    await uploadToArchive(identifier,filename,file,title,levelDescription,creator,versionNumber,fingerprint);
    await verifyArchiveFile(identifier,filename,file);
    // Keep the canonical source payload in Supabase; IA holds every version
    // as a separate file inside the level's stable item identifier.
    await patch(id,{
     status:"uploaded",title,archive_identifier:identifier,
     archive_url:"https://archive.org/details/"+identifier,archived_at:Date.now(),
     last_checked_at:Date.now(),last_error:null
    });
    uploaded++;
    console.log("VERSION_UPLOADED "+id+": archived version "+versionNumber+" as "+filename+".");
  }catch(e){failed++;await patch(id,{last_error:String(e?.message||e).slice(0,900),last_checked_at:Date.now()});console.error("Level "+id+":",e?.message||e)}
  }
 }
 const workerCount=Math.min(UPLOAD_CONCURRENCY,selected.length);
 console.log("UPLOADER_PARALLELISM "+JSON.stringify({concurrency:workerCount}));
 await Promise.all(Array.from({length:workerCount},()=>uploadWorker()));
 deferredForBudget=Math.max(0,selected.length-uploadQueue.nextIndex);
 if(deferredForBudget)console.warn("Stopping before the run deadline; deferred "+deferredForBudget+" level(s) safely to a later run.");
 await finish("uploaded:"+uploaded+";unchanged:"+unchanged+";failed:"+failed+";deferred:"+deferredForBudget);
}catch(e){await finish("failed:"+String(e?.message||e).slice(0,500));throw e}
async function finish(outcome){const finalOutcome=isForced?"manual:complete:"+outcome:outcome;await rest("hourly_runs?hour_slot=eq."+slot,{method:"PATCH",headers:{"prefer":"return=minimal"},body:JSON.stringify({finished_at:Date.now(),outcome:finalOutcome})})}