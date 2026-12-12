const tests=[
 ["profile","https://gdbrowser.com/api/profile/RobTop"],
 ["creatorSearch","https://gdbrowser.com/api/search/16?user=1&count=500&page=0"],
 ["level","https://gdbrowser.com/api/level/128"]
];
for(const [name,url] of tests){
 const r=await fetch(url,{headers:{"accept":"application/json","user-agent":"GDLevelArchive-public-api-smoke-test/1.0"},signal:AbortSignal.timeout(20000)});
 const body=await r.text();
 console.log("\n"+name+" HTTP "+r.status+" bytes="+body.length);
 if(!r.ok){console.log(body.slice(0,240));continue}
 try{
  const d=JSON.parse(body);
  if(Array.isArray(d))console.log("array length="+d.length+" first keys="+Object.keys(d[0]||{}).join(",")+" first="+JSON.stringify(d[0]||{}).slice(0,700));
  else console.log("object keys="+Object.keys(d||{}).join(",")+" sample="+JSON.stringify(d).slice(0,900));
 }catch{console.log("non-JSON: "+body.slice(0,200))}
}
