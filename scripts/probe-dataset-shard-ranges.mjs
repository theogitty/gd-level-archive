const files=[
 ["2024 shard 0","https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k/levels-v1-00000.jsonl"],
 ["2024 shard 4","https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k/levels-v1-00004.jsonl"],
 ["2026 shard 0","https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2026_50k_rated/levels-v2-00000.jsonl"]
];
for(const [label,url] of files){
 try{
  const response=await fetch(url,{headers:{range:"bytes=0-2047"},redirect:"follow",signal:AbortSignal.timeout(60000)});
  const headers={
   status:response.status,
   contentRange:response.headers.get("content-range"),
   contentLength:response.headers.get("content-length"),
   acceptRanges:response.headers.get("accept-ranges"),
   type:response.headers.get("content-type"),
   finalHost:new URL(response.url).host
  };
  if(response.status===206){
   const text=await response.text();
   const line=text.split("\n")[0];
   let parsed={};try{parsed=JSON.parse(line)}catch{}
   console.log(label,JSON.stringify({...headers,firstLevelId:String(parsed.level_id||""),firstLevelName:String(parsed.level_name||""),firstLineBytes:line.length}));
  }else{
   await response.body?.cancel();
   console.log(label,JSON.stringify({...headers,note:"Canceled response body; no full shard downloaded."}));
  }
 }catch(error){console.log(label,"ERROR",String(error).slice(0,250));}
}
