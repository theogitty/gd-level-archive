const tests=[
 ["profile","https://gdbrowser.com/api/profile/RobTop"],
 ["archive-creator-profile","https://gdbrowser.com/api/profile/theoisaninja456"],
 ["archive-creator-search","https://gdbrowser.com/api/search/119164726?user=1&count=500&page=0"],
 ["archive-creator-search-page1","https://gdbrowser.com/api/search/119164726?user=1&count=500&page=1"],
 ["archive-creator-search-page2","https://gdbrowser.com/api/search/119164726?user=1&count=500&page=2"],
 ["creatorSearch","https://gdbrowser.com/api/search/16?user=1&count=500&page=0"],
 ["level","https://gdbrowser.com/api/level/128"],
 ["download-known-queue-1","https://gdbrowser.com/api/level/152321587?download=1"],
 ["download-known-queue-2","https://gdbrowser.com/api/level/152364920?download=1"],
 ["download-known-queue-3","https://gdbrowser.com/api/level/152768648?download=1"],
 ["gdhistory-search","https://history.geometrydash.eu/api/v1/search/level/advanced/?limit=5&filter=online_id%20%3D%20152321587"]
];
for(const [name,url] of tests){
 const r=await fetch(url,{headers:{"accept":"application/json","user-agent":"GDLevelArchive-public-api-smoke-test/1.0"},signal:AbortSignal.timeout(20000)});
 const body=await r.text();
 console.log("\n"+name+" HTTP "+r.status+" bytes="+body.length);
 if(!r.ok){console.log(body.slice(0,240));continue}
 try{
  const d=JSON.parse(body);
  if(Array.isArray(d))console.log("array length="+d.length+" first keys="+Object.keys(d[0]||{}).join(",")+" pages="+(d[0]?.pages??"none")+" first="+JSON.stringify(d[0]||{}).slice(0,600));
  else if(name==="gdhistory-search")console.log("payload keys="+Object.keys(d||{}).join(",")+" first hit keys="+Object.keys(d.hits?.[0]||{}).join(",")+" hit="+JSON.stringify(d.hits?.[0]||{}).slice(0,1000));
  else console.log("object keys="+Object.keys(d||{}).join(",")+" dataType="+typeof d.data+" dataLength="+(typeof d.data==="string"?d.data.length:0)+" download="+JSON.stringify(d.download??null).slice(0,250));
 }catch{console.log("non-JSON: "+body.slice(0,200))}
}

// One public-only GDHistory candidate check. The level is known public.
// This uses the documented record and download routes, not a bulk refresh.
const id = "152321587";
const recordResponse = await fetch("https://history.geometrydash.eu/api/v1/level/" + id + "/record/", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20000) });
const recordBody = await recordResponse.text();
console.log("\\nGDHistory record HTTP " + recordResponse.status + " bytes=" + recordBody.length);
if (recordResponse.ok) {
 const record = JSON.parse(recordBody);
 console.log("record keys=" + Object.keys(record).join(",") + " recordId=" + record.id + " levelStringAvailable=" + record.level_string_available);
 if (record.level_string_available === true && record.id) {
  const fileResponse = await fetch("https://history.geometrydash.eu/level/" + id + "/" + record.id + "/download/gdlvl/", { signal: AbortSignal.timeout(30000) });
  const fileBody = await fileResponse.text();
  console.log("GDHistory public .gdlvl HTTP " + fileResponse.status + " contentType=" + (fileResponse.headers.get("content-type") || "") + " bytes=" + fileBody.length + " looksLikeHtml=" + fileBody.trimStart().startsWith("<"));
 }
} else console.log(recordBody.slice(0, 250));
