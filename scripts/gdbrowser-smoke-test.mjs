const tests=[
 ["profile","https://gdbrowser.com/api/profile/RobTop"],
 ["creatorSearch","https://gdbrowser.com/api/search/16?user=1&count=500&page=0"],
 ["level","https://gdbrowser.com/api/level/128"],
 ["download-known-queue-1","https://gdbrowser.com/api/level/152321587?download=1"],
 ["download-known-queue-2","https://gdbrowser.com/api/level/152364920?download=1"],
 ["download-known-queue-3","https://gdbrowser.com/api/level/152768648?download=1"]
];
for(const [name,url] of tests){
 const r=await fetch(url,{headers:{"accept":"application/json","user-agent":"GDLevelArchive-public-api-smoke-test/1.0"},signal:AbortSignal.timeout(20000)});
 const body=await r.text();
 console.log("\n"+name+" HTTP "+r.status+" bytes="+body.length);
 if(!r.ok){console.log(body.slice(0,240));continue}
 try{
  const d=JSON.parse(body);
  if(Array.isArray(d))console.log("array length="+d.length+" first keys="+Object.keys(d[0]||{}).join(",")+" pages="+(d[0]?.pages??"none"));
  else console.log("object keys="+Object.keys(d||{}).join(",")+" dataType="+typeof d.data+" dataLength="+(typeof d.data==="string"?d.data.length:0)+" download="+JSON.stringify(d.download??null).slice(0,250));
 }catch{console.log("non-JSON: "+body.slice(0,200))}
}
