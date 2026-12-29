// Public intake API for GD Level Archive. Deploy as Supabase Edge Function "archive-api".
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"access-control-allow-origin":"*","access-control-allow-headers":"authorization, x-client-info, apikey, content-type, x-archive-admin-token","access-control-allow-methods":"GET, POST, OPTIONS","content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const reply=(data:any,status=200)=>new Response(JSON.stringify(data),{status,headers:cors});
const supabaseUrl=Deno.env.get("SUPABASE_URL")!;
const secretKeys=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}");
const serviceKey=secretKeys.default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if(!serviceKey)throw new Error("Supabase secret API key is not configured.");
const db=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false}});
const BOOMLINGS_SECRET="Wmfd2893gb7";
async function boomlingsPost(endpoint:string,values:Record<string,string|number>){
 const form=new URLSearchParams({
  secret:BOOMLINGS_SECRET,gameVersion:"22",binaryVersion:"51",
  ...Object.fromEntries(Object.entries(values).map(([key,value])=>[key,String(value)]))
 });
 let lastError:unknown;
 for(let attempt=0;attempt<3;attempt++){
  try{
   const response=await fetch("https://www.boomlings.com/database/"+endpoint,{
    method:"POST",
    headers:{"accept":"text/plain","content-type":"application/x-www-form-urlencoded","user-agent":""},
    body:form,signal:AbortSignal.timeout(20000)
   });
   const body=await response.text();
   if(response.ok)return body;
   const retryable=response.status===408||response.status===425||response.status===429||response.status>=500;
   const message="Boomlings "+endpoint+" returned HTTP "+response.status+": "+body.replace(/\\s+/g," ").trim().slice(0,160);
   if(!retryable||attempt===2)throw Error(message);
   const retryAfter=Number(response.headers.get("retry-after")||0);
   await new Promise(resolve=>setTimeout(resolve,Math.min(8000,Math.max(500*(attempt+1),retryAfter*1000))));
   lastError=Error(message);
  }catch(error){
   lastError=error;
   const message=String((error as any)?.message||error);
   if(!/fetch failed|network|timeout|timed? ?out|HTTP 408|HTTP 425|HTTP 429|HTTP 5\\d\\d/i.test(message)||attempt===2)throw error;
   await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
  }
 }
 throw lastError||Error("Boomlings request failed.");
}
function parseGDColonFields(value:string){
 const parts=String(value||"").split(":");
 const fields:Record<string,string>={};
 for(let index=0;index+1<parts.length;index+=2){
  if(/^\\d+$/.test(parts[index]))fields[parts[index]]=parts[index+1];
 }
 return fields;
}
function decodeGDBase64(value:string){
 try{return new TextDecoder().decode(Uint8Array.from(atob(String(value||"")),c=>c.charCodeAt(0)))}catch{return ""}
}
function gdDifficulty(fields:Record<string,string>){
 if(fields["25"]==="1")return "Auto";
 if(fields["17"]==="1")return ({"3":"Easy Demon","4":"Medium Demon","0":"Hard Demon","5":"Insane Demon","6":"Extreme Demon"} as Record<string,string>)[fields["43"]]||"Demon";
 return ({"10":"Easy","20":"Normal","30":"Hard","40":"Harder","50":"Insane"} as Record<string,string>)[fields["9"]]||"Unrated";
}
async function boomlingsLevelById(levelID:string){
 const body=await boomlingsPost("getGJLevels21.php",{
  type:10,str:levelID,page:0,total:0,diff:"-",len:"-",uncompleted:0,
  onlyCompleted:0,featured:0,original:0,twoPlayer:0,coins:0,dvs:3,gdw:0
 });
 if(!body.trim()||body.trim()==="-1")return null;
 const sections=body.split("#");
 const creators=new Map<string,{username:string;accountID:string}>();
 for(const entry of String(sections[1]||"").split("|").filter(Boolean)){
  const [playerID,username,accountID]=entry.split(":");
  if(/^\\d{1,12}$/.test(String(playerID||"")))creators.set(String(playerID),{username:String(username||""),accountID:String(accountID||"")});
 }
 const rawLevels=String(sections[0]||"").split("|").filter(Boolean);
 for(const raw of rawLevels){
  const fields=parseGDColonFields(raw),id=String(fields["1"]||"");
  if(id!==levelID)continue;
  const creator=creators.get(String(fields["6"]||""));
  const gameVersion=Number(fields["13"]||0);
  const exactUploadTime=Number(fields["62"]||0);
  return {
   id,name:String(fields["2"]||""),title:String(fields["2"]||""),
   likes:Number(fields["14"]||0),author:String(creator?.username||""),
   description:decodeGDBase64(fields["3"]),playerID:String(fields["6"]||""),
   accountID:String(creator?.accountID||""),difficulty:gdDifficulty(fields),
   length:({"0":"Tiny","1":"Short","2":"Medium","3":"Long","4":"XL","5":"Platformer"} as Record<string,string>)[fields["15"]]||"",
   stars:Number(fields["18"]||0),gameVersion:gameVersion>0?(gameVersion/10).toFixed(1):"",
   downloads:Number(fields["10"]||0),version:Number(fields["5"]||1),
   officialSong:Number(fields["12"]||0),customSong:String(fields["35"]||"0"),
   twoPlayer:fields["31"]==="1",auto:fields["25"]==="1",verifiedCoins:fields["38"]==="1",
   starsRequested:Number(fields["39"]||0),epicValue:Number(fields["42"]||0),
   demonType:Number(fields["43"]||0),objects:Number(fields["45"]||0),
   timestamp:exactUploadTime>0?exactUploadTime*1000:0,uploadDate:String(fields["28"]||"")
  };
 }
 return null;
}
async function publicRateAllowed(req:Request){
 const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip));
 const ipHash=hexDigest(hash);
 const {data,error}=await db.rpc("consume_rate_limit",{p_ip_hash:ipHash,p_now:Date.now()});
 if(error)throw error;
 return data===true;
}
function archiveAdminAuthorized(req:Request){
 const expected=Deno.env.get("MANUAL_UPLOAD_SECRET")||"";
 const supplied=req.headers.get("x-archive-admin-token")||"";
 if(!expected||!supplied)return false;
 const a=new TextEncoder().encode(expected),b=new TextEncoder().encode(supplied);
 let mismatch=a.length^b.length;
 for(let i=0;i<Math.max(a.length,b.length);i++)mismatch|=(a[i]||0)^(b[i]||0);
 return mismatch===0;
}
function hexDigest(value:ArrayBuffer){
 return [...new Uint8Array(value)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function normalizeRequesterId(value:unknown):string|null{
 const id=String(value||"").trim().toLowerCase();
 return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)?id:null;
}
function boomlingsHash1(encoded:string){
 let material="";
 if(encoded.length<41)material=encoded;
 else{
  const sample=Array(40).fill("?");
  const stride=Math.floor(encoded.length/40);
  for(let i=0;i<40;i++)sample[i]=encoded[i*stride];
  material=sample.join("");
 }
 return material+"xI25fpAapCQg";
}
async function decodeBoomlingsGzip(encoded:string){
 if(!encoded||encoded.length>16_000_000)throw Error("Compressed level data is missing or exceeds the 16 MB limit.");
 let normalized=encoded.replace(/-/g,"+").replace(/_/g,"/");
 normalized+="=".repeat((4-(normalized.length%4))%4);
 let binary:string;
 try{binary=atob(normalized)}catch{throw Error("Boomlings level string is not valid Base64.");}
 const compressed=Uint8Array.from(binary,c=>c.charCodeAt(0));
 const stream=new Response(compressed).body!.pipeThrough(new DecompressionStream("gzip"));
 const reader=stream.getReader(),chunks:Uint8Array[]=[];
 let size=0;
 while(true){
  const {value,done}=await reader.read();
  if(done)break;
  size+=value.byteLength;
  if(size>32*1024*1024){await reader.cancel();throw Error("Decompressed level data exceeds the 32 MB safety limit.");}
  chunks.push(value);
 }
 const bytes=new Uint8Array(size);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 let levelData="";
 try{levelData=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}catch{throw Error("Decoded level data is not valid UTF-8.");}
 if(bytes.byteLength<20||!levelData.includes(",")||!levelData.includes(";"))throw Error("Decoded level data failed structural validation.");
 return {levelData,bytes};
}
async function normalizeInput(v:string){
 let id=v.trim();try{const u=new URL(id);if(!["gdbrowser.com","www.gdbrowser.com"].includes(u.hostname))throw Error();id=u.pathname.split("/").filter(Boolean).pop()||""}catch{}
 if(!/^[0-9]{1,12}$/.test(id))throw Error("Only numeric level IDs and GDBrowser level links are supported.");
 const d=await boomlingsLevelById(id);
 if(!d)throw Error("The official Geometry Dash server did not return level "+id+".");
 return {id:String(d.id||id),name:String(d.name||""),title:String(d.name||""),likes:Number(d.likes||0),author:String(d.author||""),description:String(d.description||""),playerID:String(d.playerID||""),accountID:String(d.accountID||""),difficulty:String(d.difficulty||""),length:String(d.length||""),stars:Number(d.stars||0),gameVersion:String(d.gameVersion||""),downloads:Number(d.downloads||0),version:Number(d.version||1),officialSong:Number(d.officialSong||0),customSong:String(d.customSong||"0"),twoPlayer:Boolean(d.twoPlayer),auto:Boolean(d.auto),verifiedCoins:Boolean(d.verifiedCoins),starsRequested:Number(d.starsRequested||0),epicValue:Number(d.epicValue||0),demonType:Number(d.demonType||0),objects:Number(d.objects||0),timestamp:Number(d.timestamp||0),uploadDate:String(d.uploadDate||"")};
}
async function enqueueNewgroundsSongs(levelRows:any[]){
 const songs=new Map<string,{song_id:string,status:string,source_url:string,created_at:number,updated_at:number}>();
 const links:any[]=[];
 const now=Date.now();
 for(const row of levelRows||[]){
  const id=String(row?.level_id||row?.id||"").trim();
  if(!/^[0-9]{1,12}$/.test(id))continue;
  const meta=row?.metadata_json&&typeof row.metadata_json==="object"?row.metadata_json:{};
  const rawSongId=String(meta.customSong&&String(meta.customSong)!=="0"?meta.customSong:meta.serverFields?.["35"]??row?.customSong??"0").trim();
  if(!/^[0-9]{1,12}$/.test(rawSongId)||Number(rawSongId)<=0)continue;
  const songId=String(Number(rawSongId));
  songs.set(songId,{song_id:songId,status:"pending",source_url:"https://www.newgrounds.com/audio/listen/"+songId,created_at:now,updated_at:now});
  links.push({level_id:id,song_id:songId,created_at:now});
 }
 if(!songs.size)return {queued:0,linked:0};
 const songRows=[...songs.values()];
 const {error:songError}=await db.from("newgrounds_songs").upsert(songRows,{onConflict:"song_id",ignoreDuplicates:true});
 if(songError)throw songError;
 const uniqueLinks=[...new Map(links.map(x=>[x.level_id+":"+x.song_id,x])).values()];
 for(let offset=0;offset<uniqueLinks.length;offset+=500){
  const {error:linkError}=await db.from("level_newgrounds_songs").upsert(uniqueLinks.slice(offset,offset+500),{onConflict:"level_id,song_id",ignoreDuplicates:true});
  if(linkError)throw linkError;
 }
 const {error:metadataError}=await db.rpc("gdla_merge_custom_song_ids",{p_links:uniqueLinks});
 if(metadataError)throw metadataError;
 return {queued:songRows.length,linked:uniqueLinks.length};
}
const archiveItemCountCache = new Map<string,{count:number;checkedAt:number}>();
async function getArchivedItemCount(prefix:string){
 const now=Date.now();
 const cached=archiveItemCountCache.get(prefix);
 if(cached&&now-cached.checkedAt<5*60*1000)return cached;
 const params=new URLSearchParams({
  q:"_uploader_useritem:@gd_level_archive_ AND identifier:"+prefix+"*",
  output:"json",rows:"1",page:"1"
 });
 const response=await fetch("https://archive.org/advancedsearch.php?"+params.toString(),{
  headers:{accept:"application/json"},signal:AbortSignal.timeout(15000)
 });
 if(!response.ok)throw Error("Internet Archive advanced search returned HTTP "+response.status+" for "+prefix+".");
 const result:any=await response.json();
 const count=Number(result?.response?.numFound);
 if(!Number.isSafeInteger(count)||count<0)throw Error("Internet Archive returned an invalid item count for "+prefix+".");
 const value={count,checkedAt:now};
 archiveItemCountCache.set(prefix,value);
 return value;
}
async function countStatus(table:string,idField:string,status:string):Promise<number>{
 const {count,error}=await db.from(table).select(idField,{count:"exact",head:true}).eq("status",status);
 if(error)throw error;
 return Number(count||0);
}
async function safeArchiveCount(prefix:string){
 try{
  const result=await getArchivedItemCount(prefix);
  return {count:result.count,verified:true as const,checkedAt:result.checkedAt};
 }catch(error){
  console.error("archive count "+prefix,error);
  return {count:null,verified:false as const,checkedAt:null};
 }
}

Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 const url=new URL(req.url),path=url.pathname.replace(/\/$/,"");
 if(req.method==="GET"&&path.endsWith("/health")){
  try{
   const statusQueries=[
    ["levels","level_id","pending"],["levels","level_id","uploaded"],["levels","level_id","failed"],
    ["profiles","player_id","pending"],["profiles","player_id","uploaded"],["profiles","player_id","failed"],
    ["profiles","player_id","invalid"],["profiles","player_id","restricted"],
    ["newgrounds_songs","song_id","pending"],["newgrounds_songs","song_id","uploaded"],
    ["newgrounds_songs","song_id","failed"],["newgrounds_songs","song_id","permission_required"],
    ["newgrounds_songs","song_id","unavailable"]
   ] as const;
   const [statusCounts,archiveCounts,crawlResult]=await Promise.all([
    Promise.all(statusQueries.map(async([table,idField,status])=>({
     key:table+":"+status,count:await countStatus(table,idField,status)
    }))),
    Promise.all([
     safeArchiveCount("gd-level-archive-"),
     safeArchiveCount("gd-profile-archive-"),
     safeArchiveCount("gd-newgrounds-song-")
    ]),
    db.from("profile_crawl_state").select(
     "next_player_id,checked_ids,profiles_found,profiles_missing,profiles_queued,profiles_archived,profiles_duplicate,profiles_invalid,profiles_restricted,last_player_id,last_outcome,updated_at"
    ).eq("id",true).maybeSingle()
   ]);
   if(crawlResult.error)throw crawlResult.error;
   const counts:any={};
   for(const item of statusCounts)counts[item.key]=item.count;
   const levels={
    pending:counts["levels:pending"],uploadedRows:counts["levels:uploaded"],failed:counts["levels:failed"],
    archived:archiveCounts[0].count,archiveCountVerified:archiveCounts[0].verified
   };
   const profiles={
    pending:counts["profiles:pending"],uploadedRows:counts["profiles:uploaded"],failed:counts["profiles:failed"],
    invalid:counts["profiles:invalid"],restricted:counts["profiles:restricted"],
    archived:archiveCounts[1].count,archiveCountVerified:archiveCounts[1].verified
   };
   const newgroundsSongs={
    pending:counts["newgrounds_songs:pending"],uploadedRows:counts["newgrounds_songs:uploaded"],
    failed:counts["newgrounds_songs:failed"],permissionRequired:counts["newgrounds_songs:permission_required"],
    unavailable:counts["newgrounds_songs:unavailable"],
    archived:archiveCounts[2].count,archiveCountVerified:archiveCounts[2].verified
   };
   const waiting=levels.pending+levels.failed+profiles.pending+profiles.failed+
    newgroundsSongs.pending+newgroundsSongs.failed+newgroundsSongs.permissionRequired;
   const allArchiveCountsVerified=archiveCounts.every(item=>item.verified);
   const archived=allArchiveCountsVerified
    ?Number(levels.archived||0)+Number(profiles.archived||0)+Number(newgroundsSongs.archived||0)
    :null;
   const archivedRows=levels.uploadedRows+profiles.uploadedRows+newgroundsSongs.uploadedRows+
    newgroundsSongs.permissionRequired;
   const checkedAt=Math.max(...archiveCounts.map(item=>item.checkedAt||0));
   const crawl=crawlResult.data||null;
   return reply({
    ok:true,database:"reachable",pending:waiting,uploaded:archivedRows,archived,
    archiveCountVerified:allArchiveCountsVerified,
    archiveCountCheckedAt:checkedAt?new Date(checkedAt).toISOString():null,
    statistics:{
     levels,profiles,newgroundsSongs,
     totals:{waiting,archived,archivedCountVerified:allArchiveCountsVerified}
    },
    profileCrawl:crawl?{
     nextPlayerId:Number(crawl.next_player_id||1),
     idsChecked:Number(crawl.checked_ids||0),
     validProfilesFound:Number(crawl.profiles_found||0),
     missingSkipped:Number(crawl.profiles_missing||0),
     queued:Number(crawl.profiles_queued||0),
     alreadyArchived:Number(crawl.profiles_archived||0),
     duplicates:Number(crawl.profiles_duplicate||0),
     invalidSkipped:Number(crawl.profiles_invalid||0),
     restrictedSkipped:Number(crawl.profiles_restricted||0),
     lastPlayerId:crawl.last_player_id?String(crawl.last_player_id):null,
     lastOutcome:String(crawl.last_outcome||""),
     updatedAt:crawl.updated_at?new Date(Number(crawl.updated_at)).toISOString():null
    }:null,
    checkedAt:new Date().toISOString()
   });
  }catch(e){console.error("archive-api health",e);return reply({ok:false,error:"Database or archive statistics check failed: "+String((e as any)?.message||e).slice(0,200)},503)}
 }


 if(req.method==="GET"&&path.endsWith("/archive/level")){
  try{
   if(!await publicRateAllowed(req))return reply({error:"Level-detail rate limit reached. Wait a minute and try again."},429);
   const id=String(url.searchParams.get("id")||"").trim();
   if(!/^[0-9]{1,12}$/.test(id))return reply({error:"A numeric Geometry Dash level ID is required."},400);
   const identifier="gd-level-archive-"+id;
   const response=await fetch("https://archive.org/metadata/"+encodeURIComponent(identifier),{
    headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)
   });
   if(response.status===404)return reply({ok:true,found:false,id,identifier,versions:[]});
   if(!response.ok)throw Error("Internet Archive metadata returned HTTP "+response.status+".");
   const data=await response.json();
   if(data?.is_dark===true||Number(data?.is_dark)===1)return reply({ok:false,error:"This Internet Archive item is dark or restricted; its versions cannot be displayed."},403);
   if(!data||Array.isArray(data)||typeof data!=="object"||!Array.isArray(data.files)){
    if(data&&typeof data==="object"&&!Array.isArray(data)&&Object.keys(data).length===0)return reply({ok:true,found:false,id,identifier,versions:[]});
    throw Error("Internet Archive returned an unverifiable item record.");
   }
   const versionPattern=new RegExp("(?:^|-)"+id+"(?:-v([1-9][0-9]*))?\\.gdlvl$","i");
   const versions=data.files.flatMap((item:any)=>{
    if(typeof item?.name!=="string")return [];
    const match=item.name.match(versionPattern);
    if(!match&&item.name!==id+".gdlvl")return [];
    const version=match?(match[1]?Number(match[1]):1):1;
    return [{
     version,name:item.name,size:Number(item.size||0),
     modifiedAt:item.mtime?new Date(Number(item.mtime)*1000).toISOString():null,
     downloadUrl:"https://archive.org/download/"+encodeURIComponent(identifier)+"/"+encodeURIComponent(item.name)
    }];
   }).sort((a:any,b:any)=>a.version-b.version||(a.modifiedAt||"").localeCompare(b.modifiedAt||"")||a.name.localeCompare(b.name));
   return reply({
    ok:true,found:versions.length>0,id,identifier,
    title:String(data.metadata?.title||identifier),
    description:String(data.metadata?.description||""),
    creator:String(data.metadata?.creator||""),
    date:String(data.metadata?.date||""),
    itemUrl:"https://archive.org/details/"+encodeURIComponent(identifier),
    totalVersions:versions.length,
    latestVersion:versions.length?versions[versions.length-1].version:null,
    versions
   });
  }catch(e){console.error("archive level detail",e);return reply({ok:false,error:"Could not load this level's Internet Archive versions: "+String((e as any)?.message||e).slice(0,200)},502)}
 }

 if(req.method==="GET"&&path.endsWith("/archive/search")){
  try{
   if(!await publicRateAllowed(req))return reply({error:"Search rate limit reached. Wait a minute and try again."},429);
   const rawQuery=String(url.searchParams.get("q")||"").trim().slice(0,120);
   if(rawQuery.length<2)return reply({error:"Enter at least two characters to search the Internet Archive profile."},400);
   const requestedType=String(url.searchParams.get("type")||"");
   const searchType=requestedType==="songs"?"songs":requestedType==="profiles"?"profiles":"levels";
   const page=Math.min(400,Math.max(1,Number(url.searchParams.get("page")||1)||1));
   const prefix=searchType==="songs"?"gd-newgrounds-song-":searchType==="profiles"?"gd-profile-archive-":"gd-level-archive-";

   // Numeric ID searches read the exact Internet Archive item, avoiding
   // Advanced Search's eventual consistency while keeping the same uploader profile.
   if(/^[0-9]{1,12}$/.test(rawQuery)){
    const identifier=prefix+rawQuery;
    const response=await fetch("https://archive.org/metadata/"+encodeURIComponent(identifier),{
     headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)
    });
    if(response.status===404 && searchType!=="profiles")return reply({ok:true,type:searchType,total:0,page,items:[]});
    if(response.status!==404){
    if(!response.ok)throw Error("Internet Archive item lookup returned HTTP "+response.status+".");
    const item=await response.json();
    if(item?.is_dark===true||Number(item?.is_dark)===1)throw Error("The matching Internet Archive item is dark or restricted.");
    const files=Array.isArray(item?.files)?item.files:[];
    const hasExpectedFile=searchType==="songs"
     ?files.some((f:any)=>typeof f?.name==="string"&&(/^song-metadata(?:-v[1-9][0-9]*)?\.json$/i.test(f.name)||/\.(?:mp3|ogg|wav|flac|aac|m4a|opus)$/i.test(f.name)))
     :searchType==="profiles"
      ?files.some((f:any)=>typeof f?.name==="string"&&new RegExp("^profile-"+rawQuery+"(?:-v[1-9][0-9]*)?\\.(?:json|txt)$","i").test(f.name))
      :files.some((f:any)=>typeof f?.name==="string"&&new RegExp("(?:^|-)"+rawQuery+"(?:-v[1-9][0-9]*)?\\.gdlvl$","i").test(f.name));
    if(!hasExpectedFile && searchType!=="profiles")return reply({ok:true,type:searchType,total:0,page,items:[]});
    if(hasExpectedFile){
    const username=String(item.metadata?.creator||"");
    const accountID=String(item.metadata?.["gdla-profile-account-id"]||item.metadata?.gdla_profile_account_id||"");
    return reply({ok:true,type:searchType,total:1,page,items:[{
     identifier,title:String(item.metadata?.title||identifier),description:String(item.metadata?.description||""),
     creator:username,date:String(item.metadata?.date||""),downloads:Number(item.metadata?.downloads||0),
     songId:searchType==="songs"?rawQuery:null,
     playerId:searchType==="profiles"?rawQuery:null,
     accountId:searchType==="profiles"?accountID:null,
     username:searchType==="profiles"?username:"",
     sourceUrl:searchType==="songs"?"https://www.newgrounds.com/audio/listen/"+rawQuery:
      searchType==="profiles"?"https://gdbrowser.com/u/"+encodeURIComponent(username):"",
     url:"https://archive.org/details/"+encodeURIComponent(identifier)
    }]});
    }
    }
   }

   // Escape Lucene/Solr operators so free-text names cannot alter the query.
   const queryEscapes=new Set(Array.from('+-!(){}[]^"~*?:/\\\\'));
   const escaped=[...rawQuery].map((character)=>queryEscapes.has(character)?"\\"+character:character).join("");
   const phrase='"'+escaped+'"';
   const query='_uploader_useritem:@gd_level_archive_ AND identifier:'+prefix+'* AND (title:'+phrase+' OR description:'+phrase+' OR creator:'+phrase+' OR identifier:'+phrase+' OR gdla-profile-account-id:'+phrase+')';
   const params=new URLSearchParams({q:query,output:"json",rows:"25",page:String(page),"sort[]":"date desc"});
   for(const field of ["identifier","title","description","creator","date","downloads","source","gdla-profile-account-id"])params.append("fl[]",field);
   const response=await fetch("https://archive.org/advancedsearch.php?"+params.toString(),{
    headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)
   });
   if(!response.ok)throw Error("Internet Archive search returned HTTP "+response.status+".");
   const result=await response.json();
   const docs=Array.isArray(result?.response?.docs)?result.response.docs:[];
   const expectedPrefix=prefix;
   const expectedPattern=searchType==="songs"?/^gd-newgrounds-song-[0-9]{1,12}$/
    :searchType==="profiles"?/^gd-profile-archive-[0-9]{1,12}$/:/^gd-level-archive-[0-9]{1,12}$/;
   const items=docs.filter((item:any)=>expectedPattern.test(String(item.identifier||""))).map((item:any)=>{
    const identifier=String(item.identifier||"");
    const objectID=identifier.slice(expectedPrefix.length);
    const songId=searchType==="songs"?objectID:"";
    const playerId=searchType==="profiles"?objectID:"";
    const creator=String(item.creator||"");
    return {
     identifier,title:String(item.title||identifier||
      (searchType==="songs"?"Untitled Newgrounds song":searchType==="profiles"?"Geometry Dash profile "+playerId:"Untitled level")),
     description:String(item.description||""),creator,date:String(item.date||""),
     downloads:Number(item.downloads||0),songId:songId||null,playerId:playerId||null,
     accountId:String(item["gdla-profile-account-id"]||item.gdla_profile_account_id||"")||null,
     username:searchType==="profiles"?creator:"",
     sourceUrl:searchType==="songs"
      ?(String(item.source||"").startsWith("https://www.newgrounds.com/audio/listen/")?String(item.source):"https://www.newgrounds.com/audio/listen/"+songId)
      :searchType==="profiles"?"https://gdbrowser.com/u/"+encodeURIComponent(creator):"",
     url:"https://archive.org/details/"+encodeURIComponent(identifier)
    };
   });
   return reply({ok:true,type:searchType,total:Number(result?.response?.numFound||0),page,items});
  }catch(e){console.error("archive search",e);return reply({ok:false,error:"Internet Archive search could not be completed: "+String((e as any)?.message||e).slice(0,200)},502)}
 }

 if(req.method==="GET"&&path.endsWith("/jobs/latest")){
  try{
   const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
   const requesterHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)));
   const requesterId=normalizeRequesterId(url.searchParams.get("requesterId"));
   const latestQuery=(byRequesterId:boolean)=> {
    const query=db.from("branch_scan_jobs")
     .select("id,job_type,status,progress_json,error,created_at,updated_at,started_at,finished_at");
    const filtered=byRequesterId
     ?query.contains("state_json",{requesterId})
     :query.contains("state_json",{requesterHash});
    return filtered.order("created_at",{ascending:false}).limit(1).maybeSingle();
   };
   let result=await latestQuery(Boolean(requesterId));
   // Preserve visibility of jobs created before browser IDs were introduced.
   if(!result.error&&!result.data&&requesterId)result=await latestQuery(false);
   if(result.error)throw result.error;
   if(!result.data)return reply({ok:true,job:null});
   return reply({ok:true,job:{
    id:result.data.id,type:result.data.job_type,status:result.data.status,progress:result.data.progress_json||{},error:result.data.error||null,
    createdAt:result.data.created_at,updatedAt:result.data.updated_at,startedAt:result.data.started_at,finishedAt:result.data.finished_at
   }});
  }catch(e){console.error("latest server job",e);return reply({ok:false,error:"Could not load the latest server process: "+String((e as any)?.message||e).slice(0,200)},503)}
 }

 if(req.method==="GET"&&path.endsWith("/branch/jobs")){
  const id=String(url.searchParams.get("id")||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return reply({error:"A valid branch job ID is required."},400);
  try{
   const {data,error}=await db.from("branch_scan_jobs")
    .select("id,status,progress_json,error,created_at,updated_at,started_at,finished_at")
    .eq("id",id).eq("job_type","branch_scan").maybeSingle();
   if(error)throw error;
   if(!data)return reply({error:"Branch scan job was not found."},404);
   return reply({ok:true,job:{
    id:data.id,status:data.status,progress:data.progress_json||{},error:data.error||null,
    createdAt:data.created_at,updatedAt:data.updated_at,startedAt:data.started_at,finishedAt:data.finished_at
   }});
  }catch(e){console.error("branch job status",e);return reply({ok:false,error:"Could not read branch scan status: "+String((e as any)?.message||e).slice(0,180)},503)}
 }


 if(req.method==="GET"&&path.endsWith("/levels/jobs")){
  const id=String(url.searchParams.get("id")||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return reply({error:"A valid submission job ID is required."},400);
  try{
   const {data,error}=await db.from("branch_scan_jobs")
    .select("id,status,progress_json,error,created_at,updated_at,started_at,finished_at")
    .eq("id",id).eq("job_type","level_submission").maybeSingle();
   if(error)throw error;
   if(!data)return reply({error:"Level submission job was not found."},404);
   return reply({ok:true,job:{
    id:data.id,status:data.status,progress:data.progress_json||{},error:data.error||null,
    createdAt:data.created_at,updatedAt:data.updated_at,startedAt:data.started_at,finishedAt:data.finished_at
   }});
  }catch(e){console.error("level submission job status",e);return reply({ok:false,error:"Could not read submission status: "+String((e as any)?.message||e).slice(0,180)},503)}
 }

 if(req.method==="GET"&&path.endsWith("/branch/comments")){
  const id=String(url.searchParams.get("id")||"");
  const page=Math.min(20,Math.max(0,Number(url.searchParams.get("page")||0)||0));
  if(!/^[0-9]{1,12}$/.test(id))return reply({error:"A numeric Geometry Dash level ID is required."},400);
  try{
   if(!await publicRateAllowed(req))return reply({error:"Comment lookup rate limit reached. Wait a minute and try again."},429);
   let primaryError:any=null;
   try{
    const body=new URLSearchParams({levelID:id,page:String(page),count:"20",total:"0",mode:"0",secret:"Wmfd2893gb7",gameVersion:"22",binaryVersion:"51"});
    const response=await fetch("https://www.boomlings.com/database/getGJComments21.php",{method:"POST",headers:{"user-agent":"","content-type":"application/x-www-form-urlencoded"},body,signal:AbortSignal.timeout(15000)});
    const text=await response.text();
    if(!response.ok||!text||text.trim()==="-1")throw Error("Boomlings comments endpoint returned HTTP "+response.status+(text.trim()?" ("+text.trim().slice(0,80)+")":" with an empty response")+".");
    const records=text.split("|").filter(record=>record&&!record.startsWith("#"));
    const commenters=[];
    for(const record of records){
     const parts=record.split("~");
     let username="",playerID="",accountID="";
     for(let index=0;index<parts.length-1;index++){
      const key=parts[index];
      if(key==="3")playerID=String(parts[index+1]||"");
      if(key==="6")username=String(parts[index+2]||"").trim();
      if(key==="16")accountID=String(parts[index+1]||"").split("#",1)[0];
     }
     if(username||/^[0-9]{1,12}$/.test(accountID))commenters.push({username,playerID,accountID});
    }
    return reply({ok:true,levelID:id,page,commenters,returned:records.length,hasMore:records.length===20,source:"Boomlings"});
   }catch(error){primaryError=error}

   // Boomlings can reject requests originating from server networks. Fall back
   // to GDBrowser's public comments endpoint when that happens.
   try{
     const response=await fetch("https://gdbrowser.com/api/comments/"+encodeURIComponent(id)+"?page="+page+"&count=20",{
      headers:{accept:"application/json"},signal:AbortSignal.timeout(20000)
     });
     // GDBrowser returns HTTP 204 with no body when a level has no comments.
     if(response.status===204)return reply({ok:true,levelID:id,page,commenters:[],returned:0,hasMore:false,source:"GDBrowser"});
     const responseText=await response.text();
     if(!response.ok)throw Error("GDBrowser comments endpoint returned HTTP "+response.status+(responseText.trim()?" ("+responseText.trim().slice(0,100)+")":"")+".");
     if(!responseText.trim())throw Error("GDBrowser comments endpoint returned an empty non-204 response.");
     let data:any;try{data=JSON.parse(responseText)}catch{throw Error("GDBrowser comments endpoint returned invalid JSON.")};
     const raw=Array.isArray(data)?data:
      Array.isArray(data?.comments)?data.comments:
      Array.isArray(data?.data)?data.data:
      Array.isArray(data?.results)?data.results:[];
     const byIdentity=new Map<string,any>();
     for(const comment of raw){
      if(!comment||typeof comment!=="object")continue;
      const commenter={
       username:String(comment.username||comment.name||comment.user?.username||"").trim().slice(0,100),
       playerID:String(comment.playerID||comment.playerId||comment.userID||comment.user?.playerID||""),
       accountID:String(comment.accountID||comment.accountId||comment.user?.accountID||"").split("#",1)[0]
      };
      if(!commenter.username&&!/^[0-9]{1,12}$/.test(commenter.accountID))continue;
      const key=commenter.accountID||commenter.playerID||commenter.username.toLowerCase();
      if(!byIdentity.has(key))byIdentity.set(key,commenter);
     }
     const commenters=[...byIdentity.values()];
     return reply({ok:true,levelID:id,page,commenters,returned:raw.length,hasMore:raw.length>=20,source:"GDBrowser"});
   }catch(fallbackError){
    throw Error("Boomlings comment lookup failed ("+String(primaryError?.message||primaryError)+"); GDBrowser fallback failed ("+String((fallbackError as any)?.message||fallbackError)+").");
   }
  }catch(e){console.error("branch comments",id,e);return reply({ok:false,error:"Could not read public comments for level "+id+": "+String((e as any)?.message||e).slice(0,240)},502)}
 }
 if(req.method==="GET"&&path.endsWith("/levels/acquisition-queue")){
  if(!archiveAdminAuthorized(req))return reply({error:"Owner authentication is required for local level acquisition."},401);
  try{
   const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit")||25)||25));
   const excludeRaw=url.searchParams.get("exclude")||"";
   const excludeIds=excludeRaw?excludeRaw.split(","):[];
   if(excludeIds.length>100||excludeIds.some(id=>!/^[0-9]{1,12}$/.test(id))){
    return reply({error:"The acquisition exclusion list is invalid or too large."},400);
   }
   const retryRaw=url.searchParams.get("retryIds")||"";
   const retryIds=retryRaw?retryRaw.split(","):[];
   if(retryIds.length>50||retryIds.some(id=>!/^[0-9]{1,12}$/.test(id)||id==="0")){
    return reply({error:"The targeted retry ID list must contain at most 50 positive numeric level IDs."},400);
   }
   const uniqueRetryIds=[...new Set(retryIds)];
   const cutoff=Date.now()-6*60*60*1000;
   let targetedStatuses:any[]=[];
   let eligibleRetryIds:string[]=[];
   if(uniqueRetryIds.length){
    // Targeted retries are also valid for public IDs that do not yet have an
    // archive row. Create a metadata-light pending placeholder for those IDs,
    // but never overwrite an existing pending or archived row.
    const {data:initialRows,error:initialError}=await db.from("levels")
     .select("level_id,status").in("level_id",uniqueRetryIds);
    if(initialError)throw initialError;
    const existingIds=new Set((initialRows||[]).map((row:any)=>String(row.level_id)));
    const missingIds=uniqueRetryIds.filter(id=>!existingIds.has(id));
    const createdPlaceholderIds=new Set<string>();
    if(missingIds.length){
     const {count:pendingCount,error:countError}=await db.from("levels")
      .select("level_id",{count:"exact",head:true}).eq("status","pending");
     if(countError)throw countError;
     const available=Math.max(0,10000-(pendingCount||0));
     const now=Date.now();
     const rowsToCreate=missingIds.slice(0,available).map(id=>({
      level_id:id,
      source_url:"https://gdbrowser.com/"+id,
      status:"pending",
      title:null,
      likes:0,
      submitted_at:now,
      metadata_json:{
       name:"",
       gameVersion:"22",
       catalogSource:"manual-targeted-retry",
       submissionMethod:"manual-targeted-retry",
       targetedAt:new Date(now).toISOString()
      }
     }));
     if(rowsToCreate.length){
      const {data:createdRows,error:createError}=await db.from("levels")
       .upsert(rowsToCreate,{onConflict:"level_id",ignoreDuplicates:true}).select("level_id");
      if(createError)throw createError;
      for(const row of createdRows||[])createdPlaceholderIds.add(String(row.level_id));
     }
    }

    // Re-read after the insert to handle races without ever overwriting rows.
    const {data:statusRows,error:statusError}=await db.from("levels")
     .select("level_id,status").in("level_id",uniqueRetryIds);
    if(statusError)throw statusError;
    const statusById=new Map((statusRows||[]).map((row:any)=>[String(row.level_id),String(row.status)]));
    const pendingIds=uniqueRetryIds.filter(id=>statusById.get(id)==="pending");
    const {data:readyRows,error:readyError}=pendingIds.length
     ?await db.from("levels").select("level_id").eq("status","pending")
       .not("level_data","is",null).in("level_id",pendingIds)
     :{data:[],error:null};
    if(readyError)throw readyError;
    const readyIds=new Set((readyRows||[]).map((row:any)=>String(row.level_id)));

    targetedStatuses=uniqueRetryIds.map(id=>{
     const status=statusById.get(id)||null;
     const createdPlaceholder=createdPlaceholderIds.has(id);
     if(!status)return {
      levelId:id,category:"queue-capacity-full",status:null,
      playableDataPresent:false,createdPlaceholder:false
     };
     if(status!=="pending")return {
      levelId:id,category:status==="uploaded"?"already-archived":"not-pending",
      status,playableDataPresent:null,createdPlaceholder
     };
     if(readyIds.has(id))return {
      levelId:id,category:"playable-data-present",status,
      playableDataPresent:true,createdPlaceholder
     };
     return {
      levelId:id,category:"eligible",status,
      playableDataPresent:false,createdPlaceholder
     };
    });
    eligibleRetryIds=targetedStatuses.filter(item=>item.category==="eligible").map(item=>item.levelId);
   }

   if(uniqueRetryIds.length&&!eligibleRetryIds.length){
    return reply({
     ok:true,eligibleCount:0,items:[],retryCooldownHours:6,
     cooldownBypassedForExplicitIds:uniqueRetryIds.length,
     sessionExcluded:excludeIds.length,targetedStatuses
    });
   }

   let query=db.from("levels")
    .select("level_id,title,likes,submitted_at,metadata_json,last_checked_at,last_error",{count:"exact"})
    .eq("status","pending").is("level_data",null);
   if(uniqueRetryIds.length)query=query.in("level_id",eligibleRetryIds);
   else query=query.or("last_checked_at.is.null,last_checked_at.lt."+cutoff);
   if(excludeIds.length)query=query.not("level_id","in","("+[...new Set(excludeIds)].join(",")+")");
   const {data,count,error}=await query
    .order("submitted_at",{ascending:true}).order("level_id",{ascending:true}).limit(limit);
   if(error)throw error;
   return reply({
    ok:true,eligibleCount:count||0,items:data||[],retryCooldownHours:6,
    cooldownBypassedForExplicitIds:uniqueRetryIds.length,
    sessionExcluded:excludeIds.length,targetedStatuses
   });
  }catch(e){console.error("acquisition queue",e);return reply({ok:false,error:"Could not read the acquisition queue: "+String((e as any)?.message||e).slice(0,220)},503)}
 }
 if(req.method==="GET"&&path.endsWith("/levels/manual-pending")){
  try{
   // The legacy direct-ID submissions were entered before intake-method
   // tracking existed. The remaining historical rows were creator-profile
   // batches returned in likes order and are deliberately excluded.
   const legacyManualIds=["152321587","152364920","152768648","153163023","153463543","153529137","153578988","153582693","153651685","153681350","153686756"];
   const fields="level_id,title,likes,submitted_at,last_checked_at,last_error,metadata_json";
   const legacyRows=[],taggedRows=[];
   // Supabase REST may cap a response at 1,000 rows. Page to the full
   // 10,000-record archive queue ceiling so the worksheet never silently
   // omits later manual submissions.
   for(let offset=0;offset<10000;offset+=1000){
    const [legacyPage,taggedPage]=await Promise.all([
     db.from("levels").select(fields).eq("status","pending").in("level_id",legacyManualIds).order("submitted_at",{ascending:true}).order("level_id",{ascending:true}).range(offset,offset+999),
     db.from("levels").select(fields).eq("status","pending").contains("metadata_json",{submissionMethod:"manual-id"}).order("submitted_at",{ascending:true}).order("level_id",{ascending:true}).range(offset,offset+999)
    ]);
    if(legacyPage.error)throw legacyPage.error;if(taggedPage.error)throw taggedPage.error;
    const legacyBatch=legacyPage.data||[],taggedBatch=taggedPage.data||[];
    legacyRows.push(...legacyBatch);taggedRows.push(...taggedBatch);
    if(legacyBatch.length<1000&&taggedBatch.length<1000)break;
   }
   const byId=new Map();
   for(const row of [...legacyRows,...taggedRows])byId.set(String(row.level_id),row);
   const rows=[...byId.values()];
   const ids=rows.map(row=>String(row.level_id));
   const readyIds=new Set();
   for(let i=0;i<ids.length;i+=100){
    const {data,error}=await db.from("levels").select("level_id").eq("status","pending").not("level_data","is",null).in("level_id",ids.slice(i,i+100));
    if(error)throw error;
    for(const row of data||[])readyIds.add(String(row.level_id));
   }
   const now=Date.now();
   const output=rows.map(row=>{
    const id=String(row.level_id),meta=row.metadata_json&&typeof row.metadata_json==="object"?row.metadata_json:{};
    const hasPlayableData=readyIds.has(id),lastError=String(row.last_error||"").trim();
    let blocker;
    if(!hasPlayableData){
     blocker="Missing playable level data.";
     if(lastError){
      if(/HTTP 403|error code:\s*1005|1005/i.test(lastError))blocker+=" Earlier Boomlings download attempt was refused (HTTP 403); a permitted data source is still needed.";
      else blocker+=" Previous source attempt: "+lastError.slice(0,240);
     }
    }else{
     const checked=Number(row.last_checked_at||0),retryAt=checked+6*60*60*1000;
     if(lastError){
      blocker="Previous upload attempt failed: "+lastError.slice(0,300);
      if(checked&&retryAt>now)blocker+=" Automatic retry cooldown until "+new Date(retryAt).toISOString()+".";
     }else{
      blocker=checked&&retryAt>now
       ?"Upload retry cooldown until "+new Date(retryAt).toISOString()+"."
       :"Playable data is available; waiting for the next uploader run.";
     }
    }
    return {
     id,title:String(row.title||meta.name||"Untitled level"),author:String(meta.author||"Unknown creator"),
     likes:Number(row.likes||0),submittedAt:Number(row.submitted_at||0),hasPlayableData,blocker
    };
   }).sort((a,b)=>a.submittedAt-b.submittedAt||a.id.localeCompare(b.id));
   return reply({ok:true,generatedAt:new Date(now).toISOString(),count:output.length,rows:output});
  }catch(e){console.error("manual pending worksheet",e);return reply({ok:false,error:"Could not build the manual-pending worksheet: "+String((e as any)?.message||e).slice(0,240)},503)}
 }
 if(req.method!=="POST")return reply({error:"Method not allowed."},405);

 if(path.endsWith("/jobs/run-now")){
  try{
   if(!await publicRateAllowed(req))return reply({ok:false,error:"Manual server-run rate limit reached. Wait a minute before trying again."},429);
   const githubToken=Deno.env.get("GITHUB_ACTIONS_TOKEN")||"";
   if(!githubToken)return reply({ok:false,error:"Manual runs are not configured yet. Add GITHUB_ACTIONS_TOKEN to the Supabase Edge Function secrets."},503);
   const now=Date.now(),MAX_CONCURRENT_WORKERS=20,MAX_WORKERS_PER_TYPE=10;
   const workers=[
    {type:"level_submission",label:"ID/profile worker",workflow:"level-submission-worker.yml",queued:0,expired:0,active:0,desired:0},
    {type:"branch_scan",label:"branch-scan worker",workflow:"branch-scan-worker.yml",queued:0,expired:0,active:0,desired:0}
   ];
   const {data:runningRows,error:runningError}=await db.from("branch_scan_jobs")
    .select("job_type,lease_until").eq("status","running").limit(1000);
   if(runningError)throw runningError;
   const running=Array.isArray(runningRows)?runningRows:[];
   for(const worker of workers){
    const {count,error}=await db.from("branch_scan_jobs").select("id",{count:"exact",head:true})
     .eq("job_type",worker.type).eq("status","queued");
    if(error)throw error;
    worker.queued=count||0;
    const leases=running.filter(row=>row.job_type===worker.type);
    worker.active=leases.filter(row=>Number(row.lease_until||0)>now).length;
    worker.expired=leases.length-worker.active;
   }
   const activeTotal=workers.reduce((sum,worker)=>sum+worker.active,0);
   let availableSlots=Math.max(0,MAX_CONCURRENT_WORKERS-activeTotal);
   // Allocate slots fairly between both queues, with no more than ten
   // parallel runners for either job type.
   while(availableSlots>0){
    let assigned=false;
    for(const worker of workers){
     const wanted=Math.min(worker.queued+worker.expired,Math.max(0,MAX_WORKERS_PER_TYPE-worker.active));
     if(worker.desired<wanted&&availableSlots>0){
      worker.desired++;
      availableSlots--;
      assigned=true;
     }
    }
    if(!assigned)break;
   }
   const results:any[]=await Promise.all(workers.map(async(worker)=>{
    if(!worker.desired)return {...worker,triggered:false};
    try{
     const response=await fetch("https://api.github.com/repos/theogitty/gd-level-archive/actions/workflows/"+worker.workflow+"/dispatches",{
      method:"POST",
      headers:{
       "accept":"application/vnd.github+json",
       "authorization":"Bearer "+githubToken,
       "x-github-api-version":"2022-11-28",
       "content-type":"application/json"
      },
      body:JSON.stringify({ref:"main",inputs:{worker_count:String(worker.desired)}}),
      signal:AbortSignal.timeout(15000)
     });
     if(response.status!==204){
      const detail=(await response.text()).slice(0,240);
      throw Error("HTTP "+response.status+(detail?": "+detail:""));
     }
     return {...worker,triggered:true};
    }catch(error){
     return {...worker,triggered:false,error:String((error as any)?.message||error).slice(0,300)};
    }
   }));
   const triggered=results.filter(item=>item.triggered);
   const failed=results.filter(item=>item.error);
   const pending=workers.reduce((sum,worker)=>sum+worker.queued+worker.expired,0);
   const active=workers.reduce((sum,worker)=>sum+worker.active,0);
   const responseMessage=triggered.length
    ?"Started "+triggered.reduce((sum,item)=>sum+item.desired,0)+" worker(s) across "+triggered.map(item=>item.label).join(" and ")+"."
    :failed.length
     ?"One or more worker groups could not be started."
     :active
      ?pending
       ?pending+" job(s) are waiting; "+active+" worker(s) are already active and "+Math.max(0,MAX_CONCURRENT_WORKERS-active)+" worker slot(s) are free. Try again if the queue does not move."
       :active+" worker(s) are already active. No additional run is needed right now."
      :"There are no queued, expired, or currently running server jobs.";
   return reply({
    ok:failed.length===0,
    triggered:triggered.map(item=>({type:item.type,label:item.label,workers:item.desired,queued:item.queued,expired:item.expired})),
    skipped:results.filter(item=>!item.triggered&&!item.error).map(item=>({
     type:item.type,label:item.label,queued:item.queued,expired:item.expired,alreadyRunning:item.active
    })),
    errors:failed.map(item=>item.label+": "+item.error),
    activeWorkers:active,maxConcurrentWorkers:MAX_CONCURRENT_WORKERS,
    queuedJobs:pending,
    message:responseMessage
   },failed.length?502:202);
  }catch(e){console.error("manual server worker dispatch",e);return reply({ok:false,error:"Could not start the manual server run: "+String((e as any)?.message||e).slice(0,260)},503)}
 }

 if(path.endsWith("/levels/jobs")){
  try{
   const raw=await req.text();
   if(raw.length>30000)return reply({error:"Submission request is too large."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
   if(!await publicRateAllowed(req))return reply({error:"Submission start rate limit reached. Wait a minute and try again."},429);
   if(!Array.isArray(body.items)||!body.items.length||body.items.length>100){
    return reply({error:"Supply between 1 and 100 level IDs or creator profiles."},400);
   }
   const items=[],seen=new Set<string>();
   for(const input of body.items){
    if(!input||typeof input!=="object")continue;
    const kind=String(input.kind||"");
    if(kind==="level"){
     const id=String(input.id||"").trim();
     if(!/^[0-9]{1,12}$/.test(id))continue;
     if(!seen.has("level:"+id)){seen.add("level:"+id);items.push({kind:"level",id});}
    }else if(kind==="profileAccount"){
     const id=String(input.id||"").trim();
     if(!/^[0-9]{1,12}$/.test(id))continue;
     if(!seen.has("account:"+id)){seen.add("account:"+id);items.push({kind:"profileAccount",id});}
    }else if(kind==="profile"){
     const name=String(input.name||"").trim().slice(0,100);
     if(!/^[\p{L}\p{N}_. -]{1,100}$/u.test(name))continue;
     const key="profile:"+name.toLowerCase();
     if(!seen.has(key)){seen.add(key);items.push({kind:"profile",name});}
    }
   }
   if(!items.length)return reply({error:"No valid numeric level IDs or public creator profiles were supplied."},400);
   const profileCount=items.filter(item=>item.kind==="profile"||item.kind==="profileAccount").length;
   if(profileCount>20)return reply({error:"A single submission can include at most 20 creator profiles."},400);
   const now=Date.now();
   const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
   const requesterHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)));
   const requesterId=normalizeRequesterId(body.requesterId);
   const {count:recentCount,error:recentError}=await db.from("branch_scan_jobs")
    .select("id",{count:"exact",head:true}).gte("created_at",now-10*60*1000).contains("state_json",{requesterHash});
   if(recentError)throw recentError;
   if((recentCount||0)>=25)return reply({error:"You have started 25 archive jobs in the last ten minutes. Let some finish before starting more."},429);
   const {count,error:countError}=await db.from("branch_scan_jobs")
    .select("id",{count:"exact",head:true}).in("status",["queued","running"]);
   if(countError)throw countError;
   if((count||0)>=100)return reply({error:"The server job queue is full (100 active or waiting jobs). Try again after some jobs finish."},429);
   const state={
    phase:"discover",requesterHash,...(requesterId?{requesterId}:{}),inputQueue:items.map(item=>({item,attempts:0})),currentProfile:null,
    inputsProcessed:0,inputsTotal:items.length,profilesScanned:0,levelsDiscovered:0,warnings:[],
    summary:{added:0,duplicates:0,alreadyArchived:0,updateChecksQueued:0,deferred:0,unverified:0}
   };
   const progress={
    phase:"discover",inputsProcessed:0,inputsTotal:items.length,profilesScanned:0,levelsDiscovered:0,
    queuedInputs:items.length,warnings:[],summary:state.summary,status:"queued",
    detail:"Saved on the server. A hosted worker will fetch metadata and add eligible levels."
   };
   const {data,error}=await db.from("branch_scan_jobs").insert({
    status:"queued",job_type:"level_submission",requested_profiles:[],requested_items:items,
    state_json:state,progress_json:progress,created_at:now,updated_at:now,attempts:0
   }).select("id").single();
   if(error)throw error;
   return reply({ok:true,accepted:true,jobId:data.id,status:"queued",message:"Submission saved on the server. You can close this page; a hosted worker will continue processing it."},202);
  }catch(e){console.error("level submission job create",e);return reply({ok:false,error:"Could not queue level submission: "+String((e as any)?.message||e).slice(0,220)},503)}
 }

 if(path.endsWith("/branch/jobs")){
  try{

   const raw=await req.text();
   if(raw.length>20000)return reply({error:"Branch scan request is too large."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
   if(!await publicRateAllowed(req))return reply({error:"Branch scan start rate limit reached. Wait a minute and try again."},429);
   if(!Array.isArray(body.profiles)||!body.profiles.length||body.profiles.length>3){
    return reply({error:"Supply between 1 and 3 public creator profiles."},400);
   }
   const profiles=[],seen=new Set<string>();
   for(const input of body.profiles){
    if(!input||typeof input!=="object")continue;
    const kind=input.kind==="profileAccount"?"profileAccount":"profile";
    const value=String(kind==="profileAccount"?input.id:input.name||"").trim().slice(0,100);
    if(!value||!/^[\p{L}\p{N}_. -]{1,100}$/u.test(value))continue;
    const key=kind+":"+value.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    profiles.push(kind==="profileAccount"?{kind,id:value}:{kind,name:value});
   }
   if(!profiles.length)return reply({error:"No valid public creator profiles were supplied."},400);
   const now=Date.now();
   const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
   const requesterHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)));
   const requesterId=normalizeRequesterId(body.requesterId);
   const {count:recentCount,error:recentError}=await db.from("branch_scan_jobs")
    .select("id",{count:"exact",head:true}).gte("created_at",now-10*60*1000).contains("state_json",{requesterHash});
   if(recentError)throw recentError;
   if((recentCount||0)>=25)return reply({error:"You have started 25 archive jobs in the last ten minutes. Let some finish before starting more."},429);
   const {count,error:countError}=await db.from("branch_scan_jobs")
    .select("id",{count:"exact",head:true}).in("status",["queued","running"]);
   if(countError)throw countError;
   if((count||0)>=100)return reply({error:"The server job queue is full (100 active or waiting jobs). Try again after some jobs finish."},429);
   const profileQueue=[],queuedProfileKeys:any={};
   for(const item of profiles){
    const key=String(item.name||item.id).toLowerCase();
    if(queuedProfileKeys[key])continue;
    queuedProfileKeys[key]=true;
    profileQueue.push({item,depth:0,attempts:0});
   }
   const state={
    phase:"discover",requesterHash,...(requesterId?{requesterId}:{}),profileQueue,queuedProfileKeys,processedProfileKeys:{},scannedPlayerIDs:{},
    commentQueue:[],queuedCommentPages:{},levelsById:{},profilesScanned:0,levelsDiscovered:0,
    commentsScanned:0,warnings:[],reconcileOffset:0,
    summary:{added:0,duplicates:0,alreadyArchived:0,deferred:0,unverified:0}
   };
   const progress={
    phase:"discover",profilesScanned:0,levelsDiscovered:0,commentsScanned:0,
    queuedProfiles:profileQueue.length,queuedCommentPages:0,warnings:[],summary:state.summary,
    status:"queued",detail:"Saved on the server. A hosted worker will start this scan."
   };
   const {data,error}=await db.from("branch_scan_jobs").insert({
    status:"queued",job_type:"branch_scan",requested_profiles:profiles,requested_items:[],state_json:state,progress_json:progress,
    created_at:now,updated_at:now,attempts:0
   }).select("id").single();
   if(error)throw error;
   return reply({ok:true,accepted:true,jobId:data.id,status:"queued",message:"Branch scan saved. It will continue on the hosted worker even after this page is closed."},202);
  }catch(e){console.error("branch job create",e);return reply({ok:false,error:"Could not queue branch scan: "+String((e as any)?.message||e).slice(0,220)},503)}
 }
 if(path.endsWith("/force-upload")){
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  const adminSecret=Deno.env.get("MANUAL_UPLOAD_SECRET");
  if(!adminSecret)return reply({error:"Manual upload authentication is not configured. Add MANUAL_UPLOAD_SECRET to Supabase function secrets."},503);
  const supplied=req.headers.get("x-archive-admin-token")||"";
  const expectedBytes=new TextEncoder().encode(adminSecret),suppliedBytes=new TextEncoder().encode(supplied);
  let mismatch=expectedBytes.length^suppliedBytes.length;
  for(let i=0;i<Math.max(expectedBytes.length,suppliedBytes.length);i++)mismatch|=(expectedBytes[i%Math.max(1,expectedBytes.length)]||0)^(suppliedBytes[i%Math.max(1,suppliedBytes.length)]||0);
  if(!supplied||mismatch!==0)return reply({error:"Owner authentication failed. Enter the correct manual-upload passphrase."},401);
  const token=Deno.env.get("GITHUB_DISPATCH_TOKEN");
  if(!token)return reply({error:"Manual upload is not configured yet. Add the GitHub dispatch token to Supabase function secrets."},503);
  const now=Date.now();
  const {data:recent,error:recentErr}=await db.from("hourly_runs").select("started_at").like("outcome","manual:%").not("outcome","like","manual:dispatch_failed%").order("started_at",{ascending:false}).limit(1).maybeSingle();
  if(recentErr)throw recentErr;
  if(recent&&now-Number(recent.started_at)<10*60*1000)return reply({error:"A manual upload was requested recently. Please wait up to 10 minutes before trying again.",retryAfterSeconds:Math.ceil((10*60*1000-(now-Number(recent.started_at)))/1000)},429);
  const slot=now;
  const reservation=await db.from("hourly_runs").insert({hour_slot:slot,started_at:now,outcome:"manual:requested"}).select("hour_slot").single();
  if(reservation.error)throw reservation.error;
  const uploadWorkflows=[
   {name:"levels",workflow:"hourly-uploader.yml",inputs:{force_slot:String(slot)}},
   {name:"profiles",workflow:"profile-archive-uploader.yml",inputs:{}},
   {name:"Newgrounds songs",workflow:"newgrounds-song-uploader.yml",inputs:{run_upload:"true"}}
  ];
  const dispatchResults=await Promise.all(uploadWorkflows.map(async item=>{
   try{
    const response=await fetch("https://api.github.com/repos/theogitty/gd-level-archive/actions/workflows/"+item.workflow+"/dispatches",{
     method:"POST",
     headers:{authorization:"Bearer "+token,accept:"application/vnd.github+json","x-github-api-version":"2022-11-28","content-type":"application/json"},
     body:JSON.stringify({ref:"main",inputs:item.inputs})
    });
    if(!response.ok){
     const detail=(await response.text()).slice(0,240);
     throw Error("HTTP "+response.status+(detail?": "+detail:""));
    }
    return {type:item.name,triggered:true};
   }catch(error){
    return {type:item.name,triggered:false,error:String((error as any)?.message||error).slice(0,240)};
   }
  }));
  const failedDispatches=dispatchResults.filter(item=>!item.triggered);
  if(failedDispatches.length){
   await db.from("hourly_runs").update({outcome:"manual:dispatch_failed"}).eq("hour_slot",slot);
   return reply({
    accepted:dispatchResults.some(item=>item.triggered),
    uploads:dispatchResults,
    error:"Some upload workflows could not be dispatched: "+failedDispatches.map(item=>item.type+": "+item.error).join("; ")
   },502);
  }
  return reply({
   accepted:true,uploads:dispatchResults,
   message:"Manual upload checks queued for levels, public profiles, and Newgrounds songs. The upload workflows share the archive-upload concurrency group and will run one at a time.",
   requestedAt:new Date(now).toISOString()
  });
 }
 if(req.method==="POST"&&path.endsWith("/levels/acquisition-discover")){
  if(!archiveAdminAuthorized(req))return reply({error:"Owner authentication is required for catalogue discovery."},401);
  try{
   const raw=await req.text();if(raw.length>4_000_000)return reply({error:"Catalogue batch exceeds the 4 MB request limit."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
   if(!Array.isArray(body.levels)||!body.levels.length||body.levels.length>500)return reply({error:"Supply between 1 and 500 discovered levels."},400);
   const now=Date.now(),seen=new Set<string>(),normalized=[];
   for(const input of body.levels){
    if(!input||typeof input!=="object")continue;
    const id=String(input.id||"");
    if(!/^[0-9]{1,12}$/.test(id)||seen.has(id))continue;
    seen.add(id);
    const likes=Number(input.likes??0),downloads=Number(input.downloads??0),stars=Number(input.stars??0);
    if(!Number.isFinite(likes)||!Number.isFinite(downloads)||!Number.isFinite(stars))continue;
    const fields=input.serverFields&&typeof input.serverFields==="object"&&!Array.isArray(input.serverFields)?input.serverFields:{};
    const safeFields:any={};
    for(const [key,value] of Object.entries(fields).slice(0,80)){
     if(!/^[0-9]{1,3}$/.test(key))continue;
     safeFields[key]=String(value??"").slice(0,2000);
    }
    const meta={
     name:String(input.name||"").slice(0,500),
     author:String(input.author||"").slice(0,200),
     description:String(input.description||"").slice(0,4000),
     playerID:String(input.playerID||"").slice(0,32),
     difficulty:String(input.difficulty||"").slice(0,40),
     length:String(input.length||"").slice(0,20),
     stars:Math.max(0,Math.trunc(stars)),
     gameVersion:"22",
     downloads:Math.max(0,Math.trunc(downloads)),
     version:Math.max(0,Math.trunc(Number(input.version)||0)),
     officialSong:Math.max(0,Math.trunc(Number(input.officialSong)||0)),
     customSong:String(input.customSong??safeFields["35"]??"0").trim().slice(0,12),
     demon:Boolean(input.demon),
     demonType:Math.trunc(Number(input.demonDifficulty)||0),
     epicValue:Math.trunc(Number(input.epicValue)||0),
     objects:Math.max(0,Math.trunc(Number(input.objects)||0)),
     catalogSource:String(input.catalogSource||"boomlings-getGJLevels21.php").slice(0,100),
     catalogSort:Math.trunc(Number(input.catalogSort)||0),
     catalogSortName:String(input.catalogSortName||"").slice(0,80),
     catalogCollectionType:String(input.catalogCollectionType||"").slice(0,40),
     catalogCollectionId:String(input.catalogCollectionId||"").slice(0,200),
     catalogCollectionName:String(input.catalogCollectionName||"").slice(0,180),
     cataloguedAt:new Date(now).toISOString(),
     serverFields:safeFields,
     submissionMethod:"automatic-discovery"
    };
    normalized.push({
     level_id:id,
     source_url:"https://gdbrowser.com/"+id,
     status:"pending",
     submitted_at:now,
     title:meta.name||null,
     likes:Math.trunc(likes),
     metadata_json:meta
    });
   }
   if(!normalized.length)return reply({error:"No valid catalogue records were supplied."},400);
   const ids=normalized.map(x=>x.level_id),existing=new Set<string>();
   for(let i=0;i<ids.length;i+=100){
    const {data,error}=await db.from("levels").select("level_id").in("level_id",ids.slice(i,i+100));
    if(error)throw error;
    for(const row of data||[])existing.add(String(row.level_id));
   }
   const fresh=normalized.filter(x=>!existing.has(x.level_id));
   const {count,error:countError}=await db.from("levels").select("level_id",{count:"exact",head:true}).eq("status","pending");
   if(countError)throw countError;
   const available=Math.max(0,10000-(count||0));
   const batch=fresh.slice(0,available),deferred=fresh.length-batch.length;
   let saved=0;
   if(batch.length){
    const {data,error}=await db.from("levels").upsert(batch,{onConflict:"level_id",ignoreDuplicates:true}).select("level_id");
    if(error)throw error;
    saved=data?.length||0;
   }
   let songsQueued=0,songLinksQueued=0,songQueueWarning:string|null=null;
   const persistedSongIds=new Set([...existing,...batch.map(x=>x.level_id)]);
   const songCandidates=normalized.filter(x=>persistedSongIds.has(x.level_id));
   try{const songQueue=await enqueueNewgroundsSongs(songCandidates);songsQueued=songQueue.queued;songLinksQueued=songQueue.linked}
   catch(error){songQueueWarning=String((error as any)?.message||error).slice(0,220);console.error("Newgrounds song queue",songQueueWarning)}
   return reply({
    ok:true,
    submitted:normalized.length,
    saved,
    duplicates:normalized.length-fresh.length,
    songsQueued,songLinksQueued,songQueueWarning,
    deferred,
    queuePendingBefore:count||0,
    queueRemainingBefore:available,
    message:"Discovered catalogue records were added as metadata-only pending rows. Playable data still has to be acquired and verified."
   });
  }catch(e){console.error("acquisition discover",e);return reply({ok:false,error:"Could not insert discovered catalogue records: "+String((e as any)?.message||e).slice(0,220)},503)}
 }
 if(req.method==="POST"&&path.endsWith("/levels/acquisition-result")){
  if(!archiveAdminAuthorized(req))return reply({error:"Owner authentication is required for local level acquisition."},401);
  try{
   const raw=await req.text();if(raw.length>4_000)return reply({error:"Request is too large."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
   const id=String(body.id||"");
   if(!/^[0-9]{1,12}$/.test(id))return reply({error:"Invalid level ID."},400);
   if(body.result!=="unavailable")return reply({error:"Only a confirmed unavailable-level result can be recorded."},400);
   const detail=String(body.detail||"Boomlings returned no downloadable level.").slice(0,300);
   const {data,error}=await db.from("levels")
    .update({last_checked_at:Date.now(),last_error:"Boomlings acquisition: "+detail})
    .eq("level_id",id).eq("status","pending").is("level_data",null).select("level_id");
   if(error)throw error;
   return reply({ok:true,updated:Array.isArray(data)&&data.length===1,id});
  }catch(e){console.error("acquisition result",e);return reply({ok:false,error:"Could not record the acquisition result."},503)}
 }
 if(req.method==="POST"&&path.endsWith("/levels/acquisition-import")){
  if(!archiveAdminAuthorized(req))return reply({error:"Owner authentication is required for local level acquisition."},401);
  try{
   const raw=await req.text();if(raw.length>20_000_000)return reply({error:"Compressed level import exceeds the 20 MB request limit."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
   const id=String(body.id||""),reportedId=String(body.reportedLevelId||"");
   const encoded=typeof body.encodedLevelString==="string"?body.encodedLevelString:"";
   const suppliedHash=String(body.hash1||"").toLowerCase();
   if(!/^[0-9]{1,12}$/.test(id)||reportedId!==id)return reply({error:"Requested and returned level IDs do not match."},400);
   if(!/^[a-f0-9]{40}$/.test(suppliedHash))return reply({error:"The Boomlings integrity hash is missing or malformed."},400);
   const expectedHash=hexDigest(await crypto.subtle.digest("SHA-1",new TextEncoder().encode(boomlingsHash1(encoded))));
   if(expectedHash!==suppliedHash)return reply({error:"Boomlings hash1 verification failed on the archive server."},422);
   const decoded=await decodeBoomlingsGzip(encoded);
   const {data:existing,error:existingError}=await db.from("levels").select("level_id,status,level_data,metadata_json").eq("level_id",id).maybeSingle();
   if(existingError)throw existingError;
   if(!existing)return reply({error:"This level is not present in the archive queue."},404);
   if(existing.status!=="pending")return reply({error:"This level is not pending; archived rows cannot be replaced."},409);
   if(existing.level_data!==null)return reply({error:"This pending level already has playable data; refusing to overwrite it."},409);
   const levelDigest=hexDigest(await crypto.subtle.digest("SHA-256",decoded.bytes));
   const metadata={
    dataAcquisition:{
     source:"boomlings-official",
     endpoint:"downloadGJLevel22.php",
     gameVersion:22,
     binaryVersion:51,
     countIncrementRequested:false,
     retrievedAt:new Date().toISOString(),
     responseHash1:suppliedHash,
     levelDataSha256:levelDigest,
     validation:"requested-id, gzip, UTF-8, structure, server hash1"
    }
   };
   const {data:stored,error:storeError}=await db.rpc("gdla_import_verified_level",{
    p_level_id:id,
    p_level_data:decoded.levelData,
    p_metadata:metadata
   });
   if(storeError){
    // During the initial deploy, the migration may still be applying. Keep a
    // guarded direct-update fallback; subsequent writes use the 60-second RPC.
    if(storeError.code!=="PGRST202")throw storeError;
    const {data:existingMeta,error:metaError}=await db.from("levels").select("metadata_json").eq("level_id",id).maybeSingle();
    if(metaError)throw metaError;
    const oldMeta=existingMeta?.metadata_json&&typeof existingMeta.metadata_json==="object"?existingMeta.metadata_json:{};
    const {data,error}=await db.from("levels").update({
     level_data:decoded.levelData,
     metadata_json:{...oldMeta,...metadata},
     last_checked_at:null,
     last_error:null
    }).eq("level_id",id).eq("status","pending").is("level_data",null).select("level_id");
    if(error)throw error;
    if(!Array.isArray(data)||data.length!==1)return reply({error:"The queue row changed during import; no existing playable data was overwritten."},409);
   }else if(stored!==true){
    return reply({error:"The queue row changed during import; no existing playable data was overwritten."},409);
   }
   return reply({ok:true,imported:true,id,decodedBytes:decoded.bytes.byteLength,source:"boomlings-official",message:"Verified playable data saved. The existing hourly uploader will handle archival."});
  }catch(e){console.error("acquisition import",e);return reply({ok:false,error:"Playable level import failed: "+String((e as any)?.message||e).slice(0,240)},422)}
 }
 if(path.endsWith("/levels/mod/claim")){
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  try{
   if(!await publicRateAllowed(req))return reply({ok:false,error:"GDLA mod claim rate limit reached. Try again shortly."},429);
   const raw=await req.text();
   if(raw.length>2048)return reply({error:"Claim request is too large."},413);
   if(raw.trim()){
    let input:any;try{input=JSON.parse(raw)}catch{return reply({error:"Invalid JSON claim request."},400)}
    if(input.clientVersion!==undefined&&String(input.clientVersion).length>40)return reply({error:"Invalid mod client version."},400);
   }
   const tokenBytes=new Uint8Array(32);
   crypto.getRandomValues(tokenBytes);
   const claimToken=[...tokenBytes].map(value=>value.toString(16).padStart(2,"0")).join("");
   const tokenHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(claimToken)));
   const now=Date.now();
   const {data,error}=await db.rpc("gdla_claim_missing_level",{
    p_token_hash:tokenHash,p_now:now,p_expires_at:now+5*60*1000
   });
   if(error)throw error;
   if(!data)return reply({ok:true,available:false});
   return reply({
    ok:true,available:true,
    claimId:String(data.claimId||""),
    levelId:String(data.levelId||""),
    title:String(data.title||""),
    expiresAt:Number(data.expiresAt||0),
    claimToken
   });
  }catch(e){console.error("GDLA mod claim",e);return reply({ok:false,error:"Could not claim a missing playable level: "+String((e as any)?.message||e).slice(0,200)},503)}
 }
 if(path.endsWith("/levels/mod/release")){
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  try{
   if(!await publicRateAllowed(req))return reply({ok:false,error:"GDLA mod release rate limit reached. Try again shortly."},429);
   const raw=await req.text();
   if(raw.length>8192)return reply({error:"Claim release request is too large."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON release request."},400)}
   const claimId=String(body.claimId||"");
   const claimToken=String(body.claimToken||"").toLowerCase();
   const outcome=String(body.outcome||"");
   const detail=String(body.detail||"").slice(0,300);
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claimId))return reply({error:"Invalid claim ID."},400);
   if(!/^[a-f0-9]{64}$/.test(claimToken))return reply({error:"Invalid claim token."},400);
   if(outcome!=="defer"&&outcome!=="unavailable")return reply({error:"Outcome must be defer or unavailable."},400);
   const tokenHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(claimToken)));
   const {data,error}=await db.rpc("gdla_release_mod_claim",{
    p_claim_id:claimId,p_token_hash:tokenHash,p_now:Date.now(),p_outcome:outcome,p_detail:detail
   });
   if(error)throw error;
   if(data!==true)return reply({ok:false,error:"Claim is invalid, expired, or already completed."},409);
   return reply({ok:true,released:true,outcome});
  }catch(e){console.error("GDLA mod release",e);return reply({ok:false,error:"Could not release the GDLA mod claim: "+String((e as any)?.message||e).slice(0,200)},503)}
 }
 if(path.endsWith("/levels/mod/import")){
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  try{
   if(!await publicRateAllowed(req))return reply({ok:false,error:"GDLA mod import rate limit reached. Try again shortly."},429);
   const raw=await req.text();
   if(raw.length>20_000_000)return reply({error:"Compressed level import exceeds the 20 MB request limit."},413);
   let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON import request."},400)}
   const claimId=String(body.claimId||"");
   const claimToken=String(body.claimToken||"").toLowerCase();
   const id=String(body.id||"");
   const reportedId=String(body.reportedLevelId||"");
   const encoded=typeof body.encodedLevelString==="string"?body.encodedLevelString:"";
   const suppliedHash=String(body.hash1||"").toLowerCase();
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claimId))return reply({error:"Invalid claim ID."},400);
   if(!/^[a-f0-9]{64}$/.test(claimToken))return reply({error:"Invalid claim token."},400);
   if(!/^[0-9]{1,12}$/.test(id)||reportedId!==id)return reply({error:"Requested and returned level IDs do not match."},400);
   if(encoded.length<10||encoded.length>16_000_000)return reply({error:"Boomlings playable level data is missing or exceeds the 16 MB limit."},400);
   if(!/^[a-f0-9]{40}$/.test(suppliedHash))return reply({error:"The Boomlings integrity hash is missing or malformed."},400);
   const expectedHash=hexDigest(await crypto.subtle.digest("SHA-1",new TextEncoder().encode(boomlingsHash1(encoded))));
   if(expectedHash!==suppliedHash)return reply({error:"Boomlings hash1 verification failed on the archive server."},422);
   const decoded=await decodeBoomlingsGzip(encoded);
   const tokenHash=hexDigest(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(claimToken)));
   const levelDigest=hexDigest(await crypto.subtle.digest("SHA-256",decoded.bytes));
   const metadata={
    dataAcquisition:{
     source:"boomlings-official",
     endpoint:"downloadGJLevel22.php",
     client:"GDLA Quiet Sync",
     gameVersion:22,
     binaryVersion:51,
     countIncrementRequested:false,
     retrievedAt:new Date().toISOString(),
     responseHash1:suppliedHash,
     levelDataSha256:levelDigest,
     validation:"single-use-claim, requested-id, gzip, UTF-8, structure, server hash1"
    }
   };
   const {data,error}=await db.rpc("gdla_import_mod_claimed_level",{
    p_claim_id:claimId,p_token_hash:tokenHash,p_level_id:id,
    p_level_data:decoded.levelData,p_metadata:metadata,p_now:Date.now()
   });
   if(error)throw error;
   if(data!==true)return reply({ok:false,error:"Claim expired, was already used, or the queue row changed. No existing playable data was overwritten."},409);
   return reply({ok:true,imported:true,id,decodedBytes:decoded.bytes.byteLength,source:"boomlings-official",message:"Verified playable data saved. The existing hourly uploader will handle archival."});
  }catch(e){console.error("GDLA mod import",e);return reply({ok:false,error:"Playable level import failed: "+String((e as any)?.message||e).slice(0,240)},422)}
 }


 if(req.method!=="POST")return reply({error:"Method not allowed."},405);
 try{
  const raw=await req.text();if(raw.length>8_000_000)return reply({error:"Request is too large."},413);
  let body:any;try{body=JSON.parse(raw)}catch{return reply({error:"Invalid JSON body."},400)}
  if(path.endsWith("/levels/gdex-import")){
   // Playable-data writes update the canonical archive, so this endpoint is
   // owner-only. Reuse the already configured MANUAL_UPLOAD_SECRET.
   const adminSecret=Deno.env.get("MANUAL_UPLOAD_SECRET");
   if(!adminSecret)return reply({error:"Owner-authenticated imports are not configured. MANUAL_UPLOAD_SECRET must be set in Supabase function secrets."},503);
   const supplied=req.headers.get("x-archive-admin-token")||"";
   const expectedBytes=new TextEncoder().encode(adminSecret),suppliedBytes=new TextEncoder().encode(supplied);
   let mismatch=expectedBytes.length^suppliedBytes.length;
   for(let i=0;i<Math.max(expectedBytes.length,suppliedBytes.length);i++)mismatch|=(expectedBytes[i%Math.max(1,expectedBytes.length)]||0)^(suppliedBytes[i%Math.max(1,suppliedBytes.length)]||0);
   if(!supplied||mismatch!==0)return reply({error:"Owner authentication is required before importing playable level data."},401);
   const id=String(body.id||"");
   const levelData=typeof body.levelData==="string"?body.levelData:"";
   if(!/^[0-9]{1,12}$/.test(id))return reply({error:"The GDEX file does not contain a valid numeric level ID."},400);
   if(levelData.length<20||levelData.length>7_000_000||!levelData.includes(";")||!levelData.includes(","))return reply({error:"The GDEX file does not contain a valid full level string, or it exceeds the 7 MB limit."},400);
   const inputMeta=body.metadata&&typeof body.metadata==="object"?body.metadata:{};
   const name=String(body.name||inputMeta.name||"").slice(0,500);
   const meta={
    name,
    author:String(inputMeta.author||"").slice(0,200),
    description:String(inputMeta.description||"").slice(0,4000),
    playerID:String(inputMeta.playerID||"").slice(0,32),
    accountID:String(inputMeta.accountID||"").slice(0,32),
    difficulty:String(inputMeta.difficulty||"").slice(0,40),
    length:String(inputMeta.length||"").slice(0,20),
    stars:Number.isFinite(Number(inputMeta.stars))?Number(inputMeta.stars):0,
    gameVersion:String(inputMeta.gameVersion||"").slice(0,20),
    downloads:Number(inputMeta.downloads||0),version:Number(inputMeta.version||1),officialSong:Number(inputMeta.officialSong||0),customSong:String(inputMeta.customSong||"0"),twoPlayer:Boolean(inputMeta.twoPlayer),auto:Boolean(inputMeta.auto),verifiedCoins:Boolean(inputMeta.verifiedCoins),starsRequested:Number(inputMeta.starsRequested||0),epicValue:Number(inputMeta.epicValue||0),demonType:Number(inputMeta.demonType||0),objects:Number(inputMeta.objects||0),timestamp:Number(inputMeta.timestamp||0),coins:Number(inputMeta.coins||0),editorTime:Number(inputMeta.editorTime||0),totalEditorTime:Number(inputMeta.totalEditorTime||0),songIDs:String(inputMeta.songIDs||"").slice(0,1000),sfxIDs:String(inputMeta.sfxIDs||"").slice(0,1000),
    uploadDate:String(inputMeta.uploadDate||"").slice(0,100),
    importSource:body.importSource==="GDHistory .gdlvl"?"GDHistory .gdlvl":body.importSource==="GDColon CCLocalLevels JSON"?"GDColon CCLocalLevels JSON":body.importSource==="GDShare .gmd"?"GDShare .gmd":"GDEX .gmd"
   };
   const likes=Number(body.likes||0);if(!Number.isFinite(likes))return reply({error:"Invalid like count."},400);
   const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
   const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip));const ipHash=[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
   const {data:rate,error:rateErr}=await db.rpc("consume_rate_limit",{p_ip_hash:ipHash,p_now:Date.now()});if(rateErr)throw rateErr;if(!rate)return reply({error:"Too many import requests. Wait a minute and try again."},429);
   const {data:existing,error:existingErr}=await db.from("levels").select("level_id,status,submitted_at,likes,metadata_json,title").eq("level_id",id).maybeSingle();
   if(existingErr)throw existingErr;
   if(existing?.status==="uploaded")return reply({error:"This level is already marked as archived; refusing to replace its data."},409);
   if(!existing){
    const {count,error:countErr}=await db.from("levels").select("level_id",{count:"exact",head:true}).eq("status","pending");
    if(countErr)throw countErr;
    if((count||0)>=10000)return reply({error:"The pending archive queue is full."},429);
   }
   const savedMeta={...(existing?.metadata_json||{})};for(const [k,v] of Object.entries(meta))if(v!==""&&v!==null&&v!==undefined&&!(k==="stars"&&v===0))savedMeta[k]=v;
   const row={source_url:"https://gdbrowser.com/"+id,status:"pending",submitted_at:existing?.submitted_at||Date.now(),title:name||existing?.title||null,likes:Math.trunc(likes||existing?.likes||0),metadata_json:savedMeta,level_data:levelData,last_checked_at:null,last_error:null};
   const write=existing
    ?await db.from("levels").update(row).eq("level_id",id).select("level_id").single()
    :await db.from("levels").insert({level_id:id,...row}).select("level_id").single();
   if(write.error)throw write.error;
   return reply({imported:true,id,source:meta.importSource,message:"Full GDEX level data saved. The hourly uploader will archive it without requesting Boomlings."});
  }

  if(path.endsWith("/archive/check")){
   if(!await publicRateAllowed(req))return reply({error:"Archive duplicate-check rate limit reached. Wait a minute and try again."},429);
   if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>100)return reply({error:"Supply between 1 and 100 level IDs for the Internet Archive check."},400);
   const ids=[...new Set<string>(body.ids.map((value:any)=>String(value)))];
   if(ids.some((id:string)=>!/^[0-9]{1,12}$/.test(id)))return reply({error:"Invalid level ID."},400);
   const archived:string[]=[];
   const concurrency=8;
   for(let offset=0;offset<ids.length;offset+=concurrency){
    const batch=ids.slice(offset,offset+concurrency);
    const results=await Promise.all(batch.map(async(id:string)=>{
     const identifier="gd-level-archive-"+id;
     const response=await fetch("https://archive.org/metadata/"+encodeURIComponent(identifier),{headers:{accept:"application/json"},signal:AbortSignal.timeout(15000)});
     if(response.status===404)return {id,archived:false};
     if(!response.ok)throw Error("Internet Archive metadata check for "+id+" returned HTTP "+response.status+".");
     const metadata=await response.json();
     if(metadata?.is_dark===true||Number(metadata?.is_dark)===1)throw Error("Internet Archive item for level "+id+" is dark or restricted; the duplicate check cannot verify it.");
     if(metadata&&typeof metadata==="object"&&(Array.isArray(metadata)?metadata.length===0:Object.keys(metadata).length===0))return {id,archived:false};
     if(!Array.isArray(metadata?.files))throw Error("Internet Archive returned an unverifiable metadata record for level "+id+".");
      const versionPattern=new RegExp("(?:^|-)"+id+"(?:-v[1-9][0-9]*)?\\.gdlvl$","i");
      const found=metadata.files.some((file:any)=>typeof file?.name==="string"&&(versionPattern.test(file.name)||file.name===id+".gdlvl"));
     return {id,archived:found};
    }));
    for(const result of results)if(result.archived)archived.push(result.id);
   }
   // Do not complete a direct-ID update candidate merely because its older
   // IA version still exists; it must pass through fresh playable-data comparison.
   const updateCandidates=new Set<string>();
   for(let offset=0;offset<archived.length;offset+=100){
    const {data,error}=await db.from("levels").select("level_id,metadata_json")
     .eq("status","pending").in("level_id",archived.slice(offset,offset+100));
    if(error)throw error;
    for(const row of data||[])if(row.metadata_json?.archiveUpdateCheck===true)updateCandidates.add(String(row.level_id));
   }
   for(const id of archived){
    if(updateCandidates.has(id))continue;
    const identifier="gd-level-archive-"+id,verifiedAt=Date.now();
    const {error}=await db.from("levels").update({
     status:"uploaded",
     archive_identifier:identifier,
     archive_url:"https://archive.org/details/"+identifier,
     archived_at:verifiedAt,
     last_checked_at:verifiedAt,
     last_error:null
    }).eq("level_id",id).eq("status","pending");
    if(error)throw error;
   }
   return reply({checked:ids.length,archived});
  }
  if(path.endsWith("/levels/check")){
   if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>1000)return reply({error:"Supply between 1 and 1,000 level IDs."},400);
   const ids=[...new Set<string>(body.ids.map((x:any)=>String(x)))];if(ids.some((x:string)=>!/^[0-9]{1,12}$/.test(x)))return reply({error:"Invalid level ID."},400);
   const known=new Set<string>(),pendingKnown=new Set<string>();
   for(let i=0;i<ids.length;i+=100){const {data,error}=await db.from("levels").select("level_id,status").in("level_id",ids.slice(i,i+100));if(error)throw error;for(const x of data||[]){const id=String(x.level_id);known.add(id);if(x.status==="pending")pendingKnown.add(id)}}
   const {count,error}=await db.from("levels").select("level_id",{count:"exact",head:true}).eq("status","pending");if(error)throw error;
   return reply({checked:ids.length,known:[...known],pending:[...pendingKnown],queuePending:count||0,queueRemaining:Math.max(0,10000-(count||0))});
  }
  if(path.endsWith("/levels")){
   if(!Array.isArray(body.levels)||!body.levels.length)return reply({error:"No level metadata was supplied."},400);
   if(body.levels.length>100)return reply({error:"A request can contain up to 100 levels."},400);
   const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
   const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip));const ipHash=[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
   const {data:rate,error:rateErr}=await db.rpc("consume_rate_limit",{p_ip_hash:ipHash,p_now:Date.now()});if(rateErr)throw rateErr;if(!rate)return reply({error:"Too many import batches. Wait a minute and try again."},429);
   const normalized=[];const seen=new Set<string>();
   for(const input of body.levels){if(!input||typeof input!=="object")continue;let d:any=input;if(!/^[0-9]{1,12}$/.test(String(d.id||"")))continue;
    const id=String(d.id);if(seen.has(id))continue;seen.add(id);
    const likes=Number(d.likes||0);if(!Number.isFinite(likes))return reply({error:"Invalid like count for level "+id+"."},400);
    const meta={name:String(d.name||d.title||"").slice(0,500),author:String(d.author||"").slice(0,200),description:String(d.description||"").slice(0,4000),playerID:String(d.playerID||"").slice(0,32),accountID:String(d.accountID||"").slice(0,32),difficulty:String(d.difficulty||"").slice(0,40),length:String(d.length||"").slice(0,20),stars:Number.isFinite(Number(d.stars))?Number(d.stars):0,gameVersion:String(d.gameVersion||"").slice(0,20),downloads:Number(d.downloads||0),version:Number(d.version||1),officialSong:Number(d.officialSong||0),customSong:String(d.customSong||"0"),twoPlayer:Boolean(d.twoPlayer),auto:Boolean(d.auto)||String(d.difficulty||"").toLowerCase()==="auto",verifiedCoins:Boolean(d.verifiedCoins),starsRequested:Number(d.starsRequested||0),epicValue:Number(d.epicValue||0),demonType:Number(d.demonType||0),objects:Number(d.objects||0),timestamp:Number(d.timestamp||0),coins:Number(d.coins||0),editorTime:Number(d.editorTime||0),totalEditorTime:Number(d.totalEditorTime||0),songIDs:String(d.songIDs||"").slice(0,1000),sfxIDs:String(d.sfxIDs||"").slice(0,1000),uploadDate:String(d.uploadDate||"").slice(0,100),submissionMethod:d.submissionMethod==="manual-id"?"manual-id":d.submissionMethod==="creator-profile-likes"?"creator-profile-likes":d.submissionMethod==="branch-comment"?"branch-comment":""};
    normalized.push({level_id:id,source_url:"https://gdbrowser.com/"+id,status:"pending",submitted_at:Date.now(),title:meta.name||null,likes:Math.trunc(d.likes<0?-Math.abs(likes):likes),metadata_json:meta});
   }
   if(!normalized.length)return reply({error:"No valid level metadata was supplied."},400);
   const ids=normalized.map(x=>x.level_id),existing=new Set<string>();
   for(let i=0;i<ids.length;i+=100){const {data,error}=await db.from("levels").select("level_id").in("level_id",ids.slice(i,i+100));if(error)throw error;for(const x of data||[])existing.add(String(x.level_id))}
   const fresh=normalized.filter(x=>!existing.has(x.level_id));
   const {count,error:countErr}=await db.from("levels").select("level_id",{count:"exact",head:true}).eq("status","pending");if(countErr)throw countErr;
   const available=Math.max(0,10000-(count||0)),batch=fresh.slice(0,available),deferred=fresh.length-batch.length;
   let saved=0;if(batch.length){const {data,error}=await db.from("levels").upsert(batch,{onConflict:"level_id",ignoreDuplicates:true}).select("level_id");if(error)throw error;saved=data?.length||0}
   let songsQueued=0,songLinksQueued=0,songQueueWarning:string|null=null;
   const persistedSongIds=new Set([...existing,...batch.map(x=>x.level_id)]);
   const songCandidates=normalized.filter(x=>persistedSongIds.has(x.level_id));
   try{const songQueue=await enqueueNewgroundsSongs(songCandidates);songsQueued=songQueue.queued;songLinksQueued=songQueue.linked}
   catch(error){songQueueWarning=String((error as any)?.message||error).slice(0,220);console.error("Newgrounds song queue",songQueueWarning)}
   return reply({saved,duplicates:normalized.length-fresh.length,deferred,songsQueued,songLinksQueued,songQueueWarning,message:"Added "+saved+" new level(s); skipped "+(normalized.length-fresh.length)+" already known; deferred "+deferred+" because the queue is full."});
  }
  return reply({error:"Not found."},404);
 }catch(e){console.error("archive-api",e);return reply({error:String((e as any)?.message||e).slice(0,350)},502)}
});